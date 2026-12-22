import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createApp } from "../../server/app.js";
import { initializeDatabase, hashPassword } from "../../server/database.js";

let db;
let server;
let baseUrl;
let adminCookie;
let driverCookie;
let officeCookie;
let bankId;
let testId;
const admin = { email: "admin@delgado.local", password: "local-only-change-me" };
const driver = { email: "driver@delgado.local", password: "local-only-change-me" };
const office = { email: "office@delgado.local", password: "local-only-change-me" };

async function request(path, { cookie = adminCookie, ...options } = {}) {
  const headers = new Headers(options.headers || {});
  if (cookie) headers.set("cookie", cookie);
  if (options.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const response = await fetch(`${baseUrl}${path}`, { ...options, headers });
  const body = response.status === 204 ? null : await response.json();
  return { response, body };
}

async function signIn(credentials) {
  const { response, body } = await request("/api/auth/local", {
    cookie: "",
    method: "POST",
    body: JSON.stringify(credentials)
  });
  assert.equal(response.status, 200, JSON.stringify(body));
  const cookie = response.headers.getSetCookie()?.find((value) => value.startsWith("delgado_session="));
  assert.ok(cookie);
  return cookie.split(";")[0];
}

before(async () => {
  db = new PGlite();
  await initializeDatabase(db);
  const app = createApp({ db, staticPath: "/nonexistent-static-directory" });
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  adminCookie = await signIn(admin);
  driverCookie = await signIn(driver);
  officeCookie = await signIn(office);
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await db?.close();
});

test("office employee management, audience assignments, dashboard, and role permissions", async () => {
  const forbidden = await request("/api/office-employees", { cookie: officeCookie });
  assert.equal(forbidden.response.status, 403);

  const created = await request("/api/office-employees", {
    method: "POST",
    body: JSON.stringify({
      employeeId: "EMP-900",
      firstName: "Alex",
      lastName: "Morgan",
      email: "alex.morgan@example.com",
      phone: "5555550100",
      jobTitle: "Analyst",
      department: "Operations",
      hireDate: "2026-01-10",
      status: "Active"
    })
  });
  assert.equal(created.response.status, 201);
  const employeeId = created.body.employee.id;

  const invalidHireDate = await request("/api/office-employees", {
    method: "POST",
    body: JSON.stringify({ employeeId: "EMP-901", firstName: "Invalid", lastName: "Date", hireDate: "02/30/2026" })
  });
  assert.equal(invalidHireDate.response.status, 400);

  const invalidPhone = await request("/api/office-employees", {
    method: "POST",
    body: JSON.stringify({ employeeId: "EMP-902", firstName: "Invalid", lastName: "Phone", phone: "555-0100" })
  });
  assert.equal(invalidPhone.response.status, 400);

  const updated = await request(`/api/office-employees/${employeeId}`, {
    method: "PATCH",
    body: JSON.stringify({ department: "Safety", status: "Inactive" })
  });
  assert.equal(updated.response.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.employee.department, "Safety");
  assert.equal(updated.body.employee.status, "Inactive");

  const reactivated = await request(`/api/office-employees/${employeeId}`, {
    method: "PATCH",
    body: JSON.stringify({ status: "Active" })
  });
  assert.equal(reactivated.body.employee.status, "Active");

  const dashboard = await request("/api/office-employees/dashboard");
  assert.equal(dashboard.response.status, 200);
  assert.ok(dashboard.body.summary);

  const deleted = await request(`/api/office-employees/${employeeId}`, { method: "DELETE" });
  assert.equal(deleted.response.status, 204);
});

test("removing office employees preserves invitation history and suspends linked accounts", async () => {
  for (const [suffix, status] of [["sent", "invited"], ["activated", "active"], ["outbox-only", null]]) {
    const email = `remove-${suffix}@example.com`;
    const created = await request("/api/office-employees", {
      method: "POST",
      body: JSON.stringify({ employeeId: `REMOVE-${suffix}`, firstName: "Removal", lastName: "Test", email })
    });
    assert.equal(created.response.status, 201);
    const employeeId = created.body.employee.id;
    const userId = `removal-account-${suffix}`;
    let cookie;
    if (status) {
      await db.query(
        "INSERT INTO users (id,email,role,office_employee_id,account_status,password_hash,cognito_sub,cognito_username) VALUES ($1,$2,'office_employee',$3,$4,$5,$6,$7)",
        [userId, email, employeeId, status, status === "active" ? await hashPassword("RemovalTest123!") : null,
          status === "active" ? "removal-provider-sub" : null, status === "active" ? "removal-provider-user" : null]
      );
      await db.query("INSERT INTO account_invitations (id,user_id,token_hash,sent_to,expires_at) VALUES ($1,$2,$3,$4,now()+interval '1 day')",
        [`remove-invite-${suffix}`, userId, `hash-${suffix}`, email]);
      if (status === "active") cookie = await signIn({ email, password: "RemovalTest123!" });
    }
    await db.query(
      "INSERT INTO notification_outbox (id,notification_type,office_employee_id,recipient,subject,body,delivery_status,notification_key) VALUES ($1,'invitation',$2,$3,'Invitation','[redacted]','Sent',$1)",
      [`remove-mail-${suffix}`, employeeId, email]);
    const forbidden = await request(`/api/office-employees/${employeeId}`, { method: "DELETE", cookie: driverCookie });
    assert.equal(forbidden.response.status, 403);
    const removed = await request(`/api/office-employees/${employeeId}`, { method: "DELETE" });
    assert.equal(removed.response.status, 200, JSON.stringify(removed.body));
    assert.equal(removed.body.archived, true);
    const preserved = (await db.query("SELECT employment_status, deleted_at FROM office_employees WHERE id=$1", [employeeId])).rows[0];
    assert.equal(preserved.employment_status, "Inactive");
    assert.ok(preserved.deleted_at);
    assert.equal((await db.query("SELECT count(*)::int AS count FROM notification_outbox WHERE office_employee_id=$1", [employeeId])).rows[0].count, 1);
    const directory = (await request("/api/office-employees")).body.employees;
    assert.ok(!directory.some(item => item.id === employeeId));
    if (status) {
      const user = (await db.query("SELECT account_status, cognito_sub FROM users WHERE id=$1", [userId])).rows[0];
      assert.equal(user.account_status, "suspended");
      assert.equal(user.cognito_sub, status === "active" ? "removal-provider-sub" : null);
      assert.ok((await db.query("SELECT revoked_at FROM account_invitations WHERE user_id=$1", [userId])).rows[0].revoked_at);
    }
    if (cookie) assert.equal((await request("/api/session", { cookie })).response.status, 401);
  }
});

test("admin-only question bank and question management includes validation, filters, import and archive", async () => {
  const forbidden = await request("/api/question-banks", { cookie: driverCookie });
  assert.equal(forbidden.response.status, 403);

  const createdBank = await request("/api/question-banks", {
    method: "POST",
    body: JSON.stringify({ name: "Defensive driving", courseName: "Defensive Driving", category: "Safety" })
  });
  assert.equal(createdBank.response.status, 201);
  bankId = createdBank.body.bank.id;

  const question = await request(`/api/question-banks/${bankId}/questions`, {
    method: "POST",
    body: JSON.stringify({
      prompt: "What should a defensive driver do?",
      type: "multiple-choice",
      options: ["Follow closely", "Anticipate hazards", "Ignore signs"],
      correctAnswer: 1,
      explanation: "Anticipating hazards leaves more time to react."
    })
  });
  assert.equal(question.response.status, 201);
  assert.equal(question.body.question.correctAnswer, 1);
  const questionId = question.body.question.id;

  const duplicate = await request(`/api/questions/${questionId}/duplicate`, { method: "POST" });
  assert.equal(duplicate.response.status, 201);
  assert.match(duplicate.body.question.prompt, /\(copy\)$/);

  const imported = await request(`/api/question-banks/${bankId}/import`, {
    method: "POST",
    body: JSON.stringify({
      csv: 'question,type,option_a,option_b,option_c,correct_answer,explanation\r\n' +
        '"What is safest?","multiple-choice","Stop","Check, then proceed","Rush","B","Use the safe option."\r\n' +
        '"Is inspection required?","true-false",,,,true,"Required before departure."\r\n'
    })
  });
  assert.equal(imported.response.status, 201);
  assert.equal(imported.body.imported, 2);

  const filtered = await request("/api/questions?course=Defensive%20Driving&type=true-false");
  assert.equal(filtered.body.questions.length, 1);
  assert.equal(filtered.body.questions[0].type, "true-false");

  const archived = await request(`/api/questions/${questionId}/archive`, {
    method: "POST",
    body: JSON.stringify({ archived: true })
  });
  assert.equal(archived.body.question.archived, true);
  assert.equal((await request("/api/questions")).body.questions.length, 3);
  assert.equal((await request("/api/questions?includeArchived=true")).body.questions.length, 4);

  const malformed = await request(`/api/question-banks/${bankId}/import`, {
    method: "POST",
    body: JSON.stringify({ csv: "question,type\nMissing columns,multiple-choice" })
  });
  assert.equal(malformed.response.status, 400);
});

test("test publication enforces eligible counts and does not expose keys to drivers", async () => {
  const banks = await request("/api/question-banks");
  assert.equal(banks.body.banks.length, 1);
  const available = banks.body.banks[0].questionCount;
  assert.equal(available, 4);

  const create = await request("/api/tests", {
    method: "POST",
    body: JSON.stringify({
      title: "Defensive driving check",
      description: "",
      bankIds: [bankId],
      multipleChoiceCount: 2,
      trueFalseCount: 1,
      randomizeQuestions: true,
      randomizeAnswers: false,
      passingScore: 67,
      timeLimitMinutes: 10,
      maxAttempts: 2
    })
  });
  assert.equal(create.response.status, 201, JSON.stringify(create.body));
  testId = create.body.test.id;

  const preview = await request(`/api/tests/${testId}/preview`, { method: "POST" });
  assert.equal(preview.response.status, 200);
  assert.equal(preview.body.questions.length, 3);
  assert.equal(new Set(preview.body.questions.map((question) => question.id)).size, 3);
  assert.ok(preview.body.questions.every((question) => Number.isInteger(question.correctAnswer)));

  const published = await request(`/api/tests/${testId}/publish`, { method: "POST" });
  assert.equal(published.response.status, 200);
  assert.equal(published.body.test.published, true);

  const randomizedTest = await request("/api/tests", {
    method: "POST",
    body: JSON.stringify({
      title: "Randomized answer validation",
      bankIds: [bankId],
      multipleChoiceCount: 2,
      trueFalseCount: 0,
      passingScore: 50,
      maxAttempts: 1,
      randomizeQuestions: false,
      randomizeAnswers: true
    })
  });
  assert.equal(randomizedTest.response.status, 201);
  const randomizedPreview = await request(`/api/tests/${randomizedTest.body.test.id}/preview`, { method: "POST" });
  assert.deepEqual(
    randomizedPreview.body.questions.map((question) => question.options[question.correctAnswer]).sort(),
    ["Anticipate hazards", "Check, then proceed"].sort()
  );
  const testCopy = await request(`/api/tests/${testId}/duplicate`, { method: "POST" });
  assert.equal(testCopy.response.status, 201);
  assert.equal(testCopy.body.test.published, false);
  assert.equal((await request(`/api/tests/${testCopy.body.test.id}`, { method: "DELETE" })).response.status, 204);
  assert.equal((await request(`/api/tests/${randomizedTest.body.test.id}`, { method: "DELETE" })).response.status, 204);

  // Published but unassigned: hidden from the portal and refused by the API until an administrator assigns it.
  const hidden = await request("/api/driver/tests", { cookie: driverCookie });
  assert.equal(hidden.response.status, 200);
  assert.deepEqual(hidden.body.tests, []);
  const refused = await request(`/api/driver/tests/${testId}/attempts`, { cookie: driverCookie, method: "POST" });
  assert.equal(refused.response.status, 403);
  const assigned = await request("/api/training-assignments", { method: "POST", body: JSON.stringify({ driverId: "DRV-LOCAL", testId, dueDate: "2030-01-31" }) });
  assert.equal(assigned.response.status, 201, JSON.stringify(assigned.body));
  const driverTests = await request("/api/driver/tests", { cookie: driverCookie });
  assert.equal(driverTests.response.status, 200);
  assert.equal(driverTests.body.tests[0].id, testId);
  assert.equal(driverTests.body.tests[0].canStartAssessment, true);
  const started = await request(`/api/driver/tests/${testId}/attempts`, {
    cookie: driverCookie,
    method: "POST"
  });
  assert.equal(started.response.status, 201, JSON.stringify(started.body));
  const attempt = started.body.attempt;
  const serialized = JSON.stringify(attempt);
  assert.doesNotMatch(serialized, /correctAnswer|explanation/);
  assert.equal(attempt.questions.length, 3);

  // First attempt: every answer wrong, so the assignment stays open for a second attempt.
  const correctFor = async (id) => (await db.query("SELECT question_snapshot FROM test_attempts WHERE id=$1", [id])).rows[0].question_snapshot;
  const answers = Object.fromEntries((await correctFor(attempt.id)).map((question) => [question.id, (question.correctAnswer + 1) % question.options.length]));
  const submitted = await request(`/api/driver/attempts/${attempt.id}/submit`, {
    cookie: driverCookie,
    method: "POST",
    body: JSON.stringify({ answers })
  });
  assert.equal(submitted.response.status, 200, JSON.stringify(submitted.body));
  assert.deepEqual(submitted.body.result, {
    attemptId: attempt.id,
    score: 0,
    passed: false,
    passingScore: 67,
    correctCount: 0,
    questionCount: 3,
    completedAt: submitted.body.result.completedAt
  });
  assert.equal(submitted.body.course.status, "Open");

  const edited = await request(`/api/questions/${attempt.questions.find((item) => item.type === "multiple-choice").id}`, {
    method: "PATCH",
    body: JSON.stringify({
      prompt: "Edited question, after attempt",
      type: "multiple-choice",
      options: ["New wrong", "New right"],
      correctAnswer: 0,
      explanation: "Updated explanation"
    })
  });
  assert.equal(edited.response.status, 200);

  const records = await request(`/api/tests/${testId}/attempts`);
  assert.equal(records.body.attempts.length, 1);
  assert.equal(records.body.attempts[0].configSnapshot.passingScore, 67);
  assert.ok(records.body.attempts[0].questions.some((question) => question.prompt !== "Edited question, after attempt"));

  const second = await request(`/api/driver/tests/${testId}/attempts`, {
    cookie: driverCookie,
    method: "POST"
  });
  assert.equal(second.response.status, 201, JSON.stringify(second.body));
  assert.ok(second.body.attempt.questions.some((question) => question.prompt === "Edited question, after attempt"));
  // Second attempt: all correct -> passes and completes the training record.
  const secondAnswers = Object.fromEntries((await correctFor(second.body.attempt.id)).map((question) => [question.id, question.correctAnswer]));
  const secondSubmit = await request(`/api/driver/attempts/${second.body.attempt.id}/submit`, {
    cookie: driverCookie,
    method: "POST",
    body: JSON.stringify({ answers: secondAnswers })
  });
  assert.equal(secondSubmit.response.status, 200, JSON.stringify(secondSubmit.body));
  assert.equal(secondSubmit.body.result.passed, true);
  assert.equal(secondSubmit.body.course.status, "Completed");
  assert.ok(secondSubmit.body.course.completedAt);

  // Completed (and, with 2 attempts used, exhausted): no further attempts.
  const third = await request(`/api/driver/tests/${testId}/attempts`, {
    cookie: driverCookie,
    method: "POST"
  });
  assert.equal(third.response.status, 409);

  const editedQuestionId = edited.body.question.id;
  assert.equal((await request(`/api/questions/${editedQuestionId}`, { method: "DELETE" })).response.status, 204);
  const snapshotAfterQuestionDelete = await request(`/api/tests/${testId}/attempts`);
  assert.ok(snapshotAfterQuestionDelete.body.attempts.some((savedAttempt) => savedAttempt.questions.some(
    (question) => question.id === editedQuestionId && question.prompt !== "Edited question, after attempt"
  )));
  assert.equal((await request(`/api/tests/${testId}`, { method: "DELETE" })).response.status, 204);
  const retained = await db.query("SELECT test_id, test_title, status, config_snapshot FROM test_attempts WHERE test_id IS NULL");
  assert.equal(retained.rows.length, 2);
  assert.ok(retained.rows.every((row) => row.test_title === "Defensive driving check" && row.status === "completed"));
  assert.ok(retained.rows.every((row) => row.config_snapshot.passingScore === 67));
});

test("publishing is blocked if an eligible question is archived or removed", async () => {
  const create = await request("/api/tests", {
    method: "POST",
    body: JSON.stringify({
      title: "Insufficient question test",
      bankIds: [bankId],
      multipleChoiceCount: 3,
      trueFalseCount: 0,
      passingScore: 70,
      maxAttempts: 1
    })
  });
  assert.equal(create.response.status, 201);
  const blocked = await request(`/api/tests/${create.body.test.id}/publish`, { method: "POST" });
  assert.equal(blocked.response.status, 409);
  assert.match(blocked.body.error, /Insufficient eligible questions/);
});

test("invalid logins and unauthenticated access fail closed", async () => {
  const invalid = await request("/api/auth/local", {
    cookie: "",
    method: "POST",
    body: JSON.stringify({ email: admin.email, password: "incorrect" })
  });
  assert.equal(invalid.response.status, 401);
  const unauthenticated = await request("/api/tests", { cookie: "" });
  assert.equal(unauthenticated.response.status, 401);
});

test("expired attempts are server-recorded and counted against the attempt limit", async () => {
  const create = await request("/api/tests", {
    method: "POST",
    body: JSON.stringify({
      title: "Timed test",
      bankIds: [bankId],
      multipleChoiceCount: 1,
      trueFalseCount: 0,
      passingScore: 70,
      maxAttempts: 1,
      timeLimitMinutes: 1
    })
  });
  assert.equal(create.response.status, 201);
  const testToPublish = create.body.test;
  assert.equal((await request(`/api/tests/${testToPublish.id}/publish`, { method: "POST" })).response.status, 200);
  assert.equal((await request("/api/training-assignments", { method: "POST", body: JSON.stringify({ driverId: "DRV-LOCAL", testId: testToPublish.id, dueDate: "2030-01-31" }) })).response.status, 201);
  const started = await request(`/api/driver/tests/${testToPublish.id}/attempts`, {
    cookie: driverCookie,
    method: "POST"
  });
  assert.equal(started.response.status, 201);
  await db.query(
    "UPDATE test_attempts SET started_at=now()-interval '2 minutes' WHERE id=$1",
    [started.body.attempt.id]
  );

  const expired = await request(`/api/driver/attempts/${started.body.attempt.id}/submit`, {
    cookie: driverCookie,
    method: "POST",
    body: JSON.stringify({ answers: {} })
  });
  assert.equal(expired.response.status, 410);
  const attempt = await db.query("SELECT status, score FROM test_attempts WHERE id=$1", [started.body.attempt.id]);
  assert.deepEqual(attempt.rows[0], { status: "expired", score: null });
  const tests = await request("/api/driver/tests", { cookie: driverCookie });
  assert.equal(tests.body.tests.find((item) => item.id === testToPublish.id).attemptsRemaining, 0);
});
