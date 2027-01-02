import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createApp } from "../../server/app.js";
import { initializeDatabase } from "../../server/database.js";

let db;
let server;
let baseUrl;
let adminCookie;
const admin = { email: "admin@delgado.local", password: "local-only-change-me" };
const strongPassword = "Invited-User-Pass-2027!";

async function request(path, { cookie = adminCookie, ...options } = {}) {
  const headers = new Headers(options.headers || {});
  if (cookie) headers.set("cookie", cookie);
  if (options.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const response = await fetch(`${baseUrl}${path}`, { ...options, headers });
  const body = response.status === 204 ? null : await response.json();
  return { response, body };
}

function sessionCookie(response) {
  return response.headers.getSetCookie()?.find((value) => value.startsWith("delgado_session="))?.split(";")[0] || "";
}

async function signIn(credentials) {
  const { response, body } = await request("/api/auth/local", { cookie: "", method: "POST", body: JSON.stringify(credentials) });
  return { response, body, cookie: sessionCookie(response) };
}

function tokenFrom(url, name) {
  return new URL(url).searchParams.get(name);
}

before(async () => {
  db = new PGlite();
  await initializeDatabase(db);
  const app = createApp({ db, staticPath: "/nonexistent-static-directory" });
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  adminCookie = (await signIn(admin)).cookie;
  assert.ok(adminCookie);
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await db?.close();
});

test("schema migration is idempotent and seeds editable account email templates", async () => {
  await initializeDatabase(db);
  const { response, body } = await request("/api/admin/account-email-templates");
  assert.equal(response.status, 200);
  assert.deepEqual(body.templates.map((template) => template.templateKey), ["invitation", "password_reset"]);
  assert.ok(body.templates[0].body.includes("{{activationLink}}"));
});

test("invitation lifecycle: invite new driver, activate with own password, sign in to driver portal", async () => {
  const invite = await request("/api/admin/invitations", {
    method: "POST",
    body: JSON.stringify({
      role: "driver",
      email: "Casey.Driver@Example.com",
      personnel: { employeeId: "DRV-INV-001", name: "Casey Driver", truckNumber: "0042", phone: "5555550142" }
    })
  });
  assert.equal(invite.response.status, 201, JSON.stringify(invite.body));
  assert.equal(invite.body.account.email, "casey.driver@example.com");
  assert.equal(invite.body.account.status, "invited");
  assert.equal(invite.body.account.role, "driver");
  assert.ok(invite.body.account.invitedAt);
  assert.equal(invite.body.email.deliveryStatus, "Simulated");
  assert.ok(invite.body.activationUrl, "development mode exposes the activation link");
  const hoursUntilExpiry = (new Date(invite.body.invitation.expiresAt) - Date.now()) / 3_600_000;
  assert.ok(hoursUntilExpiry > 23.5 && hoursUntilExpiry <= 24, `expected ~24h expiry, got ${hoursUntilExpiry}`);

  // The driver record was created and linked; only a hash of the token is stored.
  const driver = await db.query("SELECT * FROM drivers WHERE employee_id='DRV-INV-001'");
  assert.equal(driver.rows[0].email, "casey.driver@example.com");
  const token = tokenFrom(invite.body.activationUrl, "activate");
  const stored = await db.query("SELECT token_hash FROM account_invitations");
  assert.ok(stored.rows.every((row) => row.token_hash !== token && row.token_hash.length === 64));
  const user = await db.query("SELECT password_hash, account_status FROM users WHERE email='casey.driver@example.com'");
  assert.equal(user.rows[0].password_hash, null);

  // The email was recorded in the shared outbox / development mailbox.
  const mailbox = await request("/api/admin/accounts/mailbox");
  assert.equal(mailbox.body.developmentMailbox, true);
  const message = mailbox.body.messages.find((item) => item.recipient === "casey.driver@example.com");
  assert.equal(message.type, "account_invitation");
  assert.equal(message.link, invite.body.activationUrl);

  // Invited users cannot sign in before activation.
  const premature = await signIn({ email: "casey.driver@example.com", password: strongPassword });
  assert.equal(premature.response.status, 401);

  // Activation page describes the invitation without exposing anything sensitive.
  const inspect = await request(`/api/account/activation?token=${encodeURIComponent(token)}`, { cookie: "" });
  assert.equal(inspect.response.status, 200);
  assert.equal(inspect.body.invitation.email, "casey.driver@example.com");
  assert.equal(inspect.body.invitation.roleName, "Driver");

  // Weak or mismatched passwords are rejected; the role cannot be changed by the recipient.
  const weak = await request("/api/account/activate", { cookie: "", method: "POST", body: JSON.stringify({ token, password: "short", confirmPassword: "short" }) });
  assert.equal(weak.response.status, 400);
  const mismatch = await request("/api/account/activate", { cookie: "", method: "POST", body: JSON.stringify({ token, password: strongPassword, confirmPassword: `${strongPassword}x` }) });
  assert.equal(mismatch.response.status, 400);
  const activate = await request("/api/account/activate", {
    cookie: "", method: "POST", body: JSON.stringify({ token, password: strongPassword, confirmPassword: strongPassword, role: "admin" })
  });
  assert.equal(activate.response.status, 200, JSON.stringify(activate.body));
  assert.equal(activate.body.user.role, "driver");
  assert.equal(activate.body.signedIn, true);
  assert.ok(sessionCookie(activate.response));

  // Single use: the same link cannot be used again.
  const reuse = await request("/api/account/activate", { cookie: "", method: "POST", body: JSON.stringify({ token, password: strongPassword, confirmPassword: strongPassword }) });
  assert.equal(reuse.response.status, 400);

  // Email is the username; sign-in works and last login is recorded.
  const login = await signIn({ email: "casey.driver@example.com", password: strongPassword });
  assert.equal(login.response.status, 200);
  const portal = await request("/api/driver/tests", { cookie: login.cookie });
  assert.equal(portal.response.status, 200);
  const forbidden = await request("/api/admin/accounts", { cookie: login.cookie });
  assert.equal(forbidden.response.status, 403);

  const accounts = await request("/api/admin/accounts");
  const account = accounts.body.accounts.find((item) => item.email === "casey.driver@example.com");
  assert.equal(account.status, "active");
  assert.ok(account.activatedAt);
  assert.ok(account.lastLoginAt);
  assert.equal(account.personnelId, "DRV-INV-001");

  const audit = await db.query("SELECT action FROM audit_events WHERE affected_user_id=$1 ORDER BY occurred_at", [account.id]);
  assert.deepEqual(audit.rows.map((row) => row.action), ["Account invitation sent", "Account activated"]);
});

test("duplicate accounts are prevented and pending invitations are re-sent instead of duplicated", async () => {
  const first = await request("/api/admin/invitations", {
    method: "POST",
    body: JSON.stringify({ role: "office_employee", email: "pat.office@example.com", personnel: { employeeId: "OFF-INV-001", firstName: "Pat", lastName: "Office" } })
  });
  assert.equal(first.response.status, 201, JSON.stringify(first.body));
  const again = await request("/api/admin/invitations", {
    method: "POST",
    body: JSON.stringify({ role: "office_employee", email: "pat.office@example.com", officeEmployeeId: "OFF-INV-001" })
  });
  assert.equal(again.response.status, 200);
  assert.equal(again.body.resent, true);
  const invitations = await db.query("SELECT revoked_at FROM account_invitations WHERE user_id=$1 ORDER BY created_at", [first.body.account.id]);
  assert.equal(invitations.rows.length, 2);
  assert.ok(invitations.rows[0].revoked_at, "previous link is revoked when a new one is issued");
  assert.equal(invitations.rows[1].revoked_at, null);
  const users = await db.query("SELECT count(*)::int AS count FROM users WHERE email='pat.office@example.com'");
  assert.equal(users.rows[0].count, 1);

  // Same email for a different role/person and a second account for the same personnel record are rejected.
  const conflict = await request("/api/admin/invitations", { method: "POST", body: JSON.stringify({ role: "admin", email: "pat.office@example.com" }) });
  assert.equal(conflict.response.status, 409);
  const linked = await request("/api/admin/invitations", { method: "POST", body: JSON.stringify({ role: "office_employee", email: "other.pat@example.com", officeEmployeeId: "OFF-INV-001" }) });
  assert.equal(linked.response.status, 409);
  const existingAdmin = await request("/api/admin/invitations", { method: "POST", body: JSON.stringify({ role: "driver", email: admin.email, personnel: { employeeId: "DRV-X", name: "Dup" } }) });
  assert.equal(existingAdmin.response.status, 409);

  // Revoking invalidates the link; the account can be re-invited later.
  const revoke = await request(`/api/admin/accounts/${first.body.account.id}/revoke-invitation`, { method: "POST" });
  assert.equal(revoke.response.status, 200);
  assert.equal(revoke.body.account.status, "invitation_revoked");
  const revokedToken = tokenFrom(again.body.activationUrl, "activate");
  const inspect = await request(`/api/account/activation?token=${encodeURIComponent(revokedToken)}`, { cookie: "" });
  assert.equal(inspect.response.status, 410);
  assert.equal(inspect.body.invitation.valid, false);
  const resend = await request(`/api/admin/accounts/${first.body.account.id}/resend-invitation`, { method: "POST" });
  assert.equal(resend.response.status, 200);
  assert.equal(resend.body.account.status, "invited");
});

test("bulk invitations report successes, skips, and failures", async () => {
  await request("/api/drivers", { method: "POST", body: JSON.stringify({ name: "Bulk Driver", employeeId: "DRV-BULK-1", email: "bulk.driver@example.com", phone: "5555550199" }) });
  const invitable = await request("/api/admin/accounts/invitable");
  assert.ok(invitable.body.personnel.some((person) => person.employeeId === "DRV-BULK-1" && person.type === "driver"));
  const bulk = await request("/api/admin/invitations/bulk", {
    method: "POST",
    body: JSON.stringify({
      invitations: [
        { role: "driver", email: "bulk.driver@example.com", driverId: "DRV-BULK-1" },
        { role: "driver", email: admin.email, driverId: "DRV-BULK-1" },
        { role: "driver", email: "not-an-email", driverId: "DRV-BULK-1" }
      ]
    })
  });
  assert.equal(bulk.response.status, 201);
  assert.deepEqual(bulk.body.summary, { successful: 1, skipped: 1, failed: 1 });
  const after = await request("/api/admin/accounts/invitable");
  assert.ok(!after.body.personnel.some((person) => person.employeeId === "DRV-BULK-1"));
});

test("suspend blocks sign-in and existing sessions; reactivate restores access; admin cannot suspend self", async () => {
  const invite = await request("/api/admin/invitations", {
    method: "POST",
    body: JSON.stringify({ role: "driver", email: "sam.driver@example.com", personnel: { employeeId: "DRV-INV-002", name: "Sam Driver" } })
  });
  const token = tokenFrom(invite.body.activationUrl, "activate");
  await request("/api/account/activate", { cookie: "", method: "POST", body: JSON.stringify({ token, password: strongPassword, confirmPassword: strongPassword }) });
  const session = await signIn({ email: "sam.driver@example.com", password: strongPassword });
  assert.equal(session.response.status, 200);

  const suspend = await request(`/api/admin/accounts/${invite.body.account.id}/suspend`, { method: "POST", body: JSON.stringify({ reason: "Left the company" }) });
  assert.equal(suspend.response.status, 200);
  assert.equal(suspend.body.account.status, "suspended");
  assert.equal(suspend.body.account.suspendedReason, "Left the company");
  const blockedSession = await request("/api/session", { cookie: session.cookie });
  assert.equal(blockedSession.response.status, 401);
  const blockedLogin = await signIn({ email: "sam.driver@example.com", password: strongPassword });
  assert.equal(blockedLogin.response.status, 403);
  const resetWhileSuspended = await request(`/api/admin/accounts/${invite.body.account.id}/reset-password`, { method: "POST" });
  assert.equal(resetWhileSuspended.response.status, 409);

  const reactivate = await request(`/api/admin/accounts/${invite.body.account.id}/reactivate`, { method: "POST" });
  assert.equal(reactivate.response.status, 200);
  assert.equal(reactivate.body.account.status, "active");
  const restored = await signIn({ email: "sam.driver@example.com", password: strongPassword });
  assert.equal(restored.response.status, 200);

  const me = await request("/api/session");
  const self = await request(`/api/admin/accounts/${me.body.user.id}/suspend`, { method: "POST", body: JSON.stringify({ reason: "oops" }) });
  assert.equal(self.response.status, 409);
});

test("password reset: forgot-password link and administrator-issued reset are single-use and hashed", async () => {
  const forgotUnknown = await request("/api/auth/forgot-password", { cookie: "", method: "POST", body: JSON.stringify({ email: "nobody@example.com" }) });
  assert.equal(forgotUnknown.response.status, 202);
  assert.equal(forgotUnknown.body.developmentResetUrl, undefined);

  const forgot = await request("/api/auth/forgot-password", { cookie: "", method: "POST", body: JSON.stringify({ email: "sam.driver@example.com" }) });
  assert.equal(forgot.response.status, 202);
  assert.ok(forgot.body.developmentResetUrl);
  const token = tokenFrom(forgot.body.developmentResetUrl, "resetToken");
  const stored = await db.query("SELECT token_hash FROM password_reset_tokens");
  assert.ok(stored.rows.every((row) => row.token_hash !== token));

  const newPassword = "Brand-New-Password-2027!";
  const reset = await request("/api/auth/reset-password", { cookie: "", method: "POST", body: JSON.stringify({ token, password: newPassword, confirmPassword: newPassword }) });
  assert.equal(reset.response.status, 200, JSON.stringify(reset.body));
  const reuse = await request("/api/auth/reset-password", { cookie: "", method: "POST", body: JSON.stringify({ token, password: newPassword, confirmPassword: newPassword }) });
  assert.equal(reuse.response.status, 400);
  assert.equal((await signIn({ email: "sam.driver@example.com", password: strongPassword })).response.status, 401);
  assert.equal((await signIn({ email: "sam.driver@example.com", password: newPassword })).response.status, 200);

  const accounts = await request("/api/admin/accounts");
  const account = accounts.body.accounts.find((item) => item.email === "sam.driver@example.com");
  const adminReset = await request(`/api/admin/accounts/${account.id}/reset-password`, { method: "POST" });
  assert.equal(adminReset.response.status, 200);
  assert.equal(adminReset.body.email.deliveryStatus, "Simulated");
  assert.ok(adminReset.body.resetUrl);
  const mailbox = await request("/api/admin/accounts/mailbox");
  assert.ok(mailbox.body.messages.some((item) => item.type === "password_reset" && item.recipient === "sam.driver@example.com"));
  const audit = await db.query("SELECT action FROM audit_events WHERE affected_user_id=$1 ORDER BY occurred_at", [account.id]);
  assert.ok(audit.rows.some((row) => row.action === "Password reset issued by administrator"));
  assert.ok(audit.rows.some((row) => row.action === "Password reset completed"));
  assert.ok(audit.rows.some((row) => row.action === "Account suspended"));
});

test("administrators can customize invitation and reset templates, which must keep the secure link", async () => {
  const invalid = await request("/api/admin/account-email-templates/invitation", { method: "PUT", body: JSON.stringify({ subject: "Hi", body: "No link here" }) });
  assert.equal(invalid.response.status, 400);
  const update = await request("/api/admin/account-email-templates/invitation", {
    method: "PUT",
    body: JSON.stringify({ subject: "Welcome to {{companyName}}, {{recipientName}}", body: "Activate here: {{activationLink}} ({{expiresInHours}}h)" })
  });
  assert.equal(update.response.status, 200);
  const preview = await request("/api/admin/account-email-templates/invitation/preview", { method: "POST", body: JSON.stringify({}) });
  assert.equal(preview.body.preview.subject, "Welcome to Delgado Logistics, Jason Taylor (Test)");
  assert.ok(preview.body.preview.body.includes("?activate="));

  const invite = await request("/api/admin/invitations", {
    method: "POST",
    body: JSON.stringify({ role: "driver", email: "template.driver@example.com", personnel: { employeeId: "DRV-INV-003", name: "Template Driver" } })
  });
  assert.equal(invite.response.status, 201);
  const mailbox = await request("/api/admin/accounts/mailbox");
  const message = mailbox.body.messages.find((item) => item.recipient === "template.driver@example.com");
  assert.equal(message.subject, "Welcome to Delgado Logistics, Template Driver");
  assert.ok(message.body.startsWith("Activate here: http"));

  // Non-admins cannot touch any account-management endpoint.
  const driverSession = await signIn({ email: "casey.driver@example.com", password: strongPassword });
  for (const [method, path] of [["GET", "/api/admin/accounts"], ["POST", "/api/admin/invitations"], ["PUT", "/api/admin/account-email-templates/invitation"], ["POST", `/api/admin/accounts/${invite.body.account.id}/suspend`]]) {
    const { response } = await request(path, { cookie: driverSession.cookie, method, ...(method === "GET" ? {} : { body: JSON.stringify({}) }) });
    assert.equal(response.status, 403, `${method} ${path}`);
  }
});
