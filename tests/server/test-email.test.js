// Manually triggered test emails must be unmistakable as tests and must never create driver records,
// course assignments, or training history. Runs the real Express app against in-process PGlite with
// email delivery disabled, so nothing is ever handed to Amazon SES.
import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createApp } from "../../server/app.js";
import { initializeDatabase } from "../../server/database.js";
import { TEST_EMAIL_DISCLAIMER } from "../../server/training-notifications.js";

let db, server, baseUrl, developer;
const password = "local-only-change-me";
const recordTables = ["drivers", "office_employees", "training_assignments", "test_attempts", "course_progress", "notification_reminders", "learner_challenge_completions"];

async function request(path, { cookie = "", method = "GET", body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { cookie, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  return { response, body: response.status === 204 ? null : await response.json().catch(() => null) };
}

async function login(email) {
  const { response, body } = await request("/api/auth/local", { method: "POST", body: { email, password } });
  assert.equal(response.status, 200, JSON.stringify(body));
  return response.headers.getSetCookie().find((value) => value.startsWith("delgado_session=")).split(";")[0];
}

async function recordCounts() {
  const counts = {};
  for (const table of recordTables) counts[table] = Number((await db.query(`SELECT count(*)::int AS count FROM ${table}`)).rows[0].count);
  return counts;
}

before(async () => {
  db = new PGlite();
  await initializeDatabase(db);
  server = createApp({ db, objectStore: null, staticPath: "/nonexistent-static-directory" }).listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  developer = await login("admin@delgado.local");
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await db?.close();
});

test("the default test email is prefixed, carries the disclaimer, and only records a simulated outbox row", async () => {
  const before = await recordCounts();
  const { response, body } = await request("/api/notifications/test", { cookie: developer, method: "POST", body: { recipient: "qa@example.com" } });
  assert.equal(response.status, 201, JSON.stringify(body));
  assert.equal(body.notification.subject, "[TEST EMAIL] Delgado Logistics: Test email");
  assert.ok(body.notification.body.startsWith(`${TEST_EMAIL_DISCLAIMER}\n\n`));
  assert.equal(body.notification.deliveryStatus, "Simulated", "no live SES delivery during tests");
  assert.equal(body.notification.messageId, null);
  assert.deepEqual(await recordCounts(), before, "no driver, assignment, or training history records are created");

  const outbox = (await db.query("SELECT * FROM notification_outbox WHERE recipient='qa@example.com'")).rows;
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].notification_type, "test");
  assert.equal(outbox[0].driver_id, null);
  assert.equal(outbox[0].office_employee_id, null);
  assert.equal(outbox[0].course_id, null);
  assert.equal(outbox[0].subject, body.notification.subject);
});

test("a templated test email renders the fictional recipient and MM/DD/YYYY sample dates without touching production templates", async () => {
  const created = await request("/api/notification-templates", {
    cookie: developer, method: "POST",
    body: { name: "Assignment notice", notificationType: "assignment", enabled: true,
      subject: "{{companyName}}: {{courseName}} assigned to {{driverName}}",
      body: "Hello {{driverName}}, {{courseName}} was assigned {{assignmentDate}} and is due {{dueDate}}. {{lmsLoginLink}}" }
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.body));
  const template = created.body.template;
  const before = await recordCounts();

  const { response, body } = await request("/api/notifications/test", { cookie: developer, method: "POST", body: { recipient: "qa2@example.com", templateId: template.id } });
  assert.equal(response.status, 201, JSON.stringify(body));
  assert.equal(body.notification.subject, "[TEST EMAIL] Delgado Logistics: Driver Safety Orientation assigned to Jason Taylor (Test)");
  assert.ok(body.notification.body.startsWith(TEST_EMAIL_DISCLAIMER));
  assert.match(body.notification.body, /Hello Jason Taylor \(Test\), Driver Safety Orientation was assigned \d{2}\/\d{2}\/\d{4} and is due 01\/31\/2027\./);
  assert.doesNotMatch(body.notification.body, /Morgan Test Driver|\d{4}-\d{2}-\d{2}/);
  assert.deepEqual(await recordCounts(), before);

  // The stored production template is untouched by the test-email markers.
  const stored = (await db.query("SELECT subject, body FROM notification_templates WHERE id=$1", [template.id])).rows[0];
  assert.equal(stored.subject, "{{companyName}}: {{courseName}} assigned to {{driverName}}");
  assert.doesNotMatch(stored.subject + stored.body, /TEST EMAIL|Jason Taylor/);

  // Template previews share the sample recipient and date format but are not prefixed (they are not emails).
  const preview = await request(`/api/notification-templates/${template.id}/preview`, { cookie: developer, method: "POST", body: {} });
  assert.equal(preview.response.status, 200);
  assert.equal(preview.body.preview.subject, "Delgado Logistics: Hours of Service Essentials assigned to Jason Taylor (Test)");
  assert.match(preview.body.preview.body, /assigned \d{2}\/\d{2}\/\d{4} and is due 01\/31\/2027/);
  assert.deepEqual(preview.body.placeholders, ["{{driverName}}", "{{courseName}}", "{{assignmentDate}}", "{{dueDate}}", "{{companyName}}", "{{lmsLink}}", "{{lmsLoginLink}}"]);
  const overridden = await request(`/api/notification-templates/${template.id}/preview`, { cookie: developer, method: "POST", body: { driverName: "Alex Driver", dueDate: "02/01/2027" } });
  assert.match(overridden.body.preview.subject, /Alex Driver/);
  assert.match(overridden.body.preview.body, /due 02\/01\/2027/);
});

test("test emails are audited and rejected for invalid recipients or non-developers", async () => {
  const invalid = await request("/api/notifications/test", { cookie: developer, method: "POST", body: { recipient: "not-an-email" } });
  assert.equal(invalid.response.status, 400);
  const driver = await login("driver@delgado.local");
  const denied = await request("/api/notifications/test", { cookie: driver, method: "POST", body: { recipient: "qa@example.com" } });
  assert.equal(denied.response.status, 403);
  const audit = (await db.query("SELECT * FROM audit_events WHERE action='Test email' AND affected_record='qa@example.com'")).rows;
  assert.equal(audit.length, 1);
});
