import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { API_VERSION, createApp } from "../../server/app.js";
import { initializeDatabase } from "../../server/database.js";
import { createObjectStore } from "../../server/object-store.js";
import { actionFor } from "../../server/learning.js";

let db;
let server;
let baseUrl;
let storagePath;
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
  const body = response.status === 204 ? null : await response.json().catch(() => null);
  return { response, body };
}

async function signIn(credentials) {
  const { response } = await request("/api/auth/local", { cookie: "", method: "POST", body: JSON.stringify(credentials) });
  return response.headers.getSetCookie().find((value) => value.startsWith("delgado_session=")).split(";")[0];
}

async function createPublishedCourse(input, questionTotal = 5) {
  const created = await request("/api/courses", { method: "POST", body: JSON.stringify(input) });
  assert.equal(created.response.status, 201, JSON.stringify(created.body));
  const course = created.body.course;
  for (let index = 1; index <= questionTotal; index += 1) {
    const question = await request(`/api/question-banks/${course.questionBankId}/questions`, {
      method: "POST",
      body: JSON.stringify({ prompt: `${input.title} Q${index}`, type: "multiple-choice", options: ["A", "B", "C", "D"], correctAnswer: index % 4 })
    });
    assert.equal(question.response.status, 201, JSON.stringify(question.body));
  }
  const published = await request(`/api/courses/${course.id}/publish`, { method: "POST" });
  assert.equal(published.response.status, 200, JSON.stringify(published.body));
  return published.body.course;
}

async function uploadContent(courseId, fileName, mimeType, body) {
  const meta = await request(`/api/courses/${courseId}/content`, { method: "POST", body: JSON.stringify({ title: fileName, fileName, mimeType, size: body.length }) });
  assert.equal(meta.response.status, 201, JSON.stringify(meta.body));
  const upload = await request(`/api/courses/${courseId}/content/${meta.body.contentId}/file`, {
    method: "PUT", headers: { "content-type": mimeType, "x-file-name": encodeURIComponent(fileName) }, body
  });
  assert.equal(upload.response.status, 200, JSON.stringify(upload.body));
  return meta.body.contentId;
}

async function assign(body) {
  const result = await request("/api/training-assignments", { method: "POST", body: JSON.stringify(body) });
  assert.equal(result.response.status, 201, JSON.stringify(result.body));
  return result.body.assignment;
}

// Test-only shortcut: read the stored snapshot to answer every question correctly.
async function correctAnswersFor(attemptId) {
  const row = (await db.query("SELECT question_snapshot FROM test_attempts WHERE id=$1", [attemptId])).rows[0];
  return Object.fromEntries(row.question_snapshot.map((question) => [question.id, question.correctAnswer]));
}

before(async () => {
  db = new PGlite();
  await initializeDatabase(db);
  storagePath = await mkdtemp(join(tmpdir(), "delgado-learning-"));
  const objectStore = createObjectStore({ bucket: "", localPath: storagePath });
  server = createApp({ db, objectStore, staticPath: "/nonexistent-static-directory" }).listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  adminCookie = await signIn(admin);
  driverCookie = await signIn(driver);
  officeCookie = await signIn(office);
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await db?.close();
  if (storagePath) await rm(storagePath, { recursive: true, force: true });
});

