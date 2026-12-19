import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createApp } from "../../server/app.js";
import { auditRecordKey, describeActivity, presentActivity } from "../../server/courses.js";
import { initializeDatabase } from "../../server/database.js";

let db;
let server;
let baseUrl;
let adminCookie;
const admin = { email: "admin@delgado.local", password: "local-only-change-me" };

async function request(path, { cookie = adminCookie, ...options } = {}) {
  const headers = new Headers(options.headers || {});
  if (cookie) headers.set("cookie", cookie);
  if (options.body && typeof options.body !== "string") options.body = JSON.stringify(options.body);
  if (options.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const response = await fetch(`${baseUrl}${path}`, { ...options, headers });
  const body = response.status === 204 ? null : await response.json();
  return { response, body };
}

async function signIn(credentials) {
  const { response } = await request("/api/auth/local", { cookie: "", method: "POST", body: credentials });
  return response.headers.getSetCookie().find((value) => value.startsWith("delgado_session=")).split(";")[0];
}

async function stats() {
  const { response, body } = await request("/api/admin/dashboard");
  assert.equal(response.status, 200);
  return body.stats;
}

async function directoryCounts() {
  const office = (await request("/api/office-employees")).body.employees;
  const drivers = (await request("/api/drivers")).body.drivers;
  const distinctActive = (records) => new Set(records.filter((r) => r.status === "Active").map((r) => r.employeeId.toUpperCase())).size;
  return { office: office.length, officeActive: distinctActive(office), drivers: drivers.length, driversActive: distinctActive(drivers) };
}

before(async () => {
  db = new PGlite();
  await initializeDatabase(db);
  server = createApp({ db, objectStore: null, staticPath: "/nonexistent-static-directory" }).listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  adminCookie = await signIn(admin);
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await db?.close();
});

test("Active Users counts come from the directory records and exclude administrators, inactive, deleted, and duplicate entries", async () => {
  // Seed state: one demo driver and one demo office employee, plus a standalone administrator account.
  const initial = await stats();
  const initialDirectory = await directoryCounts();
  assert.equal(initial.drivers, initialDirectory.driversActive);
  assert.equal(initial.officeEmployees, initialDirectory.officeActive);
  assert.equal(initial.activeUsers, initial.drivers + initial.officeEmployees);
  const adminAccounts = (await db.query("SELECT count(*)::int AS count FROM users WHERE role='admin'")).rows[0].count;
  assert.ok(adminAccounts >= 1, "a standalone administrator account exists");
  const accounts = (await db.query("SELECT count(*)::int AS count FROM users")).rows[0].count;
  assert.notEqual(initial.activeUsers, accounts, "Active Users must not be the number of login accounts");

  // Extra administrator accounts never change the personnel counts.
  await db.query("INSERT INTO users (id, email, role, password_hash) VALUES ($1, 'second-admin@delgado.local', 'admin', 'x')", [randomUUID()]);
  assert.equal((await stats()).activeUsers, initial.activeUsers);

  // Adding an active office employee is reflected immediately.
  const created = await request("/api/office-employees", { method: "POST", body: { employeeId: "OE-DASH-1", firstName: "Dana", lastName: "Rivera", email: "dana.rivera@example.com" } });
  assert.equal(created.response.status, 201);
  let current = await stats();
  assert.equal(current.officeEmployees, initial.officeEmployees + 1);
  assert.equal(current.activeUsers, initial.activeUsers + 1);

  // Inactive personnel appear in the directory but are not Active Users; the card reports them separately.
  const inactive = await request("/api/office-employees", { method: "POST", body: { employeeId: "OE-DASH-2", firstName: "Lee", lastName: "Park", status: "Inactive" } });
  assert.equal(inactive.response.status, 201);
  current = await stats();
  assert.equal(current.officeEmployees, initial.officeEmployees + 1);
  assert.equal(current.inactiveOfficeEmployees, 1);
  assert.equal(current.totalOfficeEmployees, initial.officeEmployees + 2);
  let directory = await directoryCounts();
  assert.equal(directory.office, current.totalOfficeEmployees, "directory shows active and inactive records");
  assert.equal(directory.officeActive, current.officeEmployees, "dashboard matches the directory's active records");

  // A case-variant duplicate of an existing employee ID counts once (legacy rows bypass API normalization).
  await db.query(
    "INSERT INTO office_employees (id, employee_id, first_name, last_name, employment_status) VALUES ($1, 'oe-dash-1', 'Dana', 'Rivera', 'Active')",
    [randomUUID()]
  );
  current = await stats();
  assert.equal(current.officeEmployees, initial.officeEmployees + 1, "duplicate employee IDs are counted once");
  directory = await directoryCounts();
  assert.equal(directory.officeActive, current.officeEmployees);

  // Editing status refreshes the count; deleting removes it. Legitimate accounts are never deleted by the count.
  const reactivated = await request(`/api/office-employees/${inactive.body.employee.id}`, { method: "PATCH", body: { status: "Active" } });
  assert.equal(reactivated.response.status, 200);
  assert.equal((await stats()).officeEmployees, initial.officeEmployees + 2);
  const removed = await request(`/api/office-employees/${inactive.body.employee.id}`, { method: "DELETE" });
  assert.equal(removed.response.status, 204);
  assert.equal((await stats()).officeEmployees, initial.officeEmployees + 1);

  // Soft-deleted (retired) drivers are excluded from both the Drivers page and the dashboard.
  const driver = await request("/api/drivers", { method: "POST", body: { name: "Pat Quinn", employeeId: "DRV-DASH-1" } });
  assert.equal(driver.response.status, 201);
  assert.equal((await stats()).drivers, initial.drivers + 1);
  await db.query("UPDATE drivers SET deleted_at=now() WHERE id=$1", [driver.body.driver.id]);
  current = await stats();
  directory = await directoryCounts();
  assert.equal(current.drivers, initial.drivers);
  assert.equal(current.drivers, directory.driversActive);
  assert.equal(current.totalDrivers, directory.drivers);
  assert.equal((await db.query("SELECT count(*)::int AS count FROM users")).rows[0].count, accounts + 1, "no user accounts were deleted");
});

test("recent activity shows readable descriptions and people instead of UUIDs while keeping the raw audit values", async () => {
  const adminUser = (await db.query("SELECT id, email FROM users WHERE lower(email)=lower($1)", [admin.email])).rows[0];
  const logout = await request("/api/audit-log", { method: "POST", body: { eventType: "logout", userId: adminUser.id, userRole: "admin" } });
  assert.equal(logout.response.status, 204);
  const stored = (await db.query("SELECT actor_name, affected_record FROM audit_events WHERE action='user_logout' ORDER BY occurred_at DESC LIMIT 1")).rows[0];
  assert.equal(stored.actor_name, adminUser.id, "the audit row itself still stores the raw identifier");
  assert.equal(stored.affected_record, `user:${adminUser.id}`);

  const { recentActivity } = await stats();
  const item = recentActivity.find((entry) => entry.action === "user_logout");
  assert.ok(item, "session events appear in recent activity");
  assert.equal(item.description, "User logged out");
  assert.equal(item.actor, adminUser.email);
  assert.equal(item.detail, adminUser.email, "actor and subject are the same person, shown once");
  assert.equal(item.subject, null);
  assert.ok(!item.detail.includes(adminUser.id), "no raw UUID in the displayed detail");
  assert.equal(item.affectedRecord, `user:${adminUser.id}`, "original audit record reference is retained");
  assert.equal(item.actorId, adminUser.id);
  assert.equal(item.actorName, adminUser.id);

  // Administrative changes resolve the affected record to the employee's name.
  const employee = (await request("/api/office-employees")).body.employees.find((entry) => entry.employeeId === "OE-DASH-1");
  await request(`/api/office-employees/${employee.id}`, { method: "PATCH", body: { jobTitle: "Dispatcher" } });
  const modified = (await stats()).recentActivity.find((entry) => entry.action === "Office employee modified");
  assert.ok(modified);
  assert.equal(modified.description, "Office employee modified");
  assert.equal(modified.subject, "Dana Rivera");
  assert.equal(modified.detail, `${adminUser.email} · Dana Rivera`);
  assert.equal(modified.affectedRecord, employee.id);
  assert.ok(recentActivity.length <= 10);

  // Deleted records can no longer be joined by id, so the audit snapshot supplies the name instead of a UUID.
  const temporary = await request("/api/office-employees", { method: "POST", body: { employeeId: "OE-DASH-DEL", firstName: "Robin", lastName: "Ortiz" } });
  await request(`/api/office-employees/${temporary.body.employee.id}`, { method: "DELETE" });
  const deleted = (await stats()).recentActivity.find((entry) => entry.action === "Office employee deleted");
  assert.ok(deleted);
  assert.equal(deleted.detail, `${adminUser.email} · Robin Ortiz`);
  assert.equal(deleted.affectedRecord, temporary.body.employee.id);

  const snapshotOnly = presentActivity({ id: "e4", occurred_at: "2026-01-01T00:00:00Z", actor_id: "a1", actor_name: "admin@delgado.local", action: "Driver deleted", affected_record: "0d3ecbca-20f2-428b-939e-e28047c6481e", previous_values: JSON.stringify({ name: "Avery Morgan" }) });
  assert.equal(snapshotOnly.detail, "admin@delgado.local · Avery Morgan");
});

test("activity presentation rules: event codes become sentences and unresolved identifiers are kept rather than invented", () => {
  assert.equal(describeActivity("user_logout"), "User logged out");
  assert.equal(describeActivity("user_login"), "User logged in");
  assert.equal(describeActivity("inactivity_timeout"), "User logged out after inactivity");
  assert.equal(describeActivity("password_policy_updated"), "Password policy updated");
  assert.equal(describeActivity("Course archived"), "Course archived");
  assert.equal(describeActivity(""), "Activity recorded");
  assert.equal(auditRecordKey("user:abc-123"), "abc-123");
  assert.equal(auditRecordKey("COURSE-001"), "COURSE-001");

  const uuid = "0d3ecbca-20f2-428b-939e-e28047c6481e";
  const unresolved = presentActivity({ id: "e1", occurred_at: "2026-01-01T00:00:00Z", actor_id: uuid, actor_name: uuid, action: "user_logout", affected_record: `user:${uuid}`, affected_user_id: uuid });
  assert.equal(unresolved.actor, uuid, "an unknown account falls back to the recorded value");
  assert.equal(unresolved.detail, uuid);
  assert.equal(unresolved.affectedRecord, `user:${uuid}`);

  const driverEvent = presentActivity({ id: "e2", occurred_at: "2026-01-01T00:00:00Z", actor_id: "a1", actor_name: "admin@delgado.local", actor_email: "admin@delgado.local", action: "Driver modified", affected_record: "DRV-101", record_driver_name: "Avery Morgan" });
  assert.equal(driverEvent.detail, "admin@delgado.local · Avery Morgan");
  assert.equal(driverEvent.subject, "Avery Morgan");

  const systemEvent = presentActivity({ id: "e3", occurred_at: "2026-01-01T00:00:00Z", actor_id: null, actor_name: "System", action: "Reminder sent", affected_record: "NOTIF-1" });
  assert.equal(systemEvent.detail, "System · NOTIF-1");
});
