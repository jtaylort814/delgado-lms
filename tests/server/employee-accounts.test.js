import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createApp } from "../../server/app.js";
import { config } from "../../server/config.js";
import { initializeDatabase, seedDemoAccounts } from "../../server/database.js";
import { temporaryPassword } from "../../server/employee-accounts.js";
import { validatePassword } from "../../server/account-management.js";

let db;
let server;
let baseUrl;
let adminCookie;
const admin = { email: "admin@delgado.local", password: "local-only-change-me" };

async function request(path, { cookie = adminCookie, ...options } = {}) {
  const headers = new Headers(options.headers || {});
  if (cookie) headers.set("cookie", cookie);
  if (options.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const response = await fetch(`${baseUrl}${path}`, { ...options, headers });
  const body = response.status === 204 ? null : await response.json().catch(() => null);
  return { response, body };
}

async function signIn(credentials) {
  const { response, body } = await request("/api/auth/local", { cookie: "", method: "POST", body: JSON.stringify(credentials) });
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith("delgado_session="))?.split(";")[0] || "";
  return { response, body, cookie };
}

async function createPublishedCourse(title) {
  const result = await request("/api/courses", { method: "POST", body: JSON.stringify({ title, questionCount: 1 }) });
  assert.equal(result.response.status, 201, JSON.stringify(result.body));
  const course = result.body.course;
  const question = await request(`/api/question-banks/${course.questionBankId}/questions`, {
    method: "POST", body: JSON.stringify({ prompt: "Is this training required?", type: "true-false", correctAnswer: 0 })
  });
  assert.equal(question.response.status, 201, JSON.stringify(question.body));
  const published = await request(`/api/courses/${course.id}/publish`, { method: "POST" });
  assert.equal(published.response.status, 200, JSON.stringify(published.body));
  return course;
}

before(async () => {
  db = new PGlite();
  await initializeDatabase(db);
  server = createApp({ db, staticPath: "/nonexistent-static-directory" }).listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  adminCookie = (await signIn(admin)).cookie;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await db?.close();
});

test("the demo driver login is re-linked to the existing Avery Morgan (DRV-101) record without duplicating records or losing assignments", async () => {
  // Existing demo personnel (as imported from the prototype) plus an assignment for each, before the re-link.
  await db.query("INSERT INTO drivers (id, employee_id, name, status) VALUES ('DRV-101', 'DRV-101', 'Avery Morgan', 'Active') ON CONFLICT (id) DO NOTHING");
  const course = await createPublishedCourse("Link Check");
  for (const driverId of ["DRV-LOCAL", "DRV-101"]) {
    const assigned = await request("/api/training-assignments", { method: "POST", body: JSON.stringify({ driverId, testId: course.testId, dueDate: "2030-01-31" }) });
    assert.equal(assigned.response.status, 201, JSON.stringify(assigned.body));
  }
  const driversBefore = (await db.query("SELECT count(*)::int AS total FROM drivers")).rows[0].total;
  const original = { id: config.localDriverId, name: config.localDriverName };
  try {
    config.localDriverId = "DRV-101";
    config.localDriverName = "Avery Morgan";
    const linked = await seedDemoAccounts(db);
    assert.equal(linked.driverRecordId, "DRV-101");
    const user = (await db.query("SELECT driver_id, username FROM users WHERE lower(email)='driver@delgado.local'")).rows[0];
    assert.equal(user.driver_id, "DRV-101");
    assert.equal(user.username, "DRV-101", "the employee ID becomes the demo driver's username");
    assert.equal((await db.query("SELECT count(*)::int AS total FROM drivers")).rows[0].total, driversBefore, "no duplicate driver record");
    assert.equal((await db.query("SELECT name FROM drivers WHERE id='DRV-101'")).rows[0].name, "Avery Morgan", "existing record untouched");
    assert.equal((await db.query("SELECT count(*)::int AS total FROM training_assignments WHERE driver_id='DRV-LOCAL'")).rows[0].total, 1, "old demo record and its assignment preserved");
    assert.equal((await db.query("SELECT count(*)::int AS total FROM drivers WHERE id='DRV-LOCAL'")).rows[0].total, 1);

    // The driver portal now shows Avery Morgan's assignments only; the username works for sign-in.
    const session = await signIn({ email: "DRV-101", password: "local-only-change-me" });
    assert.equal(session.response.status, 200, JSON.stringify(session.body));
    assert.equal(session.body.user.driverId, "DRV-101");
    const mine = await request("/api/my/courses", { cookie: session.cookie });
    assert.equal(mine.body.courses.length, 1);
    assert.equal((await request("/api/session", { cookie: session.cookie })).body.user.displayName, "Avery Morgan");
    // Re-running the seed is idempotent.
    await seedDemoAccounts(db);
    assert.equal((await db.query("SELECT count(*)::int AS total FROM users WHERE role='driver'")).rows[0].total, 1);
  } finally {
    config.localDriverId = original.id;
    config.localDriverName = original.name;
    await seedDemoAccounts(db);
  }
  assert.equal((await db.query("SELECT driver_id FROM users WHERE lower(email)='driver@delgado.local'")).rows[0].driver_id, "DRV-LOCAL");
});