test("GET /api/my/courses is registered for drivers and office employees and both can open their assigned course", async () => {
  // The health endpoint advertises the API version the frontend was built against; a mismatch here means
  // a stale backend process is serving a newer frontend ("API route not found").
  const health = await request("/api/health", { cookie: "" });
  assert.equal(health.body.apiVersion, API_VERSION);

  const course = await createPublishedCourse({ title: "Route Registration Check", category: "Compliance", audience: "Both", questionCount: 2, passingScore: 50, maxAttempts: 1 }, 3);
  const contentId = await uploadContent(course.id, "overview.pdf", "application/pdf", Buffer.from("%PDF-1.4 route check"));
  const driverAssignment = await assign({ driverId: "DRV-LOCAL", testId: course.testId, dueDate: "2030-02-01" });
  const officeAssignment = await assign({ officeEmployeeId: "OFFICE-LOCAL", testId: course.testId, dueDate: "2030-02-01" });

  for (const [label, cookie, assignmentId] of [["driver", driverCookie, driverAssignment.id], ["office employee", officeCookie, officeAssignment.id]]) {
    const list = await request("/api/my/courses", { cookie });
    assert.equal(list.response.status, 200, `${label}: ${JSON.stringify(list.body)}`);
    assert.notEqual(list.body.error, "API route not found.", `${label}: route must be registered`);
    const listed = list.body.courses.find((item) => item.assignmentId === assignmentId);
    assert.ok(listed, `${label} sees the assigned course`);
    assert.equal(listed.title, "Route Registration Check");
    assert.equal(listed.action, "start");

    const opened = await request(`/api/my/courses/${assignmentId}`, { cookie });
    assert.equal(opened.response.status, 200, `${label}: ${JSON.stringify(opened.body)}`);
    assert.equal(opened.body.course.assignmentId, assignmentId);
    assert.deepEqual(opened.body.course.content.map((item) => item.id), [contentId]);
    assert.equal(opened.body.course.assessment.questionCount, 2);
    assert.equal(opened.body.course.attempts.length, 0);
    const file = await fetch(`${baseUrl}/api/courses/${course.id}/content/${contentId}/file`, { headers: { cookie } });
    assert.equal(file.status, 200, `${label} can open the course material`);
    const progress = await request(`/api/my/courses/${assignmentId}/content/${contentId}/progress`, { cookie, method: "PUT", body: JSON.stringify({ percent: 100 }) });
    assert.equal(progress.response.status, 200);
    assert.equal(progress.body.course.canStartAssessment, true);
    const attempt = await request(`/api/my/courses/${assignmentId}/attempts`, { cookie, method: "POST" });
    assert.equal(attempt.response.status, 201, `${label}: ${JSON.stringify(attempt.body)}`);
    assert.equal(attempt.body.attempt.questions.length, 2);
  }

  // Unknown routes under the same prefix still return the standard 404 contract the frontend relies on.
  const unknown = await request("/api/my/unknown-route", { cookie: driverCookie });
  assert.equal(unknown.response.status, 404);
  assert.equal(unknown.body.error, "API route not found.");
});

test("participants see only their own assignments with Start / Continue / Review actions; administrators are not participants", async () => {
  const driverCourse = await createPublishedCourse({ title: "Pre-Trip Inspection", category: "Safety", audience: "Drivers", questionCount: 3, passingScore: 70, maxAttempts: 2 });
  const officeCourse = await createPublishedCourse({ title: "Records Retention", category: "Compliance", audience: "Both", questionCount: 2, passingScore: 50, maxAttempts: 1 });
  const driverAssignment = await assign({ driverId: "DRV-LOCAL", testId: driverCourse.testId, dueDate: "2030-03-01" });
  const officeAssignment = await assign({ officeEmployeeId: "OFFICE-LOCAL", testId: officeCourse.testId, dueDate: "2030-04-01" });

  const mine = await request("/api/my/courses", { cookie: driverCookie });
  assert.equal(mine.response.status, 200, JSON.stringify(mine.body));
  const listed = mine.body.courses.find((course) => course.assignmentId === driverAssignment.id);
  assert.ok(listed, "driver sees their assignment");
  assert.equal(listed.title, "Pre-Trip Inspection");
  assert.equal(listed.action, "start");
  assert.equal(listed.status, "Open");
  assert.equal(listed.progressPercent, 0);
  assert.equal(listed.assessment.questionCount, 3);
  assert.equal(listed.assessment.passingScore, 70);
  assert.equal(listed.attemptsRemaining, 2);
  assert.ok(!mine.body.courses.some((course) => course.assignmentId === officeAssignment.id), "office assignment hidden from the driver");

  const theirs = await request("/api/my/courses", { cookie: officeCookie });
  assert.ok(theirs.body.courses.some((course) => course.assignmentId === officeAssignment.id));
  assert.ok(!theirs.body.courses.some((course) => course.assignmentId === driverAssignment.id));

  // Another participant's assignment id cannot be read, progressed, or started.
  const peek = await request(`/api/my/courses/${driverAssignment.id}`, { cookie: officeCookie });
  assert.equal(peek.response.status, 404);
  const start = await request(`/api/my/courses/${driverAssignment.id}/attempts`, { cookie: officeCookie, method: "POST" });
  assert.equal(start.response.status, 404);

  const asAdmin = await request("/api/my/courses");
  assert.equal(asAdmin.response.status, 403);
  const anonymous = await request("/api/my/courses", { cookie: "" });
  assert.equal(anonymous.response.status, 401);
});

