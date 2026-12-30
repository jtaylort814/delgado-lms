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
let driverCookie;
let officeCookie;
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
  const { response } = await request("/api/auth/local", { cookie: "", method: "POST", body: JSON.stringify(credentials) });
  return response.headers.getSetCookie().find((value) => value.startsWith("delgado_session=")).split(";")[0];
}

async function addQuestion(bankId, prompt, type = "multiple-choice", correctAnswer = 1) {
  const { response, body } = await request(`/api/question-banks/${bankId}/questions`, {
    method: "POST",
    body: JSON.stringify(type === "true-false"
      ? { prompt, type, correctAnswer: 0 }
      : { prompt, type, options: ["Alpha", "Bravo", "Charlie", "Delta"], correctAnswer, explanation: `Why ${prompt}` })
  });
  assert.equal(response.status, 201, JSON.stringify(body));
  return body.question;
}

async function assign(body) {
  const { response, body: payload } = await request("/api/training-assignments", { method: "POST", body: JSON.stringify(body) });
  assert.equal(response.status, 201, JSON.stringify(payload));
  return payload.assignment;
}

async function createCourse(input) {
  const { response, body } = await request("/api/courses", { method: "POST", body: JSON.stringify(input) });
  assert.equal(response.status, 201, JSON.stringify(body));
  return body.course;
}

// Answers every question correctly using the snapshot the server stored (test-only shortcut).
async function correctAnswersFor(attemptId) {
  const row = (await db.query("SELECT question_snapshot FROM test_attempts WHERE id=$1", [attemptId])).rows[0];
  return Object.fromEntries(row.question_snapshot.map((question) => [question.id, question.correctAnswer]));
}