test("the demo office login reuses an existing office employee record and only creates a sample when none exists", async () => {
  const original = config.localOfficeEmployeeId;
  try {
    const withRecord = new PGlite();
    await withRecord.exec(await (await import("node:fs/promises")).readFile(new URL("../../server/schema.sql", import.meta.url), "utf8"));
    await withRecord.query("INSERT INTO office_employees (id, employee_id, first_name, last_name, email, department) VALUES ('EMP-101', 'EMP-101', 'Sam', 'Taylor', 'sam.taylor@example.com', 'Operations')");
    config.localOfficeEmployeeId = "";
    const linked = await seedDemoAccounts(withRecord);
    assert.equal(linked.officeRecordId, "EMP-101", "existing record is linked");
    assert.equal((await withRecord.query("SELECT count(*)::int AS total FROM office_employees")).rows[0].total, 1, "no sample record created");
    assert.equal((await withRecord.query("SELECT office_employee_id, username FROM users WHERE role='office_employee'")).rows[0].office_employee_id, "EMP-101");
    await withRecord.close();

    const empty = new PGlite();
    await empty.exec(await (await import("node:fs/promises")).readFile(new URL("../../server/schema.sql", import.meta.url), "utf8"));
    const created = await seedDemoAccounts(empty);
    assert.equal(created.officeRecordId, "OFFICE-LOCAL", "sample record only when the database has none");
    assert.equal((await empty.query("SELECT first_name FROM office_employees WHERE id='OFFICE-LOCAL'")).rows[0].first_name, "Demo");
    await empty.close();
  } finally {
    config.localOfficeEmployeeId = original;
  }
});

test("temporary passwords are random, unique, and satisfy the password policy", () => {
  const generated = new Set(Array.from({ length: 50 }, () => temporaryPassword()));
  assert.equal(generated.size, 50);
  for (const password of generated) {
    assert.equal(password.length, 16);
    assert.deepEqual(validatePassword(password), { valid: true, errors: [] });
  }
});