test("content progress, gated assessments, grading, and completion are persisted and reflected in administrator reports", async () => {
  const course = await createPublishedCourse({ title: "Cargo Securement", category: "Safety", questionCount: 4, passingScore: 75, maxAttempts: 3, requireUploads: true }, 6);
  const pdfId = await uploadContent(course.id, "securement.pdf", "application/pdf", Buffer.from("%PDF-1.4 fake"));
  const imageId = await uploadContent(course.id, "diagram.png", "image/png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const pptxId = await uploadContent(course.id, "slides.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", Buffer.from("PK fake"));
  const assignment = await assign({ driverId: "DRV-LOCAL", testId: course.testId, dueDate: "2030-05-01" });

  const detail = await request(`/api/my/courses/${assignment.id}`, { cookie: driverCookie });
  assert.equal(detail.response.status, 200, JSON.stringify(detail.body));
  assert.deepEqual(detail.body.course.content.map((item) => item.type), ["pdf", "image", "pptx"]);
  assert.ok(detail.body.course.content.every((item) => item.hasFile && item.percent === 0));
  assert.equal(detail.body.course.canStartAssessment, false, "required content gates the assessment");

  // Assigned participants can open the files; unassigned participants cannot.
  const file = await fetch(`${baseUrl}/api/courses/${course.id}/content/${pdfId}/file`, { headers: { cookie: driverCookie } });
  assert.equal(file.status, 200);
  assert.equal(file.headers.get("content-type"), "application/pdf");
  assert.equal(file.headers.get("accept-ranges"), "bytes");
  const partial = await fetch(`${baseUrl}/api/courses/${course.id}/content/${pdfId}/file`, { headers: { cookie: driverCookie, range: "bytes=0-3" } });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get("content-range"), "bytes 0-3/13");
  assert.equal(await partial.text(), "%PDF");
  const forbidden = await fetch(`${baseUrl}/api/courses/${course.id}/content/${pdfId}/file`, { headers: { cookie: officeCookie } });
  assert.equal(forbidden.status, 403);

  const blocked = await request(`/api/my/courses/${assignment.id}/attempts`, { cookie: driverCookie, method: "POST" });
  assert.equal(blocked.response.status, 409);
  assert.match(blocked.body.error, /required training content/);

  // Progress is saved per content item, never goes backwards, and rolls up to the assignment.
  let saved = await request(`/api/my/courses/${assignment.id}/content/${pdfId}/progress`, { cookie: driverCookie, method: "PUT", body: JSON.stringify({ percent: 40 }) });
  assert.equal(saved.response.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.course.content.find((item) => item.id === pdfId).percent, 40);
  assert.equal(saved.body.course.progressPercent, 10, "40 of 400 possible points across 3 items + assessment");
  assert.equal(saved.body.course.action, "continue");
  saved = await request(`/api/my/courses/${assignment.id}/content/${pdfId}/progress`, { cookie: driverCookie, method: "PUT", body: JSON.stringify({ percent: 20 }) });
  assert.equal(saved.body.course.content.find((item) => item.id === pdfId).percent, 40, "progress never decreases");
  const invalid = await request(`/api/my/courses/${assignment.id}/content/${pdfId}/progress`, { cookie: driverCookie, method: "PUT", body: JSON.stringify({ percent: 140 }) });
  assert.equal(invalid.response.status, 400);
  const wrongContent = await request(`/api/my/courses/${assignment.id}/content/not-a-content-id/progress`, { cookie: driverCookie, method: "PUT", body: JSON.stringify({ percent: 100 }) });
  assert.equal(wrongContent.response.status, 404);
  for (const contentId of [pdfId, imageId, pptxId]) {
    saved = await request(`/api/my/courses/${assignment.id}/content/${contentId}/progress`, { cookie: driverCookie, method: "PUT", body: JSON.stringify({ percent: 100 }) });
  }
  assert.equal(saved.body.course.requiredContentComplete, true);
  assert.equal(saved.body.course.canStartAssessment, true);
  assert.equal(saved.body.course.progressPercent, 75);
  const listedProgress = (await request("/api/my/courses", { cookie: driverCookie })).body.courses.find((item) => item.assignmentId === assignment.id);
  assert.equal(listedProgress.progressPercent, 75);
  assert.equal(listedProgress.action, "continue");
  const stored = await db.query("SELECT percent, completed_at FROM course_progress WHERE assignment_id=$1 ORDER BY percent", [assignment.id]);
  assert.equal(stored.rows.length, 3);
  assert.ok(stored.rows.every((row) => row.percent === 100 && row.completed_at));

  // Assessment is generated from the course bank with the configured count; answers are hidden.
  const start = await request(`/api/my/courses/${assignment.id}/attempts`, { cookie: driverCookie, method: "POST" });
  assert.equal(start.response.status, 201, JSON.stringify(start.body));
  const attempt = start.body.attempt;
  assert.equal(attempt.assignmentId, assignment.id);
  assert.equal(attempt.questions.length, 4);
  assert.ok(attempt.questions.every((question) => question.correctAnswer === undefined));
  assert.ok(attempt.questions.every((question) => question.prompt.startsWith("Cargo Securement")));
  const resumed = await request(`/api/my/courses/${assignment.id}/attempts`, { cookie: driverCookie, method: "POST" });
  assert.equal(resumed.body.attempt.id, attempt.id, "in-progress attempt is resumed");
  assert.equal(resumed.body.attempt.resumed, true);

  // Submitting through another participant's session is rejected.
  const hijack = await request(`/api/my/courses/${assignment.id}/attempts/${attempt.id}/submit`, { cookie: officeCookie, method: "POST", body: JSON.stringify({ answers: {} }) });
  assert.equal(hijack.response.status, 404);

  // First attempt fails (2 of 4 = 50% < 75%): score and failing status are saved, assignment stays open.
  const answers = await correctAnswersFor(attempt.id);
  for (const question of attempt.questions.slice(0, 2)) answers[question.id] = (answers[question.id] + 1) % question.options.length;
  const failed = await request(`/api/my/courses/${assignment.id}/attempts/${attempt.id}/submit`, { cookie: driverCookie, method: "POST", body: JSON.stringify({ answers }) });
  assert.equal(failed.response.status, 200, JSON.stringify(failed.body));
  assert.equal(failed.body.result.score, 50);
  assert.equal(failed.body.result.passed, false);
  assert.equal(failed.body.course.status, "Open");
  assert.equal(failed.body.course.score, 50);
  assert.equal(failed.body.course.lastAttemptPassed, false);
  assert.equal(failed.body.course.attemptsUsed, 1);
  assert.equal(failed.body.course.attemptsRemaining, 2);
  assert.equal(failed.body.course.attempts.length, 1);
  assert.equal(failed.body.course.action, "continue");
  const again = await request(`/api/my/courses/${assignment.id}/attempts/${attempt.id}/submit`, { cookie: driverCookie, method: "POST", body: JSON.stringify({ answers }) });
  assert.equal(again.response.status, 409, "an attempt cannot be graded twice");

  // Second attempt passes: completion date, passing status, and 100% progress are recorded.
  const second = await request(`/api/my/courses/${assignment.id}/attempts`, { cookie: driverCookie, method: "POST" });
  assert.equal(second.response.status, 201);
  assert.notEqual(second.body.attempt.id, attempt.id);
  const passed = await request(`/api/my/courses/${assignment.id}/attempts/${second.body.attempt.id}/submit`, {
    cookie: driverCookie, method: "POST", body: JSON.stringify({ answers: await correctAnswersFor(second.body.attempt.id) })
  });
  assert.equal(passed.response.status, 200, JSON.stringify(passed.body));
  assert.equal(passed.body.result.passed, true);
  assert.equal(passed.body.course.status, "Completed");
  assert.equal(passed.body.course.action, "review");
  assert.equal(passed.body.course.progressPercent, 100);
  assert.equal(passed.body.course.score, 100);
  assert.equal(passed.body.course.bestScore, 100);
  assert.ok(passed.body.course.completedAt);
  assert.equal(passed.body.course.attempts.length, 2);
  const record = (await db.query("SELECT status, score, best_score, completed_at, progress_percent, attempt_count, last_attempt_passed FROM training_assignments WHERE id=$1", [assignment.id])).rows[0];
  assert.equal(record.status, "Completed");
  assert.equal(record.score, 100);
  assert.equal(record.best_score, 100);
  assert.equal(record.progress_percent, 100);
  assert.equal(record.attempt_count, 2);
  assert.equal(record.last_attempt_passed, true);
  assert.ok(record.completed_at);

  // Completed courses can be reviewed but not re-taken; progress writes are ignored.
  const closed = await request(`/api/my/courses/${assignment.id}/attempts`, { cookie: driverCookie, method: "POST" });
  assert.equal(closed.response.status, 409);
  const review = await request(`/api/my/courses/${assignment.id}`, { cookie: driverCookie });
  assert.equal(review.body.course.action, "review");
  assert.equal(review.body.course.content.length, 3);

  // Administrator views reflect the new record automatically.
  const report = await request("/api/training-assignments");
  const reported = report.body.assignments.find((item) => item.id === assignment.id);
  assert.equal(reported.status, "Completed");
  assert.equal(reported.progress_percent, 100);
  assert.equal(reported.graded_attempts, 2);
  assert.equal(reported.course_title, "Cargo Securement");
  assert.equal(reported.completed_content_count, 3);
  const courses = await request("/api/courses");
  assert.equal(courses.body.courses.find((item) => item.id === course.id).completedAssignmentCount, 1);
  const audit = await db.query("SELECT action FROM audit_events WHERE affected_record=$1 ORDER BY occurred_at", [assignment.id]);
  assert.deepEqual(audit.rows.map((row) => row.action).filter((action) => action.startsWith("Course")),
    ["Course assessment attempt started", "Course assessment attempt failed", "Course assessment attempt started", "Course completed"]);
});