before(async () => {
  db = new PGlite();
  await initializeDatabase(db);
  server = createApp({ db, staticPath: "/nonexistent-static-directory" }).listen(0, "127.0.0.1");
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

test("builder drafts are recoverable and cannot be published before valid course information is saved", async () => {
  const unauthorized = await request("/api/courses/drafts", { cookie: driverCookie, method: "POST" });
  assert.equal(unauthorized.response.status, 403);
  const created = await request("/api/courses/drafts", { method: "POST" });
  assert.equal(created.response.status, 201);
  const course = created.body.course;
  assert.equal(course.source, "builder-draft");
  assert.equal(course.published, false);
  for (let index = 0; index < 10; index += 1) await addQuestion(course.questionBankId, `Draft question ${index}`);
  const fetched = await request(`/api/courses/${course.id}`);
  assert.equal(fetched.body.course.readyToPublish, false);
  for (const path of [`/api/courses/${course.id}/publish`, `/api/tests/${course.testId}/publish`]) {
    const blocked = await request(path, { method: "POST" });
    assert.equal(blocked.response.status, 409);
    assert.match(blocked.body.error, /Save the course information/);
  }
  const invalid = await request(`/api/courses/${course.id}`, { method: "PATCH", body: JSON.stringify({ title: null }) });
  assert.equal(invalid.response.status, 400);
  const partial = await request(`/api/courses/${course.id}`, { method: "PATCH", body: JSON.stringify({ description: "In progress" }) });
  assert.equal(partial.body.course.source, "builder-draft");
  const saved = await request(`/api/courses/${course.id}`, { method: "PATCH", body: JSON.stringify({ title: "Finished draft" }) });
  assert.equal(saved.body.course.readyToPublish, true);
  assert.equal(saved.body.course.source, "server");
  assert.equal(saved.body.course.questionBankName, "Finished draft question bank");
  assert.equal((await request(`/api/courses/${course.id}/publish`, { method: "POST" })).response.status, 200);
});

test("creating a course provisions its dedicated question bank and assessment draft; publishing requires enough questions", async () => {
  const course = await createCourse({ title: "Hours of Service", category: "Compliance", description: "HOS rules", questionCount: 3, passingScore: 70, maxAttempts: 2 });
  assert.ok(course.questionBankId, "bank created automatically");
  assert.ok(course.testId, "assessment draft created automatically");
  assert.equal(course.published, false);
  assert.deepEqual(course.assessment, { questionCount: 3, passingScore: 70, randomSelection: true, randomizeQuestions: true, randomizeAnswers: true, maxAttempts: 2, timeLimitMinutes: null });
  const banks = await request("/api/question-banks");
  const bank = banks.body.banks.find((item) => item.id === course.questionBankId);
  assert.equal(bank.courseId, course.id);
  assert.equal(bank.courseName, "Hours of Service");

  // Not enough active questions -> publication blocked.
  await addQuestion(course.questionBankId, "HOS Q1");
  const blocked = await request(`/api/courses/${course.id}/publish`, { method: "POST" });
  assert.equal(blocked.response.status, 409);
  assert.match(blocked.body.error, /Insufficient active questions/);

  // CSV import into the course bank, then publish succeeds.
  const csv = "question,type,option_a,option_b,option_c,option_d,correct_answer,explanation\n" +
    "HOS Q2,multiple-choice,A,B,C,D,B,because\n" +
    "HOS Q3,true-false,,,,,True,yes\n";
  const imported = await request(`/api/question-banks/${course.questionBankId}/import`, { method: "POST", body: JSON.stringify({ csv }) });
  assert.equal(imported.body.imported, 2);
  const draftAssignment = await request("/api/training-assignments", {
    method: "POST",
    body: JSON.stringify({ driverId: "DRV-LOCAL", testId: course.testId, dueDate: "2030-01-31" })
  });
  assert.equal(draftAssignment.response.status, 400);
  assert.match(draftAssignment.body.error, /published/i);
  const draftOfficeAssignment = await request("/api/training-assignments", {
    method: "POST",
    body: JSON.stringify({ officeEmployeeId: "OFFICE-LOCAL", testId: course.testId, dueDate: "2030-01-31" })
  });
  assert.equal(draftOfficeAssignment.response.status, 400);
  const officeId = (await db.query("SELECT id FROM office_employees WHERE employee_id='OFFICE-LOCAL'")).rows[0].id;
  for (const [path, recipients] of [
    ["/api/training-assignments/bulk", { driverIds: ["DRV-LOCAL"] }],
    ["/api/office-training-assignments/bulk", { officeEmployeeIds: [officeId] }]
  ]) {
    const bulk = await request(path, { method: "POST", body: JSON.stringify({ ...recipients, testIds: [course.testId], dueDate: "2030-01-31" }) });
    assert.equal(bulk.body.summary.successful, 0);
    assert.equal(bulk.body.summary.failed, 1);
    assert.match(bulk.body.failed[0].reason, /published/i);
  }
  const unauthorized = await request(`/api/courses/${course.id}/publish`, { cookie: driverCookie, method: "POST" });
  assert.equal(unauthorized.response.status, 403);
  const published = await request(`/api/courses/${course.id}/publish`, { method: "POST" });
  assert.equal(published.response.status, 200, JSON.stringify(published.body));
  assert.equal(published.body.course.published, true);
  assert.equal(published.body.course.activeQuestionCount, 3);

  // Archiving a question drops below the configured count: the next settings save unpublishes with a warning.
  const questions = (await request(`/api/questions?bankId=${course.questionBankId}`)).body.questions;
  await request(`/api/questions/${questions[0].id}/archive`, { method: "POST", body: JSON.stringify({ archived: true }) });
  const edited = await request(`/api/courses/${course.id}`, { method: "PATCH", body: JSON.stringify({ passingScore: 75 }) });
  assert.equal(edited.response.status, 200);
  assert.match(edited.body.warning, /unpublished/);
  assert.equal(edited.body.course.published, false);
  assert.equal(edited.body.course.assessment.passingScore, 75);
  await request(`/api/questions/${questions[0].id}/archive`, { method: "POST", body: JSON.stringify({ archived: false }) });

  // Course-linked assessments cannot be edited or deleted through the legacy test endpoints.
  const legacyEdit = await request(`/api/tests/${course.testId}`, { method: "PATCH", body: JSON.stringify({ title: "x" }) });
  assert.equal(legacyEdit.response.status, 409);
  const legacyDelete = await request(`/api/tests/${course.testId}`, { method: "DELETE" });
  assert.equal(legacyDelete.response.status, 409);
});

test("assessments draw only from the course bank, never expose answers, persist per attempt, and are graded server-side for drivers and office employees", async () => {
  const safety = await createCourse({ title: "Defensive Driving", category: "Safety", questionCount: 4, passingScore: 75, maxAttempts: 3 });
  const other = await createCourse({ title: "Forklift Basics", category: "Warehouse", questionCount: 2, passingScore: 50, maxAttempts: 1 });
  const safetyIds = [];
  for (let index = 1; index <= 12; index += 1) safetyIds.push((await addQuestion(safety.questionBankId, `Safety ${index}`, index % 4 === 0 ? "true-false" : "multiple-choice")).id);
  const otherIds = [];
  for (let index = 1; index <= 5; index += 1) otherIds.push((await addQuestion(other.questionBankId, `Forklift ${index}`)).id);
  await request(`/api/courses/${safety.id}/publish`, { method: "POST" });
  await request(`/api/courses/${other.id}/publish`, { method: "POST" });

  // Publishing alone exposes nothing: the driver sees an assessment only once the course is assigned.
  const before = await request("/api/driver/tests", { cookie: driverCookie });
  assert.ok(!before.body.tests.some((item) => item.id === safety.testId), "unassigned published assessment is hidden");
  const unassignedStart = await request(`/api/driver/tests/${safety.testId}/attempts`, { cookie: driverCookie, method: "POST" });
  assert.equal(unassignedStart.response.status, 403);
  const assignment = { body: { assignment: await assign({ driverId: "DRV-LOCAL", testId: safety.testId, dueDate: "2030-01-31" }) } };

  const list = await request("/api/driver/tests", { cookie: driverCookie });
  const available = list.body.tests.find((item) => item.id === safety.testId);
  assert.equal(available.courseTitle, "Defensive Driving");
  assert.equal(available.questionCount, 4);
  assert.equal(available.assignmentId, assignment.body.assignment.id);
  assert.equal(available.canStartAssessment, true, "no training material means nothing blocks the assessment");

  const start = await request(`/api/driver/tests/${safety.testId}/attempts`, { cookie: driverCookie, method: "POST" });
  assert.equal(start.response.status, 201, JSON.stringify(start.body));
  const attempt = start.body.attempt;
  assert.equal(attempt.questions.length, 4);
  assert.equal(new Set(attempt.questions.map((question) => question.id)).size, 4, "no duplicate questions");
  assert.ok(attempt.questions.every((question) => safetyIds.includes(question.id)), "only course questions");
  assert.ok(attempt.questions.every((question) => !otherIds.includes(question.id)), "no unrelated course questions");
  assert.ok(attempt.questions.every((question) => question.correctAnswer === undefined && question.explanation === undefined), "answers hidden before submission");

  // Resuming returns the same saved selection instead of regenerating.
  const resume = await request(`/api/driver/tests/${safety.testId}/attempts`, { cookie: driverCookie, method: "POST" });
  assert.equal(resume.body.attempt.id, attempt.id);
  assert.deepEqual(resume.body.attempt.questions.map((question) => question.id), attempt.questions.map((question) => question.id));

  // Grading happens on the server: 2 of 4 correct = 50% -> fails the 75% threshold; the record stays open.
  const answers = await correctAnswersFor(attempt.id);
  for (const question of attempt.questions.slice(0, 2)) answers[question.id] = (answers[question.id] + 1) % question.options.length;
  const submit = await request(`/api/driver/attempts/${attempt.id}/submit`, { cookie: driverCookie, method: "POST", body: JSON.stringify({ answers }) });
  assert.equal(submit.response.status, 200, JSON.stringify(submit.body));
  assert.equal(submit.body.result.score, 50);
  assert.equal(submit.body.result.passed, false);
  assert.equal((await db.query("SELECT status FROM training_assignments WHERE id=$1", [assignment.body.assignment.id])).rows[0].status, "Open");

  // Random selection: a new attempt gets a fresh draw (12 choose 4; identical twice in a row is ~1 in 495 per retry).
  // The second retry passes (3 of 4 = 75%) and completes the training record; no further attempts are allowed.
  let differed = false;
  const seen = [attempt.questions.map((question) => question.id).join(",")];
  for (let retry = 0; retry < 2; retry += 1) {
    const next = await request(`/api/driver/tests/${safety.testId}/attempts`, { cookie: driverCookie, method: "POST" });
    assert.equal(next.response.status, 201, JSON.stringify(next.body));
    const ids = next.body.attempt.questions.map((question) => question.id);
    assert.equal(new Set(ids).size, 4);
    if (!seen.includes(ids.join(","))) differed = true;
    seen.push(ids.join(","));
    const retryAnswers = await correctAnswersFor(next.body.attempt.id);
    if (retry === 0) for (const question of next.body.attempt.questions.slice(0, 2)) retryAnswers[question.id] = (retryAnswers[question.id] + 1) % question.options.length;
    else { const first = next.body.attempt.questions[0]; retryAnswers[first.id] = (retryAnswers[first.id] + 1) % first.options.length; }
    const graded = await request(`/api/driver/attempts/${next.body.attempt.id}/submit`, { cookie: driverCookie, method: "POST", body: JSON.stringify({ answers: retryAnswers }) });
    assert.equal(graded.body.result.passed, retry === 1, JSON.stringify(graded.body));
  }
  assert.ok(differed, `random selection should vary between attempts: ${seen.join(" | ")}`);
  const record = await db.query("SELECT status, score, completed_at FROM training_assignments WHERE id=$1", [assignment.body.assignment.id]);
  assert.equal(record.rows[0].status, "Completed");
  assert.equal(record.rows[0].score, 75);
  assert.ok(record.rows[0].completed_at);
  const exhausted = await request(`/api/driver/tests/${safety.testId}/attempts`, { cookie: driverCookie, method: "POST" });
  assert.equal(exhausted.response.status, 409, "a completed assignment cannot be re-taken");

  // Office employee portal uses the same engine with its own attempt records, and the same assignment rule.
  assert.ok(!(await request("/api/office/tests", { cookie: officeCookie })).body.tests.some((item) => item.id === other.testId));
  await assign({ officeEmployeeId: "OFFICE-LOCAL", testId: other.testId, dueDate: "2030-01-31" });
  const officeList = await request("/api/office/tests", { cookie: officeCookie });
  assert.ok(officeList.body.tests.some((item) => item.id === other.testId));
  const officeStart = await request(`/api/office/tests/${other.testId}/attempts`, { cookie: officeCookie, method: "POST" });
  assert.equal(officeStart.response.status, 201, JSON.stringify(officeStart.body));
  assert.equal(officeStart.body.attempt.questions.length, 2);
  assert.ok(officeStart.body.attempt.questions.every((question) => otherIds.includes(question.id)));
  const officeAnswers = await correctAnswersFor(officeStart.body.attempt.id);
  for (const id of Object.keys(officeAnswers)) officeAnswers[id] = (officeAnswers[id] + 1) % 4;
  const officeSubmit = await request(`/api/office/attempts/${officeStart.body.attempt.id}/submit`, { cookie: officeCookie, method: "POST", body: JSON.stringify({ answers: officeAnswers }) });
  assert.equal(officeSubmit.body.result.score, 0);
  assert.equal(officeSubmit.body.result.passed, false);

  // Editing and archiving questions afterwards leaves historical attempt snapshots intact.
  await request(`/api/questions/${safetyIds[0]}`, { method: "PATCH", body: JSON.stringify({ prompt: "Safety 1 (revised)", type: "multiple-choice", options: ["A", "B", "C", "D"], correctAnswer: 3 }) });
  await request(`/api/questions/${safetyIds[1]}/archive`, { method: "POST", body: JSON.stringify({ archived: true }) });
  const snapshot = (await db.query("SELECT question_snapshot, score FROM test_attempts WHERE id=$1", [attempt.id])).rows[0];
  assert.equal(snapshot.score, 50);
  assert.deepEqual(snapshot.question_snapshot.map((question) => question.id), attempt.questions.map((question) => question.id));
  assert.ok(!snapshot.question_snapshot.some((question) => question.prompt === "Safety 1 (revised)"));
  const attempts = await request(`/api/tests/${safety.testId}/attempts`);
  assert.equal(attempts.body.attempts.length, 3);
});

test("fixed selection uses the administrator-defined order consistently; shuffling toggles are honored", async () => {
  const course = await createCourse({ title: "Yard Safety", category: "Safety", questionCount: 3, passingScore: 60, maxAttempts: 10, randomSelection: false, randomizeQuestions: false, randomizeAnswers: false });
  const ids = [];
  for (let index = 1; index <= 5; index += 1) ids.push((await addQuestion(course.questionBankId, `Yard ${index}`)).id);
  // Administrator order: 5, 3, 1, 2, 4 -> the assessment always uses 5, 3, 1.
  const reorder = await request(`/api/question-banks/${course.questionBankId}/order`, { method: "PATCH", body: JSON.stringify({ questionIds: [ids[4], ids[2], ids[0], ids[1], ids[3]] }) });
  assert.equal(reorder.response.status, 200, JSON.stringify(reorder.body));
  assert.deepEqual(reorder.body.questions.map((question) => question.id), [ids[4], ids[2], ids[0], ids[1], ids[3]]);
  await request(`/api/courses/${course.id}/publish`, { method: "POST" });
  await assign({ driverId: "DRV-LOCAL", testId: course.testId, dueDate: "2030-01-31" });

  // Every answer deliberately wrong keeps the assignment open across rounds (passing would complete it).
  const wrongAnswersFor = async (attemptId, questions) => {
    const correct = await correctAnswersFor(attemptId);
    return Object.fromEntries(questions.map((question) => [question.id, (correct[question.id] + 1) % question.options.length]));
  };
  for (let round = 0; round < 3; round += 1) {
    const start = await request(`/api/driver/tests/${course.testId}/attempts`, { cookie: driverCookie, method: "POST" });
    assert.equal(start.response.status, 201, JSON.stringify(start.body));
    assert.deepEqual(start.body.attempt.questions.map((question) => question.id), [ids[4], ids[2], ids[0]]);
    assert.deepEqual(start.body.attempt.questions[0].options, ["Alpha", "Bravo", "Charlie", "Delta"], "answer order preserved when shuffling is off");
    const submit = await request(`/api/driver/attempts/${start.body.attempt.id}/submit`, { cookie: driverCookie, method: "POST", body: JSON.stringify({ answers: await wrongAnswersFor(start.body.attempt.id, start.body.attempt.questions) }) });
    assert.equal(submit.body.result.score, 0);
  }

  // Turning on answer shuffling re-orders choices but keeps grading correct (shuffled wrong answers still score 0).
  await request(`/api/courses/${course.id}`, { method: "PATCH", body: JSON.stringify({ randomizeAnswers: true }) });
  let shuffledSeen = false;
  for (let round = 0; round < 6 && !shuffledSeen; round += 1) {
    const start = await request(`/api/driver/tests/${course.testId}/attempts`, { cookie: driverCookie, method: "POST" });
    assert.equal(start.response.status, 201, JSON.stringify(start.body));
    if (start.body.attempt.questions.some((question) => question.options.join() !== "Alpha,Bravo,Charlie,Delta")) shuffledSeen = true;
    const submit = await request(`/api/driver/attempts/${start.body.attempt.id}/submit`, { cookie: driverCookie, method: "POST", body: JSON.stringify({ answers: await wrongAnswersFor(start.body.attempt.id, start.body.attempt.questions) }) });
    assert.equal(submit.body.result.score, 0);
  }
  assert.ok(shuffledSeen);
  // Finally a correct submission passes and completes the record.
  const last = await request(`/api/driver/tests/${course.testId}/attempts`, { cookie: driverCookie, method: "POST" });
  assert.equal(last.response.status, 201, JSON.stringify(last.body));
  const passed = await request(`/api/driver/attempts/${last.body.attempt.id}/submit`, { cookie: driverCookie, method: "POST", body: JSON.stringify({ answers: await correctAnswersFor(last.body.attempt.id) }) });
  assert.equal(passed.body.result.score, 100);
  assert.equal(passed.body.course.status, "Completed");
});

test("legacy question banks and tests are migrated non-destructively into courses", async () => {
  const bank = await request("/api/question-banks", { method: "POST", body: JSON.stringify({ name: "Legacy HazMat", courseName: "HazMat Awareness", category: "Compliance" }) });
  await addQuestion(bank.body.bank.id, "HazMat 1");
  await addQuestion(bank.body.bank.id, "HazMat 2", "true-false");
  const legacyTest = await request("/api/tests", { method: "POST", body: JSON.stringify({ title: "HazMat Check", bankIds: [bank.body.bank.id], multipleChoiceCount: 1, trueFalseCount: 1, passingScore: 80, maxAttempts: 2, randomizeQuestions: false, randomizeAnswers: false }) });
  assert.equal(legacyTest.response.status, 201);
  assert.equal(legacyTest.body.test.courseId, null);
  const publishedLegacy = await request(`/api/tests/${legacyTest.body.test.id}/publish`, { method: "POST" });
  assert.equal(publishedLegacy.response.status, 200);

  // Re-running initialization (as a restart would) migrates without touching data.
  await initializeDatabase(db);
  const courses = (await request("/api/courses")).body.courses;
  const migrated = courses.find((course) => course.title === "HazMat Awareness");
  assert.ok(migrated, "course created from legacy bank course name");
  assert.equal(migrated.questionBankId, bank.body.bank.id);
  assert.equal(migrated.testId, legacyTest.body.test.id);
  assert.equal(migrated.published, true);
  assert.equal(migrated.assessment.passingScore, 80);
  assert.equal(migrated.activeQuestionCount, 2);
  const banks = (await request("/api/question-banks")).body.banks;
  assert.equal(banks.find((item) => item.id === bank.body.bank.id).courseId, migrated.id);

  // The migrated legacy test still generates with its original rules (1 MC + 1 TF) from the course bank once assigned.
  await assign({ driverId: "DRV-LOCAL", testId: legacyTest.body.test.id, dueDate: "2030-01-31" });
  const start = await request(`/api/driver/tests/${legacyTest.body.test.id}/attempts`, { cookie: driverCookie, method: "POST" });
  assert.equal(start.response.status, 201, JSON.stringify(start.body));
  assert.deepEqual(start.body.attempt.questions.map((question) => question.type).sort(), ["multiple-choice", "true-false"]);
  // Idempotent: running again creates nothing new.
  await initializeDatabase(db);
  assert.equal((await request("/api/courses")).body.courses.filter((course) => course.title === "HazMat Awareness").length, 1);
});
