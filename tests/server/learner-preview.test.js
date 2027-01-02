// Developer-only "View as learner" preview: authorization, isolation to the selected learner, server-enforced
// read-only access, expiry, and audit logging. Runs the real Express app against an in-process PGlite database.
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createApp } from "../../server/app.js";
import { initializeDatabase } from "../../server/database.js";
import { PREVIEW_COOKIE } from "../../server/learner-preview.js";

let db, server, baseUrl;
let developer, driver, office;
let driverUser, officeUser, developerUser;
let driverAssignment, officeAssignment, course, contentId;
const password = "local-only-change-me";

async function request(path, { cookie = "", method = "GET", body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { cookie, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const payload = response.status === 204 ? null : await response.json().catch(() => null);
  return { response, body: payload };
}

async function login(email) {
  const { response, body } = await request("/api/auth/local", { method: "POST", body: { email, password } });
  assert.equal(response.status, 200, JSON.stringify(body));
  return response.headers.getSetCookie().find((value) => value.startsWith("delgado_session=")).split(";")[0];
}

function previewCookieFrom(response) {
  const header = response.headers.getSetCookie().find((value) => value.startsWith(`${PREVIEW_COOKIE}=`));
  assert.ok(header, "preview cookie is set");
  assert.match(header, /HttpOnly/);
  assert.match(header, /SameSite=Strict/);
  return header.split(";")[0];
}

async function startPreview(sessionCookie, userId) {
  const result = await request("/api/developer/learner-preview", { cookie: sessionCookie, method: "POST", body: { userId } });
  assert.equal(result.response.status, 201, JSON.stringify(result.body));
  return { ...result, cookie: `${sessionCookie}; ${previewCookieFrom(result.response)}` };
}

async function auditRows(action) {
  return (await db.query("SELECT * FROM audit_events WHERE action=$1 ORDER BY occurred_at", [action])).rows;
}

async function count(sql, params = []) {
  return (await db.query(sql, params)).rows[0].count;
}

before(async () => {
  db = new PGlite();
  await initializeDatabase(db);
  server = createApp({ db, objectStore: null, staticPath: "/nonexistent-static-directory" }).listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  developer = await login("admin@delgado.local");
  driver = await login("driver@delgado.local");
  office = await login("office@delgado.local");
  developerUser = (await request("/api/session", { cookie: developer })).body.user;
  driverUser = (await request("/api/session", { cookie: driver })).body.user;
  officeUser = (await request("/api/session", { cookie: office })).body.user;

  const created = await request("/api/courses", { cookie: developer, method: "POST", body: { title: "Preview Isolation Course", category: "Safety", audience: "Both", questionCount: 1, passingScore: 50, maxAttempts: 2, timeLimitMinutes: 1 } });
  assert.equal(created.response.status, 201, JSON.stringify(created.body));
  course = created.body.course;
  const question = await request(`/api/question-banks/${course.questionBankId}/questions`, { cookie: developer, method: "POST", body: { prompt: "Chocks first?", type: "true-false", correctAnswer: 0 } });
  assert.equal(question.response.status, 201);
  const content = await request(`/api/courses/${course.id}/content`, { cookie: developer, method: "POST", body: { title: "Lesson", fileName: "lesson.pdf", mimeType: "application/pdf", size: 10 } });
  assert.equal(content.response.status, 201, JSON.stringify(content.body));
  contentId = content.body.contentId;
  assert.equal((await request(`/api/courses/${course.id}/publish`, { cookie: developer, method: "POST" })).response.status, 200);
  driverAssignment = (await request("/api/training-assignments", { cookie: developer, method: "POST", body: { driverId: "DRV-LOCAL", testId: course.testId, dueDate: "2030-01-31" } })).body.assignment;
  officeAssignment = (await request("/api/training-assignments", { cookie: developer, method: "POST", body: { officeEmployeeId: "OFFICE-LOCAL", testId: course.testId, dueDate: "2030-01-31" } })).body.assignment;
  assert.ok(driverAssignment?.id && officeAssignment?.id);
  // The driver has reviewed part of the lesson; the preview must show exactly this saved state.
  const progress = await request(`/api/my/courses/${driverAssignment.id}/content/${contentId}/progress`, { cookie: driver, method: "PUT", body: { percent: 40, position: { page: 2, pageCount: 5 } } });
  assert.equal(progress.response.status, 200, JSON.stringify(progress.body));
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await db?.close();
});

test("only the Developer may start a preview, and only of driver or office employee accounts", async () => {
  for (const [label, cookie] of [["driver", driver], ["office employee", office]]) {
    const denied = await request("/api/developer/learner-preview", { cookie, method: "POST", body: { userId: driverUser.id } });
    assert.equal(denied.response.status, 403, `${label}: ${JSON.stringify(denied.body)}`);
    assert.ok(!denied.response.headers.getSetCookie().some((value) => value.startsWith(`${PREVIEW_COOKIE}=`)), `${label} never receives a preview cookie`);
  }
  const unauthenticated = await request("/api/developer/learner-preview", { method: "POST", body: { userId: driverUser.id } });
  assert.equal(unauthenticated.response.status, 401);

  // A promoted office Administrator is still not the Developer.
  await request(`/api/admin/accounts/${officeUser.id}/staff-access`, { cookie: developer, method: "PATCH", body: { access: "admin" } });
  try {
    assert.equal((await request("/api/session", { cookie: office })).body.user.staffAccess, "admin");
    const adminDenied = await request("/api/developer/learner-preview", { cookie: office, method: "POST", body: { userId: driverUser.id } });
    assert.equal(adminDenied.response.status, 403);
    const adminExit = await request("/api/developer/learner-preview/exit", { cookie: office, method: "POST" });
    assert.equal(adminExit.response.status, 403);
  } finally {
    await request(`/api/admin/accounts/${officeUser.id}/staff-access`, { cookie: developer, method: "PATCH", body: { access: "none" } });
  }
  const denials = await auditRows("Learner preview denied");
  assert.ok(denials.length >= 3, "denied attempts are audited");
  assert.ok(denials.every((row) => row.status === "denied" && row.affected_user_id === driverUser.id));
  assert.ok(denials.some((row) => row.actor_id === driverUser.id) && denials.some((row) => row.actor_id === officeUser.id));

  // Targets: administrators (including the Developer) and unknown accounts have no learner portal.
  assert.equal((await request("/api/developer/learner-preview", { cookie: developer, method: "POST", body: { userId: developerUser.id } })).response.status, 409);
  assert.equal((await request("/api/developer/learner-preview", { cookie: developer, method: "POST", body: { userId: randomUUID() } })).response.status, 404);
  assert.equal((await request("/api/developer/learner-preview", { cookie: developer, method: "POST", body: {} })).response.status, 400);
  assert.equal(await count("SELECT count(*)::int AS count FROM learner_preview_sessions"), 0);
});

test("preview shows exactly the selected learner's portal while the Developer keeps their own identity", async () => {
  const { body, cookie } = await startPreview(developer, driverUser.id);
  try {
    assert.equal(body.preview.readOnly, true);
    assert.equal(body.preview.learner.id, driverUser.id);
    assert.equal(body.preview.learner.role, "driver");
    assert.equal(body.preview.learner.displayName, "Demo Driver");
    assert.equal(body.preview.learner.employeeId, "DRV-LOCAL");
    assert.ok(new Date(body.preview.expiresAt).getTime() > Date.now());
    assert.ok(new Date(body.preview.expiresAt).getTime() <= Date.now() + body.durationMinutes * 60_000 + 5_000);

    // The session still belongs to the Developer; the preview is reported alongside, not instead of it.
    const session = (await request("/api/session", { cookie })).body;
    assert.equal(session.user.id, developerUser.id);
    assert.equal(session.user.staffAccess, "developer");
    assert.equal(session.user.role, "admin");
    assert.equal(session.preview.id, body.preview.id);
    assert.equal(session.preview.learner.id, driverUser.id);
    assert.equal(session.preview.participant, undefined, "internal participant record is not exposed");

    const own = (await request("/api/my/courses", { cookie: driver })).body.courses;
    const previewed = (await request("/api/my/courses", { cookie })).body.courses;
    assert.deepEqual(previewed.map((item) => item.assignmentId), own.map((item) => item.assignmentId));
    const card = previewed.find((item) => item.assignmentId === driverAssignment.id);
    assert.equal(card.progressPercent, own.find((item) => item.assignmentId === driverAssignment.id).progressPercent);
    assert.equal(card.action, "continue");
    assert.equal(card.resume.position.page, 2);
    assert.ok(!previewed.some((item) => item.assignmentId === officeAssignment.id), "another learner's assignments are not visible");

    const opened = await request(`/api/my/courses/${driverAssignment.id}`, { cookie });
    assert.equal(opened.response.status, 200);
    assert.equal(opened.body.course.content[0].percent, 40);
    assert.equal((await request(`/api/my/courses/${officeAssignment.id}`, { cookie })).response.status, 404, "other learners' assignments stay unguessable");

    const tests = await request("/api/driver/tests", { cookie });
    assert.equal(tests.response.status, 200);
    assert.deepEqual(tests.body.tests.map((item) => item.assignmentId), [driverAssignment.id]);
    assert.equal((await request("/api/office/tests", { cookie })).response.status, 403, "the preview is bound to the learner's role");

    // The Developer's own tools remain readable (the identity has not changed) ...
    assert.equal((await request("/api/admin/accounts", { cookie })).response.status, 200);
    // ... but without the preview cookie the Developer has no learner portal of their own.
    assert.equal((await request("/api/my/courses", { cookie: developer })).response.status, 403);

    const started = await auditRows("Learner preview started");
    assert.equal(started.length, 1);
    assert.equal(started[0].actor_id, developerUser.id);
    assert.equal(started[0].affected_user_id, driverUser.id);
    assert.equal(started[0].updated_values.learnerEmail, "driver@delgado.local");
    assert.equal(started[0].updated_values.previewId, body.preview.id);
  } finally {
    await request("/api/developer/learner-preview/exit", { cookie, method: "POST" });
  }
});

test("preview sessions are read-only on the server and cause no writes or notifications", async () => {
  // A stale, time-limited attempt that the learner's own visit would close: the preview must leave it alone.
  const staleAttempt = randomUUID();
  await db.query(
    `INSERT INTO test_attempts (id, test_id, test_title, user_id, assignment_id, status, started_at, config_snapshot, question_snapshot)
     VALUES ($1, $2, 'Preview Isolation Course', $3, $4, 'in-progress', now() - interval '2 hours', '{"timeLimitMinutes":1,"passingScore":50}'::jsonb, '[]'::jsonb)`,
    [staleAttempt, course.testId, driverUser.id, driverAssignment.id]
  );
  const snapshot = async () => ({
    progress: await count("SELECT count(*)::int AS count FROM course_progress"),
    progressSum: (await db.query("SELECT coalesce(sum(percent),0)::int AS count FROM course_progress")).rows[0].count,
    attempts: await count("SELECT count(*)::int AS count FROM test_attempts"),
    stale: (await db.query("SELECT status FROM test_attempts WHERE id=$1", [staleAttempt])).rows[0].status,
    assignment: (await db.query("SELECT status, progress_percent, score, completed_at FROM training_assignments WHERE id=$1", [driverAssignment.id])).rows[0],
    outbox: await count("SELECT count(*)::int AS count FROM notification_outbox"),
    mfa: await count("SELECT count(*)::int AS count FROM mfa_configurations"),
    passwordHashes: (await db.query("SELECT id, password_hash FROM users ORDER BY id")).rows,
    reminders: await count("SELECT count(*)::int AS count FROM notification_reminders"),
    users: (await db.query("SELECT id, account_status, staff_access, email FROM users ORDER BY id")).rows,
    drivers: await count("SELECT count(*)::int AS count FROM drivers"),
    assignments: await count("SELECT count(*)::int AS count FROM training_assignments")
  });
  const before = await snapshot();
  const { cookie } = await startPreview(developer, driverUser.id);
  try {
    // Reads work and the stale attempt is reported but not closed.
    const list = await request("/api/my/courses", { cookie });
    assert.equal(list.response.status, 200);
    assert.equal(list.body.courses.find((item) => item.assignmentId === driverAssignment.id).hasInProgressAttempt, true);
    assert.equal((await request(`/api/my/courses/${driverAssignment.id}`, { cookie })).response.status, 200);
    assert.equal((await request("/api/driver/tests", { cookie })).response.status, 200);

    const blocked = [
      ["PUT", `/api/my/courses/${driverAssignment.id}/content/${contentId}/progress`, { percent: 100 }],
      ["POST", `/api/my/courses/${driverAssignment.id}/attempts`, undefined],
      ["POST", `/api/my/courses/${driverAssignment.id}/attempts/${staleAttempt}/submit`, { answers: {}, acknowledged: true }],
      ["POST", `/api/driver/tests/${course.testId}/attempts`, undefined],
      ["POST", `/api/driver/attempts/${staleAttempt}/submit`, { answers: {} }],
      ["POST", "/api/drivers", { name: "Should Not Exist", employeeId: "DRV-PREVIEW-BLOCKED" }],
      ["POST", "/api/training-assignments", { driverId: "DRV-LOCAL", testId: course.testId, dueDate: "2031-01-01" }],
      ["POST", `/api/training-assignments/${driverAssignment.id}/cancel`, undefined],
      ["PATCH", `/api/admin/accounts/${officeUser.id}/staff-access`, { access: "admin" }],
      ["POST", `/api/admin/accounts/${driverUser.id}/suspend`, { reason: "preview must not do this" }],
      ["POST", `/api/admin/accounts/${driverUser.id}/reset-password`, undefined],
      ["POST", "/api/notifications/test", { recipient: "nobody@example.com" }],
      ["POST", "/api/courses", { title: "Preview write" }],
      ["DELETE", `/api/drivers/${driverUser.driverId}`, undefined],
      // Routes registered ahead of the shared /api authentication middleware must be refused too.
      ["POST", `/api/users/${driverUser.id}/mfa/setup`, { method: "totp" }],
      ["POST", `/api/users/${driverUser.id}/mfa/verify`, { verified: true }],
      ["POST", "/api/security/mfa/begin", undefined],
      ["POST", "/api/security/mfa/confirm", { code: "012345" }],
      ["POST", "/api/auth/change-password", { currentPassword: password, newPassword: "Another-Password-1!" }]
    ];
    for (const [method, path, body] of blocked) {
      const result = await request(path, { cookie, method, body });
      assert.equal(result.response.status, 403, `${method} ${path}: ${JSON.stringify(result.body)}`);
      assert.equal(result.body.previewReadOnly, true, `${method} ${path} is refused as a preview write`);
    }
    assert.deepEqual(await snapshot(), before, "nothing in the database changed during the preview");

    const blockedAudits = await auditRows("Learner preview write blocked");
    assert.equal(blockedAudits.length, blocked.length);
    assert.ok(blockedAudits.every((row) => row.status === "denied" && row.actor_id === developerUser.id && row.affected_user_id === driverUser.id));
    assert.ok(blockedAudits.some((row) => row.updated_values.method === "PUT" && row.updated_values.path.endsWith("/progress")));
  } finally {
    const exit = await request("/api/developer/learner-preview/exit", { cookie, method: "POST" });
    assert.equal(exit.response.status, 200);
    assert.equal(exit.body.ended, true);
    assert.ok(exit.response.headers.getSetCookie().some((value) => value.startsWith(`${PREVIEW_COOKIE}=;`) && value.includes("Max-Age=0")), "exit clears the preview cookie");
  }
  // After exit the Developer is writable again, and the learner's own visit still applies the normal sweep.
  assert.equal((await request("/api/session", { cookie: developer })).body.preview, null);
  const own = await request("/api/my/courses", { cookie: driver });
  assert.equal(own.response.status, 200);
  assert.equal((await db.query("SELECT status FROM test_attempts WHERE id=$1", [staleAttempt])).rows[0].status, "expired");
  const ended = await auditRows("Learner preview ended");
  assert.ok(ended.some((row) => row.updated_values.reason === "exit" && row.affected_user_id === driverUser.id));
});

test("a stale preview cookie is ignored for other users and an exited preview grants nothing", async () => {
  const { body, cookie } = await startPreview(developer, officeUser.id);
  const previewCookie = cookie.split("; ").find((part) => part.startsWith(`${PREVIEW_COOKIE}=`));
  // Another account presenting the Developer's preview cookie keeps seeing only their own portal.
  const hijack = await request("/api/my/courses", { cookie: `${driver}; ${previewCookie}` });
  assert.equal(hijack.response.status, 200);
  assert.deepEqual(hijack.body.courses.map((item) => item.assignmentId), [driverAssignment.id]);
  assert.ok(hijack.response.headers.getSetCookie().some((value) => value.startsWith(`${PREVIEW_COOKIE}=;`)), "the foreign cookie is cleared");
  assert.equal((await request("/api/session", { cookie: `${driver}; ${previewCookie}` })).body.preview, null);

  // The office employee's portal is what the Developer sees while this preview is active.
  const previewed = await request("/api/office/tests", { cookie });
  assert.equal(previewed.response.status, 200);
  assert.deepEqual(previewed.body.tests.map((item) => item.assignmentId), [officeAssignment.id]);
  assert.equal((await request("/api/driver/tests", { cookie })).response.status, 403);

  await request("/api/developer/learner-preview/exit", { cookie, method: "POST" });
  // Replaying the ended preview cookie no longer grants the learner view or read-only mode.
  assert.equal((await request("/api/my/courses", { cookie })).response.status, 403);
  assert.equal((await request("/api/session", { cookie })).body.preview, null);
  const record = (await db.query("SELECT ended_at, end_reason FROM learner_preview_sessions WHERE id=$1", [body.preview.id])).rows[0];
  assert.ok(record.ended_at);
  assert.equal(record.end_reason, "exit");
});

test("previews are time-limited, replaced by a newer preview, and ended by sign-out", async () => {
  const first = await startPreview(developer, driverUser.id);
  const second = await startPreview(developer, officeUser.id);
  const replaced = (await db.query("SELECT end_reason FROM learner_preview_sessions WHERE id=$1", [first.body.preview.id])).rows[0];
  assert.equal(replaced.end_reason, "replaced");
  assert.equal((await request("/api/session", { cookie: first.cookie })).body.preview, null, "the replaced cookie is dead");

  // Force the active preview past its expiry: the next request ends it, clears the cookie, and restores writes.
  await db.query("UPDATE learner_preview_sessions SET expires_at = now() - interval '1 second' WHERE id=$1", [second.body.preview.id]);
  const expired = await request("/api/session", { cookie: second.cookie });
  assert.equal(expired.body.preview, null);
  assert.equal(expired.body.user.id, developerUser.id);
  assert.ok(expired.response.headers.getSetCookie().some((value) => value.startsWith(`${PREVIEW_COOKIE}=;`)));
  assert.equal((await db.query("SELECT end_reason FROM learner_preview_sessions WHERE id=$1", [second.body.preview.id])).rows[0].end_reason, "expired");
  assert.ok((await auditRows("Learner preview ended")).some((row) => row.updated_values.previewId === second.body.preview.id && row.updated_values.reason === "expired"));
  const writable = await request("/api/drivers", { cookie: second.cookie, method: "POST", body: { name: "After Expiry", employeeId: `DRV-AFTER-${Date.now()}` } });
  assert.equal(writable.response.status, 201, JSON.stringify(writable.body));

  // Signing out ends any preview that is still active.
  const developerAgain = await login("admin@delgado.local");
  const third = await startPreview(developerAgain, driverUser.id);
  const logout = await request("/api/auth/logout", { cookie: third.cookie, method: "POST" });
  assert.equal(logout.response.status, 204);
  assert.ok(logout.response.headers.getSetCookie().some((value) => value.startsWith(`${PREVIEW_COOKIE}=;`)));
  assert.equal((await db.query("SELECT end_reason FROM learner_preview_sessions WHERE id=$1", [third.body.preview.id])).rows[0].end_reason, "signed_out");
  assert.equal(await count("SELECT count(*)::int AS count FROM learner_preview_sessions WHERE ended_at IS NULL"), 0);
});