test("exhausting the attempt limit records a failing status; office employees, acknowledgments, and courses without content are handled", async () => {
  const course = await createPublishedCourse({ title: "Workplace Ethics", category: "HR", audience: "Office Employees", questionCount: 2, passingScore: 100, maxAttempts: 1, acknowledgmentRequired: true, requireUploads: true }, 3);
  const assignment = await assign({ officeEmployeeId: "OFFICE-LOCAL", testId: course.testId, dueDate: "2030-06-01" });
  const listed = (await request("/api/my/courses", { cookie: officeCookie })).body.courses.find((item) => item.assignmentId === assignment.id);
  assert.equal(listed.canStartAssessment, true, "no content items means nothing is pending before the assessment");
  assert.equal(listed.acknowledgmentRequired, true);

  const start = await request(`/api/my/courses/${assignment.id}/attempts`, { cookie: officeCookie, method: "POST" });
  assert.equal(start.response.status, 201, JSON.stringify(start.body));
  const answers = await correctAnswersFor(start.body.attempt.id);
  const first = start.body.attempt.questions[0];
  answers[first.id] = (answers[first.id] + 1) % first.options.length;
  const unacknowledged = await request(`/api/my/courses/${assignment.id}/attempts/${start.body.attempt.id}/submit`, { cookie: officeCookie, method: "POST", body: JSON.stringify({ answers }) });
  assert.equal(unacknowledged.response.status, 400);
  assert.match(unacknowledged.body.error, /Acknowledge/);
  const submitted = await request(`/api/my/courses/${assignment.id}/attempts/${start.body.attempt.id}/submit`, { cookie: officeCookie, method: "POST", body: JSON.stringify({ answers, acknowledged: true }) });
  assert.equal(submitted.response.status, 200, JSON.stringify(submitted.body));
  assert.equal(submitted.body.result.passed, false);
  assert.equal(submitted.body.course.status, "Failed");
  assert.equal(submitted.body.course.action, "review");
  assert.equal(submitted.body.course.attemptsRemaining, 0);
  const record = (await db.query("SELECT status, score, last_attempt_passed, completed_at FROM training_assignments WHERE id=$1", [assignment.id])).rows[0];
  assert.equal(record.status, "Failed");
  assert.equal(record.score, 50);
  assert.equal(record.last_attempt_passed, false);
  assert.equal(record.completed_at, null);
  const retry = await request(`/api/my/courses/${assignment.id}/attempts`, { cookie: officeCookie, method: "POST" });
  assert.equal(retry.response.status, 409);
});

