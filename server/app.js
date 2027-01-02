import { randomUUID } from "node:crypto";
import express from "express";
import { config } from "./config.js";
import {
  clearSessionCookie,
  clearCognitoCookies,
  cognitoLogoutUrl,
  createCognitoLogin,
  createLocalSession,
  exchangeCognitoCode,
  readCookie,
  setSessionCookie,
  verifySession
} from "./auth.js";
import { verifyPassword } from "./database.js";
import {
  archiveQuestion,
  createBank,
  createQuestion,
  deleteQuestion,
  deleteTest,
  duplicateQuestion,
  duplicateTest,
  getTest,
  importQuestionsCsv,
  listBanks,
  listQuestions,
  listTestAttempts,
  listTests,
  publishTest,
  reorderQuestions,
  saveTest,
  submitTestAttempt,
  testPreview,
  updateQuestion
} from "./test-builder.js";
import {
  createUserAccount,
  updateAccountStatus,
  changePassword,
  setupMFA,
  verifyMFASetup,
  logAuditEvent,
  validatePassword,
  generateTemporaryPassword
} from "./account-management.js";
import { roleAllowed, staffAccess } from "./staff-access.js";
import { listDrivers, listOfficeEmployees, mapDriver, mapOfficeEmployee, normalizePhone } from "./personnel.js";
import {
  addCourseContent,
  archiveCourse,
  createInteractiveComponent,
  duplicateInteractiveComponent,
  createCourse,
  dashboardStatistics,
  getCourse,
  importPrototypeWorkspace,
  listCourses,
  previewCourseAssessment,
  publishCourse,
  readCourseContentFile,
  removeCourseContent,
  removeInteractiveComponent,
  reorderInteractiveComponents,
  storeCourseContentFile,
  unpublishCourse,
  updateCourse,
  updateInteractiveComponent
} from "./courses.js";
import {
  acceptInvitation,
  bulkInvite,
  canExposeLinks,
  completePasswordReset,
  getAccount,
  inspectInvitation,
  inviteAccount,
  isBlockedStatus,
  issuePasswordReset,
  listAccountMailbox,
  listAccounts,
  listEmailTemplates,
  listInvitablePersonnel,
  previewEmailTemplate,
  publicBaseUrl,
  reactivateAccount,
  recordAccountAudit,
  resendInvitation,
  revokeInvitation,
  suspendAccount,
  updateEmailTemplate,
  INVITATION_EXPIRY_HOURS
} from "./accounts.js";
import { employeeLoginsEnabled, issueTemporaryPassword, provisionEmployeeAccounts } from "./employee-accounts.js";
import {
  findAssignmentForTest,
  getMyCourse,
  listAssignedAssessments,
  listMyCourses,
  participantHasCourseAccess,
  saveContentProgress,
  submitInteractiveResponse,
  startCourseAssessment,
  submitCourseAssessment
} from "./learning.js";
import {
  acknowledgeAchievements,
  archiveGoal,
  createChallenge,
  createGoal,
  evaluateAchievements,
  getAchievementOverview,
  listChallenges,
  updateChallenge
} from "./achievements.js";

import { emailDeliveryConfigured, sendAccountEmail } from "./mailer.js";
import {
  PREVIEW_EXIT_PATH,
  PREVIEW_START_PATH,
  auditBlockedPreviewWrite,
  clearPreviewCookie,
  endLearnerPreview,
  isPreviewWriteAllowed,
  previewDurationMinutes,
  readPreviewCookie,
  resolveLearnerPreview,
  setPreviewCookie,
  startLearnerPreview
} from "./learner-preview.js";
import { cognitoProvisioningEnabled, productionCognitoProvider } from "./cognito-accounts.js";
import { COGNITO_SELF_SCOPE, isFreshAuthentication, mfaEnabled, productionSelfMfaProvider } from "./cognito-mfa.js";
import { authenticatorQr } from "./mfa-qr.js";
import { operationData, recordOperationError } from "./operations.js";
import { canRetryTraining, queueAssignmentEmail, renderTestEmail, rescheduleTemplateReminders, retryTrainingEmail, sampleTemplateValues, scheduleReminders, sendTrainingEmail } from "./training-notifications.js";

// Bump when routes change so a stale backend process is easy to spot from /api/health.
export const API_VERSION = "2027-01-02.1";
const localLoginWindow = new Map();
const knownApiEndpoints = new Set([
  "/api/health",
  "/api/session",
  "/api/auth/local",
  "/api/auth/logout",
  "/api/auth/cognito/login",
  "/api/auth/cognito/callback",
  "/api/auth/forgot-password",
  "/api/auth/reset-password",
  "/api/auth/change-password",
  "/api/account/activation",
  "/api/account/activate"
]);

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function sendError(res, error, status = 400) {
  res.status(status).json({ error: error.message || "Request could not be completed." });
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return sendError(res, new Error("Sign in to continue."), 401);
    if (!roleAllowed(req.user, ...roles)) return sendError(res, new Error("You are not authorized to perform this action."), 403);
    next();
  };
}

function validateOrigin(req, res, next) {
  const origin = req.get("origin");
  if (!origin) return next();
  try {
    if (new URL(origin).host !== req.get("host")) {
      return sendError(res, new Error("Cross-origin requests are not allowed."), 403);
    }
  } catch {
    return sendError(res, new Error("Request origin is invalid."), 403);
  }
  return next();
}

function createRateLimit(windowMap, limit, message) {
  return (req, res, next) => {
    const key = req.ip || req.socket.remoteAddress || "unknown";
    const now = Date.now();
    const record = windowMap.get(key);
    if (record && record.resetAt > now && record.count >= limit) {
      return sendError(res, new Error(message), 429);
    }
    const nextRecord = record && record.resetAt > now ? record : { count: 0, resetAt: now + 10 * 60_000 };
    nextRecord.count += 1;
    windowMap.set(key, nextRecord);
    return next();
  };
}

const enforceLoginRateLimit = createRateLimit(localLoginWindow, Number(process.env.LOGIN_RATE_LIMIT || 10), "Too many sign-in attempts. Try again later.");
const enforceAccountLinkRateLimit = createRateLimit(new Map(), Number(process.env.ACCOUNT_LINK_RATE_LIMIT || 20), "Too many requests. Try again later.");

async function findUser(db, identity) {
  const result = identity.source === "local"
    ? await db.query("SELECT id, email, username, role, staff_access, driver_id, office_employee_id, account_status, cognito_auth_not_before, EXISTS (SELECT 1 FROM office_employees o WHERE o.id=users.office_employee_id AND o.employment_status='Active' AND o.deleted_at IS NULL) AS office_active FROM users WHERE id=$1", [identity.userId])
    : await db.query("SELECT id, email, username, role, staff_access, driver_id, office_employee_id, account_status, cognito_auth_not_before, EXISTS (SELECT 1 FROM office_employees o WHERE o.id=users.office_employee_id AND o.employment_status='Active' AND o.deleted_at IS NULL) AS office_active FROM users WHERE cognito_sub=$1", [identity.cognitoSub]);
  const user = result.rows[0] || null;
  // Suspended accounts lose access immediately, even with a valid session cookie.
  if (user && (isBlockedStatus(user.account_status) || user.account_status === "invited" || (user.role === "office_employee" && !user.office_active))) return null;
  // Cognito JWT verification alone cannot detect restored access after suspension/reset. Require a
  // genuinely fresh provider authentication, not a refreshed token from the old session.
  if (user && identity.source === "cognito" && !cognitoSessionAllowed(user, identity.authTime)) return null;
  return user;
}

export function cognitoSessionAllowed(user, authTime) {
  return !user.cognito_auth_not_before || (Number.isFinite(authTime) && authTime * 1000 > new Date(user.cognito_auth_not_before).getTime());
}

async function authenticatedUser(db, req, sessionVerifier = verifySession) {
  const token = readCookie(req, config.sessionCookie);
  if (!token) return null;
  let identity;
  try {
    identity = await sessionVerifier(token);
  } catch {
    return null;
  }
  const user = await findUser(db, identity);
  if (user) user.sessionIdentity = identity;
  return user;
}

function mapUser(user) {
  return {
    id: user.id, email: user.email, username: user.username || null, role: user.role, driverId: user.driver_id, officeEmployeeId: user.office_employee_id, staffAccess: staffAccess(user),
    mustChangePassword: user.account_status === "requires_password_change"
  };
}

// While a temporary password is in force only these routes are reachable (plus unauthenticated ones).
const passwordChangeAllowlist = new Set(["/api/session", "/api/auth/change-password", "/api/auth/logout", "/api/audit-log"]);

