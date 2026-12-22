import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createApp } from "../../server/app.js";
import { initializeDatabase } from "../../server/database.js";
import { bootstrapDeveloper } from "../../server/staff-access.js";

let db, server, baseUrl, developer, employee, driver;
const password = "local-only-change-me";

async function request(path, cookie = "", method = "GET", payload) {
  const response = await fetch(baseUrl + path, {
    method,
    headers: { cookie, ...(payload === undefined ? {} : { "content-type": "application/json" }) },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) })
  });
  return { response, body: response.status === 204 ? null : await response.json() };
}
async function login(email) {
  const { response, body } = await request("/api/auth/local", "", "POST", { email, password });
  assert.equal(response.status, 200, JSON.stringify(body));
  return response.headers.getSetCookie().find(value => value.startsWith("delgado_session=")).split(";")[0];
}
async function expectStatus(path, cookie, expected, method = "GET", payload) {
  const result = await request(path, cookie, method, payload);
  assert.equal(result.response.status, expected, method + " " + path + ": " + JSON.stringify(result.body));
  return result.body;
}
before(async () => {
  db = new PGlite();
  await initializeDatabase(db);
  server = createApp({ db, objectStore: null, staticPath: "/nonexistent-static-directory" }).listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = "http://127.0.0.1:" + server.address().port;
  developer = await login("admin@delgado.local");
  employee = await login("office@delgado.local");
  driver = await login("driver@delgado.local");
});
after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await db?.close();
});

test("office Administrator keeps identity and personal training; direct developer routes are denied; revoke takes effect in same session", async () => {
  const owner = (await expectStatus("/api/session", developer, 200)).user;
  assert.equal(owner.staffAccess, "developer");
  await expectStatus("/api/developer/diagnostics", developer, 200);
  const before = (await expectStatus("/api/session", employee, 200)).user;
  assert.equal(before.staffAccess, "none");
  await expectStatus("/api/admin/dashboard", employee, 403);
  await expectStatus("/api/admin/dashboard", driver, 403);
  const grantPath = "/api/admin/accounts/" + before.id + "/staff-access";
  await expectStatus(grantPath, employee, 403, "PATCH", { access: "admin" });
  await expectStatus(grantPath, developer, 400, "PATCH", { access: "developer" });
  try {
    await expectStatus(grantPath, developer, 200, "PATCH", { access: "admin" });
    const promoted = (await expectStatus("/api/session", employee, 200)).user;
    assert.equal(promoted.staffAccess, "admin");
    assert.equal(promoted.role, "office_employee");
    assert.equal(promoted.id, before.id);
    assert.equal(promoted.officeEmployeeId, before.officeEmployeeId);
    for (const path of ["/api/admin/dashboard", "/api/drivers", "/api/office-employees", "/api/training-assignments", "/api/assignable-tests", "/api/my/courses"]) {
      await expectStatus(path, employee, 200);
    }
    for (const path of ["/api/courses", "/api/tests", "/api/question-banks", "/api/questions", "/api/admin/accounts", "/api/audit-events", "/api/notification-settings", "/api/notification-templates", "/api/developer/diagnostics"]) {
      await expectStatus(path, employee, 403);
    }
    await expectStatus("/api/courses", employee, 403, "POST", { title: "Not permitted" });
    await expectStatus(grantPath, employee, 403, "PATCH", { access: "none" });

    // A restricted administrator sees only published assessment metadata and cannot assign drafts.
    const testId = randomUUID();
    const draftId = randomUUID();
    for (const [id, published] of [[testId, true], [draftId, false]]) {
      await db.query("INSERT INTO tests (id,title,bank_ids,multiple_choice_count,true_false_count,passing_score,max_attempts,published,created_by) VALUES ($1,$2,'[]',1,0,80,3,$3,$4)", [id, "Role assignment test", published, owner.id]);
    }
    const catalog = (await expectStatus("/api/assignable-tests", employee, 200)).tests;
    assert.ok(catalog.some(item => item.id === testId));
    assert.ok(!catalog.some(item => item.id === draftId));
    const input = { officeEmployeeId: before.officeEmployeeId, testId: draftId, dueDate: "2030-01-31" };
    await expectStatus("/api/training-assignments", employee, 400, "POST", input);
    const { assignment } = await expectStatus("/api/training-assignments", employee, 201, "POST", { ...input, testId });
    await expectStatus("/api/training-assignments/" + assignment.id + "/cancel", employee, 204, "POST");
    const persisted = (await db.query("SELECT status FROM training_assignments WHERE id=$1", [assignment.id])).rows[0];
    assert.equal(persisted.status, "Canceled");
    await expectStatus("/api/training-assignments/" + assignment.id + "/cancel", employee, 409, "POST");
  } finally {
    await expectStatus(grantPath, developer, 200, "PATCH", { access: "none" });
  }
  assert.equal((await expectStatus("/api/session", employee, 200)).user.staffAccess, "none");
  await expectStatus("/api/admin/dashboard", employee, 403);
  await expectStatus("/api/my/courses", employee, 200);
});

test("Cognito bootstrap preserves identity, grants once, audits, and rejects a second Developer", async () => {
  const isolated = new PGlite();
  try {
    await initializeDatabase(isolated, { authMode: "cognito" });
    await isolated.query("INSERT INTO users (id,email,role,cognito_sub) VALUES ('owner','owner@example.com','admin','owner-sub'),('other','other@example.com','admin','other-sub')");
    assert.equal(await bootstrapDeveloper(isolated, "owner@example.com"), true);
    assert.equal(await bootstrapDeveloper(isolated, "OWNER@example.com"), false);
    const owner = (await isolated.query("SELECT id,role,cognito_sub,staff_access FROM users WHERE id='owner'")).rows[0];
    assert.deepEqual(owner, { id: "owner", role: "admin", cognito_sub: "owner-sub", staff_access: "developer" });
    assert.equal((await isolated.query("SELECT count(*)::int AS count FROM audit_events WHERE action='Developer access bootstrapped'")).rows[0].count, 1);
    await assert.rejects(bootstrapDeveloper(isolated, "other@example.com"), /already exists/);
  } finally {
    await isolated.close();
  }
});