test("action resolution follows the saved record", () => {
  const base = { status: "Open", attemptsRemaining: 2, hasInProgressAttempt: false, progressPercent: 0, startedAt: null, attemptsUsed: 0 };
  assert.equal(actionFor(base), "start");
  assert.equal(actionFor({ ...base, progressPercent: 15 }), "continue");
  assert.equal(actionFor({ ...base, hasInProgressAttempt: true }), "continue");
  assert.equal(actionFor({ ...base, attemptsUsed: 1, attemptsRemaining: 1 }), "continue");
  assert.equal(actionFor({ ...base, attemptsRemaining: 0, attemptsUsed: 2 }), "review");
  assert.equal(actionFor({ ...base, status: "Completed" }), "review");
  assert.equal(actionFor({ ...base, status: "Failed" }), "review");
});

test("published assessments are not assigned automatically; My tests lists only assigned ones for drivers and office employees", async () => {
  const assignedCourse = await createPublishedCourse({ title: "Assigned Only", category: "Safety", audience: "Both", questionCount: 2, passingScore: 50, maxAttempts: 2 }, 3);
  const unassignedCourse = await createPublishedCourse({ title: "Published Not Assigned", category: "Safety", audience: "Both", questionCount: 2, passingScore: 50, maxAttempts: 2 }, 3);
  const driverAssignment = await assign({ driverId: "DRV-LOCAL", testId: assignedCourse.testId, dueDate: "2030-07-01" });
  const officeAssignment = await assign({ officeEmployeeId: "OFFICE-LOCAL", testId: assignedCourse.testId, dueDate: "2030-07-01" });

  for (const [label, prefix, cookie, assignmentId] of [["driver", "driver", driverCookie, driverAssignment.id], ["office employee", "office", officeCookie, officeAssignment.id]]) {
    const list = await request(`/api/${prefix}/tests`, { cookie });
    assert.equal(list.response.status, 200, `${label}: ${JSON.stringify(list.body)}`);
    const ids = list.body.tests.map((item) => item.id);
    assert.ok(ids.includes(assignedCourse.testId), `${label} sees the assigned assessment`);
    assert.ok(!ids.includes(unassignedCourse.testId), `${label} never sees a merely published assessment`);
    const card = list.body.tests.find((item) => item.id === assignedCourse.testId);
    assert.equal(card.assignmentId, assignmentId);
    assert.equal(card.canStartAssessment, true);
    assert.equal(card.requiredContentComplete, true);

    // Direct API access to an unassigned assessment is refused and audited; the role namespaces are enforced.
    const denied = await request(`/api/${prefix}/tests/${unassignedCourse.testId}/attempts`, { cookie, method: "POST" });
    assert.equal(denied.response.status, 403, `${label}: ${JSON.stringify(denied.body)}`);
    assert.match(denied.body.error, /not been assigned to you/);
    const wrongNamespace = await request(`/api/${prefix === "driver" ? "office" : "driver"}/tests/${assignedCourse.testId}/attempts`, { cookie, method: "POST" });
    assert.equal(wrongNamespace.response.status, 403);
  }
  const audited = await db.query("SELECT count(*)::int AS denials FROM audit_events WHERE action='Assessment access denied' AND affected_record=$1", [unassignedCourse.testId]);
  assert.equal(audited.rows[0].denials, 2);

  // Nothing assigned to a brand-new account: an empty list, not everything that is published.
  const invite = await request("/api/drivers", { method: "POST", body: JSON.stringify({ name: "Nobody Assigned", employeeId: "DRV-NOBODY", email: "nobody@example.com" }) });
  assert.equal(invite.response.status, 201, JSON.stringify(invite.body));
  const unassignedScope = await db.query("SELECT count(*)::int AS total FROM training_assignments WHERE driver_id=$1", [invite.body.driver.id]);
  assert.equal(unassignedScope.rows[0].total, 0);
});