function formatPhone(value) {
  const digits = normalizePhone(value).slice(0, 10);
  if (digits.length !== 10) return String(value || "");
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

function normalizeHireDate(value) {
  const text = String(value || "").trim();
  let year;
  let month;
  let day;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    [year, month, day] = text.split("-").map(Number);
  } else {
    const match = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (!match) return "";
    month = Number(match[1]);
    day = Number(match[2]);
    year = Number(match[3]);
  }
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return "";
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function validateDriver(input) {
  const name = String(input.name || "").trim();
  const employeeId = String(input.employeeId ?? input.id ?? "").trim().toUpperCase();
  const truckNumber = String(input.truckNumber ?? "").trim();
  const email = String(input.email || "").trim();
  const phoneInput = String(input.phone || "").trim();
  const phone = normalizePhone(phoneInput);
  const status = String(input.status || "Active");
  if (!name) throw Object.assign(new Error("Enter a driver name."), { status: 400 });
  if (!employeeId) throw Object.assign(new Error("Enter a driver ID."), { status: 400 });
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Object.assign(new Error("Enter a valid email address."), { status: 400 });
  if (phoneInput && phone.length !== 10) throw Object.assign(new Error("US phone numbers must contain exactly 10 digits."), { status: 400 });
  if (!["Active", "Inactive"].includes(status)) throw Object.assign(new Error("Status must be Active or Inactive."), { status: 400 });
  return { name, employeeId, truckNumber, email, phone, status };
}

function validateOfficeEmployee(input) {
  const employeeId = String(input.employeeId ?? input.id ?? "").trim().toUpperCase();
  const firstName = String(input.firstName ?? "").trim();
  const lastName = String(input.lastName ?? "").trim();
  const email = String(input.email ?? "").trim();
  const phoneInput = String(input.phone ?? "").trim();
  const phone = normalizePhone(phoneInput);
  const jobTitle = String(input.jobTitle ?? "").trim();
  const department = String(input.department ?? "").trim();
  const hireDate = String(input.hireDate ?? "").trim();
  const status = String(input.status || input.employmentStatus || "Active");
  if (!employeeId || !firstName || !lastName) throw Object.assign(new Error("Employee ID, first name, and last name are required."), { status: 400 });
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Object.assign(new Error("Enter a valid email address."), { status: 400 });
  if (phoneInput && phone.length !== 10) throw Object.assign(new Error("US phone numbers must contain exactly 10 digits."), { status: 400 });
  if (!["Active", "Inactive"].includes(status)) throw Object.assign(new Error("Employment status must be Active or Inactive."), { status: 400 });
  const normalizedHireDate = normalizeHireDate(hireDate);
  if (hireDate && !normalizedHireDate) throw Object.assign(new Error("Enter a valid hire date."), { status: 400 });
  return { employeeId, firstName, lastName, email, phone, jobTitle, department, hireDate: normalizedHireDate || null, status };
}

async function recordAudit(db, user, action, affectedRecord, previousValues = null, updatedValues = null) {
  await db.query(
    `INSERT INTO audit_events (id, actor_id, actor_name, action, affected_record, previous_values, updated_values)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [randomUUID(), user?.id || null, user?.email || "System", action, affectedRecord,
      previousValues ? JSON.stringify(previousValues) : null,
      updatedValues ? JSON.stringify(updatedValues) : null]
  );
}

async function assertStaffAssignable(db, user, testId, audience) {
  const test = (await db.query(
    `SELECT t.course_id, t.published, t.audience, c.archived_at FROM tests t LEFT JOIN courses c ON c.id=t.course_id WHERE t.id=$1`, [testId]
  )).rows[0];
  if (test?.course_id && (!test.published || test.archived_at)) {
    throw Object.assign(new Error("Choose a published, available training course for this employee type."), { status: 400 });
  }
  if (roleAllowed(user, "developer")) return;
  if (!test?.published || test.archived_at || ![audience, "Both"].includes(test.audience || "Both")) {
    throw Object.assign(new Error("Choose a published, available training course for this employee type."), { status: 400 });
  }
}

function interpolateNotificationTemplate(subject, body, values) {
  let renderedSubject = String(subject || "");
  let renderedBody = String(body || "");
  for (const [token, value] of Object.entries(values)) {
    renderedSubject = renderedSubject.split(token).join(String(value ?? ""));
    renderedBody = renderedBody.split(token).join(String(value ?? ""));
  }
  return { subject: renderedSubject, body: renderedBody };
}

async function cancelPendingReminders(db, assignmentId) {
  await db.query(
    `UPDATE notification_reminders
     SET status='Canceled', updated_at=now()
     WHERE assignment_id=$1 AND status='Pending'`,
    [assignmentId]
  );
}

async function scheduleAssignmentReminders(db, user, assignment) {
  try {
    for (const reminder of await scheduleReminders(db, assignment)) {
      await recordAudit(db, user, "Notification reminder scheduled", assignment.id, null,
        { templateId: reminder.template_id, scheduledAt: reminder.scheduled_at });
    }
  } catch (error) {
    await recordAudit(db, user, "Notification scheduling failed", assignment.id, null, { error: error.message });
  }
}

async function queueNotification(db, user, input) {
  try {
    const notification = await queueAssignmentEmail(db, input);
    if (!notification) return null;
    await recordAudit(db, user, notification.delivery_status === "Failed" ? "Notification failed" : "Notification queued",
      input.assignmentId, null, { type: input.type, deliveryStatus: notification.delivery_status, recipient: notification.recipient });
    return notification.notification_key;
  } catch (error) {
    await recordAudit(db, user, "Notification failed", input.assignmentId, null, { type: input.type, error: error.message });
    return null;
  }
}

// Employee IDs are unique across active and retired driver records (retired records keep training history).
async function assertDriverEmployeeIdAvailable(db, employeeId, excludeDriverId = null) {
  const existing = await db.query(
    "SELECT id, deleted_at FROM drivers WHERE upper(employee_id)=upper($1) AND ($2::text IS NULL OR id<>$2) LIMIT 1",
    [employeeId, excludeDriverId]
  );
  const match = existing.rows[0];
  if (!match) return;
  const message = match.deleted_at
    ? `Employee ID ${employeeId} belongs to a retired driver record that is kept for training history. Choose a different employee ID.`
    : `A driver with employee ID ${employeeId} already exists.`;
  throw Object.assign(new Error(message), { status: 409 });
}

async function createDriverRecord(db, input, user = null) {
  const driver = validateDriver(input);
  await assertDriverEmployeeIdAvailable(db, driver.employeeId);
  const id = randomUUID();
  const result = await db.query(
    `INSERT INTO drivers (id, employee_id, name, truck_number, email, phone, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [id, driver.employeeId, driver.name, driver.truckNumber, driver.email, driver.phone, driver.status]
  );
  await recordAudit(db, user, "Driver created", result.rows[0].id, null, mapDriver(result.rows[0]));
  return mapDriver(result.rows[0]);
}

async function updateDriverRecord(db, driverId, input, user = null) {
  const existing = await db.query("SELECT * FROM drivers WHERE id=$1", [driverId]);
  if (!existing.rows[0]) throw Object.assign(new Error("Driver not found."), { status: 404 });
  const previous = mapDriver(existing.rows[0]);
  const driver = validateDriver({ ...existing.rows[0], employeeId: existing.rows[0].employee_id, truckNumber: existing.rows[0].truck_number, ...input });
  if (driver.employeeId !== existing.rows[0].employee_id) await assertDriverEmployeeIdAvailable(db, driver.employeeId, driverId);
  const result = await db.query(
    `UPDATE drivers
     SET employee_id=$2, name=$3, truck_number=$4, email=$5, phone=$6, status=$7, updated_at=now()
     WHERE id=$1
     RETURNING *`,
    [driverId, driver.employeeId, driver.name, driver.truckNumber, driver.email, driver.phone, driver.status]
  );
  const updated = mapDriver(result.rows[0]);
  await recordAudit(db, user, updated.status !== previous.status ? (updated.status === "Inactive" ? "Driver deactivated" : "Driver activated") : "Driver modified", driverId, previous, updated);
  return updated;
}

export function createApp({ db, objectStore, staticPath = config.staticPath, sessionVerifier = verifySession, selfMfaProvider = productionSelfMfaProvider(), cognitoProvider = null, accountMailer = sendAccountEmail }) {
  if (!db) throw new Error("A PostgreSQL-compatible database is required.");
  const app = express();
  const currentUser = req => authenticatedUser(db, req, sessionVerifier);
  const selfMfaPaths = new Set(["/security/mfa", "/security/mfa/begin", "/security/mfa/confirm"]);
  const privileged = user => ["admin", "developer"].includes(staffAccess(user));
  const mfaAuthenticated = user => user.sessionIdentity?.source !== "cognito" ||
    (Array.isArray(user.sessionIdentity.amr) && ["pwd", "otp", "mfa"].every(method => user.sessionIdentity.amr.includes(method)) && !user.sessionIdentity.amr.includes("fed"));
  const accountProvider = () => cognitoProvider || productionCognitoProvider();
  function hasSelfScope(user) {
    return user.sessionIdentity?.source === "cognito" &&
      String(user.sessionIdentity.scope || "").split(/\s+/).includes(COGNITO_SELF_SCOPE);
  }
  async function userMfaStatus(req, user) {
    if (!hasSelfScope(user)) return { enrolled: false, preferred: false, needsSignIn: true, fresh: false };
    const status = await selfMfaProvider.status(readCookie(req, config.sessionCookie), user.sessionIdentity.cognitoSub);
    return { ...status, needsSignIn: false, fresh: isFreshAuthentication(user.sessionIdentity.authTime) };
  }
  function requireFreshMfaSession(req, res) {
    if (!mfaEnabled()) { sendError(res, new Error("Cognito MFA enrollment is not enabled."), 404); return false; }
    if (!hasSelfScope(req.user) || !isFreshAuthentication(req.user.sessionIdentity.authTime)) {
      sendError(res, new Error("Sign in again before setting up your authenticator, then return to Security Settings."), 403);
      return false;
    }
    return true;
  }
  app.disable("x-powered-by");
  app.set("trust proxy", process.env.TRUST_PROXY === "true");
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
    );
    next();
  });
  app.use("/api", (req, res, next) => {
    const correlationId = randomUUID();
    res.setHeader("X-Correlation-ID", correlationId);
    res.on("finish", () => {
      if (res.statusCode >= 500) {
        recordOperationError(db, { id: correlationId, component: "API", code: `HTTP ${res.statusCode}` })
          .catch(() => console.error("Could not record API error telemetry."));
      }
    });
    next();
  });
  app.use(express.json({ limit: "4mb" }));

  // Developer "View as learner": while a preview is active the whole session is read-only on the server,
  // whatever the browser sends. Enforced ahead of every /api route — including those that resolve the user
  // themselves (password change, local MFA) — so no handler can run a write during a preview.
  app.use("/api", asyncRoute(async (req, res, next) => {
    if (!readPreviewCookie(req) || isPreviewWriteAllowed(req.method, `/api${req.path}`)) return next();
    const user = await currentUser(req);
    const preview = await resolveLearnerPreview(db, user, req, res);
    if (!preview) return next();
    req.user = user;
    req.preview = preview;
    await auditBlockedPreviewWrite(db, user, req, preview).catch((error) => console.error("Failed to audit blocked preview write:", error));
    res.setHeader("Cache-Control", "no-store");
    return res.status(403).json({ error: "Preview mode is read-only. Exit the learner preview to make changes.", previewReadOnly: true });
  }));

  const startedAt = new Date().toISOString();
  app.get("/api/health", (req, res) => {
    res.json({
      ok: true,
      startedAt,
      apiVersion: API_VERSION,
      authMode: config.authMode,
      cognitoMfaEnrollmentEnabled: mfaEnabled(),
      objectStorage: objectStore?.provider || "local",
      emailProvider: emailDeliveryConfigured() ? "ses" : "simulated",
      emailDeliveryEnabled: emailDeliveryConfigured(),
      reminderDeliveryEnabled: emailDeliveryConfigured() && config.trainingRemindersEnabled,
      emailTestRestricted: Boolean(config.sesTestRecipient),
      eventBridgeReady: Boolean(config.eventBridgeScheduleRoleArn)
    });
  });

  app.post("/api/auth/local", validateOrigin, enforceLoginRateLimit, asyncRoute(async (req, res) => {
    if (config.authMode !== "local") return sendError(res, new Error("Password sign-in is disabled."), 404);
    // The sign-in name is either the account email or the employee ID username.
    const login = String(req.body?.email || req.body?.username || "").trim();
    const password = String(req.body?.password || "");
    const result = await db.query(
      `SELECT id, email, username, role, staff_access, driver_id, office_employee_id, password_hash, account_status, EXISTS (SELECT 1 FROM office_employees o WHERE o.id=users.office_employee_id AND o.employment_status='Active' AND o.deleted_at IS NULL) AS office_active FROM users
       WHERE lower(email)=lower($1) OR lower(username)=lower($1) LIMIT 1`,
      [login]
    );
    const user = result.rows[0];
    if (!user || !user.password_hash || !await verifyPassword(password, user.password_hash)) {
      return sendError(res, new Error("Email or password is incorrect."), 401);
    }
    if (isBlockedStatus(user.account_status) || (user.role === "office_employee" && !user.office_active)) {
      return sendError(res, new Error("This account has been suspended. Contact an administrator."), 403);
    }
    if (user.account_status === "invited") {
      return sendError(res, new Error("Activate your account using the link in your invitation email."), 403);
    }
    await db.query("UPDATE users SET last_login_at=now() WHERE id=$1", [user.id]);
    setSessionCookie(res, await createLocalSession(user));
    res.json({ user: mapUser(user) });
  }));

  app.get("/api/auth/cognito/login", (req, res, next) => {
    if (config.authMode !== "cognito") return sendError(res, new Error("Cognito sign-in is not enabled."), 404);
    createCognitoLogin(res).then((url) => res.redirect(302, url)).catch(next);
  });

  app.get("/api/auth/cognito/callback", asyncRoute(async (req, res) => {
    if (config.authMode !== "cognito") return res.redirect("/?authError=sign-in-disabled");
    try {
      const { token, cognitoSub, authTime } = await exchangeCognitoCode(
        req.query.code,
        { state: req.query.state, cookie: req.headers.cookie || "" }
      );
      const user = await findUser(db, { source: "cognito", cognitoSub, authTime });
      if (!user) throw new Error("This Cognito account is not authorized for LMS access or needs a fresh sign-in.");
      await db.query("UPDATE users SET last_login_at=now() WHERE id=$1", [user.id]);
      res.setHeader("Set-Cookie", [
        `${config.sessionCookie}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800${process.env.NODE_ENV === "production" ? "; Secure" : ""}`,
        `delgado_oauth=; Path=/api/auth/cognito; HttpOnly; SameSite=Lax; Max-Age=0${process.env.NODE_ENV === "production" ? "; Secure" : ""}`
      ]);
      res.redirect(303, "/");
    } catch (error) {
      clearCognitoCookies(res);
      // Do not display provider payloads, tokens or callback details in the browser.
      res.redirect(303, "/?authError=" + encodeURIComponent("Sign-in could not be completed. Select Sign In to start a new login. If it continues, contact the LMS Developer."));
    }
  }));

  app.post("/api/auth/logout", validateOrigin, asyncRoute(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    // Signing out also ends any Developer learner preview so it cannot outlive the session.
    await endLearnerPreview(db, await currentUser(req), req, "signed_out").catch(() => false);
    if (config.authMode === "cognito") {
      clearCognitoCookies(res);
      clearPreviewCookie(res);
      return res.json({ logoutUrl: cognitoLogoutUrl() });
    }
    clearSessionCookie(res);
    clearPreviewCookie(res);
    res.status(204).end();
  }));

  // Account Management Endpoints
  
  // POST /api/auth/forgot-password - Email a single-use password reset link (never reveals whether the email exists)
  app.post("/api/auth/forgot-password", validateOrigin, enforceAccountLinkRateLimit, asyncRoute(async (req, res) => {
    const email = String(req.body?.email || "").trim().toLowerCase();
    if (!email) return sendError(res, new Error("Email address is required."), 400);
    if (config.authMode === "cognito") return res.status(202).json({ message: "Use Forgot password on the company sign-in page." });
    const result = await issuePasswordReset(db, { email }, null, { baseUrl: publicBaseUrl(req) });
    res.status(202).json({
      message: "If an active account exists for that email, a password reset link has been sent.",
      ...(result.found && result.resetUrl ? { developmentResetUrl: result.resetUrl } : {})
    });
  }));

  // POST /api/auth/reset-password - Complete password reset with the emailed link token
  app.post("/api/auth/reset-password", validateOrigin, enforceAccountLinkRateLimit, asyncRoute(async (req, res) => {
    const token = String(req.body?.token || "").trim();
    const newPassword = String(req.body?.password || "");
    const confirmPassword = req.body?.confirmPassword === undefined ? undefined : String(req.body.confirmPassword);
    if (!token || !newPassword) return sendError(res, new Error("Reset token and new password are required."), 400);
    await completePasswordReset(db, token, newPassword, confirmPassword);
    res.json({ message: "Your password has been reset successfully. Please sign in." });
  }));

  // GET /api/account/activation?token= - Describe an invitation before the recipient sets a password
  app.get("/api/account/activation", enforceAccountLinkRateLimit, asyncRoute(async (req, res) => {
    const token = String(req.query.token || "").trim();
    const invitation = await inspectInvitation(db, token);
    res.status(invitation.valid ? 200 : 410).json({ invitation });
  }));

  // POST /api/account/activate - Recipient creates a password; role was fixed by the administrator
  app.post("/api/account/activate", validateOrigin, enforceAccountLinkRateLimit, asyncRoute(async (req, res) => {
    const token = String(req.body?.token || "").trim();
    const password = String(req.body?.password || "");
    const confirmPassword = String(req.body?.confirmPassword || "");
    if (!token || !password) return sendError(res, new Error("Activation token and password are required."), 400);
    const user = await acceptInvitation(db, token, password, confirmPassword);
    if (config.authMode === "local") {
      await db.query("UPDATE users SET last_login_at=now() WHERE id=$1", [user.id]);
      setSessionCookie(res, await createLocalSession(user));
      return res.json({ message: "Your account is active.", user: mapUser(user), signedIn: true });
    }
    res.json({ message: "Your account is active. Sign in with your company account.", user: mapUser(user), signedIn: false });
  }));

  // POST /api/auth/change-password - Change password (authenticated user)
  app.post("/api/auth/change-password", validateOrigin, asyncRoute(async (req, res) => {
    if (config.authMode === "cognito") return sendError(res, new Error("Manage passwords through the company sign-in provider."), 409);
    const user = await currentUser(req);
    if (!user) {
      return sendError(res, new Error("Sign in to continue."), 401);
    }

    const currentPassword = String(req.body?.currentPassword || "");
    const newPassword = String(req.body?.newPassword || "");

    if (!currentPassword || !newPassword) {
      return sendError(res, new Error("Current and new passwords are required."), 400);
    }

    const validation = validatePassword(newPassword);
    if (!validation.valid) {
      return sendError(res, new Error(`Password does not meet requirements: ${validation.errors.join(", ")}`), 400);
    }

    try {
      const outcome = await changePassword(db, user.id, currentPassword, newPassword);
      if (!outcome.success) return sendError(res, new Error(outcome.error || "The password could not be changed."), /incorrect/i.test(outcome.error || "") ? 401 : 400);
      // A temporary password has now been replaced: the account becomes fully active.
      if (user.account_status === "requires_password_change") {
        await db.query("UPDATE users SET account_status='active', updated_at=now() WHERE id=$1", [user.id]);
      }
      res.json({ message: "Your password has been changed successfully.", user: mapUser({ ...user, account_status: "active" }) });
    } catch (error) {
      return sendError(res, error, 401);
    }
  }));

  // POST /api/users/:userId/mfa/setup - Setup MFA for user (admin or self)
  app.post("/api/users/:userId/mfa/setup", asyncRoute(async (req, res) => {
    if (config.authMode === "cognito") return sendError(res, new Error("Manage MFA through Cognito, not the LMS local-account interface."), 409);
    const user = await currentUser(req);
    if (!user) {
      return sendError(res, new Error("Sign in to continue."), 401);
    }

    const userId = String(req.params.userId || "");
    const method = String(req.body?.method || "totp");

    // User can setup their own MFA or admin can setup for others
    if (user.id !== userId && !roleAllowed(user, "developer")) {
      return sendError(res, new Error("You are not authorized to perform this action."), 403);
    }

    try {
      const mfaConfig = await setupMFA(db, userId, method);
      res.json(mfaConfig);
    } catch (error) {
      return sendError(res, error);
    }
  }));

  // POST /api/users/:userId/mfa/verify - Verify MFA setup
  app.post("/api/users/:userId/mfa/verify", asyncRoute(async (req, res) => {
    if (config.authMode === "cognito") return sendError(res, new Error("Manage MFA through Cognito, not the LMS local-account interface."), 409);
    const user = await currentUser(req);
    if (!user) {
      return sendError(res, new Error("Sign in to continue."), 401);
    }

    const userId = String(req.params.userId || "");
    const verified = req.body?.verified === true;

    // User can verify their own MFA or admin can verify for others
    if (user.id !== userId && !roleAllowed(user, "developer")) {
      return sendError(res, new Error("You are not authorized to perform this action."), 403);
    }

    try {
      await verifyMFASetup(db, userId, verified);
      await logAuditEvent(db, {
        actor_id: user.id,
        action: verified ? "mfa_enabled" : "mfa_setup_started",
        affected_user_id: userId,
        status: "success"
      });
      res.json({ message: verified ? "MFA has been enabled." : "MFA setup verified." });
    } catch (error) {
      return sendError(res, error);
    }
  }));

  // POST /api/users/:userId/deactivate - Deactivate user account (admin only)
  app.post("/api/users/:userId/deactivate", requireRole("developer"), asyncRoute(async (req, res) => {
    if (config.authMode === "cognito") return sendError(res, new Error("Use Account Management for production accounts."), 409);
    const protectedAccount = (await db.query("SELECT staff_access FROM users WHERE id=$1", [req.params.userId])).rows[0];
    if (protectedAccount?.staff_access === "developer") return sendError(res, new Error("Manage the Developer sign-in through the identity provider; this operation is not available."), 403);
    const admin = await currentUser(req);
    const userId = String(req.params.userId || "");
    const reason = String(req.body?.reason || "").trim();

    if (!reason) {
      return sendError(res, new Error("Deactivation reason is required."), 400);
    }

    try {
      await updateAccountStatus(db, userId, "disabled", {
        disabledBy: admin.id,
        disabledReason: reason
      });
      
      await logAuditEvent(db, {
        actor_id: admin.id,
        action: "user_deactivated",
        affected_user_id: userId,
        status: "success",
        previous_values: { account_status: "active" },
        updated_values: { account_status: "disabled", disabled_reason: reason }
      });

      res.json({ message: "User account has been deactivated." });
    } catch (error) {
      return sendError(res, error);
    }
  }));

  // POST /api/users/:userId/reactivate - Reactivate user account (admin only)
  app.post("/api/users/:userId/reactivate", requireRole("developer"), asyncRoute(async (req, res) => {
    if (config.authMode === "cognito") return sendError(res, new Error("Use Account Management for production accounts."), 409);
    const protectedAccount = (await db.query("SELECT staff_access FROM users WHERE id=$1", [req.params.userId])).rows[0];
    if (protectedAccount?.staff_access === "developer") return sendError(res, new Error("Manage the Developer sign-in through the identity provider; this operation is not available."), 403);
    const admin = await currentUser(req);
    const userId = String(req.params.userId || "");

    try {
      await updateAccountStatus(db, userId, "requires_password_change", {
        disabledBy: null,
        disabledReason: null
      });

      await logAuditEvent(db, {
        actor_id: admin.id,
        action: "user_reactivated",
        affected_user_id: userId,
        status: "success",
        previous_values: { account_status: "disabled" },
        updated_values: { account_status: "requires_password_change" }
      });

      res.json({ message: "User account has been reactivated. User must change password on next login." });
    } catch (error) {
      return sendError(res, error);
    }
  }));

  // POST /api/admin/users - Create new user (admin only)
  app.post("/api/admin/users", requireRole("developer"), asyncRoute(async (req, res) => {
    if (config.authMode === "cognito") return sendError(res, new Error("Use Account Management for production accounts."), 409);
    const admin = await currentUser(req);
    const email = String(req.body?.email || "").trim().toLowerCase();
    const userRole = String(req.body?.role || "").trim();
    const driverId = String(req.body?.driver_id || "").trim() || null;
    const officeEmployeeId = String(req.body?.office_employee_id || "").trim() || null;

    if (!email || !userRole) {
      return sendError(res, new Error("Email and role are required."), 400);
    }

    if (!["admin", "driver", "office_employee"].includes(userRole)) {
      return sendError(res, new Error("Invalid user role."), 400);
    }

    try {
      const user = await createUserAccount(db, {
        email,
        role: userRole,
        driver_id: driverId,
        office_employee_id: officeEmployeeId
      });

      await logAuditEvent(db, {
        actor_id: admin.id,
        action: "user_created",
        affected_user_id: user.id,
        status: "success",
        updated_values: { email, role: userRole }
      });

      res.status(201).json(mapUser(user));
    } catch (error) {
      return sendError(res, error, error.message.includes("already exists") ? 409 : 400);
    }
  }));

  // GET /api/admin/users - List users with filtering (admin only)
  app.get("/api/admin/users", requireRole("developer"), asyncRoute(async (req, res) => {
    const status = req.query.status || "active"; // "active", "disabled", or "all"
    let query = "SELECT id, email, role, driver_id, office_employee_id, account_status, created_at FROM users";
    const params = [];

    if (status !== "all") {
      query += status === "disabled" 
        ? " WHERE account_status = $1" 
        : " WHERE account_status != $1";
      params.push("disabled");
    }

    query += " ORDER BY created_at DESC";

    const result = await db.query(query, params);
    res.json(result.rows.map(mapUser));
  }));

  app.get("/api/session", asyncRoute(async (req, res) => {
    const user = await currentUser(req);
    if (!user) {
      clearSessionCookie(res);
      return sendError(res, new Error("Your session is invalid or has expired."), 401);
    }
    let displayName = "";
    let department = "";
    let employeeId = "";
    if (user.role === "driver" && user.driver_id) {
      const person = (await db.query("SELECT name, employee_id FROM drivers WHERE id=$1", [user.driver_id])).rows[0];
      displayName = person?.name || "";
      employeeId = person?.employee_id || user.driver_id;
    } else if (user.role === "office_employee" && user.office_employee_id) {
      const person = (await db.query("SELECT first_name, last_name, department, employee_id FROM office_employees WHERE id=$1", [user.office_employee_id])).rows[0];
      displayName = person ? `${person.first_name} ${person.last_name}`.trim() : "";
      department = person?.department || "";
      employeeId = person?.employee_id || user.office_employee_id;
    }
    let mfaSetupRequired = config.authMode === "cognito" && privileged(user) && !mfaAuthenticated(user);
    if (mfaEnabled() && privileged(user)) {
      try {
        const state = await userMfaStatus(req, user);
        mfaSetupRequired ||= !state.enrolled || !state.preferred;
      } catch { mfaSetupRequired = true; }
    }
    res.setHeader("Cache-Control", "no-store");
    const preview = await resolveLearnerPreview(db, user, req, res);
    return res.json({
      user: { ...mapUser(user), displayName, department, employeeId, mfaSetupRequired, mfaSignInRequired: !mfaAuthenticated(user) && privileged(user) },
      preview: preview ? { ...preview, participant: undefined } : null
    });
  }));

  app.use("/api", validateOrigin, asyncRoute(async (req, res, next) => {
    if (knownApiEndpoints.has(req.path)) return next();
    req.user = await currentUser(req);
    if (!req.user) return sendError(res, new Error("Sign in to continue."), 401);
    if (req.user.account_status === "requires_password_change" && !passwordChangeAllowlist.has(`/api${req.path}`)) {
      return sendError(res, new Error("Change your temporary password to continue."), 403);
    }
    // Privileged accounts without a verified preferred authenticator may reach only security setup,
    // session, and sign-out. Do not trust browser role switching or a locally stored MFA flag.
    if (config.authMode === "cognito" && privileged(req.user) && !selfMfaPaths.has(req.path)) {
      if (!mfaAuthenticated(req.user))
        return sendError(res, new Error("Sign in with your password and authenticator before using Administrator or Developer tools."), 403);
      if (mfaEnabled()) {
        const state = await userMfaStatus(req, req.user);
        if (!state.enrolled || !state.preferred)
          return sendError(res, new Error("Enroll in Cognito MFA and sign in again before using Administrator or Developer tools."), 403);
      }
    }
    // Developer "View as learner": the Developer stays authenticated as themselves; the preview (if any)
    // is attached so learner-portal reads can be served for the selected learner. Writes were already
    // refused by the read-only guard registered ahead of every /api route.
    req.preview = await resolveLearnerPreview(db, req.user, req, res);
    next();
  }));

  app.post(PREVIEW_START_PATH, asyncRoute(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const preview = await startLearnerPreview(db, req.user, req.body?.userId, req);
    setPreviewCookie(res, preview.id, preview.expiresAt);
    res.status(201).json({ preview, durationMinutes: previewDurationMinutes() });
  }));

  app.post(PREVIEW_EXIT_PATH, requireRole("developer"), asyncRoute(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const ended = await endLearnerPreview(db, req.user, req, "exit");
    clearPreviewCookie(res);
    res.json({ ended });
  }));

  app.get("/api/security/mfa", asyncRoute(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (req.preview) return sendError(res, new Error("Exit learner preview to manage your security settings."), 403);
    if (!mfaEnabled()) return sendError(res, new Error("Cognito MFA enrollment is not enabled."), 404);
    res.json(await userMfaStatus(req, req.user));
  }));
  app.post("/api/security/mfa/begin", enforceAccountLinkRateLimit, asyncRoute(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!requireFreshMfaSession(req, res)) return;
    const { secret } = await selfMfaProvider.begin(readCookie(req, config.sessionCookie), req.user.sessionIdentity.cognitoSub);
    // The existing, authenticated association is the sole source for both methods.
    // If rendering fails, preserve manual enrollment without logging pairing data.
    let qrCode = null;
    try { qrCode = await authenticatorQr(secret, req.user.email); }
    catch { /* Manual setup remains available. */ }
    res.json({ secret, qrCode });
  }));
  app.post("/api/security/mfa/confirm", enforceAccountLinkRateLimit, asyncRoute(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!requireFreshMfaSession(req, res)) return;
    // A successful enrollment requires a subsequent genuinely fresh Cognito authentication.
    // Reserve the cutoff before enabling the preference, so an old password-only session cannot
    // become privileged if the DB write fails. Rejected codes never advance the cutoff.
    if (typeof req.body?.code !== "string" || !/^\d{6}$/.test(req.body.code))
      return sendError(res, new Error("Enter the current six-digit authenticator code."), 400);
    const token = readCookie(req, config.sessionCookie);
    const sub = req.user.sessionIdentity.cognitoSub;
    await selfMfaProvider.complete(token, sub, req.body.code, async () => {
      await db.query(
        `WITH changed AS (UPDATE users SET cognito_auth_not_before=now(), updated_at=now() WHERE id=$1 RETURNING id)
         INSERT INTO audit_events (id, actor_id, actor_name, action, affected_record, updated_values)
         SELECT $2, $1, $3, 'Authenticator MFA code verified', id, $4::jsonb FROM changed`,
        [req.user.id, randomUUID(), req.user.email, JSON.stringify({ method: "TOTP" })]
      );
    });
    await recordAudit(db, req.user, "Authenticator MFA enrolled", req.user.id, null, { method: "TOTP" });
    clearCognitoCookies(res);
    res.json({ enrolled: true, logoutUrl: cognitoLogoutUrl() });
  }));

  app.get("/api/developer/diagnostics", requireRole("developer"), asyncRoute(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    await recordAudit(db, req.user, "Developer diagnostics accessed", "developer diagnostics");
    await db.query("SELECT 1");
    res.json({ apiVersion: API_VERSION, startedAt, database: "Connected", authMode: config.authMode,
      objectStorage: objectStore?.provider || "local", emailDeliveryEnabled: emailDeliveryConfigured(),
      reminderDeliveryEnabled: emailDeliveryConfigured() && config.trainingRemindersEnabled,
      emailTestRestricted: Boolean(config.sesTestRecipient), cognitoProvisioningEnabled: cognitoProvisioningEnabled() });
  }));

  app.get("/api/developer/operations", requireRole("developer"), asyncRoute(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const data = await operationData(db, req.query);
    await recordAudit(db, req.user, "Developer operations accessed", "developer operations", null, { section: req.query.section || "summary" });
    res.json(data);
  }));

  // Administrator account management (invitation-based provisioning)
  // Development/test only: individual employee logins (employee ID + temporary password) for every
  // existing personnel record. Passwords are returned once and stored only as hashes.
  app.post("/api/admin/employee-accounts/provision", requireRole("developer"), asyncRoute(async (req, res) => {
    const summary = await provisionEmployeeAccounts(db, req.user);
    await recordAudit(db, req.user, "Employee logins provisioned", "users", null, {
      created: summary.created.map((item) => item.username), linked: summary.linked.map((item) => item.username), unchanged: summary.unchanged.length
    });
    res.status(201).json({ summary });
  }));

  app.post("/api/admin/accounts/:userId/temporary-password", requireRole("developer"), asyncRoute(async (req, res) => {
    const protectedAccount = (await db.query("SELECT staff_access FROM users WHERE id=$1", [req.params.userId])).rows[0];
    if (protectedAccount?.staff_access === "developer") return sendError(res, new Error("Manage the Developer sign-in through the identity provider; this operation is not available."), 409);
    res.json({ credentials: await issueTemporaryPassword(db, req.params.userId, req.user) });
  }));

  app.get("/api/admin/accounts", requireRole("developer"), asyncRoute(async (req, res) => {
    res.json({
      accounts: await listAccounts(db),
      authMode: config.authMode,
      cognitoProvisioningEnabled: cognitoProvisioningEnabled(),
      mfaInvitationsEnabled: mfaEnabled() && cognitoProvisioningEnabled() && emailDeliveryConfigured(),
      invitationsEnabled: config.authMode === "local" || (cognitoProvisioningEnabled() && emailDeliveryConfigured()),
      invitationExpiryHours: INVITATION_EXPIRY_HOURS,
      employeeLogins: employeeLoginsEnabled(),
      temporaryPasswords: config.authMode === "local",
      developmentMailbox: canExposeLinks()
    });
  }));

  async function mfaAccountTarget(userId) {
    if (!mfaEnabled()) throw Object.assign(new Error("Cognito MFA enrollment must be enabled."), { status: 503 });
    const target = (await db.query(
      `SELECT u.id, u.email, u.cognito_sub, u.cognito_username, u.office_employee_id, u.role, u.staff_access,
              EXISTS (SELECT 1 FROM office_employees o WHERE o.id=u.office_employee_id AND o.employment_status='Active' AND o.deleted_at IS NULL) AS office_active
       FROM users u WHERE u.id=$1 AND u.account_status='active'
         AND u.cognito_sub IS NOT NULL AND u.cognito_username IS NOT NULL`, [userId])).rows[0];
    if (!target) throw Object.assign(new Error("An active, linked Cognito account is required."), { status: 409 });
    return target;
  }
  const identityFor = target => ({ sub: target.cognito_sub, username: target.cognito_username, email: target.email });
  app.get("/api/admin/accounts/:userId/mfa-status", requireRole("developer"), asyncRoute(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const target = await mfaAccountTarget(req.params.userId);
    res.json(await accountProvider().mfaStatus(identityFor(target)));
  }));
  app.post("/api/admin/accounts/:userId/mfa-invitation", requireRole("developer"), enforceAccountLinkRateLimit, asyncRoute(async (req, res) => {
    const target = await mfaAccountTarget(req.params.userId);
    if (target.role !== "office_employee" || !target.office_active || target.staff_access !== "none")
      return sendError(res, new Error("Only active office employees without staff access can be invited."), 409);
    if (!emailDeliveryConfigured()) return sendError(res, new Error("Live email delivery must be enabled."), 503);
    const state = await accountProvider().mfaStatus(identityFor(target));
    if (state.enrolled) return sendError(res, new Error("This employee already has an authenticator enrolled. Contact the LMS Developer if the MFA preference needs recovery."), 409);
    let url;
    try { url = new URL(process.env.PUBLIC_LMS_URL || ""); }
    catch { throw Object.assign(new Error("A secure PUBLIC_LMS_URL is required for MFA invitations."), { status: 503 }); }
    if (url.protocol !== "https:" || url.username || url.password) throw Object.assign(new Error("A secure PUBLIC_LMS_URL is required for MFA invitations."), { status: 503 });
    await recordAccountAudit(db, req.user, "MFA enrollment invitation requested", target.id);
    const email = await accountMailer(db, {
      type: "mfa_enrollment_invitation", recipient: target.email, officeEmployeeId: target.office_employee_id,
      subject: "Set up your Delgado LMS authenticator",
      body: `Sign in to the Delgado Logistics LMS at ${url.toString()} and open Security Settings to set up an authenticator app.\n\nEnrollment does not grant Administrator access. Never share your password, setup key, QR code, or authenticator codes.`
    });
    await recordAccountAudit(db, req.user, "MFA enrollment invitation", target.id, null, { deliveryStatus: email.deliveryStatus });
    if (email.deliveryStatus !== "Sent") return sendError(res, new Error("MFA invitation delivery failed. Check delivery history and try again."), 502);
    res.json({ sent: true });
  }));

  app.patch("/api/admin/accounts/:userId/staff-access", requireRole("developer"), asyncRoute(async (req, res) => {
    const next = req.body?.access;
    if (!["admin", "none"].includes(next)) return sendError(res, new Error("Choose Administrator access or no staff access."), 400);
    const target = (await db.query(
      `SELECT u.id, u.role, u.staff_access, u.account_status, u.cognito_sub, u.cognito_username, u.email,
              EXISTS (SELECT 1 FROM office_employees o WHERE o.id=u.office_employee_id AND o.employment_status='Active' AND o.deleted_at IS NULL) AS office_active
       FROM users u WHERE u.id=$1`, [req.params.userId])).rows[0];
    if (!target) return sendError(res, new Error("Account not found."), 404);
    if (target.role !== "office_employee" || target.id === req.user.id) return sendError(res, new Error("Only existing office employee accounts can receive additional Administrator access."), 409);
    if (next === "admin" && (!target.office_active || target.account_status !== "active" || (config.authMode === "cognito" && !target.cognito_sub))) {
      return sendError(res, new Error("Grant staff access only after the employee has an active, linked sign-in account and active personnel record."), 409);
    }
    if (next === "admin" && config.authMode === "cognito") {
      await accountProvider().requireMfa({ sub: target.cognito_sub, username: target.cognito_username, email: target.email }, { authenticatorOnly: true });
    }
    // Update privileges and audit in a single database statement; do not mutate identity or personnel link.
    await db.query(
      `WITH changed AS (
         UPDATE users SET staff_access=$2, updated_at=now(), cognito_auth_not_before=CASE WHEN $9 AND $2='admin' THEN now() ELSE cognito_auth_not_before END
         WHERE id=$1 AND role='office_employee' AND staff_access=$3
           AND ($2='none' OR (account_status='active' AND EXISTS (SELECT 1 FROM office_employees o WHERE o.id=users.office_employee_id AND o.employment_status='Active' AND o.deleted_at IS NULL))) RETURNING id
       ) INSERT INTO audit_events (id, actor_id, actor_name, action, affected_record, previous_values, updated_values)
         SELECT $4, $5, $6, 'Staff access changed', id, $7::jsonb, $8::jsonb FROM changed`,
      [target.id, next, target.staff_access, randomUUID(), req.user.id, req.user.email,
        JSON.stringify({ staffAccess: target.staff_access }), JSON.stringify({ staffAccess: next }), config.authMode === "cognito"]
    );
    res.json({ account: await getAccount(db, target.id) });
  }));

  app.get("/api/admin/accounts/invitable", requireRole("developer"), asyncRoute(async (req, res) => {
    res.json({ personnel: await listInvitablePersonnel(db) });
  }));

  app.get("/api/admin/accounts/mailbox", requireRole("developer"), asyncRoute(async (req, res) => {
    res.json({ messages: await listAccountMailbox(db), developmentMailbox: canExposeLinks() });
  }));

  app.post("/api/admin/invitations", requireRole("developer"), asyncRoute(async (req, res) => {
    const result = await inviteAccount(db, req.body || {}, req.user, { baseUrl: publicBaseUrl(req) });
    res.status(result.resent ? 200 : 201).json(result);
  }));

  app.post("/api/admin/invitations/bulk", requireRole("developer"), asyncRoute(async (req, res) => {
    const items = Array.isArray(req.body?.invitations) ? req.body.invitations : [];
    if (!items.length) return sendError(res, new Error("Select at least one person to invite."), 400);
    if (items.length > 200) return sendError(res, new Error("Invite at most 200 people at a time."), 400);
    res.status(201).json(await bulkInvite(db, items, req.user, { baseUrl: publicBaseUrl(req) }));
  }));

  app.post("/api/admin/accounts/:userId/resend-invitation", requireRole("developer"), asyncRoute(async (req, res) => {
    const protectedAccount = (await db.query("SELECT staff_access FROM users WHERE id=$1", [req.params.userId])).rows[0];
    if (protectedAccount?.staff_access === "developer") return sendError(res, new Error("Manage the Developer sign-in through the identity provider; this operation is not available."), 403);
    res.json(await resendInvitation(db, req.params.userId, req.user, { baseUrl: publicBaseUrl(req) }));
  }));

  app.post("/api/admin/accounts/:userId/revoke-invitation", requireRole("developer"), asyncRoute(async (req, res) => {
    const protectedAccount = (await db.query("SELECT staff_access FROM users WHERE id=$1", [req.params.userId])).rows[0];
    if (protectedAccount?.staff_access === "developer") return sendError(res, new Error("Manage the Developer sign-in through the identity provider; this operation is not available."), 403);
    res.json(await revokeInvitation(db, req.params.userId, req.user));
  }));

  app.post("/api/admin/accounts/:userId/reset-password", requireRole("developer"), asyncRoute(async (req, res) => {
    const protectedAccount = (await db.query("SELECT staff_access FROM users WHERE id=$1", [req.params.userId])).rows[0];
    if (protectedAccount?.staff_access === "developer") return sendError(res, new Error("Manage the Developer sign-in through the identity provider; this operation is not available."), 403);
    const result = await issuePasswordReset(db, { userId: req.params.userId }, req.user, { baseUrl: publicBaseUrl(req), byAdministrator: true });
    res.json(result);
  }));

  app.post("/api/admin/accounts/:userId/suspend", requireRole("developer"), asyncRoute(async (req, res) => {
    const protectedAccount = (await db.query("SELECT staff_access FROM users WHERE id=$1", [req.params.userId])).rows[0];
    if (protectedAccount?.staff_access === "developer") return sendError(res, new Error("Manage the Developer sign-in through the identity provider; this operation is not available."), 409);
    res.json({ account: await suspendAccount(db, req.params.userId, req.user, req.body?.reason) });
  }));

  app.post("/api/admin/accounts/:userId/reactivate", requireRole("developer"), asyncRoute(async (req, res) => {
    const protectedAccount = (await db.query("SELECT staff_access FROM users WHERE id=$1", [req.params.userId])).rows[0];
    if (protectedAccount?.staff_access === "developer") return sendError(res, new Error("Manage the Developer sign-in through the identity provider; this operation is not available."), 403);
    res.json({ account: await reactivateAccount(db, req.params.userId, req.user) });
  }));

  app.get("/api/admin/accounts/:userId", requireRole("developer"), asyncRoute(async (req, res) => {
    res.json({ account: await getAccount(db, req.params.userId) });
  }));

  app.get("/api/admin/account-email-templates", requireRole("developer"), asyncRoute(async (req, res) => {
    res.json({ templates: await listEmailTemplates(db) });
  }));

  app.put("/api/admin/account-email-templates/:templateKey", requireRole("developer"), asyncRoute(async (req, res) => {
    res.json({ template: await updateEmailTemplate(db, req.params.templateKey, req.body || {}, req.user) });
  }));

  app.post("/api/admin/account-email-templates/:templateKey/preview", requireRole("developer"), asyncRoute(async (req, res) => {
    const templates = await listEmailTemplates(db);
    const saved = templates.find((template) => template.templateKey === req.params.templateKey);
    if (!saved) return sendError(res, new Error("Email template not found."), 404);
    const draft = { ...saved, subject: req.body?.subject ?? saved.subject, body: req.body?.body ?? saved.body };
    res.json({ preview: previewEmailTemplate(draft, publicBaseUrl(req)), placeholders: saved.placeholders });
  }));

  app.get("/api/drivers", requireRole("admin"), asyncRoute(async (req, res) => {
    res.json({ drivers: await listDrivers(db) });
  }));

  app.post("/api/drivers", requireRole("admin"), asyncRoute(async (req, res) => {
    res.status(201).json({ driver: await createDriverRecord(db, req.body || {}, req.user) });
  }));

  app.delete("/api/drivers/:driverId", requireRole("admin"), asyncRoute(async (req, res) => {
    const existing = await db.query("SELECT * FROM drivers WHERE (id=$1 OR employee_id=$1) AND deleted_at IS NULL", [req.params.driverId]);
    if (!existing.rows[0]) throw Object.assign(new Error("Driver not found."), { status: 404 });
    const driver = existing.rows[0];
    const history = await db.query(
      `SELECT (SELECT count(*)::int FROM training_assignments WHERE driver_id=$1) AS assignments,
              (SELECT count(*)::int FROM users WHERE driver_id=$1) AS accounts`,
      [driver.id]
    );
    if (history.rows[0].assignments > 0 || history.rows[0].accounts > 0) {
      // Preserve training history and the authentication account: retire the record instead of deleting it.
      await db.query("UPDATE drivers SET status='Inactive', deleted_at=now(), updated_at=now() WHERE id=$1", [driver.id]);
      await recordAudit(db, req.user, "Driver removal prevented; record preserved", driver.id, mapDriver(driver), { status: "Inactive", deletedAt: "Preserved for historical records" });
      return res.status(409).json({ error: "Training history or an account exists for this driver. The record was deactivated and retained.", driver: mapDriver({ ...driver, status: "Inactive" }) });
    }
    await db.query("DELETE FROM drivers WHERE id=$1", [driver.id]);
    await recordAudit(db, req.user, "Driver deleted", driver.id, mapDriver(driver), null);
    res.status(204).end();
  }));

  app.patch("/api/drivers/:driverId", requireRole("admin"), asyncRoute(async (req, res) => {
    res.json({ driver: await updateDriverRecord(db, req.params.driverId, req.body || {}, req.user) });
  }));

  app.get("/api/office-employees", requireRole("admin"), asyncRoute(async (req, res) => {
    const employees = await listOfficeEmployees(db);
    res.json({ employees, officeEmployees: employees });
  }));

  app.post("/api/office-employees", requireRole("admin"), asyncRoute(async (req, res) => {
    const employee = validateOfficeEmployee(req.body || {});
    const id = randomUUID();
    const result = await db.query(
      `INSERT INTO office_employees
       (id, employee_id, first_name, last_name, email, phone, job_title, department, hire_date, employment_status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [id, employee.employeeId, employee.firstName, employee.lastName, employee.email, employee.phone,
        employee.jobTitle, employee.department, employee.hireDate, employee.status]
    );
    await recordAudit(db, req.user, "Office employee created", id, null, mapOfficeEmployee(result.rows[0]));
    res.status(201).json({ employee: mapOfficeEmployee(result.rows[0]) });
  }));

  app.patch("/api/office-employees/:employeeId", requireRole("admin"), asyncRoute(async (req, res) => {
    const privileged = await db.query(
      "SELECT 1 FROM users u JOIN office_employees o ON o.id=u.office_employee_id WHERE (o.id=$1 OR o.employee_id=$1) AND (u.staff_access<>'none' OR u.role='admin')",
      [req.params.employeeId]
    );
    if (privileged.rows.length) return sendError(res, new Error("Revoke staff access in Account Management before modifying or removing a privileged employee record."), 403);
    const existing = await db.query("SELECT * FROM office_employees WHERE id=$1 OR employee_id=$1", [req.params.employeeId]);
    if (!existing.rows[0]) throw Object.assign(new Error("Office employee not found."), { status: 404 });
    const previous = mapOfficeEmployee(existing.rows[0]);
    const merged = { ...previous, ...req.body };
    const employee = validateOfficeEmployee(merged);
    const result = await db.query(
      `UPDATE office_employees
       SET employee_id=$2, first_name=$3, last_name=$4, email=$5, phone=$6,
           job_title=$7, department=$8, hire_date=$9, employment_status=$10, updated_at=now()
       WHERE id=$1 RETURNING *`,
      [existing.rows[0].id, employee.employeeId, employee.firstName, employee.lastName, employee.email,
        employee.phone, employee.jobTitle, employee.department, employee.hireDate, employee.status]
    );
    const updated = mapOfficeEmployee(result.rows[0]);
    await recordAudit(db, req.user,
      previous.status !== updated.status ? (updated.status === "Inactive" ? "Office employee deactivated" : "Office employee reactivated") : "Office employee modified",
      existing.rows[0].id, previous, updated);
    res.json({ employee: updated });
  }));

  app.delete("/api/office-employees/:employeeId", requireRole("admin"), asyncRoute(async (req, res) => {
    const removeEmployee = async (client) => {
      const existing = await client.query("SELECT * FROM office_employees WHERE (id=$1 OR employee_id=$1) AND deleted_at IS NULL", [req.params.employeeId]);
      const employee = existing.rows[0];
      if (!employee) throw Object.assign(new Error("Office employee not found."), { status: 404 });
      // Lock accounts first, consistent with invitation activation/suspension.
      const linked = (await client.query("SELECT id, role, staff_access, account_status FROM users WHERE office_employee_id=$1 FOR UPDATE", [employee.id])).rows;
      if (linked.some(user => user.staff_access !== "none" || user.role === "admin" || user.id === req.user.id))
        throw Object.assign(new Error("Revoke staff access in Account Management before removing a privileged employee record."), { status: 403 });
      const current = (await client.query("SELECT * FROM office_employees WHERE id=$1 AND deleted_at IS NULL FOR UPDATE", [employee.id])).rows[0];
      if (!current) throw Object.assign(new Error("Office employee not found."), { status: 404 });
      const references = (await client.query(
        `SELECT EXISTS(SELECT 1 FROM training_assignments WHERE office_employee_id=$1)
          OR EXISTS(SELECT 1 FROM notification_reminders WHERE office_employee_id=$1)
          OR EXISTS(SELECT 1 FROM notification_outbox WHERE office_employee_id=$1) AS has_history`, [employee.id]
      )).rows[0].has_history;
      if (linked.length || references) {
        // Preserve all account identities, invitation/delivery records, and training history.
        // A removed employee cannot activate an old invitation or continue using an LMS session.
        await client.query("UPDATE office_employees SET employment_status='Inactive', deleted_at=now(), updated_at=now() WHERE id=$1", [employee.id]);
        await client.query(
          `UPDATE users SET account_status='suspended', disabled_at=COALESCE(disabled_at, now()),
           disabled_reason='Office employee removed', disabled_by=$2, cognito_auth_not_before=now(), updated_at=now()
           WHERE office_employee_id=$1`, [employee.id, req.user.id]);
        await client.query(
          "UPDATE account_invitations SET revoked_at=now(), revoked_by=$2 WHERE user_id IN (SELECT id FROM users WHERE office_employee_id=$1) AND accepted_at IS NULL AND revoked_at IS NULL",
          [employee.id, req.user.id]);
        await client.query(
          "UPDATE user_sessions SET revoked_at=now(), revoked_reason='Office employee removed' WHERE user_id IN (SELECT id FROM users WHERE office_employee_id=$1) AND revoked_at IS NULL",
          [employee.id]);
        await client.query(
          "UPDATE password_reset_tokens SET used_at=now() WHERE user_id IN (SELECT id FROM users WHERE office_employee_id=$1) AND used_at IS NULL",
          [employee.id]);
        await client.query("UPDATE notification_reminders SET status='Canceled', updated_at=now() WHERE office_employee_id=$1 AND status='Pending'", [employee.id]);
        await recordAudit(client, req.user, "Office employee archived", employee.id, mapOfficeEmployee(current),
          { status: "Inactive", deletedAt: "Preserved for historical records", suspendedAccounts: linked.map(user => user.id) });
        return { archived: true };
      }
      // A pristine personnel record can still be permanently removed.
      await client.query("DELETE FROM office_employees WHERE id=$1", [employee.id]);
      await recordAudit(client, req.user, "Office employee deleted", employee.id, mapOfficeEmployee(current), null);
      return { archived: false };
    };
    let result;
    if (typeof db.transaction === "function") result = await db.transaction(removeEmployee);
    else {
      const client = await db.connect();
      try {
        await client.query("BEGIN");
        result = await removeEmployee(client);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally { client.release(); }
    }
    if (result.archived) return res.json({ archived: true, message: "Office employee removed from the directory. Account access is suspended and history retained." });
    res.status(204).end();
  }));

  app.get("/api/office-employees/dashboard", requireRole("admin"), asyncRoute(async (req, res) => {
    const assignments = await db.query(
      `SELECT ta.*, oe.employee_id, oe.first_name, oe.last_name, oe.department, t.title AS course_name
       FROM training_assignments ta
       JOIN office_employees oe ON oe.id=ta.office_employee_id
       JOIN tests t ON t.id=ta.test_id
       WHERE ta.status <> 'Canceled'
       ORDER BY ta.created_at DESC`
    );
    const completed = assignments.rows.filter((item) => item.status === "Completed").length;
    const overdue = assignments.rows.filter((item) => item.status !== "Completed" && item.due_date < new Date().toISOString().slice(0, 10)).length;
    const attempts = await db.query(
      `SELECT ta.office_employee_id, a.score, a.passed, a.started_at, a.submitted_at
       FROM test_attempts a JOIN training_assignments ta ON ta.test_id=a.test_id
       WHERE ta.office_employee_id IS NOT NULL AND a.submitted_at IS NOT NULL`
    );
    res.json({
      summary: {
        completionRate: assignments.rows.length ? Math.round(completed / assignments.rows.length * 100) : 0,
        completed,
        pending: assignments.rows.length - completed,
        overdue
      },
      assignments: assignments.rows,
      assessmentResults: attempts.rows
    });
  }));

  app.get("/api/training-assignments", requireRole("admin"), asyncRoute(async (req, res) => {
    const result = await db.query(
      `SELECT ta.*, d.name AS driver_name, d.employee_id,
              oe.first_name, oe.last_name, oe.department, oe.employee_id AS office_employee_id_label,
              t.title AS course_name, t.passing_score, t.max_attempts, c.id AS course_id, c.title AS course_title, c.category AS course_category,
              (SELECT count(*)::int FROM test_attempts a WHERE a.assignment_id = ta.id AND a.status <> 'in-progress') AS graded_attempts,
              (SELECT count(*)::int FROM course_content cc WHERE cc.course_id = c.id) AS content_count,
              (SELECT count(*)::int FROM course_progress cp WHERE cp.assignment_id = ta.id AND cp.percent >= 100) AS completed_content_count
       FROM training_assignments ta
       LEFT JOIN drivers d ON d.id=ta.driver_id
       LEFT JOIN office_employees oe ON oe.id=ta.office_employee_id
       JOIN tests t ON t.id=ta.test_id
       LEFT JOIN courses c ON c.id=t.course_id
       ORDER BY ta.created_at DESC`
    );
    res.json({ assignments: result.rows });
  }));

  app.post("/api/training-assignments", requireRole("admin"), asyncRoute(async (req, res) => {
    const officeEmployeeId = String(req.body?.officeEmployeeId || "").trim();
    if (officeEmployeeId) {
      const testId = String(req.body?.testId || req.body?.courseId || "").trim();
      const dueDate = String(req.body?.dueDate || "").trim();
      if (!testId || !dueDate) throw Object.assign(new Error("Office employee, course, and deadline are required."), { status: 400 });
      await assertStaffAssignable(db, req.user, testId, "Office Employees");
      const employee = await db.query("SELECT id, employment_status, deleted_at FROM office_employees WHERE id=$1 OR employee_id=$1", [officeEmployeeId]);
      if (!employee.rows[0] || employee.rows[0].employment_status !== "Active" || employee.rows[0].deleted_at) throw Object.assign(new Error("Choose an active office employee."), { status: 400 });
      const test = await db.query("SELECT id, audience FROM tests WHERE id=$1", [testId]);
      if (!test.rows[0]) throw Object.assign(new Error("Training course not found."), { status: 404 });
      if (!["Office Employees", "Both"].includes(test.rows[0].audience || "Both")) throw Object.assign(new Error("This course is not available to office employees."), { status: 400 });
      const duplicate = await db.query(
        "SELECT id FROM training_assignments WHERE office_employee_id=$1 AND test_id=$2 AND status='Open'",
        [employee.rows[0].id, testId]
      );
      if (duplicate.rows.length) throw Object.assign(new Error("This employee already has an active assignment for that course."), { status: 409 });
      const result = await db.query(
        `INSERT INTO training_assignments (id, office_employee_id, test_id, due_date, status, source, assigned_by)
         VALUES ($1,$2,$3,$4,'Open','Individual',$5) RETURNING *`,
        [randomUUID(), employee.rows[0].id, testId, dueDate, req.user.id]
      );
      await queueNotification(db, req.user, { type: "assignment", assignmentId: result.rows[0].id });
      await scheduleAssignmentReminders(db, req.user, result.rows[0]);
      await recordAudit(db, req.user, "Office employee training assigned", `${employee.rows[0].id}:${testId}`, null,
        { dueDate, source: "Individual", assignmentId: result.rows[0].id });
      return res.status(201).json({ assignment: result.rows[0] });
    }
    const driverId = String(req.body?.driverId || "").trim();
    const testId = String(req.body?.testId || req.body?.courseId || "").trim();
    const dueDate = String(req.body?.dueDate || "").trim();
    if (!driverId || !testId || !dueDate) throw Object.assign(new Error("Driver, course, and deadline are required."), { status: 400 });
    await assertStaffAssignable(db, req.user, testId, "Drivers");
    const duplicate = await db.query(
      "SELECT id FROM training_assignments WHERE driver_id=$1 AND test_id=$2 AND status='Open'",
      [driverId, testId]
    );
    if (duplicate.rows.length) throw Object.assign(new Error("This driver already has an active assignment for that course."), { status: 409 });
    const result = await db.query(
      `INSERT INTO training_assignments (id, driver_id, test_id, due_date, status, source, assigned_by)
       VALUES ($1,$2,$3,$4,'Open','Individual',$5) RETURNING *`,
      [randomUUID(), driverId, testId, dueDate, req.user.id]
    );
    await queueNotification(db, req.user, { type: "assignment", assignmentId: result.rows[0].id });
    await scheduleAssignmentReminders(db, req.user, result.rows[0]);
    await recordAudit(db, req.user, "Training assignment", `${driverId}:${testId}`, null,
      { dueDate, source: "Individual", assignmentId: result.rows[0].id });
    res.status(201).json({ assignment: result.rows[0] });
  }));

  app.patch("/api/training-assignments/:assignmentId", requireRole("admin"), asyncRoute(async (req, res) => {
    const existing = await db.query("SELECT * FROM training_assignments WHERE id=$1", [req.params.assignmentId]);
    if (!existing.rows[0]) throw Object.assign(new Error("Training assignment not found."), { status: 404 });
    if (existing.rows[0].status === "Canceled") return sendError(res, new Error("Canceled training cannot be rescheduled."), 409);
    const dueDate = String(req.body?.dueDate || existing.rows[0].due_date).trim();
    if (!dueDate) throw Object.assign(new Error("Choose a training deadline."), { status: 400 });
    const previous = existing.rows[0];
    const result = await db.query(
      `UPDATE training_assignments
       SET due_date=$2, updated_at=now()
       WHERE id=$1 RETURNING *`,
      [req.params.assignmentId, dueDate]
    );
    await db.query(
      `UPDATE notification_reminders
       SET status='Canceled', updated_at=now()
       WHERE assignment_id=$1 AND status='Pending'`,
      [req.params.assignmentId]
    );
    await scheduleAssignmentReminders(db, req.user, result.rows[0]);
    await recordAudit(db, req.user, "Training assignment due date changed", req.params.assignmentId,
      { dueDate: previous.due_date }, { dueDate });
    res.json({ assignment: result.rows[0] });
  }));

  // Cancel only an unstarted assignment. Keep the record and audit trail; never delete scores,
  // progress, certificates, or sent email history.
  app.post("/api/training-assignments/:assignmentId/cancel", requireRole("admin"), asyncRoute(async (req, res) => {
    const id = req.params.assignmentId;
    const result = await db.query(
      `WITH canceled AS (
         UPDATE training_assignments ta SET status='Canceled', updated_at=now()
         WHERE ta.id=$1 AND ta.status='Open' AND ta.started_at IS NULL AND ta.progress_percent=0 AND ta.attempt_count=0
           AND NOT EXISTS (SELECT 1 FROM test_attempts a WHERE a.assignment_id=ta.id)
           AND NOT EXISTS (SELECT 1 FROM course_progress p WHERE p.assignment_id=ta.id AND p.percent>0)
         RETURNING ta.id
       ), reminders AS (
         UPDATE notification_reminders SET status='Canceled', updated_at=now()
         WHERE assignment_id IN (SELECT id FROM canceled) AND status='Pending' RETURNING id
       )
       INSERT INTO audit_events (id, actor_id, actor_name, action, affected_record, previous_values, updated_values)
       SELECT $2, $3, $4, 'Training assignment canceled', id, '{"status":"Open"}'::jsonb, '{"status":"Canceled"}'::jsonb
       FROM canceled RETURNING affected_record`,
      [id, randomUUID(), req.user.id, req.user.email]
    );
    if (!result.rows.length) return sendError(res, new Error("Only an open, unstarted assignment can be canceled. Existing training history must be retained."), 409);
    res.status(204).end();
  }));

  app.post("/api/training-assignments/bulk", requireRole("admin"), asyncRoute(async (req, res) => {
    const driverIds = Array.isArray(req.body?.driverIds) ? [...new Set(req.body.driverIds.map(String))] : [];
    const testIds = Array.isArray(req.body?.testIds)
      ? [...new Set(req.body.testIds.map(String))]
      : Array.isArray(req.body?.courseIds)
        ? [...new Set(req.body.courseIds.map(String))]
        : [];
    const dueDate = String(req.body?.dueDate || "").trim();
    if (!driverIds.length) throw Object.assign(new Error("Select at least one active driver."), { status: 400 });
    if (!testIds.length) throw Object.assign(new Error("Select at least one training course."), { status: 400 });
    if (!dueDate) throw Object.assign(new Error("Choose a training deadline."), { status: 400 });
    const successful = [];
    const skipped = [];
    const failed = [];
    for (const driverId of driverIds) {
      const driverResult = await db.query("SELECT id, name, status FROM drivers WHERE id=$1", [driverId]);
      const driver = driverResult.rows[0];
      if (!driver || driver.status !== "Active") {
        skipped.push({ driverId, reason: "Inactive or unknown driver" });
        continue;
      }
      for (const testId of testIds) {
        try {
          await assertStaffAssignable(db, req.user, testId, "Drivers");
          const testResult = await db.query("SELECT id, title FROM tests WHERE id=$1", [testId]);
          if (!testResult.rows[0]) throw new Error("Training course not found");
          const duplicate = await db.query(
            `SELECT id FROM training_assignments
             WHERE driver_id=$1 AND test_id=$2 AND status='Open'`,
            [driverId, testId]
          );
          if (duplicate.rows.length) {
            skipped.push({ driverId, testId, reason: "Active assignment already exists" });
            continue;
          }
          const result = await db.query(
            `INSERT INTO training_assignments (id, driver_id, test_id, due_date, status, source, assigned_by)
             VALUES ($1,$2,$3,$4,'Open','Bulk',$5)
             RETURNING *`,
            [randomUUID(), driverId, testId, dueDate, req.user.id]
          );
          successful.push({ driverId, testId, assignmentId: result.rows[0].id });
          await queueNotification(db, req.user, { type: "assignment", assignmentId: result.rows[0].id });
          await scheduleAssignmentReminders(db, req.user, result.rows[0]);
          await recordAudit(db, req.user, "Bulk training assignment", `${driverId}:${testId}`, null,
            { dueDate, source: "Bulk", assignmentId: result.rows[0].id });
        } catch (error) {
          failed.push({ driverId, testId, reason: error.message });
          await recordAudit(db, req.user, "Bulk training assignment failed", `${driverId}:${testId}`, null, { dueDate, error: error.message });
        }
      }
    }
    res.status(201).json({ successful, skipped, failed,
      summary: { successful: successful.length, skipped: skipped.length, failed: failed.length } });
  }));

  app.post("/api/office-training-assignments/bulk", requireRole("admin"), asyncRoute(async (req, res) => {
    let employeeIds = Array.isArray(req.body?.officeEmployeeIds)
      ? [...new Set(req.body.officeEmployeeIds.map(String))]
      : [];
    const department = String(req.body?.department || "").trim();
    if (department) {
      const departmentResult = await db.query(
        "SELECT id FROM office_employees WHERE lower(department)=lower($1) AND employment_status='Active' AND deleted_at IS NULL",
        [department]
      );
      employeeIds = departmentResult.rows.map((row) => row.id);
    }
    const testIds = Array.isArray(req.body?.testIds) ? [...new Set(req.body.testIds.map(String))]
      : Array.isArray(req.body?.courseIds) ? [...new Set(req.body.courseIds.map(String))] : [];
    const dueDate = String(req.body?.dueDate || "").trim();
    if (!employeeIds.length) throw Object.assign(new Error("Select at least one active office employee or department."), { status: 400 });
    if (!testIds.length) throw Object.assign(new Error("Select at least one training course."), { status: 400 });
    if (!dueDate) throw Object.assign(new Error("Choose a training deadline."), { status: 400 });
    const successful = [];
    const skipped = [];
    const failed = [];
    for (const employeeId of employeeIds) {
      const employeeResult = await db.query(
        "SELECT id, employment_status, deleted_at FROM office_employees WHERE id=$1",
        [employeeId]
      );
      const employee = employeeResult.rows[0];
      if (!employee || employee.employment_status !== "Active" || employee.deleted_at) {
        skipped.push({ officeEmployeeId: employeeId, reason: "Inactive or unknown office employee" });
        continue;
      }
      for (const testId of testIds) {
        try {
          await assertStaffAssignable(db, req.user, testId, "Office Employees");
          const testResult = await db.query("SELECT id, title, audience FROM tests WHERE id=$1", [testId]);
          if (!testResult.rows[0]) throw new Error("Training course not found");
          if (!["Office Employees", "Both"].includes(testResult.rows[0].audience || "Both")) throw new Error("Course is not assigned to office employees");
          const duplicate = await db.query(
            "SELECT id FROM training_assignments WHERE office_employee_id=$1 AND test_id=$2 AND status='Open'",
            [employeeId, testId]
          );
          if (duplicate.rows.length) {
            skipped.push({ officeEmployeeId: employeeId, testId, reason: "Active assignment already exists" });
            continue;
          }
          const result = await db.query(
            `INSERT INTO training_assignments
             (id, office_employee_id, test_id, due_date, status, source, assigned_by)
             VALUES ($1,$2,$3,$4,'Open','Bulk',$5) RETURNING *`,
            [randomUUID(), employeeId, testId, dueDate, req.user.id]
          );
          successful.push({ officeEmployeeId: employeeId, testId, assignmentId: result.rows[0].id });
          await queueNotification(db, req.user, { type: "assignment", assignmentId: result.rows[0].id });
          await scheduleAssignmentReminders(db, req.user, result.rows[0]);
          await recordAudit(db, req.user, "Office employee bulk training assignment", `${employeeId}:${testId}`, null,
            { dueDate, source: department ? "Department" : "Bulk", assignmentId: result.rows[0].id });
        } catch (error) {
          failed.push({ officeEmployeeId: employeeId, testId, reason: error.message });
        }
      }
    }
    res.status(201).json({ successful, skipped, failed,
      summary: { successful: successful.length, skipped: skipped.length, failed: failed.length } });
  }));

  app.get("/api/notification-settings", requireRole("developer"), asyncRoute(async (req, res) => {
    const result = await db.query("SELECT * FROM notification_settings ORDER BY notification_type");
    res.json({ settings: result.rows });
  }));

  app.put("/api/notification-settings/:notificationType", requireRole("developer"), asyncRoute(async (req, res) => {
    const previous = await db.query("SELECT * FROM notification_settings WHERE notification_type=$1", [req.params.notificationType]);
    if (!previous.rows[0]) throw Object.assign(new Error("Notification type not found."), { status: 404 });
    const enabled = Boolean(req.body?.enabled);
    const reminderInterval = Math.max(1, Number(req.body?.reminderIntervalDays || 1));
    const subject = String(req.body?.templateSubject || "").trim();
    const body = String(req.body?.templateBody || "").trim();
    if (!subject || !body) throw Object.assign(new Error("Notification subject and template are required."), { status: 400 });
    const result = await db.query(
      `UPDATE notification_settings
       SET enabled=$2, reminder_interval_days=$3, template_subject=$4, template_body=$5
       WHERE notification_type=$1
       RETURNING *`,
      [req.params.notificationType, enabled, reminderInterval, subject, body]
    );
    await recordAudit(db, req.user, "Notification settings modified", req.params.notificationType, previous.rows[0], result.rows[0]);
    res.json({ setting: result.rows[0] });
  }));

  app.get("/api/notification-templates", requireRole("developer"), asyncRoute(async (req, res) => {
    const result = await db.query("SELECT * FROM notification_templates ORDER BY notification_type, name");
    res.json({ templates: result.rows });
  }));

  app.post("/api/notification-templates", requireRole("developer"), asyncRoute(async (req, res) => {
    const notificationType = String(req.body?.notificationType || "").trim();
    const name = String(req.body?.name || "").trim();
    const subject = String(req.body?.subject || "").trim();
    const body = String(req.body?.body || "").trim();
    const enabled = req.body?.enabled !== false;
    const reminders = Array.isArray(req.body?.reminders) ? req.body.reminders : [];
    if (!["assignment","upcoming","overdue","completion","recurring"].includes(notificationType)) throw Object.assign(new Error("Choose a valid notification type."), { status: 400 });
    if (!name || !subject || !body) throw Object.assign(new Error("Template name, subject, and message are required."), { status: 400 });
    const result = await db.query(
      `INSERT INTO notification_templates
       (id, notification_type, name, subject, body, enabled, reminders, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [randomUUID(), notificationType, name, subject, body, enabled, JSON.stringify(reminders), req.user.id]
    );
    await rescheduleTemplateReminders(db, result.rows[0].id);
    await recordAudit(db, req.user, "Email template created", result.rows[0].id, null, result.rows[0]);
    res.status(201).json({ template: result.rows[0] });
  }));

  app.patch("/api/notification-templates/:templateId", requireRole("developer"), asyncRoute(async (req, res) => {
    const previous = await db.query("SELECT * FROM notification_templates WHERE id=$1", [req.params.templateId]);
    if (!previous.rows[0]) throw Object.assign(new Error("Template not found."), { status: 404 });
    const notificationType = String(req.body?.notificationType || previous.rows[0].notification_type).trim();
    const name = String(req.body?.name ?? previous.rows[0].name).trim();
    const subject = String(req.body?.subject ?? previous.rows[0].subject).trim();
    const body = String(req.body?.body ?? previous.rows[0].body).trim();
    const enabled = req.body?.enabled === undefined ? previous.rows[0].enabled : Boolean(req.body.enabled);
    const reminders = Array.isArray(req.body?.reminders) ? req.body.reminders : previous.rows[0].reminders;
    if (!name || !subject || !body) throw Object.assign(new Error("Template name, subject, and message are required."), { status: 400 });
    const result = await db.query(
      `UPDATE notification_templates
       SET notification_type=$2, name=$3, subject=$4, body=$5, enabled=$6, reminders=$7, updated_at=now()
       WHERE id=$1 RETURNING *`,
      [req.params.templateId, notificationType, name, subject, body, enabled, JSON.stringify(reminders)]
    );
    await rescheduleTemplateReminders(db, req.params.templateId);
    await recordAudit(db, req.user, "Email template modified", req.params.templateId, previous.rows[0], result.rows[0]);
    res.json({ template: result.rows[0] });
  }));

  app.post("/api/notification-templates/:templateId/preview", requireRole("developer"), asyncRoute(async (req, res) => {
    const result = await db.query("SELECT * FROM notification_templates WHERE id=$1", [req.params.templateId]);
    if (!result.rows[0]) throw Object.assign(new Error("Template not found."), { status: 404 });
    const template = result.rows[0];
    const overrides = Object.fromEntries([
      ["{{driverName}}", req.body?.driverName], ["{{courseName}}", req.body?.courseName],
      ["{{assignmentDate}}", req.body?.assignmentDate], ["{{dueDate}}", req.body?.dueDate]
    ].filter(([, value]) => value));
    const values = sampleTemplateValues({ overrides });
    res.json({ preview: interpolateNotificationTemplate(template.subject, template.body, values), placeholders: Object.keys(values) });
  }));

  app.post("/api/notifications/test", requireRole("developer"), asyncRoute(async (req, res) => {
    const recipient = String(req.body?.recipient || "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) throw Object.assign(new Error("Enter a valid test recipient email."), { status: 400 });
    const templateId = String(req.body?.templateId || "").trim();
    const templateResult = templateId
      ? await db.query("SELECT * FROM notification_templates WHERE id=$1", [templateId])
      : null;
    const template = templateResult?.rows[0];
    // Test emails only write a "test" outbox row; they never touch drivers, assignments, or history.
    const rendered = renderTestEmail(template, { live: emailDeliveryConfigured() });
    const notification = await sendTrainingEmail(db, { type: "test", recipient, ...rendered });
    await recordAudit(db, req.user, "Test email", recipient, null, {
      templateId: templateId || null, deliveryMode: notification.delivery_status
    });
    res.status(201).json({ notification: {
      recipient, subject: rendered.subject, body: rendered.body,
      deliveryStatus: notification.delivery_status, lastError: notification.last_error,
      messageId: notification.ses_message_id || null
    } });
  }));

  app.get("/api/notifications/outbox", requireRole("developer"), asyncRoute(async (req, res) => {
    const result = await db.query("SELECT * FROM notification_outbox ORDER BY created_at DESC LIMIT 250");
    res.json({
      notifications: result.rows.map(row => ({ ...row, retryable: emailDeliveryConfigured() && canRetryTraining(row) })),
      emailDeliveryEnabled: emailDeliveryConfigured(),
      reminderDeliveryEnabled: emailDeliveryConfigured() && config.trainingRemindersEnabled,
      emailTestRestricted: Boolean(config.sesTestRecipient)
    });
  }));

  app.post("/api/notifications/:notificationId/retry", requireRole("developer"), asyncRoute(async (req, res) => {
    const notification = await retryTrainingEmail(db, req.params.notificationId);
    await recordAudit(db, req.user, "Notification retry", req.params.notificationId, null,
      { deliveryStatus: notification.delivery_status, attempts: notification.attempts });
    res.json({ notification });
  }));

  // POST /api/audit-log - Record audit events (login, logout, inactivity)
  app.post("/api/audit-log", validateOrigin, asyncRoute(async (req, res) => {
    const user = await currentUser(req);
    const { eventType } = req.body || {};
    
    // Map event types to audit action names
    const actionMap = {
      login: 'user_login',
      logout: 'user_logout',
      inactivity_logout: 'inactivity_timeout'
    };
    
    const action = Object.hasOwn(actionMap, eventType) ? actionMap[eventType] : null;
    const auditUserId = user?.id;
    
    if (!auditUserId || !action) {
      return sendError(res, new Error("Invalid audit log request"), 400);
    }
    
    try {
      await db.query(
        `INSERT INTO audit_events (id, actor_id, actor_name, action, affected_record, affected_record_type, affected_user_id, ip_address, user_agent)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          randomUUID(),
          auditUserId,
          auditUserId,
          action,
          `user:${auditUserId}`,
          'session_event',
          auditUserId,
          req.ip || req.headers['x-forwarded-for'] || 'unknown',
          req.headers['user-agent'] || 'unknown'
        ]
      );
      res.status(204).end();
    } catch (error) {
      console.error('Audit logging error:', error);
      res.status(500).json({ error: 'Failed to log audit event' });
    }
  }));

  app.get("/api/audit-events", requireRole("developer"), asyncRoute(async (req, res) => {
    const action = String(req.query.action || "").trim();
    const search = String(req.query.search || "").trim();
    const driverId = String(req.query.driverId || "").trim();
    const from = String(req.query.from || "").trim();
    const to = String(req.query.to || "").trim();
    const values = [];
    const where = [];
    if (action) { values.push(action); where.push(`action=$${values.length}`); }
    if (search) { values.push(`%${search}%`); const p = values.length; where.push(`(action ILIKE $${p} OR affected_record ILIKE $${p} OR actor_name ILIKE $${p})`); }
    if (driverId) { values.push(`%${driverId}%`); where.push(`affected_record ILIKE $${values.length}`); }
    if (from) { values.push(from); where.push(`occurred_at >= $${values.length}::timestamptz`); }
    if (to) { values.push(`${to}T23:59:59.999Z`); where.push(`occurred_at <= $${values.length}::timestamptz`); }
    const result = await db.query(
      `SELECT * FROM audit_events${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
       ORDER BY occurred_at DESC LIMIT 1000`,
      values
    );
    if (req.query.format === "csv") {
      const csvRows = [["Event ID", "Date/Time", "Responsible User", "Action", "Affected Record", "Previous Values", "Updated Values"]];
      for (const row of result.rows) csvRows.push([
        row.id, row.occurred_at, row.actor_name, row.action, row.affected_record,
        row.previous_values ? JSON.stringify(row.previous_values) : "", row.updated_values ? JSON.stringify(row.updated_values) : ""
      ]);
      const csv = csvRows.map((row) => row.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(",")).join("\r\n");
      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", 'attachment; filename="delgado-lms-audit.csv"');
      return res.send(`\ufeff${csv}`);
    }
    res.json({ events: result.rows });
  }));

  // Courses: each owns a dedicated question bank and an assessment generated only from that bank.
  app.get("/api/courses", requireRole("developer"), asyncRoute(async (req, res) => {
    res.json({ courses: await listCourses(db, { includeArchived: req.query.includeArchived === "true" }) });
  }));

  app.get("/api/assignable-tests", requireRole("admin"), asyncRoute(async (req, res) => {
    const result = await db.query(
      `SELECT t.id, t.title, t.audience, t.published FROM tests t LEFT JOIN courses c ON c.id=t.course_id
       WHERE t.published=TRUE AND c.archived_at IS NULL ORDER BY t.title`
    );
    const tests = result.rows.map(({ id, title, audience, published }) => ({ id, title, audience: audience || "Both", published }));
    res.json({ tests });
  }));

  app.get("/api/admin/dashboard", requireRole("admin"), asyncRoute(async (req, res) => {
    const stats = await dashboardStatistics(db);
    if (!roleAllowed(req.user, "developer")) stats.recentActivity = [];
    res.json({ stats });
  }));

  // One-time, idempotent import of browser-local prototype records (courses, questions, content metadata,
  // personnel, assignments, completions). Binary files follow through the content upload endpoint.
  app.post("/api/courses/import", requireRole("developer"), asyncRoute(async (req, res) => {
    const summary = await importPrototypeWorkspace(db, req.body || {}, req.user.id);
    await recordAudit(db, req.user, "Prototype workspace imported", "courses", null, {
      courses: summary.courses, questions: summary.questions, content: { imported: summary.content.imported, existing: summary.content.existing },
      drivers: summary.drivers, officeEmployees: summary.officeEmployees, assignments: { imported: summary.assignments.imported, existing: summary.assignments.existing }
    });
    res.status(201).json({ summary });
  }));

  app.post("/api/courses/:courseId/content", requireRole("developer"), asyncRoute(async (req, res) => {
    const contentId = await addCourseContent(db, req.params.courseId, req.body || {});
    await recordAudit(db, req.user, "Course content added", req.params.courseId, null, { contentId, title: req.body?.title, fileName: req.body?.fileName });
    res.status(201).json({ contentId, course: await getCourse(db, req.params.courseId) });
  }));

  app.put("/api/courses/:courseId/content/:contentId/file", requireRole("developer"), express.raw({ type: () => true, limit: process.env.MAX_UPLOAD_SIZE || "300mb" }), asyncRoute(async (req, res) => {
    if (!objectStore) return sendError(res, new Error("File storage is not configured on this server."), 503);
    const fileName = decodeURIComponent(String(req.get("x-file-name") || ""));
    const course = await storeCourseContentFile(db, objectStore, req.params.courseId, req.params.contentId, {
      fileName, mimeType: req.get("content-type") || "", body: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
    });
    await recordAudit(db, req.user, "Course content file uploaded", req.params.courseId, null, { contentId: req.params.contentId, fileName, size: req.body?.length || 0 });
    res.json({ course });
  }));

  app.get("/api/courses/:courseId/content/:contentId/file", asyncRoute(async (req, res) => {
    if (!objectStore) return sendError(res, new Error("File storage is not configured on this server."), 503);
    const course = await getCourse(db, req.params.courseId);
    if (!roleAllowed(req.user, "developer")) {
      // Participants may only open content for courses that have been assigned to them.
      if (course.archived || !(await participantHasCourseAccess(db, req.user, course.id))) {
        return sendError(res, new Error("This training content is not available."), 403);
      }
    }
    const file = await readCourseContentFile(db, objectStore, req.params.courseId, req.params.contentId);
    res.setHeader("Content-Type", file.contentType);
    res.setHeader("Content-Disposition", `inline; filename="${file.fileName.replace(/"/g, "")}"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Accept-Ranges", "bytes");
    // Byte ranges let the browser's video player seek and let mobile browsers stream media.
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.get("range") || ""));
    if (range && file.body.length) {
      const total = file.body.length;
      let start = range[1] === "" ? Math.max(0, total - Number(range[2])) : Number(range[1]);
      let end = range[1] !== "" && range[2] !== "" ? Math.min(Number(range[2]), total - 1) : total - 1;
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
        res.setHeader("Content-Range", `bytes */${total}`);
        return res.status(416).end();
      }
      res.status(206);
      res.setHeader("Content-Range", `bytes ${start}-${end}/${total}`);
      return res.send(file.body.subarray(start, end + 1));
    }
    res.send(file.body);
  }));

  app.post("/api/courses/:courseId/interactive", requireRole("developer"), asyncRoute(async (req, res) => {
    res.status(201).json({ course: await createInteractiveComponent(db, req.params.courseId, req.body || {}, req.user.id) });
  }));

  app.patch("/api/courses/:courseId/interactive/:componentId", requireRole("developer"), asyncRoute(async (req, res) => {
    res.json({ course: await updateInteractiveComponent(db, req.params.courseId, req.params.componentId, req.body || {}) });
  }));

  app.post("/api/courses/:courseId/interactive/:componentId/duplicate", requireRole("developer"), asyncRoute(async (req, res) => {
    res.status(201).json({ course: await duplicateInteractiveComponent(db, req.params.courseId, req.params.componentId, req.user.id) });
  }));

  app.delete("/api/courses/:courseId/interactive/:componentId", requireRole("developer"), asyncRoute(async (req, res) => {
    res.json({ course: await removeInteractiveComponent(db, req.params.courseId, req.params.componentId) });
  }));

  app.patch("/api/courses/:courseId/interactive-order", requireRole("developer"), asyncRoute(async (req, res) => {
    res.json({ course: await reorderInteractiveComponents(db, req.params.courseId, req.body?.componentIds) });
  }));

  app.delete("/api/courses/:courseId/content/:contentId", requireRole("developer"), asyncRoute(async (req, res) => {
    const course = await removeCourseContent(db, objectStore || { delete: async () => {} }, req.params.courseId, req.params.contentId);
    await recordAudit(db, req.user, "Course content removed", req.params.courseId, null, { contentId: req.params.contentId });
    res.json({ course });
  }));

  app.post("/api/courses/drafts", requireRole("developer"), asyncRoute(async (req, res) => {
    const result = await createCourse(db, { title: "Untitled course draft", source: "builder-draft" }, req.user.id);
    await recordAudit(db, req.user, "Course draft created", result.course.id, null, { title: result.course.title });
    res.status(201).json(result);
  }));

  app.post("/api/courses", requireRole("developer"), asyncRoute(async (req, res) => {
    const result = await createCourse(db, req.body || {}, req.user.id);
    await recordAudit(db, req.user, "Course created", result.course.id, null, { title: result.course.title, questionBankId: result.course.questionBankId, assessment: result.course.assessment });
    res.status(201).json(result);
  }));

  app.get("/api/courses/:courseId", requireRole("developer"), asyncRoute(async (req, res) => {
    res.json({ course: await getCourse(db, req.params.courseId) });
  }));

  app.patch("/api/courses/:courseId", requireRole("developer"), asyncRoute(async (req, res) => {
    const previous = await getCourse(db, req.params.courseId);
    const result = await updateCourse(db, req.params.courseId, req.body || {}, req.user.id);
    await recordAudit(db, req.user, "Course modified", req.params.courseId, { title: previous.title, assessment: previous.assessment }, { title: result.course.title, assessment: result.course.assessment });
    res.json(result);
  }));

  app.post("/api/courses/:courseId/publish", requireRole("developer"), asyncRoute(async (req, res) => {
    const course = await publishCourse(db, req.params.courseId, req.user.id);
    await recordAudit(db, req.user, "Course assessment published", course.id, null, { title: course.title, activeQuestions: course.activeQuestionCount });
    res.json({ course });
  }));

  app.post("/api/courses/:courseId/unpublish", requireRole("developer"), asyncRoute(async (req, res) => {
    const course = await unpublishCourse(db, req.params.courseId);
    await recordAudit(db, req.user, "Course assessment unpublished", course.id, null, { title: course.title });
    res.json({ course });
  }));

  app.post("/api/courses/:courseId/archive", requireRole("developer"), asyncRoute(async (req, res) => {
    const archived = req.body?.archived !== false;
    const course = await archiveCourse(db, req.params.courseId, archived);
    await recordAudit(db, req.user, archived ? "Course archived" : "Course restored", course.id, null, { title: course.title });
    res.json({ course });
  }));

  app.post("/api/courses/:courseId/preview", requireRole("developer"), asyncRoute(async (req, res) => {
    const test = await previewCourseAssessment(db, req.params.courseId);
    res.json({ test, questions: await testPreview(db, test) });
  }));

  app.patch("/api/question-banks/:bankId/order", requireRole("developer"), asyncRoute(async (req, res) => {
    const questions = await reorderQuestions(db, req.params.bankId, req.body?.questionIds);
    await recordAudit(db, req.user, "Question order modified", req.params.bankId, null, { questionIds: req.body?.questionIds });
    res.json({ questions });
  }));

  app.get("/api/question-banks", requireRole("developer"), asyncRoute(async (req, res) => {
    res.json({ banks: await listBanks(db) });
  }));

  app.post("/api/question-banks", requireRole("developer"), asyncRoute(async (req, res) => {
    res.status(201).json({ bank: await createBank(db, req.body || {}, req.user.id) });
  }));

  app.get("/api/questions", requireRole("developer"), asyncRoute(async (req, res) => {
    res.json({
      questions: await listQuestions(db, {
        bankId: req.query.bankId,
        courseName: req.query.course,
        category: req.query.category,
        type: req.query.type,
        search: req.query.search,
        includeArchived: req.query.includeArchived === "true"
      })
    });
  }));

  app.post("/api/question-banks/:bankId/questions", requireRole("developer"), asyncRoute(async (req, res) => {
    res.status(201).json({ question: await createQuestion(db, req.params.bankId, req.body || {}) });
  }));

  app.post("/api/question-banks/:bankId/import", requireRole("developer"), asyncRoute(async (req, res) => {
    const count = await importQuestionsCsv(db, req.params.bankId, req.body?.csv);
    res.status(201).json({ imported: count });
  }));

  app.patch("/api/questions/:questionId", requireRole("developer"), asyncRoute(async (req, res) => {
    res.json({ question: await updateQuestion(db, req.params.questionId, req.body || {}) });
  }));

  app.post("/api/questions/:questionId/duplicate", requireRole("developer"), asyncRoute(async (req, res) => {
    res.status(201).json({ question: await duplicateQuestion(db, req.params.questionId) });
  }));

  app.post("/api/questions/:questionId/archive", requireRole("developer"), asyncRoute(async (req, res) => {
    res.json({ question: await archiveQuestion(db, req.params.questionId, req.body?.archived !== false) });
  }));

  app.delete("/api/questions/:questionId", requireRole("developer"), asyncRoute(async (req, res) => {
    await deleteQuestion(db, req.params.questionId);
    res.status(204).end();
  }));

  app.get("/api/tests", requireRole("developer"), asyncRoute(async (req, res) => {
    res.json({ tests: await listTests(db) });
  }));

  app.post("/api/tests", requireRole("developer"), asyncRoute(async (req, res) => {
    res.status(201).json({ test: await saveTest(db, req.body || {}, req.user.id) });
  }));

  app.patch("/api/tests/:testId", requireRole("developer"), asyncRoute(async (req, res) => {
    const current = await getTest(db, req.params.testId);
    if (current.courseId) return sendError(res, new Error("This assessment is managed from its course. Edit the course's Assessment Settings instead."), 409);
    res.json({ test: await saveTest(db, req.body || {}, req.user.id, req.params.testId) });
  }));

  app.post("/api/tests/:testId/duplicate", requireRole("developer"), asyncRoute(async (req, res) => {
    res.status(201).json({ test: await duplicateTest(db, req.params.testId, req.user.id) });
  }));

  app.delete("/api/tests/:testId", requireRole("developer"), asyncRoute(async (req, res) => {
    const current = await getTest(db, req.params.testId);
    if (current.courseId) return sendError(res, new Error("Course assessments cannot be deleted; archive the course instead to preserve training records."), 409);
    await deleteTest(db, req.params.testId);
    res.status(204).end();
  }));

  app.post("/api/tests/:testId/preview", requireRole("developer"), asyncRoute(async (req, res) => {
    const test = await getTest(db, req.params.testId);
    res.json({ test, questions: await testPreview(db, test) });
  }));

  app.post("/api/tests/:testId/publish", requireRole("developer"), asyncRoute(async (req, res) => {
    await publishTest(db, req.params.testId);
    res.json({ test: await getTest(db, req.params.testId) });
  }));

  app.get("/api/tests/:testId/attempts", requireRole("developer"), asyncRoute(async (req, res) => {
    res.json({ attempts: await listTestAttempts(db, req.params.testId) });
  }));

  // Participant assessments and course delivery. Drivers and office employees only ever see, start, and
  // submit assessments that belong to their own training assignments; publishing a course assessment makes
  // it assignable, never visible to everyone. Required training material must be complete before an
  // assessment unlocks, and a passed assessment completes the training record.
  const participant = requireRole("driver", "office_employee");
  // Read-only learner-portal routes: during a Developer preview they are served for the selected learner
  // (never with the sweep that closes stale attempts); otherwise for the signed-in participant.
  const participantOrPreview = (req, res, next) => (req.preview ? next() : participant(req, res, next));
  const portalReader = (req) => (req.preview ? { user: req.preview.participant, options: { readOnly: true } } : { user: req.user, options: {} });

  async function startAssignedAttempt(req, res, assignmentId) {
    const attempt = await startCourseAssessment(db, req.user, assignmentId);
    if (!attempt.resumed) {
      await recordAudit(db, req.user, "Course assessment attempt started", assignmentId, null, { attemptId: attempt.id, testId: attempt.testId || null });
    }
    res.status(201).json({ attempt });
  }

  async function submitAssignedAttempt(req, res, assignmentId, attemptId) {
    const outcome = await submitCourseAssessment(db, req.user, assignmentId, attemptId, {
      answers: req.body?.answers, acknowledged: req.body?.acknowledged === true
    });
    if (outcome.expired) {
      await recordAudit(db, req.user, "Course assessment attempt expired", assignmentId, null, { attemptId });
      return res.status(410).json({ error: "The time limit has expired; this attempt was recorded as expired.", course: outcome.course });
    }
    const { result, course } = outcome;
    await recordAudit(db, req.user, result.passed ? "Course completed" : "Course assessment attempt failed", assignmentId, null, {
      attemptId, courseId: course.courseId, title: course.title, score: result.score, passed: result.passed, status: course.status
    });
    let achievements = { earned: [], challengesCompleted: [], goalsAchieved: [] };
    if (result.passed) {
      await queueNotification(db, req.user, { type: "completion", assignmentId });
      await cancelPendingReminders(db, assignmentId);
      // A verified completion is the qualifying event for achievements. Gamification must never make a
      // graded, recorded assessment fail: any evaluation error is logged and picked up by the catch-up
      // evaluation on the learner's next visit.
      try {
        achievements = await evaluateAchievements(db, req.user, { trigger: "course_completed", assignmentId });
      } catch (error) {
        console.error("Achievement evaluation failed:", error);
      }
    } else if (course.status === "Failed") {
      await queueNotification(db, req.user, { type: "remedial", assignmentId });
      await cancelPendingReminders(db, assignmentId);
    }
    return res.json({ result, course, achievements });
  }

  // "My tests": the participant's assigned assessments (same records as /api/my/courses).
  for (const [prefix, role] of [["driver", "driver"], ["office", "office_employee"]]) {
    app.get(`/api/${prefix}/tests`, (req, res, next) => (req.preview?.participant.role === role ? next() : requireRole(role)(req, res, next)), asyncRoute(async (req, res) => {
      const { user, options } = portalReader(req);
      res.json({ tests: await listAssignedAssessments(db, user, options) });
    }));

    app.post(`/api/${prefix}/tests/:testId/attempts`, requireRole(role), asyncRoute(async (req, res) => {
      const assignmentId = await findAssignmentForTest(db, req.user, req.params.testId);
      if (!assignmentId) {
        await recordAudit(db, req.user, "Assessment access denied", req.params.testId, null, { reason: "not assigned" });
        return sendError(res, new Error("This assessment has not been assigned to you."), 403);
      }
      return startAssignedAttempt(req, res, assignmentId);
    }));

    app.post(`/api/${prefix}/attempts/:attemptId/submit`, requireRole(role), asyncRoute(async (req, res) => {
      const attempt = (await db.query("SELECT id, assignment_id FROM test_attempts WHERE id=$1 AND user_id=$2", [req.params.attemptId, req.user.id])).rows[0];
      if (!attempt) return sendError(res, new Error("Test attempt not found."), 404);
      if (attempt.assignment_id) return submitAssignedAttempt(req, res, attempt.assignment_id, attempt.id);
      // Historical attempts started before assessments were assignment-scoped are still graded and kept.
      const result = await submitTestAttempt(db, req.user.id, attempt.id, req.body?.answers);
      if (result.expired) {
        await recordAudit(db, req.user, "Assessment attempt expired", attempt.id, null, {});
        return sendError(res, new Error("The time limit has expired; this attempt was recorded as expired."), 410);
      }
      await recordAudit(db, req.user, result.passed ? "Training completed" : "Assessment attempt failed", attempt.id, null, { passed: Boolean(result.passed), score: result.score });
      return res.json({ result });
    }));
  }

  app.get("/api/my/courses", participantOrPreview, asyncRoute(async (req, res) => {
    const { user, options } = portalReader(req);
    res.json({ courses: await listMyCourses(db, user, options) });
  }));

  app.get("/api/my/courses/:assignmentId", participantOrPreview, asyncRoute(async (req, res) => {
    const { user, options } = portalReader(req);
    res.json({ course: await getMyCourse(db, user, req.params.assignmentId, options) });
  }));

  app.put("/api/my/courses/:assignmentId/content/:contentId/progress", participant, asyncRoute(async (req, res) => {
    const course = await saveContentProgress(db, req.user, req.params.assignmentId, req.params.contentId, req.body?.percent, req.body?.position);
    res.json({ course });
  }));

  app.post("/api/my/courses/:assignmentId/interactive/:componentId/response", participant, asyncRoute(async (req, res) => {
    const outcome = await submitInteractiveResponse(db, req.user, req.params.assignmentId, req.params.componentId, req.body || {});
    let achievements = { earned: [], challengesCompleted: [], goalsAchieved: [] };
    if (outcome.completed) {
      try {
        achievements = await evaluateAchievements(db, req.user, { trigger: "interactive_completed", assignmentId: req.params.assignmentId });
      } catch (error) {
        console.error("Achievement evaluation after interactive completion failed:", error);
      }
    }
    res.json({ ...outcome, achievements });
  }));

  app.post("/api/my/courses/:assignmentId/attempts", participant, asyncRoute(async (req, res) => startAssignedAttempt(req, res, req.params.assignmentId)));

  app.post("/api/my/courses/:assignmentId/attempts/:attemptId/submit", participant, asyncRoute(async (req, res) =>
    submitAssignedAttempt(req, res, req.params.assignmentId, req.params.attemptId)));

  // Learner gamification. Reads are served for the previewed learner during a Developer preview without
  // evaluating or awarding anything; the learner's own visit first awards what their record qualifies for.
  app.get("/api/my/achievements", participantOrPreview, asyncRoute(async (req, res) => {
    const { user, options } = portalReader(req);
    res.setHeader("Cache-Control", "no-store");
    res.json({ achievements: await getAchievementOverview(db, user, options) });
  }));

  app.post("/api/my/achievements/acknowledge", participant, asyncRoute(async (req, res) => {
    res.json({ acknowledged: await acknowledgeAchievements(db, req.user) });
  }));

  app.post("/api/my/goals", participant, asyncRoute(async (req, res) => {
    const goal = await createGoal(db, req.user, req.body || {});
    await recordAudit(db, req.user, "Learning goal created", goal.id, null, { type: goal.type, target: goal.target, category: goal.category, targetDate: goal.targetDate });
    res.status(201).json({ goal, achievements: await getAchievementOverview(db, req.user) });
  }));

  app.delete("/api/my/goals/:goalId", participant, asyncRoute(async (req, res) => {
    await archiveGoal(db, req.user, req.params.goalId);
    await recordAudit(db, req.user, "Learning goal archived", req.params.goalId);
    res.status(204).end();
  }));

  // Monthly learning / safety challenges are configured by staff; learners only ever read their own view.
  app.get("/api/learning-challenges", requireRole("admin"), asyncRoute(async (req, res) => {
    res.json({ challenges: await listChallenges(db) });
  }));

  app.post("/api/learning-challenges", requireRole("admin"), asyncRoute(async (req, res) => {
    const challenge = await createChallenge(db, req.user, req.body || {});
    await recordAudit(db, req.user, "Learning challenge created", challenge.id, null, challenge);
    res.status(201).json({ challenge });
  }));

  app.patch("/api/learning-challenges/:challengeId", requireRole("admin"), asyncRoute(async (req, res) => {
    const { previous, challenge } = await updateChallenge(db, req.params.challengeId, req.body || {});
    await recordAudit(db, req.user, "Learning challenge updated", challenge.id, previous, challenge);
    res.json({ challenge });
  }));

  app.use("/api", (req, res) => sendError(res, new Error("API route not found."), 404));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.type === "entity.too.large") return sendError(res, new Error("Request exceeds the 4 MB limit."), 413);
    if (error.type === "entity.parse.failed") return sendError(res, new Error("Request body must contain valid JSON."), 400);
    if (error.code === "23503" || error.code === "23505" || error.code === "23514") {
      return sendError(res, new Error("The request conflicts with an existing record or violates a data rule."), 409);
    }
    if (error.status) return sendError(res, error, error.status);
    if (error.message === "Test not found." || error.message === "Question not found." || error.message === "Question bank not found.") {
      return sendError(res, error, 404);
    }
    console.error(`[${res.getHeader("X-Correlation-ID") || "unavailable"}] API error.`);
    return sendError(res, new Error("The server could not complete this request."), 500);
  });

  app.use(express.static(staticPath, {
    index: "index.html",
    fallthrough: true,
    setHeaders(res) {
      res.setHeader("Cache-Control", "no-store");
    }
  }));
  app.get("/", (req, res) => res.sendFile("index.html", { root: staticPath }));
  app.use((req, res) => res.status(404).send("Not found"));
  return app;
}
