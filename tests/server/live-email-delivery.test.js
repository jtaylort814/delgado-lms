import test from "node:test";
import assert from "node:assert/strict";
import {
  canRetryTraining, deadlineForDate, reminderDates, retryTrainingEmail,
  queueAssignmentEmail, renderTestEmail, sampleDate, sendTrainingEmail,
  SAMPLE_RECIPIENT_NAME, TEST_EMAIL_DISCLAIMER, TEST_EMAIL_SUBJECT_PREFIX
} from "../../server/training-notifications.js";

// A deliberately narrow fake database exercises the email state machine without
// live credentials or outbound calls. The application's PostgreSQL and E2E suites
// should also be run before deployment.
class MailDatabase {
  constructor(assignment = null) { this.rows = []; this.assignment = assignment; }
  async query(sql, params = []) {
    if (sql.includes("FROM training_assignments ta JOIN tests")) return { rows: this.assignment ? [this.assignment] : [] };
    if (sql.includes("FROM notification_settings")) return { rows: [{ enabled: true }] };
    if (sql.includes("FROM notification_templates")) return { rows: [{ subject: "Assigned: {{courseName}}", body: "Hello {{driverName}}. Due {{dueDate}}." }] };
    if (sql.includes("INSERT INTO notification_outbox")) {
      const [id, notification_type, driver_id, office_employee_id, course_id, recipient, subject, body, delivery_status, notification_key] = params;
      if (this.rows.some(row => row.notification_key === notification_key)) return { rows: [] };
      const row = { id, notification_type, driver_id, office_employee_id, course_id, recipient, subject, body, delivery_status, notification_key, attempts: 1, created_at: new Date(), last_error: "", sent_at: null };
      this.rows.push(row);
      return { rows: [{ ...row }] };
    }
    if (sql.includes("WHERE notification_key=$1")) return { rows: this.rows.filter(row => row.notification_key === params[0]).map(row => ({ ...row })) };
    if (sql.includes("SELECT * FROM notification_outbox WHERE id=$1")) return { rows: this.rows.filter(row => row.id === params[0]).map(row => ({ ...row })) };
    if (sql.includes("UPDATE notification_outbox") && sql.includes(" WHERE id=$1 AND delivery_status='Failed'")) {
      const row = this.rows.find(row => row.id === params[0] && row.delivery_status === "Failed");
      if (!row) return { rows: [] };
      Object.assign(row, { delivery_status: "Sending", attempts: row.attempts + 1, last_error: "", sent_at: null, ses_message_id: null });
      return { rows: [{ ...row }] };
    }
    if (sql.includes("UPDATE notification_outbox") && sql.includes("delivery_status='Sending' RETURNING")) {
      const row = this.rows.find(row => row.id === params[0] && row.delivery_status === "Sending");
      if (!row) return { rows: [] };
      Object.assign(row, { delivery_status: params[1], last_error: params[2], ses_message_id: params[3], sent_at: params[1] === "Sent" ? new Date() : null });
      return { rows: [{ ...row }] };
    }
    throw new Error("Unexpected query in test: " + sql);
  }
}

const message = { type: "test", key: "test:one", recipient: "tester@example.test", subject: "Hello", body: "Test body" };

test("simulation never sends, and enabling SES never automatically replays a simulated record", async () => {
  const db = new MailDatabase();
  const deliver = async () => { assert.fail("Unexpected live send"); };
  const simulated = await sendTrainingEmail(db, message, { live: false, deliver });
  assert.equal(simulated.delivery_status, "Simulated");
  const duplicate = await sendTrainingEmail(db, message, { live: true, deliver });
  assert.equal(duplicate.delivery_status, "Simulated");
  assert.equal(db.rows.length, 1);
});

test("SES acceptance is recorded with message ID and the unique notification key prevents duplicate sends", async () => {
  const db = new MailDatabase();
  let calls = 0;
  const deliver = async () => { calls++; return "ses-test-id"; };
  const [a, b] = await Promise.all([
    sendTrainingEmail(db, message, { live: true, deliver }),
    sendTrainingEmail(db, message, { live: true, deliver })
  ]);
  assert.equal(calls, 1);
  assert.ok([a.delivery_status, b.delivery_status].includes("Sent"));
  assert.equal(db.rows[0].ses_message_id, "ses-test-id");
  assert.ok(db.rows[0].sent_at);
});

test("failed sends preserve error; one manual retry can recover the record; accepted mail cannot be retried", async () => {
  const db = new MailDatabase();
  const failed = await sendTrainingEmail(db, message, { live: true, deliver: async () => { throw new Error("Test refusal"); } });
  assert.equal(failed.delivery_status, "Failed");
  assert.equal(failed.last_error, "Test refusal");
  assert.equal(failed.sent_at, null);
  assert.equal(canRetryTraining(failed), true);
  await assert.rejects(retryTrainingEmail(db, failed.id, { live: false }), /disabled/);
  const recovered = await retryTrainingEmail(db, failed.id, { live: true, deliver: async () => "retry-id" });
  assert.equal(recovered.delivery_status, "Sent");
  assert.equal(recovered.attempts, 2);
  assert.equal(recovered.last_error, "");
  await assert.rejects(retryTrainingEmail(db, failed.id, { live: true }), /Only failed/);
});