test("an assigned assessment stays locked until the required training material is complete, for both roles", async () => {
  const course = await createPublishedCourse({ title: "Locked Until Trained", category: "Compliance", audience: "Both", questionCount: 2, passingScore: 50, maxAttempts: 3, requireUploads: true }, 3);
  const requiredId = await uploadContent(course.id, "required.pdf", "application/pdf", Buffer.from("%PDF-1.4 required"));
  const optionalMeta = await request(`/api/courses/${course.id}/content`, { method: "POST", body: JSON.stringify({ title: "Optional extra", fileName: "extra.pdf", mimeType: "application/pdf", required: false }) });
  assert.equal(optionalMeta.response.status, 201);
  const driverAssignment = await assign({ driverId: "DRV-LOCAL", testId: course.testId, dueDate: "2030-08-01" });
  const officeAssignment = await assign({ officeEmployeeId: "OFFICE-LOCAL", testId: course.testId, dueDate: "2030-08-01" });

  for (const [prefix, cookie, assignmentId] of [["driver", driverCookie, driverAssignment.id], ["office", officeCookie, officeAssignment.id]]) {
    let card = (await request(`/api/${prefix}/tests`, { cookie })).body.tests.find((item) => item.id === course.testId);
    assert.equal(card.canStartAssessment, false);
    assert.equal(card.requiredContentCount, 1, "optional material does not gate the assessment");
    assert.equal(card.completedRequiredCount, 0);

    const lockedViaTests = await request(`/api/${prefix}/tests/${course.testId}/attempts`, { cookie, method: "POST" });
    assert.equal(lockedViaTests.response.status, 409);
    assert.match(lockedViaTests.body.error, /Complete all required training content/);
    const lockedViaCourse = await request(`/api/my/courses/${assignmentId}/attempts`, { cookie, method: "POST" });
    assert.equal(lockedViaCourse.response.status, 409);

    // Partial progress is not enough; completing the required item unlocks it.
    await request(`/api/my/courses/${assignmentId}/content/${requiredId}/progress`, { cookie, method: "PUT", body: JSON.stringify({ percent: 60 }) });
    assert.equal((await request(`/api/${prefix}/tests/${course.testId}/attempts`, { cookie, method: "POST" })).response.status, 409);
    await request(`/api/my/courses/${assignmentId}/content/${requiredId}/progress`, { cookie, method: "PUT", body: JSON.stringify({ percent: 100 }) });
    card = (await request(`/api/${prefix}/tests`, { cookie })).body.tests.find((item) => item.id === course.testId);
    assert.equal(card.canStartAssessment, true);
    const started = await request(`/api/${prefix}/tests/${course.testId}/attempts`, { cookie, method: "POST" });
    assert.equal(started.response.status, 201, JSON.stringify(started.body));
    assert.equal(started.body.attempt.assignmentId, assignmentId);

    // Passing completes the training record; a completed assignment cannot be re-taken.
    const passed = await request(`/api/${prefix}/attempts/${started.body.attempt.id}/submit`, { cookie, method: "POST", body: JSON.stringify({ answers: await correctAnswersFor(started.body.attempt.id) }) });
    assert.equal(passed.response.status, 200, JSON.stringify(passed.body));
    assert.equal(passed.body.result.passed, true);
    assert.equal(passed.body.course.status, "Completed");
    assert.equal(passed.body.course.progressPercent, 100);
    const record = (await db.query("SELECT status, completed_at, score FROM training_assignments WHERE id=$1", [assignmentId])).rows[0];
    assert.equal(record.status, "Completed");
    assert.ok(record.completed_at);
    assert.equal(record.score, 100);
    card = (await request(`/api/${prefix}/tests`, { cookie })).body.tests.find((item) => item.id === course.testId);
    assert.equal(card.passed, true);
    assert.equal(card.status, "Completed");
    assert.equal((await request(`/api/${prefix}/tests/${course.testId}/attempts`, { cookie, method: "POST" })).response.status, 409);
  }
});