test("administrators provision individual employee logins (employee ID username, hashed temporary password, forced change) and employees see only their own records", async () => {
  await db.query("INSERT INTO drivers (id, employee_id, name, status, email) VALUES ('DRV-204', 'DRV-204', 'Jordan Lee', 'Active', ''), ('DRV-427', 'DRV-427', 'Riley Davis', 'Inactive', '') ON CONFLICT (id) DO NOTHING");
  await db.query("INSERT INTO office_employees (id, employee_id, first_name, last_name, email, department) VALUES ('EMP-102', 'EMP-102', 'Morgan', 'Patel', 'morgan.patel@example.com', 'Safety') ON CONFLICT (id) DO NOTHING");

  // Employees cannot provision; administrators can.
  const driverSession = await signIn({ email: "driver@delgado.local", password: "local-only-change-me" });
  assert.equal((await request("/api/admin/employee-accounts/provision", { cookie: driverSession.cookie, method: "POST" })).response.status, 403);
  const provisioned = await request("/api/admin/employee-accounts/provision", { method: "POST" });
  assert.equal(provisioned.response.status, 201, JSON.stringify(provisioned.body));
  const { summary } = provisioned.body;
  const byId = Object.fromEntries(summary.created.map((item) => [item.employeeId, item]));
  assert.deepEqual(Object.keys(byId).sort(), ["DRV-101", "DRV-204", "DRV-427", "EMP-102"]);
  assert.ok(summary.unchanged.some((item) => item.employeeId === "DRV-LOCAL"), "the demo driver's existing login is reused, not duplicated");
  assert.ok(summary.unchanged.some((item) => item.employeeId === "OFFICE-LOCAL"));
  assert.equal(byId["DRV-204"].username, "DRV-204");
  assert.equal(byId["DRV-204"].role, "driver");
  assert.equal(byId["EMP-102"].role, "office_employee");
  assert.equal(byId["EMP-102"].email, "morgan.patel@example.com", "the record's email is reused");
  assert.match(byId["DRV-204"].email, /^drv-204@employees\.delgado\.local$/, "records without an email get a local placeholder");
  assert.equal(byId["DRV-427"].status, "suspended", "inactive personnel receive a suspended login");
  for (const item of Object.values(byId)) assert.deepEqual(validatePassword(item.temporaryPassword), { valid: true, errors: [] });
  const stored = (await db.query("SELECT username, password_hash, account_status, driver_id, office_employee_id, role FROM users WHERE username='DRV-204'")).rows[0];
  assert.notEqual(stored.password_hash, byId["DRV-204"].temporaryPassword);
  assert.match(stored.password_hash, /^[0-9a-f-]{36}:[0-9a-f]{128}$/, "scrypt salt:hash, never plaintext");
  assert.equal(stored.account_status, "requires_password_change");
  assert.equal(stored.driver_id, "DRV-204");
  assert.equal(stored.role, "driver");
  assert.equal((await db.query("SELECT office_employee_id FROM users WHERE username='EMP-102'")).rows[0].office_employee_id, "EMP-102");

  // Idempotent: running again creates nothing new.
  const again = await request("/api/admin/employee-accounts/provision", { method: "POST" });
  assert.equal(again.body.summary.created.length, 0);
  assert.equal((await db.query("SELECT count(*)::int AS total FROM users WHERE username='DRV-204'")).rows[0].total, 1);

  // Assign training to two different drivers, then sign in as one of them with the employee ID.
  const course = await createPublishedCourse("Isolation Check");
  const jordan = (await request("/api/training-assignments", { method: "POST", body: JSON.stringify({ driverId: "DRV-204", testId: course.testId, dueDate: "2030-02-01" }) })).body.assignment;
  const avery = (await request("/api/training-assignments", { method: "POST", body: JSON.stringify({ driverId: "DRV-101", testId: course.testId, dueDate: "2030-02-01" }) })).body.assignment;

  const wrong = await signIn({ email: "DRV-204", password: "not-the-temporary-password" });
  assert.equal(wrong.response.status, 401);
  const first = await signIn({ email: "drv-204", password: byId["DRV-204"].temporaryPassword });
  assert.equal(first.response.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.user.mustChangePassword, true);
  assert.equal(first.body.user.username, "DRV-204");
  // Until the temporary password is replaced, only the password change (and session/logout) routes work.
  const blocked = await request("/api/my/courses", { cookie: first.cookie });
  assert.equal(blocked.response.status, 403);
  assert.match(blocked.body.error, /temporary password/);
  const weak = await request("/api/auth/change-password", { cookie: first.cookie, method: "POST", body: JSON.stringify({ currentPassword: byId["DRV-204"].temporaryPassword, newPassword: "short" }) });
  assert.equal(weak.response.status, 400);
  const changed = await request("/api/auth/change-password", { cookie: first.cookie, method: "POST", body: JSON.stringify({ currentPassword: byId["DRV-204"].temporaryPassword, newPassword: "Jordan-Lee-Secure-2030!" }) });
  assert.equal(changed.response.status, 200, JSON.stringify(changed.body));
  assert.equal(changed.body.user.mustChangePassword, false);
  assert.equal((await request("/api/session", { cookie: first.cookie })).body.user.mustChangePassword, false);

  // Data isolation: Jordan sees only Jordan's assignment, cannot read Avery's, and admin data stays admin-only.
  const mine = await request("/api/my/courses", { cookie: first.cookie });
  assert.equal(mine.response.status, 200);
  assert.deepEqual(mine.body.courses.map((item) => item.assignmentId), [jordan.id]);
  assert.equal((await request(`/api/my/courses/${avery.id}`, { cookie: first.cookie })).response.status, 404);
  assert.equal((await request("/api/training-assignments", { cookie: first.cookie })).response.status, 403);
  assert.equal((await request("/api/drivers", { cookie: first.cookie })).response.status, 403);
  // The temporary password no longer works; the new one does, and the old demo logins are unaffected.
  assert.equal((await signIn({ email: "DRV-204", password: byId["DRV-204"].temporaryPassword })).response.status, 401);
  assert.equal((await signIn({ email: "DRV-204", password: "Jordan-Lee-Secure-2030!" })).response.status, 200);
  assert.equal((await signIn(admin)).response.status, 200);
  assert.equal((await signIn({ email: "DRV-427", password: byId["DRV-427"].temporaryPassword })).response.status, 403, "inactive personnel login is suspended");

  // Administrator views reflect the new logins.
  const accounts = (await request("/api/admin/accounts")).body;
  assert.equal(accounts.employeeLogins, true);
  const listed = accounts.accounts.find((item) => item.username === "DRV-204");
  assert.equal(listed.status, "active");
  assert.equal(listed.personnelId, "DRV-204");
  const audit = await db.query("SELECT count(*)::int AS total FROM audit_events WHERE action IN ('Employee login created', 'Employee logins provisioned')");
  assert.ok(audit.rows[0].total >= 5);
});

