// Invitation-based account provisioning and administrator account management.
//
// Security model:
//  - Only administrators can invite, resend, revoke, suspend, reactivate, or issue password resets.
//  - The role and personnel link are fixed by the administrator at invitation time; the recipient can
//    only choose a password, so activation can never change privileges.
//  - Activation and reset links carry a random 256-bit token. Only its SHA-256 hash is stored, links are
//    single-use, and invitations expire after INVITATION_EXPIRY_HOURS (default 24).
//  - Passwords are stored as scrypt hashes (database.js) and never returned or logged.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { config } from "./config.js";
import { hashPassword } from "./database.js";
import { ClientError, NotFoundError } from "./errors.js";
import { emailDeliveryConfigured, renderTemplate, sendAccountEmail } from "./mailer.js";
import { validatePassword } from "./account-management.js";
import { productionCognitoProvider, requireCognitoProvisioning, requireTestRecipient } from "./cognito-accounts.js";

// Use a real transaction/row lock in production; the embedded test database exposes transaction().
async function withAccountLock(db, userId, operation) {
  const run = async client => {
    await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [userId]);
    return operation(client);
  };
  if (typeof db.transaction === "function") return db.transaction(run);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await run(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
}

function checkCognitoInvite(email, role) {
  if (config.authMode !== "cognito") return;
  requireCognitoProvisioning();
  if (!["driver", "office_employee"].includes(role))
    throw new ClientError("Invite a driver or office employee. Grant Administrator access separately after activation.", 409);
  if (!emailDeliveryConfigured()) throw new ClientError("Enable live email delivery before inviting personnel.", 503);
  requireTestRecipient(email);
}

function requireActivePersonnel(personnel, email) {
  if (!personnel || (personnel.status || personnel.employment_status) !== "Active" || personnel.deleted_at)
    throw new ClientError("An active personnel record is required.", 409);
  if (personnel.email && normalizeEmail(personnel.email) !== normalizeEmail(email))
    throw new ClientError("The account email must match the personnel record. Update the personnel email first.", 409);
}

function providerIdentity(user) {
  return { sub: user.cognito_sub, username: user.cognito_username, email: user.email };
}

export const ROLE_LABELS = { admin: "Administrator", driver: "Driver", office_employee: "Office Employee" };
export const INVITATION_EXPIRY_HOURS = Math.max(1, Number(process.env.INVITATION_EXPIRY_HOURS || 24));
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BLOCKED_STATUSES = new Set(["suspended", "disabled"]);

export function hashToken(token) {
  return createHash("sha256").update(String(token)).digest("hex");
}