test("attempts from one participant cannot be submitted by another, and historical attempts remain readable", async () => {
  const course = await createPublishedCourse({ title: "Attempt Ownership", category: "Safety", audience: "Both", questionCount: 2, passingScore: 50, maxAttempts: 1 }, 3);
  const driverAssignment = await assign({ driverId: "DRV-LOCAL", testId: course.testId, dueDate: "2030-09-01" });
  await assign({ officeEmployeeId: "OFFICE-LOCAL", testId: course.testId, dueDate: "2030-09-01" });
  const started = await request(`/api/driver/tests/${course.testId}/attempts`, { cookie: driverCookie, method: "POST" });
  assert.equal(started.response.status, 201);
  const hijack = await request(`/api/office/attempts/${started.body.attempt.id}/submit`, { cookie: officeCookie, method: "POST", body: JSON.stringify({ answers: {} }) });
  assert.equal(hijack.response.status, 404, "another participant's attempt is invisible");
  const asAdmin = await request(`/api/driver/attempts/${started.body.attempt.id}/submit`, { method: "POST", body: JSON.stringify({ answers: {} }) });
  assert.equal(asAdmin.response.status, 403);

  // A pre-existing attempt without an assignment link (from before assignment scoping) is still graded and kept.
  const legacyId = "legacy-attempt-1";
  const snapshot = (await db.query("SELECT question_snapshot, config_snapshot FROM test_attempts WHERE id=$1", [started.body.attempt.id])).rows[0];
  const driverUser = (await db.query("SELECT id FROM users WHERE email=$1", ["driver@delgado.local"])).rows[0];
  await db.query(
    `INSERT INTO test_attempts (id, test_id, test_title, user_id, config_snapshot, question_snapshot, status)
     VALUES ($1, $2, 'Legacy', $3, $4::jsonb, $5::jsonb, 'in-progress')`,
    [legacyId, course.testId, driverUser.id, JSON.stringify(snapshot.config_snapshot), JSON.stringify(snapshot.question_snapshot)]
  );
  const legacySubmit = await request(`/api/driver/attempts/${legacyId}/submit`, { cookie: driverCookie, method: "POST", body: JSON.stringify({ answers: await correctAnswersFor(legacyId) }) });
  assert.equal(legacySubmit.response.status, 200, JSON.stringify(legacySubmit.body));
  assert.equal(legacySubmit.body.result.passed, true);
  assert.equal((await db.query("SELECT status FROM test_attempts WHERE id=$1", [legacyId])).rows[0].status, "completed");
  assert.equal((await db.query("SELECT status FROM training_assignments WHERE id=$1", [driverAssignment.id])).rows[0].status, "Open", "legacy attempts do not alter assignment records");
  const history = await request(`/api/tests/${course.testId}/attempts`);
  assert.ok(history.body.attempts.some((item) => item.id === legacyId));
});