test("account invite and reset tokens cannot be retried through the training outbox", async () => {
  const db = new MailDatabase();
  for (const type of ["account_invitation", "password_reset"]) {
    db.rows.push({ id: type, notification_type: type, delivery_status: "Failed", body: "[redacted]" });
    assert.equal(canRetryTraining(db.rows.at(-1)), false);
    await assert.rejects(retryTrainingEmail(db, type, { live: true }), /Only failed/);
  }
});

test("driver and office assignments render the correct recipient and template", async () => {
  const base = { id: "a1", course_name: "Securement", due_date: "2027-01-31", created_at: "2027-01-17", test_id: "t1" };
  const driver = new MailDatabase({ ...base, driver_id: "d1", driver_name: "Driver Tester", driver_status: "Active", driver_email: "driver@example.test" });
  const office = new MailDatabase({ ...base, office_employee_id: "e1", first_name: "Office", last_name: "Tester", employment_status: "Active", office_email: "office@example.test" });
  const send = async ({ recipient }) => recipient;
  const d = await queueAssignmentEmail(driver, { type: "assignment", assignmentId: "a1" }, { live: true, deliver: send });
  const e = await queueAssignmentEmail(office, { type: "assignment", assignmentId: "a1" }, { live: true, deliver: send });
  assert.match(d.body, /Driver Tester/);
  assert.match(e.body, /Office Tester/);
  assert.equal(e.office_employee_id, "e1");
  assert.equal(e.recipient, "office@example.test");
  assert.equal(e.subject, "Assigned: Securement");
  office.assignment.employment_status = "Inactive";
  assert.equal(await queueAssignmentEmail(office, { type: "assignment", assignmentId: "a1" }, { live: true, deliver: send }), null);
});

test("manual test emails are clearly marked and use fictional sample data in MM/DD/YYYY format", () => {
  const now = new Date("2027-01-02T15:00:00Z");
  const template = { subject: "{{companyName}}: {{courseName}} assigned", body: "Hello {{driverName}}, assigned {{assignmentDate}}, due {{dueDate}}." };
  const rendered = renderTestEmail(template, { now, live: false });
  assert.equal(rendered.subject, "[TEST EMAIL] Delgado Logistics: Driver Safety Orientation assigned");
  assert.ok(rendered.body.startsWith(`${TEST_EMAIL_DISCLAIMER}\n\n`), "disclaimer opens the body");
  assert.match(rendered.body, /Hello Jason Taylor \(Test\), assigned 01\/02\/2027, due 01\/31\/2027\./);
  assert.doesNotMatch(rendered.body, /Morgan Test Driver|2027-01-/);
  assert.equal(SAMPLE_RECIPIENT_NAME, "Jason Taylor (Test)");
  assert.equal(sampleDate("2027-01-31"), "01/31/2027");
  assert.equal(sampleDate(now), "01/02/2027");

  // The prefix is applied exactly once, and the default (no template) text differs by delivery mode.
  const prefixed = renderTestEmail({ subject: "[TEST EMAIL] Already marked", body: "x" }, { now, live: false });
  assert.equal(prefixed.subject, "[TEST EMAIL] Already marked");
  const simulated = renderTestEmail(null, { now, live: false });
  const live = renderTestEmail(null, { now, live: true });
  assert.equal(simulated.subject, `${TEST_EMAIL_SUBJECT_PREFIX} Delgado Logistics: Test email`);
  assert.match(simulated.body, /simulated test email/);
  assert.match(live.body, /live test email/);
  assert.ok(live.body.startsWith(TEST_EMAIL_DISCLAIMER));
});

test("production assignment notifications are not altered by the test-email markers", async () => {
  const base = { id: "a1", course_name: "Securement", due_date: "2027-01-31", created_at: "2027-01-17", test_id: "t1" };
  const db = new MailDatabase({ ...base, driver_id: "d1", driver_name: "Driver Tester", driver_status: "Active", driver_email: "driver@example.test" });
  const row = await queueAssignmentEmail(db, { type: "assignment", assignmentId: "a1" }, { live: true, deliver: async () => "id" });
  assert.equal(row.subject, "Assigned: Securement");
  assert.equal(row.body, "Hello Driver Tester. Due 2027-01-31.");
  assert.doesNotMatch(row.subject + row.body, /TEST EMAIL|Jason Taylor/);
});

test("training deadlines use local Central time in winter and summer; reminders are before or after the deadline as labeled", () => {
  const zone = "America/Chicago";
  assert.equal(deadlineForDate("2027-01-31", zone).toISOString(), "2027-02-01T05:59:59.000Z");
  assert.equal(deadlineForDate("2027-07-31", zone).toISOString(), "2027-08-01T04:59:59.000Z");
  const now = new Date("2027-01-01T00:00:00Z");
  const upcoming = reminderDates("2027-01-31", { notification_type: "upcoming", reminders: [{ amount: 3, unit: "days" }] }, now, zone);
  const overdue = reminderDates("2027-01-31", { notification_type: "overdue", reminders: [{ amount: 1, unit: "days", recurring: true }] }, now, zone);
  assert.equal(upcoming[0].toISOString(), "2027-01-29T05:59:59.000Z");
  assert.equal(overdue[0].toISOString(), "2027-02-02T05:59:59.000Z");
  assert.equal(overdue.length, 6);
  assert.equal(reminderDates("2027-01-31", { notification_type: "upcoming", reminders: [{ amount: 3, unit: "days" }] }, new Date("2027-01-31"), zone).length, 0);
});