function createToken() {
  return randomBytes(32).toString("base64url");
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function requireEmail(value) {
  const email = normalizeEmail(value);
  if (!EMAIL_PATTERN.test(email)) throw new ClientError("Enter a valid email address for the recipient.");
  return email;
}

export function isBlockedStatus(status) {
  return BLOCKED_STATUSES.has(status);
}

export function publicBaseUrl(req) {
  if (process.env.PUBLIC_LMS_URL) return process.env.PUBLIC_LMS_URL.replace(/\/$/, "");
  const protocol = req.get("x-forwarded-proto") || req.protocol || "http";
  return `${protocol}://${req.get("host")}`;
}

export function activationUrl(baseUrl, token) {
  return `${baseUrl}/?activate=${encodeURIComponent(token)}`;
}

export function passwordResetUrl(baseUrl, token) {
  return `${baseUrl}/?resetToken=${encodeURIComponent(token)}`;
}

// Development convenience: activation links are only returned to the API caller when the backend runs
// with local authentication outside production and real email delivery is not configured.
export function canExposeLinks() {
  return config.authMode === "local" && process.env.NODE_ENV !== "production" && !(config.emailDeliveryEnabled && config.sesFromEmail);
}

export async function recordAccountAudit(db, actor, action, affectedUserId, previousValues = null, updatedValues = null) {
  await db.query(
    `INSERT INTO audit_events (id, actor_id, actor_name, action, affected_record, affected_record_type, affected_user_id, previous_values, updated_values)
     VALUES ($1, $2, $3, $4, $5, 'user', $6, $7, $8)`,
    [randomUUID(), actor?.id || null, actor?.email || "System", action, affectedUserId, affectedUserId,
      previousValues ? JSON.stringify(previousValues) : null,
      updatedValues ? JSON.stringify(updatedValues) : null]
  );
}

async function getUser(db, userId) {
  const result = await db.query("SELECT * FROM users WHERE id=$1", [userId]);
  if (!result.rows[0]) throw new NotFoundError("Account not found.");
  return result.rows[0];
}

export async function getEmailTemplate(db, key) {
  const result = await db.query("SELECT * FROM account_email_templates WHERE template_key=$1", [key]);
  if (!result.rows[0]) throw new NotFoundError("Email template not found.");
  return result.rows[0];
}

export async function listEmailTemplates(db) {
  const result = await db.query("SELECT * FROM account_email_templates ORDER BY template_key");
  return result.rows.map(mapTemplate);
}

export async function updateEmailTemplate(db, key, input, actor) {
  const previous = await getEmailTemplate(db, key);
  const subject = String(input.subject ?? previous.subject).trim();
  const body = String(input.body ?? previous.body).trim();
  const name = String(input.name ?? previous.name).trim();
  if (!subject || !body || !name) throw new ClientError("Template name, subject, and message are required.");
  const requiredToken = key === "invitation" ? "{{activationLink}}" : "{{resetLink}}";
  if (!body.includes(requiredToken)) throw new ClientError(`The message must include ${requiredToken} so recipients receive their secure link.`);
  const result = await db.query(
    `UPDATE account_email_templates SET name=$2, subject=$3, body=$4, updated_by=$5, updated_at=now()
     WHERE template_key=$1 RETURNING *`,
    [key, name, subject, body, actor?.id || null]
  );
  await recordAccountAudit(db, actor, "Account email template modified", key, mapTemplate(previous), mapTemplate(result.rows[0]));
  return mapTemplate(result.rows[0]);
}

export function templatePlaceholders(key) {
  return key === "invitation"
    ? ["{{recipientName}}", "{{recipientEmail}}", "{{roleName}}", "{{activationLink}}", "{{expiresInHours}}", "{{companyName}}", "{{lmsLoginLink}}", "{{inviterEmail}}"]
    : ["{{recipientName}}", "{{recipientEmail}}", "{{resetLink}}", "{{expiresInMinutes}}", "{{companyName}}", "{{lmsLoginLink}}"];
}

export function previewEmailTemplate(template, baseUrl = "https://delgado-logistics.example") {
  const values = template.templateKey === "invitation"
    ? sampleValues(baseUrl, { "{{activationLink}}": activationUrl(baseUrl, "sample-activation-token"), "{{expiresInHours}}": INVITATION_EXPIRY_HOURS, "{{roleName}}": "Driver", "{{inviterEmail}}": "admin@delgado.local" })
    : sampleValues(baseUrl, { "{{resetLink}}": passwordResetUrl(baseUrl, "sample-reset-token"), "{{expiresInMinutes}}": config.passwordResetTokenExpiryMinutes });
  return renderTemplate(template.subject, template.body, values);
}

function sampleValues(baseUrl, extra) {
  return {
    "{{recipientName}}": "Jason Taylor (Test)",
    "{{recipientEmail}}": "jason.taylor.test@example.com",
    "{{companyName}}": "Delgado Logistics",
    "{{lmsLoginLink}}": baseUrl,
    ...extra
  };
}

function mapTemplate(row) {
  return {
    templateKey: row.template_key,
    name: row.name,
    subject: row.subject,
    body: row.body,
    updatedAt: row.updated_at,
    placeholders: templatePlaceholders(row.template_key)
  };
}

function displayNameFor(user, personnel) {
  if (personnel?.name) return personnel.name;
  if (personnel?.first_name) return `${personnel.first_name} ${personnel.last_name}`.trim();
  if (user?.display_name) return user.display_name;
  return String(user?.email || "").split("@")[0];
}

/**
 * Finds (or, when details are supplied, creates) the personnel record an account will be linked to.
 */
async function resolvePersonnel(db, { role, driverId, officeEmployeeId, personnel = {} }, actor) {
  if (role === "driver") {
    const key = String(driverId || personnel.employeeId || personnel.id || "").trim();
    if (!key) throw new ClientError("A driver record is required for driver accounts.");
    const found = await db.query("SELECT * FROM drivers WHERE id=$1 OR upper(employee_id)=upper($1) LIMIT 1", [key]);
    if (found.rows[0]) return { kind: "driver", record: found.rows[0] };
    const name = String(personnel.name || "").trim();
    if (!name) throw new NotFoundError(`Driver "${key}" was not found. Add the driver record before sending an invitation.`);
    const email = normalizeEmail(personnel.email);
    const created = await db.query(
      `INSERT INTO drivers (id, employee_id, name, truck_number, email, phone, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'Active') RETURNING *`,
      [randomUUID(), key.toUpperCase(), name, String(personnel.truckNumber || "").trim(), email, String(personnel.phone || "").replace(/\D/g, "")]
    );
    await recordAccountAudit(db, actor, "Driver created", created.rows[0].id, null, { employeeId: created.rows[0].employee_id, name, email });
    return { kind: "driver", record: created.rows[0] };
  }
  if (role === "office_employee") {
    const key = String(officeEmployeeId || personnel.employeeId || personnel.id || "").trim();
    if (!key) throw new ClientError("An office employee record is required for office employee accounts.");
    const found = await db.query("SELECT * FROM office_employees WHERE (id=$1 OR upper(employee_id)=upper($1)) AND deleted_at IS NULL LIMIT 1", [key]);
    if (found.rows[0]) return { kind: "office_employee", record: found.rows[0] };
    const firstName = String(personnel.firstName || "").trim();
    const lastName = String(personnel.lastName || "").trim();
    if (!firstName || !lastName) throw new NotFoundError(`Office employee "${key}" was not found. Add the employee record before sending an invitation.`);
    const email = normalizeEmail(personnel.email);
    const created = await db.query(
      `INSERT INTO office_employees (id, employee_id, first_name, last_name, email, phone, job_title, department, hire_date, employment_status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'Active') RETURNING *`,
      [randomUUID(), key.toUpperCase(), firstName, lastName, email, String(personnel.phone || "").replace(/\D/g, ""),
        String(personnel.jobTitle || "").trim(), String(personnel.department || "").trim(), personnel.hireDate || null]
    );
    await recordAccountAudit(db, actor, "Office employee created", created.rows[0].id, null, { employeeId: created.rows[0].employee_id, firstName, lastName, email });
    return { kind: "office_employee", record: created.rows[0] };
  }
  return null;
}

async function issueInvitation(db, user, actor, { baseUrl, displayName }) {
  await db.query(
    `UPDATE account_invitations SET revoked_at=now(), revoked_by=$2
     WHERE user_id=$1 AND accepted_at IS NULL AND revoked_at IS NULL`,
    [user.id, actor?.id || null]
  );
  const token = createToken();
  const expiresAt = new Date(Date.now() + INVITATION_EXPIRY_HOURS * 60 * 60 * 1000);
  const invitationId = randomUUID();
  await db.query(
    `INSERT INTO account_invitations (id, user_id, token_hash, sent_to, created_by, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [invitationId, user.id, hashToken(token), user.email, actor?.id || null, expiresAt.toISOString()]
  );
  const template = await getEmailTemplate(db, "invitation");
  const link = activationUrl(baseUrl, token);
  const rendered = renderTemplate(template.subject, template.body, {
    "{{recipientName}}": displayName,
    "{{recipientEmail}}": user.email,
    "{{roleName}}": ROLE_LABELS[user.role] || user.role,
    "{{activationLink}}": link,
    "{{expiresInHours}}": INVITATION_EXPIRY_HOURS,
    "{{companyName}}": "Delgado Logistics",
    "{{lmsLoginLink}}": baseUrl,
    "{{inviterEmail}}": actor?.email || "Delgado Logistics"
  });
  const email = await sendAccountEmail(db, {
    type: "account_invitation",
    recipient: user.email,
    subject: rendered.subject,
    body: rendered.body,
    driverId: user.driver_id,
    officeEmployeeId: user.office_employee_id,
    secrets: [token]
  });
  await db.query("UPDATE account_invitations SET outbox_id=$2 WHERE id=$1", [invitationId, email.id]);
  return {
    invitation: { id: invitationId, expiresAt: expiresAt.toISOString(), expiresInHours: INVITATION_EXPIRY_HOURS },
    email: { id: email.id, recipient: user.email, deliveryStatus: email.deliveryStatus, simulated: email.simulated, lastError: email.lastError },
    ...(canExposeLinks() ? { activationUrl: link } : {})
  };
}

/**
 * Creates an invited account for a personnel record (or administrator) and emails the activation link.
 * Re-inviting an email that is still pending activation re-sends the invitation instead of failing.
 */
export async function inviteAccount(db, input, actor, { baseUrl }) {
  const role = String(input.role || "").trim();
  if (!ROLE_LABELS[role]) throw new ClientError("Choose a valid account role.");
  const email = requireEmail(input.email);
  checkCognitoInvite(email, role);
  const personnel = await resolvePersonnel(db, { role, driverId: input.driverId, officeEmployeeId: input.officeEmployeeId, personnel: input.personnel || {} }, actor);
  if (config.authMode === "cognito") requireActivePersonnel(personnel?.record, email);
  const displayName = String(input.displayName || "").trim() || displayNameFor(null, personnel?.record) || email.split("@")[0];
  const driverId = personnel?.kind === "driver" ? personnel.record.id : null;
  const officeEmployeeId = personnel?.kind === "office_employee" ? personnel.record.id : null;

  const existing = await db.query("SELECT * FROM users WHERE lower(email)=lower($1)", [email]);
  if (existing.rows[0]) {
    const current = existing.rows[0];
    const sameLink = current.role === role && (current.driver_id || null) === driverId && (current.office_employee_id || null) === officeEmployeeId;
    if (current.account_status === "invited" && sameLink) {
      return { ...(await resendInvitation(db, current.id, actor, { baseUrl })), resent: true };
    }
    throw new ClientError(`An account already exists for ${email}.`, 409);
  }
  if (driverId || officeEmployeeId) {
    const linked = await db.query(
      driverId ? "SELECT email FROM users WHERE driver_id=$1" : "SELECT email FROM users WHERE office_employee_id=$1",
      [driverId || officeEmployeeId]
    );
    if (linked.rows[0]) throw new ClientError(`This personnel record is already linked to the account ${linked.rows[0].email}.`, 409);
  }
  if (personnel?.record && !personnel.record.email) {
    await db.query(personnel.kind === "driver" ? "UPDATE drivers SET email=$2, updated_at=now() WHERE id=$1" : "UPDATE office_employees SET email=$2, updated_at=now() WHERE id=$1", [personnel.record.id, email]);
  }

  const userId = randomUUID();
  const inserted = await db.query(
    `INSERT INTO users (id, email, role, driver_id, office_employee_id, password_hash, account_status, display_name, invited_at, invited_by)
     VALUES ($1, $2, $3, $4, $5, NULL, 'invited', $6, now(), $7) RETURNING *`,
    [userId, email, role, driverId, officeEmployeeId, displayName, actor?.id || null]
  );
  const user = inserted.rows[0];
  const issued = await issueInvitation(db, user, actor, { baseUrl, displayName });
  await recordAccountAudit(db, actor, "Account invitation sent", userId, null, {
    email, role, driverId, officeEmployeeId, expiresAt: issued.invitation.expiresAt, deliveryStatus: issued.email.deliveryStatus
  });
  return { account: await getAccount(db, userId), ...issued, resent: false };
}

export async function bulkInvite(db, items, actor, options) {
  const result = { successful: [], skipped: [], failed: [], summary: { successful: 0, skipped: 0, failed: 0 } };
  for (const item of Array.isArray(items) ? items : []) {
    const label = item.email || item.driverId || item.officeEmployeeId || "unknown";
    try {
      const outcome = await inviteAccount(db, item, actor, options);
      if (outcome.email.deliveryStatus === "Failed") {
        result.failed.push({ recipient: label, reason: outcome.email.lastError || "Email delivery failed. Resend the invitation after correcting the issue." });
        continue;
      }
      result.successful.push({ email: outcome.account.email, role: outcome.account.role, resent: outcome.resent, activationUrl: outcome.activationUrl });
    } catch (error) {
      if (error.status === 409) result.skipped.push({ recipient: label, reason: error.message });
      else result.failed.push({ recipient: label, reason: error.message });
    }
  }
  result.summary = { successful: result.successful.length, skipped: result.skipped.length, failed: result.failed.length };
  return result;
}

export async function resendInvitation(db, userId, actor, { baseUrl, locked = false }) {
  if (config.authMode === "cognito" && !locked) return withAccountLock(db, userId, client => resendInvitation(client, userId, actor, { baseUrl, locked: true }));
  const user = await getUser(db, userId);
  if (isBlockedStatus(user.account_status)) throw new ClientError("Reactivate the account before resending an invitation.", 409);
  if (user.account_status !== "invited") throw new ClientError("This account has already been activated.", 409);
  const personnel = await personnelFor(db, user);
  checkCognitoInvite(user.email, user.role);
  if (config.authMode === "cognito") requireActivePersonnel(personnel, user.email);
  await db.query("UPDATE users SET invited_at=now(), invited_by=$2, updated_at=now() WHERE id=$1", [userId, actor?.id || null]);
  const issued = await issueInvitation(db, user, actor, { baseUrl, displayName: displayNameFor(user, personnel) });
  await recordAccountAudit(db, actor, "Account invitation resent", userId, null, { email: user.email, expiresAt: issued.invitation.expiresAt, deliveryStatus: issued.email.deliveryStatus });
  return { account: await getAccount(db, userId), ...issued };
}

export async function revokeInvitation(db, userId, actor, locked = false) {
  if (config.authMode === "cognito" && !locked) return withAccountLock(db, userId, client => revokeInvitation(client, userId, actor, true));
  const user = await getUser(db, userId);
  const result = await db.query(
    `UPDATE account_invitations SET revoked_at=now(), revoked_by=$2
     WHERE user_id=$1 AND accepted_at IS NULL AND revoked_at IS NULL RETURNING id`,
    [userId, actor?.id || null]
  );
  if (!result.rows.length) throw new ClientError("There is no pending invitation to revoke.", 409);
  await recordAccountAudit(db, actor, "Account invitation revoked", userId, null, { email: user.email, revokedInvitations: result.rows.length });
  return { account: await getAccount(db, userId), revoked: result.rows.length };
}

async function findInvitation(db, token) {
  if (!token) return null;
  const result = await db.query(
    `SELECT i.*, u.email, u.role, u.display_name, u.account_status, n.delivery_status AS invitation_delivery_status
     FROM account_invitations i JOIN users u ON u.id=i.user_id LEFT JOIN notification_outbox n ON n.id=i.outbox_id
     WHERE i.token_hash=$1`,
    [hashToken(token)]
  );
  return result.rows[0] || null;
}

function invitationProblem(invitation) {
  if (!invitation) return "This activation link is not valid.";
  if (invitation.accepted_at) return "This activation link has already been used.";
  if (invitation.revoked_at) return "This invitation has been revoked. Ask your administrator for a new invitation.";
  if (new Date(invitation.expires_at).getTime() <= Date.now()) return "This activation link has expired. Ask your administrator to resend the invitation.";
  if (isBlockedStatus(invitation.account_status)) return "This account is suspended. Contact your administrator.";
  if (invitation.account_status !== "invited") return "This account has already been activated. Sign in with your email address.";
  if (config.authMode === "cognito" && invitation.invitation_delivery_status !== "Sent") return "This invitation was not sent successfully. Ask the LMS Developer to resend it.";
  return null;
}

export async function inspectInvitation(db, token) {
  const invitation = await findInvitation(db, token);
  const problem = invitationProblem(invitation);
  if (problem) return { valid: false, reason: problem };
  return {
    valid: true,
    email: invitation.email,
    role: invitation.role,
    roleName: ROLE_LABELS[invitation.role] || invitation.role,
    displayName: invitation.display_name || invitation.email.split("@")[0],
    expiresAt: invitation.expires_at
  };
}

export async function acceptInvitation(db, token, password, confirmPassword, { provider } = {}) {
  const invitation = await findInvitation(db, token);
  const problem = invitationProblem(invitation);
  if (problem) throw new ClientError(problem, invitation && !invitation.accepted_at && !invitation.revoked_at && new Date(invitation.expires_at).getTime() <= Date.now() ? 410 : 400);
  if (String(password) !== String(confirmPassword)) throw new ClientError("Passwords do not match.");
  const validation = validatePassword(String(password));
  if (!validation.valid) throw new ClientError(`Password does not meet requirements: ${validation.errors.join(", ")}`);
  if (config.authMode === "cognito") {
    checkCognitoInvite(invitation.email, invitation.role);
    const identityProvider = provider || productionCognitoProvider();
    const checkLocked = async client => {
      const current = await findInvitation(client, token);
      const issue = invitationProblem(current);
      if (issue) throw new ClientError(issue);
      const user = await getUser(client, current.user_id);
      checkCognitoInvite(user.email, user.role);
      if (current.user_id !== invitation.user_id || normalizeEmail(current.sent_to) !== normalizeEmail(user.email) || user.staff_access !== "none")
        throw new ClientError("The invitation no longer matches this account.", 409);
      requireActivePersonnel(await personnelFor(client, user), user.email);
      return { current, user };
    };
    // First durably link the newly created subject. If the password update later fails, the same
    // valid link can retry against this exact verified identity, never an arbitrary email match.
    await withAccountLock(db, invitation.user_id, async client => {
      const { user } = await checkLocked(client);
      if (user.cognito_sub || user.cognito_username) {
        if (!user.cognito_sub || !user.cognito_username) throw new ClientError("An existing identity needs manual review.", 409);
        return;
      }
      const created = await identityProvider.create(user.email);
      await client.query("UPDATE users SET cognito_sub=$2, cognito_username=$3, password_hash=NULL, updated_at=now() WHERE id=$1", [user.id, created.sub, created.username]);
    });
    return withAccountLock(db, invitation.user_id, async client => {
      const { current, user } = await checkLocked(client);
      await identityProvider.setPassword(providerIdentity(user), String(password));
      const updated = await client.query(`UPDATE users SET password_hash=NULL, account_status='active', activated_at=now(), password_changed_at=now(), updated_at=now() WHERE id=$1 AND account_status='invited' RETURNING *`, [user.id]);
      if (!updated.rows[0]) throw new ClientError("Account activation could not be completed.", 409);
      await markInvitationAccepted(client, current, updated.rows[0]);
      return updated.rows[0];
    });
  }
  const passwordHash = await hashPassword(String(password));
  const updated = await db.query(
    `UPDATE users SET password_hash=$2, account_status='active', activated_at=now(), password_changed_at=now(), updated_at=now()
     WHERE id=$1 AND account_status='invited' RETURNING *`,
    [invitation.user_id, passwordHash]
  );
  if (!updated.rows[0]) throw new ClientError("This account has already been activated. Sign in with your email address.");
  const user = updated.rows[0];
  await markInvitationAccepted(db, invitation, user);
  return user;
}

async function markInvitationAccepted(db, invitation, user) {
  await db.query("UPDATE account_invitations SET accepted_at=now() WHERE id=$1", [invitation.id]);
  await db.query(
    `UPDATE account_invitations SET revoked_at=now() WHERE user_id=$1 AND id<>$2 AND accepted_at IS NULL AND revoked_at IS NULL`,
    [invitation.user_id, invitation.id]
  );
  await recordAccountAudit(db, { id: user.id, email: user.email }, "Account activated", user.id, { account_status: "invited" }, { account_status: "active" });
}

export async function suspendAccount(db, userId, actor, reason, locked = false) {
  if (config.authMode === "cognito" && !locked) return withAccountLock(db, userId, client => suspendAccount(client, userId, actor, reason, true));
  if (actor?.id === userId) throw new ClientError("You cannot suspend your own account.", 409);
  const user = await getUser(db, userId);
  if (isBlockedStatus(user.account_status)) throw new ClientError("This account is already suspended.", 409);
  const note = String(reason || "").trim() || "Suspended by administrator";
  await db.query(
    `UPDATE users SET account_status='suspended', disabled_at=now(), disabled_reason=$2, disabled_by=$3, updated_at=now() WHERE id=$1`,
    [userId, note, actor?.id || null]
  );
  if (config.authMode === "cognito") {
    await db.query("UPDATE users SET cognito_auth_not_before=now() WHERE id=$1", [userId]);
    await db.query("UPDATE account_invitations SET revoked_at=now() WHERE user_id=$1 AND accepted_at IS NULL AND revoked_at IS NULL", [userId]);
  }
  await db.query("UPDATE user_sessions SET revoked_at=now(), revoked_reason='Account suspended' WHERE user_id=$1 AND revoked_at IS NULL", [userId]);
  await recordAccountAudit(db, actor, "Account suspended", userId, { account_status: user.account_status }, { account_status: "suspended", reason: note });
  return getAccount(db, userId);
}

export async function reactivateAccount(db, userId, actor, locked = false) {
  if (config.authMode === "cognito" && !locked) return withAccountLock(db, userId, client => reactivateAccount(client, userId, actor, true));
  const user = await getUser(db, userId);
  if (!isBlockedStatus(user.account_status)) throw new ClientError("This account is not suspended.", 409);
  const nextStatus = config.authMode === "cognito"
    ? user.cognito_sub && (!user.cognito_username || user.activated_at) ? "active" : "invited"
    : user.password_hash ? "active" : "invited";
  if (config.authMode === "cognito") {
    requireActivePersonnel(await personnelFor(db, user), user.email);
    await db.query("UPDATE users SET cognito_auth_not_before=now() WHERE id=$1", [userId]);
  }
  await db.query(
    `UPDATE users SET account_status=$2, disabled_at=NULL, disabled_reason=NULL, disabled_by=NULL, updated_at=now() WHERE id=$1`,
    [userId, nextStatus]
  );
  await recordAccountAudit(db, actor, "Account reactivated", userId, { account_status: user.account_status }, { account_status: nextStatus });
  return getAccount(db, userId);
}

/**
 * Issues a single-use password reset link. For self-service requests the result never reveals whether
 * the email exists; administrators receive explicit errors.
 */
export async function issuePasswordReset(db, { email, userId }, actor, { baseUrl, byAdministrator = false, provider } = {}) {
  if (config.authMode === "cognito") {
    // Native account recovery retains Cognito MFA and password-policy enforcement. Do not issue a
    // parallel LMS password token, and never reset an arbitrary or manually linked identity.
    if (!byAdministrator) return { found: false, provider: "cognito" };
    requireCognitoProvisioning();
    const identityProvider = provider || productionCognitoProvider();
    return withAccountLock(db, userId, async client => {
      const user = await getUser(client, userId);
      if (user.staff_access === "developer" || user.role === "admin" || user.account_status !== "active" || !user.cognito_sub || !user.cognito_username || !user.activated_at)
        throw new ClientError("Reset this account through the identity provider or activate the invitation first.", 409);
      requireTestRecipient(user.email);
      requireActivePersonnel(await personnelFor(client, user), user.email);
      await identityProvider.resetPassword(providerIdentity(user));
      await client.query("UPDATE users SET cognito_auth_not_before=now(), updated_at=now() WHERE id=$1", [userId]);
      await recordAccountAudit(client, actor, "Cognito password reset requested", userId);
      return { found: true, provider: "cognito", account: await getAccount(client, userId) };
    });
  }
  const lookup = userId
    ? await db.query("SELECT * FROM users WHERE id=$1", [userId])
    : await db.query("SELECT * FROM users WHERE lower(email)=lower($1)", [normalizeEmail(email)]);
  const user = lookup.rows[0];
  if (!user) {
    if (byAdministrator) throw new NotFoundError("Account not found.");
    return { found: false };
  }
  if (user.account_status === "invited" || !user.password_hash) {
    if (byAdministrator) throw new ClientError("This account has not been activated yet. Resend the invitation instead.", 409);
    return { found: false };
  }
  if (isBlockedStatus(user.account_status)) {
    if (byAdministrator) throw new ClientError("Reactivate the account before resetting its password.", 409);
    return { found: false };
  }
  const token = createToken();
  const expiresMinutes = Math.max(5, Number(config.passwordResetTokenExpiryMinutes || 60));
  const expiresAt = new Date(Date.now() + expiresMinutes * 60 * 1000);
  await db.query("DELETE FROM password_reset_tokens WHERE user_id=$1", [user.id]);
  await db.query(
    `INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, $4)`,
    [randomUUID(), user.id, hashToken(token), expiresAt.toISOString()]
  );
  const template = await getEmailTemplate(db, "password_reset");
  const link = passwordResetUrl(baseUrl, token);
  const personnel = await personnelFor(db, user);
  const rendered = renderTemplate(template.subject, template.body, {
    "{{recipientName}}": displayNameFor(user, personnel),
    "{{recipientEmail}}": user.email,
    "{{resetLink}}": link,
    "{{expiresInMinutes}}": expiresMinutes,
    "{{companyName}}": "Delgado Logistics",
    "{{lmsLoginLink}}": baseUrl
  });
  const sent = await sendAccountEmail(db, {
    type: "password_reset",
    recipient: user.email,
    subject: rendered.subject,
    body: rendered.body,
    driverId: user.driver_id,
    officeEmployeeId: user.office_employee_id,
    secrets: [token]
  });
  await recordAccountAudit(
    db,
    byAdministrator ? actor : { id: user.id, email: user.email },
    byAdministrator ? "Password reset issued by administrator" : "Password reset requested",
    user.id,
    null,
    { email: user.email, expiresAt: expiresAt.toISOString(), deliveryStatus: sent.deliveryStatus }
  );
  return {
    found: true,
    account: byAdministrator ? await getAccount(db, user.id) : undefined,
    email: { id: sent.id, recipient: user.email, deliveryStatus: sent.deliveryStatus, simulated: sent.simulated },
    expiresAt: expiresAt.toISOString(),
    ...(canExposeLinks() ? { resetUrl: link } : {})
  };
}

export async function completePasswordReset(db, token, password, confirmPassword) {
  if (config.authMode === "cognito") throw new ClientError("Use Forgot password on the Cognito sign-in page.", 409);
  if (!token) throw new ClientError("A password reset link is required.");
  if (confirmPassword !== undefined && String(password) !== String(confirmPassword)) throw new ClientError("Passwords do not match.");
  const validation = validatePassword(String(password));
  if (!validation.valid) throw new ClientError(`Password does not meet requirements: ${validation.errors.join(", ")}`);
  const record = await db.query(
    `SELECT t.id, t.user_id, t.expires_at, t.used_at, u.account_status
     FROM password_reset_tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=$1`,
    [hashToken(token)]
  );
  const reset = record.rows[0];
  if (!reset || reset.used_at) throw new ClientError("This password reset link is not valid or has already been used.");
  if (new Date(reset.expires_at).getTime() <= Date.now()) throw new ClientError("This password reset link has expired. Request a new one.", 410);
  if (isBlockedStatus(reset.account_status)) throw new ClientError("This account is suspended. Contact your administrator.", 403);
  const passwordHash = await hashPassword(String(password));
  await db.query(
    `UPDATE users SET password_hash=$2, account_status='active', password_changed_at=now(), activated_at=COALESCE(activated_at, now()), updated_at=now() WHERE id=$1`,
    [reset.user_id, passwordHash]
  );
  await db.query("UPDATE password_reset_tokens SET used_at=now() WHERE id=$1", [reset.id]);
  const user = (await db.query("SELECT * FROM users WHERE id=$1", [reset.user_id])).rows[0];
  await recordAccountAudit(db, { id: user.id, email: user.email }, "Password reset completed", user.id);
  return user;
}

async function personnelFor(db, user) {
  if (user.driver_id) return (await db.query("SELECT * FROM drivers WHERE id=$1", [user.driver_id])).rows[0] || null;
  if (user.office_employee_id) return (await db.query("SELECT * FROM office_employees WHERE id=$1", [user.office_employee_id])).rows[0] || null;
  return null;
}

const ACCOUNT_QUERY = `
  SELECT u.id, u.email, u.username, u.role, u.staff_access, u.driver_id, u.office_employee_id, u.account_status, u.display_name,
         u.invited_at, u.activated_at, u.last_login_at, u.created_at, u.disabled_at, u.disabled_reason,
         (u.password_hash IS NOT NULL) AS has_password,
         (u.cognito_sub IS NOT NULL) AS cognito_linked, (u.cognito_username IS NOT NULL) AS cognito_managed,
         d.name AS driver_name, d.employee_id AS driver_employee_id,
         o.first_name AS office_first_name, o.last_name AS office_last_name, o.employee_id AS office_employee_code,
         (SELECT max(a.occurred_at) FROM audit_events a WHERE a.affected_user_id=u.id AND a.action='MFA enrollment invitation' AND a.updated_values->>'deliveryStatus'='Sent') AS mfa_invited_at,
         li.expires_at AS invitation_expires_at, li.accepted_at AS invitation_accepted_at, li.revoked_at AS invitation_revoked_at, li.created_at AS invitation_sent_at
  FROM users u
  LEFT JOIN drivers d ON d.id=u.driver_id
  LEFT JOIN office_employees o ON o.id=u.office_employee_id
  LEFT JOIN LATERAL (
    SELECT * FROM account_invitations i WHERE i.user_id=u.id ORDER BY i.created_at DESC LIMIT 1
  ) li ON TRUE`;

export function deriveAccountStatus(row) {
  if (isBlockedStatus(row.account_status)) return "suspended";
  if (row.account_status === "invited") {
    if (!row.invitation_sent_at) return "invited";
    if (row.invitation_revoked_at) return "invitation_revoked";
    if (new Date(row.invitation_expires_at).getTime() <= Date.now()) return "invitation_expired";
    return "invited";
  }
  if (row.account_status === "requires_password_change") return "password_change_required";
  return "active";
}

export function mapAccount(row) {
  const pending = row.account_status === "invited" && row.invitation_sent_at && !row.invitation_revoked_at && !row.invitation_accepted_at
    && new Date(row.invitation_expires_at).getTime() > Date.now();
  return {
    id: row.id,
    email: row.email,
    username: row.username || null,
    role: row.role,
    roleName: row.staff_access === "developer" ? "Developer" : row.staff_access === "admin" ? "Office Employee + Administrator" : ROLE_LABELS[row.role] || row.role,
    staffAccess: row.staff_access === "developer" ? "developer" : (row.staff_access === "admin" || row.role === "admin") ? "admin" : "none",
    displayName: row.display_name || row.driver_name || (row.office_first_name ? `${row.office_first_name} ${row.office_last_name}` : "") || row.email.split("@")[0],
    driverId: row.driver_id,
    officeEmployeeId: row.office_employee_id,
    personnelId: row.driver_employee_id || row.office_employee_code || null,
    accountStatus: row.account_status,
    status: deriveAccountStatus(row),
    hasPassword: Boolean(row.has_password),
    cognitoLinked: Boolean(row.cognito_linked),
    cognitoManaged: Boolean(row.cognito_managed),
    mfaInvitedAt: row.mfa_invited_at,
    invitedAt: row.invited_at,
    activatedAt: row.activated_at,
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
    suspendedAt: isBlockedStatus(row.account_status) ? row.disabled_at : null,
    suspendedReason: isBlockedStatus(row.account_status) ? row.disabled_reason : null,
    pendingInvitation: pending ? { sentAt: row.invitation_sent_at, expiresAt: row.invitation_expires_at } : null
  };
}

export async function listAccounts(db) {
  const result = await db.query(`${ACCOUNT_QUERY} ORDER BY lower(u.email)`);
  return result.rows.map(mapAccount);
}

export async function getAccount(db, userId) {
  const result = await db.query(`${ACCOUNT_QUERY} WHERE u.id=$1`, [userId]);
  if (!result.rows[0]) throw new NotFoundError("Account not found.");
  return mapAccount(result.rows[0]);
}

/** Personnel records that have no authentication account yet and can therefore be invited. */
export async function listInvitablePersonnel(db) {
  const drivers = await db.query(
    `SELECT d.id, d.employee_id, d.name, d.email, d.status FROM drivers d
     LEFT JOIN users u ON u.driver_id=d.id
     WHERE u.id IS NULL ORDER BY d.name`
  );
  const office = await db.query(
    `SELECT o.id, o.employee_id, o.first_name, o.last_name, o.email, o.employment_status FROM office_employees o
     LEFT JOIN users u ON u.office_employee_id=o.id
     WHERE u.id IS NULL AND o.deleted_at IS NULL ORDER BY o.last_name, o.first_name`
  );
  const takenEmails = new Set((await db.query("SELECT lower(email) AS email FROM users")).rows.map((row) => row.email));
  return [
    ...drivers.rows.map((row) => ({
      type: "driver", role: "driver", id: row.id, employeeId: row.employee_id, name: row.name, email: row.email || "",
      status: row.status, emailInUse: Boolean(row.email) && takenEmails.has(row.email.toLowerCase())
    })),
    ...office.rows.map((row) => ({
      type: "office_employee", role: "office_employee", id: row.id, employeeId: row.employee_id, name: `${row.first_name} ${row.last_name}`.trim(),
      email: row.email || "", status: row.employment_status, emailInUse: Boolean(row.email) && takenEmails.has(row.email.toLowerCase())
    }))
  ];
}

/** Development mailbox: recent account emails recorded in the outbox (bodies include links only in simulated mode). */
export async function listAccountMailbox(db, limit = 50) {
  const result = await db.query(
    `SELECT id, notification_type, recipient, subject, body, delivery_status, last_error, created_at
     FROM notification_outbox WHERE notification_type IN ('account_invitation', 'password_reset')
     ORDER BY created_at DESC LIMIT $1`,
    [limit]
  );
  const expose = canExposeLinks();
  return result.rows.map((row) => ({
    id: row.id,
    type: row.notification_type,
    recipient: row.recipient,
    subject: row.subject,
    body: expose ? row.body : row.body.replace(/[?&](activate|resetToken)=[^\s&]+/g, "?$1=[redacted]"),
    deliveryStatus: row.delivery_status,
    lastError: row.last_error,
    createdAt: row.created_at,
    link: expose ? (row.body.match(/https?:\/\/\S+[?&](?:activate|resetToken)=\S+/) || [null])[0] : null
  }));
}