test("administrators issue temporary passwords that invalidate the old password and force a change; the feature is unavailable in production", async () => {
  const target = (await db.query("SELECT id, email FROM users WHERE username='EMP-102'")).rows[0];
  const driverSession = await signIn({ email: "driver@delgado.local", password: "local-only-change-me" });
  assert.equal((await request(`/api/admin/accounts/${target.id}/temporary-password`, { cookie: driverSession.cookie, method: "POST" })).response.status, 403);
  const self = (await db.query("SELECT id FROM users WHERE lower(email)='admin@delgado.local'")).rows[0];
  assert.equal((await request(`/api/admin/accounts/${self.id}/temporary-password`, { method: "POST" })).response.status, 409);

  const issued = await request(`/api/admin/accounts/${target.id}/temporary-password`, { method: "POST" });
  assert.equal(issued.response.status, 200, JSON.stringify(issued.body));
  const { credentials } = issued.body;
  assert.equal(credentials.username, "EMP-102");
  assert.deepEqual(validatePassword(credentials.temporaryPassword), { valid: true, errors: [] });
  const hash = (await db.query("SELECT password_hash, account_status FROM users WHERE id=$1", [target.id])).rows[0];
  assert.notEqual(hash.password_hash, credentials.temporaryPassword);
  assert.equal(hash.account_status, "requires_password_change");
  const session = await signIn({ email: "EMP-102", password: credentials.temporaryPassword });
  assert.equal(session.response.status, 200);
  assert.equal(session.body.user.mustChangePassword, true);
  assert.equal(session.body.user.officeEmployeeId, "EMP-102");
  // Issuing again replaces the previous temporary password.
  const reissued = await request(`/api/admin/accounts/${target.id}/temporary-password`, { method: "POST" });
  assert.equal((await signIn({ email: "EMP-102", password: credentials.temporaryPassword })).response.status, 401);
  assert.equal((await signIn({ email: "EMP-102", password: reissued.body.credentials.temporaryPassword })).response.status, 200);
  assert.equal((await db.query("SELECT count(*)::int AS total FROM audit_events WHERE action='Temporary password issued' AND affected_user_id=$1", [target.id])).rows[0].total, 2);

  const originalFlag = config.demoAccountsEnabled;
  try {
    config.demoAccountsEnabled = false;
    const disabled = await request("/api/admin/employee-accounts/provision", { method: "POST" });
    assert.equal(disabled.response.status, 404);
    assert.equal((await request("/api/admin/accounts")).body.employeeLogins, false);
  } finally {
    config.demoAccountsEnabled = originalFlag;
  }
});