test("Resume Course: the last saved position inside unfinished content is stored, listed, follows the furthest point, and clears on completion", async () => {
  const course = await createPublishedCourse({ title: "Resume Position", category: "Safety", audience: "Both", questionCount: 2, passingScore: 50, maxAttempts: 2, durationMinutes: 45 }, 3);
  const pdfId = await uploadContent(course.id, "handbook.pdf", "application/pdf", Buffer.from("%PDF-1.4 handbook"));
  const videoId = await uploadContent(course.id, "briefing.mp4", "video/mp4", Buffer.from("fake mp4"));
  const assignment = await assign({ driverId: "DRV-LOCAL", testId: course.testId, dueDate: "2030-10-01" });
  const progressUrl = (contentId) => `/api/my/courses/${assignment.id}/content/${contentId}/progress`;

  // Nothing saved yet: no resume point, duration is reported for the portal.
  let listed = (await request("/api/my/courses", { cookie: driverCookie })).body.courses.find((item) => item.assignmentId === assignment.id);
  assert.equal(listed.resume, null);
  assert.equal(listed.durationMinutes, 45);
  assert.equal(listed.lastProgressAt, null);

  // Page 2 of 5 in the handbook is saved with the percentage and comes back as the resume point.
  let saved = await request(progressUrl(pdfId), { cookie: driverCookie, method: "PUT", body: JSON.stringify({ percent: 40, position: { page: 2, pageCount: 5 } }) });
  assert.equal(saved.response.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.course.content.find((item) => item.id === pdfId).position, { page: 2, pageCount: 5 });
  assert.deepEqual(saved.body.course.resume, {
    contentId: pdfId, title: "handbook.pdf", type: "pdf", percent: 40, position: { page: 2, pageCount: 5 }, savedAt: saved.body.course.resume.savedAt
  });
  assert.ok(saved.body.course.lastProgressAt);
  listed = (await request("/api/my/courses", { cookie: driverCookie })).body.courses.find((item) => item.assignmentId === assignment.id);
  assert.equal(listed.resume.contentId, pdfId);
  assert.equal(listed.resume.position.page, 2);
  assert.equal(listed.action, "continue");

  // Re-reading an earlier page neither lowers the percentage nor moves the saved position backwards.
  saved = await request(progressUrl(pdfId), { cookie: driverCookie, method: "PUT", body: JSON.stringify({ percent: 20, position: { page: 1, pageCount: 5 } }) });
  assert.equal(saved.body.course.content.find((item) => item.id === pdfId).percent, 40);
  assert.deepEqual(saved.body.course.content.find((item) => item.id === pdfId).position, { page: 2, pageCount: 5 });
  // A save without a position keeps the previous one; a later save moves it forward.
  saved = await request(progressUrl(pdfId), { cookie: driverCookie, method: "PUT", body: JSON.stringify({ percent: 60 }) });
  assert.deepEqual(saved.body.course.content.find((item) => item.id === pdfId).position, { page: 2, pageCount: 5 });
  saved = await request(progressUrl(pdfId), { cookie: driverCookie, method: "PUT", body: JSON.stringify({ percent: 80, position: { page: 4, pageCount: 5 } }) });
  assert.deepEqual(saved.body.course.content.find((item) => item.id === pdfId).position, { page: 4, pageCount: 5 });

  // The most recently saved unfinished item wins: watching part of the video moves the resume point there.
  saved = await request(progressUrl(videoId), { cookie: driverCookie, method: "PUT", body: JSON.stringify({ percent: 30, position: { seconds: 72.4, duration: 240 } }) });
  assert.equal(saved.body.course.resume.contentId, videoId);
  assert.deepEqual(saved.body.course.resume.position, { seconds: 72.4, duration: 240 });

  // Finishing the video removes it as a resume candidate; the unfinished handbook becomes the resume point again.
  saved = await request(progressUrl(videoId), { cookie: driverCookie, method: "PUT", body: JSON.stringify({ percent: 100, position: { seconds: 240, duration: 240 } }) });
  assert.equal(saved.body.course.resume.contentId, pdfId);
  assert.equal(saved.body.course.resume.position.page, 4);
  saved = await request(progressUrl(pdfId), { cookie: driverCookie, method: "PUT", body: JSON.stringify({ percent: 100, position: { page: 5, pageCount: 5 } }) });
  assert.equal(saved.body.course.resume, null, "every item complete: nothing left to resume inside the content");
  assert.equal(saved.body.course.canStartAssessment, true);

  // Positions are validated: they must be flat objects of non-negative numbers with sane keys.
  for (const position of [[1, 2], { page: "two" }, { page: -1 }, { "drop table": 1 }, "page 2", { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8, i: 9 }]) {
    const rejected = await request(progressUrl(pdfId), { cookie: driverCookie, method: "PUT", body: JSON.stringify({ percent: 100, position }) });
    assert.equal(rejected.response.status, 400, `rejects ${JSON.stringify(position)}`);
  }
  const stored = (await db.query("SELECT position FROM course_progress WHERE assignment_id=$1 AND content_id=$2", [assignment.id, pdfId])).rows[0];
  assert.deepEqual(stored.position, { page: 5, pageCount: 5 });
});
