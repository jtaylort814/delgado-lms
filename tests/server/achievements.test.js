// Learner gamification: achievement eligibility from verified training records, duplicate prevention,
// role permissions, data isolation between learners, goals, monthly challenges, and the read-only
// Developer preview. Runs the real Express app against an in-process PGlite database.
import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createApp } from "../../server/app.js";
import { initializeDatabase } from "../../server/database.js";
import { PREVIEW_COOKIE } from "../../server/learner-preview.js";
import { ACHIEVEMENT_CATALOG, evaluateAchievements, evaluateRule, localDate, normalizeChallengeInput } from "../../server/achievements.js";

let db, server, baseUrl;
let admin, driver, office;
let driverUser, officeUser;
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

let courseCounter = 0;
async function publishCourse({ category = "General", passingScore = 50, maxAttempts = 3, audience = "Both" } = {}) {
  courseCounter += 1;
  const created = await request("/api/courses", { cookie: admin, method: "POST", body: {
    title: `Gamification Course ${courseCounter}`, category, audience, questionCount: 2, passingScore, maxAttempts, requireUploads: false, randomizeAnswers: false
  } });
  assert.equal(created.response.status, 201, JSON.stringify(created.body));
  const course = created.body.course;
  for (const index of [1, 2]) {
    const question = await request(`/api/question-banks/${course.questionBankId}/questions`, { cookie: admin, method: "POST", body: { prompt: `Course ${courseCounter} question ${index}: wheel chocks first?`, type: "true-false", correctAnswer: 0 } });
    assert.equal(question.response.status, 201, JSON.stringify(question.body));
  }
  assert.equal((await request(`/api/courses/${course.id}/publish`, { cookie: admin, method: "POST" })).response.status, 200);
  return course;
}

async function assign(course, target, dueDate = "2030-01-31") {
  const result = await request("/api/training-assignments", { cookie: admin, method: "POST", body: { ...target, testId: course.testId, dueDate } });
  assert.equal(result.response.status, 201, JSON.stringify(result.body));
  return result.body.assignment;
}

// Answers every question correctly, or deliberately wrong when `pass` is false; returns the submit payload.
async function takeAssessment(cookie, assignmentId, { pass = true, wrongCount = 0 } = {}) {
  const started = await request(`/api/my/courses/${assignmentId}/attempts`, { cookie, method: "POST" });
  assert.equal(started.response.status, 201, JSON.stringify(started.body));
  const snapshot = (await db.query("SELECT question_snapshot FROM test_attempts WHERE id=$1", [started.body.attempt.id])).rows[0].question_snapshot;
  const answers = {};
  snapshot.forEach((question, index) => {
    const wrong = !pass || index < wrongCount;
    answers[question.id] = wrong ? (question.correctAnswer === 0 ? 1 : 0) : question.correctAnswer;
  });
  const submitted = await request(`/api/my/courses/${assignmentId}/attempts/${started.body.attempt.id}/submit`, { cookie, method: "POST", body: { answers, acknowledged: true } });
  assert.equal(submitted.response.status, 200, JSON.stringify(submitted.body));
  return submitted.body;
}

async function completeCourse(cookie, target, options = {}) {
  const course = await publishCourse(options);
  const assignment = await assign(course, target, options.dueDate);
  return { course, assignment, outcome: await takeAssessment(cookie, assignment.id, options) };
}

async function overview(cookie) {
  const result = await request("/api/my/achievements", { cookie });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return result.body.achievements;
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
  admin = await login("admin@delgado.local");
  driver = await login("driver@delgado.local");
  office = await login("office@delgado.local");
  driverUser = (await request("/api/session", { cookie: driver })).body.user;
  officeUser = (await request("/api/session", { cookie: office })).body.user;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await db?.close();
});

test("the catalogue rewards verified completions, preparation and consistency — never speed", () => {
  const keys = ACHIEVEMENT_CATALOG.map((item) => item.key);
  assert.equal(new Set(keys).size, keys.length, "badge keys are unique");
  for (const item of ACHIEVEMENT_CATALOG) {
    assert.ok(item.title && item.description && item.criteria && item.glyph, `${item.key} is fully described`);
    assert.doesNotMatch(`${item.title} ${item.description} ${item.criteria}`.toLowerCase(), /fast|quick|speed|minutes|seconds|rush/, `${item.key} does not reward rushing`);
    assert.ok(["Drivers", "Office Employees", "Both"].includes(item.audience));
  }
  const record = { assignments: [], completions: [], challengeCompletions: [] };
  for (const item of ACHIEVEMENT_CATALOG) {
    const progress = evaluateRule(item.rule, item.target, item.config, record);
    assert.equal(progress.qualified, false, `${item.key} is locked with no training on record`);
    assert.equal(progress.current, 0);
  }
});

test("a learner with no training has no badges, only locked badges with criteria and zero progress", async () => {
  const view = await overview(driver);
  assert.equal(view.summary.earned, 0);
  assert.equal(view.summary.completedCourses, 0);
  assert.ok(view.badges.length > 0);
  assert.ok(view.badges.every((badge) => !badge.earned && badge.criteria && badge.progress.percent === 0));
  assert.deepEqual(view.milestones.track.map((step) => step.target), [1, 5, 10, 25]);
  assert.deepEqual(view.milestones.next, { target: 1, remaining: 1, percent: 0 });
  assert.equal(await count("SELECT count(*)::int AS count FROM learner_achievements"), 0);
});

test("a failed attempt awards nothing; a verified completion awards the first-course milestone dated at the completion", async () => {
  const course = await publishCourse({ category: "Safety" });
  const assignment = await assign(course, { driverId: "DRV-LOCAL" });
  const failed = await takeAssessment(driver, assignment.id, { pass: false });
  assert.equal(failed.result.passed, false);
  assert.deepEqual(failed.achievements, { earned: [], challengesCompleted: [], goalsAchieved: [] });
  assert.equal(await count("SELECT count(*)::int AS count FROM learner_achievements WHERE user_id=$1", [driverUser.id]), 0);

  const passed = await takeAssessment(driver, assignment.id, { pass: true });
  assert.equal(passed.result.passed, true);
  assert.deepEqual(passed.achievements.earned.map((badge) => badge.key), ["first-course", "perfect-score"]);
  const first = passed.achievements.earned[0];
  assert.equal(first.earned, true);
  assert.equal(first.isNew, true);
  assert.equal(first.progress.percent, 100);
  const completedAt = (await db.query("SELECT completed_at FROM training_assignments WHERE id=$1", [assignment.id])).rows[0].completed_at;
  assert.equal(new Date(first.earnedAt).getTime(), new Date(completedAt).getTime(), "earned_at is the verified completion time");
  const audit = (await db.query("SELECT * FROM audit_events WHERE action='Achievement earned' AND affected_user_id=$1 ORDER BY occurred_at", [driverUser.id])).rows;
  assert.deepEqual(audit.map((row) => row.affected_record), ["first-course", "perfect-score"]);
  assert.ok(audit.every((row) => row.actor_id === driverUser.id && row.updated_values.trigger === "course_completed"));

  // The second attempt passed, so "Prepared and Passed" (first-attempt passes) did not move.
  const view = await overview(driver);
  assert.equal(view.badges.find((badge) => badge.key === "prepared-3").progress.current, 0);
  assert.equal(view.badges.find((badge) => badge.key === "safety-3").progress.current, 1);
  assert.equal(view.summary.newCount, 2);
  assert.equal(view.milestones.completed, 1);
  assert.deepEqual(view.milestones.next, { target: 5, remaining: 4, percent: 20 });
  assert.ok(view.nextUp.length <= 3 && view.nextUp.every((badge) => !badge.earned));
});

test("re-evaluation never duplicates an award, and the database refuses a second row for the same badge", async () => {
  const before = await count("SELECT count(*)::int AS count FROM learner_achievements WHERE user_id=$1", [driverUser.id]);
  const user = (await db.query("SELECT * FROM users WHERE id=$1", [driverUser.id])).rows[0];
  for (let pass = 0; pass < 3; pass += 1) {
    const again = await evaluateAchievements(db, user, { trigger: "test" });
    assert.deepEqual(again.earned, []);
  }
  await overview(driver);
  await overview(driver);
  assert.equal(await count("SELECT count(*)::int AS count FROM learner_achievements WHERE user_id=$1", [driverUser.id]), before);
  assert.equal(await count("SELECT count(*)::int AS count FROM learner_achievements WHERE user_id=$1 AND achievement_key='first-course'", [driverUser.id]), 1);
  await assert.rejects(
    db.query("INSERT INTO learner_achievements (id, user_id, achievement_key) VALUES ('dup', $1, 'first-course')", [driverUser.id]),
    /unique|duplicate/i
  );
});

test("acknowledging clears the New marker; a preview can display but never acknowledge or award", async () => {
  // Create a challenge the driver already qualifies for; the preview must not award it.
  const month = localDate(new Date()).slice(0, 7);
  const created = await request("/api/learning-challenges", { cookie: admin, method: "POST", body: {
    title: "Safety Spotlight", type: "safety", audience: "Drivers", rule: "category_completions", target: 1, config: { category: "Safety" }, month
  } });
  assert.equal(created.response.status, 201, JSON.stringify(created.body));
  const challengeId = created.body.challenge.id;

  const started = await request("/api/developer/learner-preview", { cookie: admin, method: "POST", body: { userId: driverUser.id } });
  assert.equal(started.response.status, 201);
  const previewCookie = `${admin}; ${started.response.headers.getSetCookie().find((value) => value.startsWith(`${PREVIEW_COOKIE}=`)).split(";")[0]}`;

  const previewView = (await request("/api/my/achievements", { cookie: previewCookie })).body.achievements;
  assert.equal(previewView.readOnly, true);
  assert.ok(previewView.badges.find((badge) => badge.key === "first-course").earned, "the preview shows the learner's earned badge");
  const previewChallenge = previewView.challenges.find((item) => item.id === challengeId);
  assert.equal(previewChallenge.completed, false, "the preview computes but does not award");
  assert.equal(previewChallenge.progress.current, 1);
  assert.equal(await count("SELECT count(*)::int AS count FROM learner_challenge_completions WHERE challenge_id=$1", [challengeId]), 0);
  assert.equal(await count("SELECT count(*)::int AS count FROM learner_achievements WHERE user_id=$1 AND acknowledged_at IS NOT NULL", [driverUser.id]), 0);

  for (const [method, path, body] of [
    ["POST", "/api/my/achievements/acknowledge"],
    ["POST", "/api/my/goals", { type: "complete_courses", target: 1 }],
    ["POST", "/api/learning-challenges", { title: "Blocked", month }]
  ]) {
    const blocked = await request(path, { cookie: previewCookie, method, body });
    assert.equal(blocked.response.status, 403, `${method} ${path}`);
    assert.equal(blocked.body.previewReadOnly, true);
  }
  assert.equal(await count("SELECT count(*)::int AS count FROM learner_achievements WHERE user_id=$1 AND acknowledged_at IS NOT NULL", [driverUser.id]), 0);
  assert.equal(await count("SELECT count(*)::int AS count FROM learner_goals WHERE user_id=$1", [driverUser.id]), 0);
  assert.equal((await request("/api/developer/learner-preview/exit", { cookie: previewCookie, method: "POST" })).response.status, 200);

  // The learner's own visit awards the challenge (and the first challenge badge) and can acknowledge.
  const own = await overview(driver);
  const ownChallenge = own.challenges.find((item) => item.id === challengeId);
  assert.equal(ownChallenge.completed, true);
  assert.equal(ownChallenge.current, true);
  assert.ok(own.badges.find((badge) => badge.key === "challenge-1").earned);
  const acknowledged = await request("/api/my/achievements/acknowledge", { cookie: driver, method: "POST" });
  assert.equal(acknowledged.response.status, 200);
  assert.equal(acknowledged.body.acknowledged.badges, 3);
  assert.equal(acknowledged.body.acknowledged.challenges, 1);
  const after = await overview(driver);
  assert.equal(after.summary.newCount, 0);
  assert.ok(after.badges.every((badge) => !badge.isNew));
});

test("achievements are isolated per learner and the badge list matches the learner's role", async () => {
  const officeView = await overview(office);
  assert.equal(officeView.summary.earned, 0, "the office employee has not inherited the driver's badges");
  assert.equal(officeView.summary.completedCourses, 0);
  const officeKeys = officeView.badges.map((badge) => badge.key);
  assert.ok(officeKeys.includes("compliance-3") && !officeKeys.includes("road-safety-5"));
  const driverKeys = (await overview(driver)).badges.map((badge) => badge.key);
  assert.ok(driverKeys.includes("road-safety-5") && !driverKeys.includes("compliance-3"));
  assert.equal(officeView.challenges.length, 0, "a Drivers-only challenge is not shown to office employees");

  const { outcome } = await completeCourse(office, { officeEmployeeId: "OFFICE-LOCAL" }, { category: "Compliance" });
  assert.deepEqual(outcome.achievements.earned.map((badge) => badge.key), ["first-course", "perfect-score"]);
  const rows = (await db.query("SELECT user_id, achievement_key FROM learner_achievements ORDER BY user_id, achievement_key")).rows;
  assert.equal(rows.filter((row) => row.user_id === officeUser.id).length, 2);
  assert.ok(rows.filter((row) => row.user_id === driverUser.id).length >= 3);
  assert.equal((await overview(driver)).badges.find((badge) => badge.key === "safety-3").progress.current, 1, "the office completion did not count for the driver");
});

test("administrators are not learners, and only staff manage challenges", async () => {
  assert.equal((await request("/api/my/achievements", { cookie: admin })).response.status, 403);
  assert.equal((await request("/api/my/achievements")).response.status, 401);
  assert.equal((await request("/api/my/goals", { cookie: admin, method: "POST", body: { type: "complete_courses", target: 1 } })).response.status, 403);
  for (const cookie of [driver, office]) {
    assert.equal((await request("/api/learning-challenges", { cookie })).response.status, 403);
    assert.equal((await request("/api/learning-challenges", { cookie, method: "POST", body: { title: "Not allowed", month: "2030-01" } })).response.status, 403);
  }
  assert.equal(await count("SELECT count(*)::int AS count FROM learning_challenges WHERE title='Not allowed'"), 0);
  const listed = await request("/api/learning-challenges", { cookie: admin });
  assert.equal(listed.response.status, 200);
  assert.ok(listed.body.challenges.some((item) => item.title === "Safety Spotlight" && item.completions === 1));

  for (const invalid of [
    { title: "No", month: "2030-01" },
    { title: "Bad month", month: "2030-13" },
    { title: "Bad rule", rule: "fastest_completion", month: "2030-01" },
    { title: "Needs category", rule: "category_completions", month: "2030-01" },
    { title: "Bad target", target: 0, month: "2030-01" },
    { title: "Bad audience", audience: "Everyone", month: "2030-01" },
    { title: "Backwards", periodStart: "2030-02-10", periodEnd: "2030-02-01" }
  ]) {
    const result = await request("/api/learning-challenges", { cookie: admin, method: "POST", body: invalid });
    assert.equal(result.response.status, 400, JSON.stringify(invalid));
  }
  assert.throws(() => normalizeChallengeInput({ title: "High", rule: "high_scores", config: { minScore: 101 }, month: "2030-01" }), /between 1 and 100/);

  const created = await request("/api/learning-challenges", { cookie: admin, method: "POST", body: { title: "Future Learning", type: "learning", rule: "completed_courses", target: 2, month: "2031-03" } });
  assert.equal(created.response.status, 201);
  assert.deepEqual([created.body.challenge.periodStart, created.body.challenge.periodEnd], ["2031-03-01", "2031-03-31"]);
  const patched = await request(`/api/learning-challenges/${created.body.challenge.id}`, { cookie: admin, method: "PATCH", body: { active: false, target: 3 } });
  assert.equal(patched.response.status, 200);
  assert.equal(patched.body.challenge.active, false);
  assert.equal(patched.body.challenge.target, 3);
  assert.equal((await request(`/api/learning-challenges/${created.body.challenge.id}`, { cookie: driver, method: "PATCH", body: { active: true } })).response.status, 403);
  assert.equal((await request("/api/learning-challenges/missing", { cookie: admin, method: "PATCH", body: { active: true } })).response.status, 404);
});

test("challenges count only completions inside their period and for their audience", async () => {
  const month = localDate(new Date()).slice(0, 7);
  const past = await request("/api/learning-challenges", { cookie: admin, method: "POST", body: { title: "Last Year", rule: "completed_courses", target: 1, month: "2020-01" } });
  assert.equal(past.response.status, 201);
  const officeOnly = await request("/api/learning-challenges", { cookie: admin, method: "POST", body: { title: "Office Compliance", audience: "Office Employees", rule: "category_completions", config: { category: "compliance" }, target: 1, month } });
  assert.equal(officeOnly.response.status, 201);

  const driverView = await overview(driver);
  assert.ok(!driverView.challenges.some((item) => item.id === past.body.challenge.id), "a long-ended challenge is not listed");
  assert.ok(!driverView.challenges.some((item) => item.id === officeOnly.body.challenge.id), "another audience's challenge is not listed");
  assert.equal(await count("SELECT count(*)::int AS count FROM learner_challenge_completions WHERE challenge_id=$1", [past.body.challenge.id]), 0);

  const officeView = await overview(office);
  const compliance = officeView.challenges.find((item) => item.id === officeOnly.body.challenge.id);
  assert.equal(compliance.completed, true, "category matching is case-insensitive and the completion is in period");
  assert.equal(compliance.progress.percent, 100);
  assert.ok(officeView.badges.find((badge) => badge.key === "challenge-1").earned);
  assert.equal(compliance.criteria, "Complete and pass 1 compliance course");
});

test("personal goals track completions recorded after they were set and are limited per learner", async () => {
  const rejected = await request("/api/my/goals", { cookie: driver, method: "POST", body: { type: "complete_courses", target: 0 } });
  assert.equal(rejected.response.status, 400);
  assert.equal((await request("/api/my/goals", { cookie: driver, method: "POST", body: { type: "complete_courses", target: 1, targetDate: "2001-01-01" } })).response.status, 400);
  assert.equal((await request("/api/my/goals", { cookie: driver, method: "POST", body: { type: "clear_assigned" } })).response.status, 409, "no open assignments to clear");

  const goal = await request("/api/my/goals", { cookie: driver, method: "POST", body: { type: "complete_courses", target: 1, category: "Operations", targetDate: "2035-06-30" } });
  assert.equal(goal.response.status, 201, JSON.stringify(goal.body));
  assert.equal(goal.body.goal.title, "Complete 1 Operations course");
  assert.equal(goal.body.goal.progress.current, 0, "earlier completions do not count toward a new goal");

  const openCourse = await publishCourse({ category: "Operations" });
  const openAssignment = await assign(openCourse, { driverId: "DRV-LOCAL" });
  const clear = await request("/api/my/goals", { cookie: driver, method: "POST", body: { type: "clear_assigned" } });
  assert.equal(clear.response.status, 201);
  assert.equal(clear.body.goal.target, 1);
  const third = await request("/api/my/goals", { cookie: driver, method: "POST", body: { type: "complete_courses", target: 5 } });
  assert.equal(third.response.status, 201);
  assert.equal((await request("/api/my/goals", { cookie: driver, method: "POST", body: { type: "complete_courses", target: 2 } })).response.status, 409, "at most three active goals");

  const outcome = await takeAssessment(driver, openAssignment.id);
  assert.deepEqual(outcome.achievements.goalsAchieved.map((item) => item.id).sort(), [goal.body.goal.id, clear.body.goal.id].sort());
  const view = await overview(driver);
  assert.equal(view.goals.find((item) => item.id === goal.body.goal.id).status, "achieved");
  assert.equal(view.goals.find((item) => item.id === third.body.goal.id).progress.current, 1);
  assert.equal(view.summary.activeGoals, 1);

  assert.equal((await request(`/api/my/goals/${third.body.goal.id}`, { cookie: office, method: "DELETE" })).response.status, 404, "another learner cannot archive this goal");
  assert.equal((await request(`/api/my/goals/${third.body.goal.id}`, { cookie: driver, method: "DELETE" })).response.status, 204);
  assert.ok(!(await overview(driver)).goals.some((item) => item.id === third.body.goal.id));
});

test("on-time, first-attempt, high-score and milestone rules progress only from qualifying records", async () => {
  const user = (await db.query("SELECT * FROM users WHERE id=$1", [driverUser.id])).rows[0];
  // A late completion: due yesterday (UTC) — counts as a completion but not an on-time one.
  const late = await publishCourse();
  const lateAssignment = await assign(late, { driverId: "DRV-LOCAL" }, "2020-01-01");
  await takeAssessment(driver, lateAssignment.id, { wrongCount: 1 });
  const view = await overview(driver);
  const byKey = Object.fromEntries(view.badges.map((badge) => [badge.key, badge]));
  assert.equal(view.summary.completedCourses, 3);
  assert.equal(view.summary.onTimeCompletions, 2);
  assert.equal(byKey["on-time-3"].progress.current, 2);
  assert.equal(byKey["prepared-3"].progress.current, 2, "the first course took two attempts; the two others passed first time");
  assert.equal(byKey["high-marks-3"].progress.current, 2, "a 50% pass does not count as a high score");
  assert.equal(byKey["five-courses"].progress.current, 3);
  assert.equal(byKey["fully-current"].earned, true, "every assignment on record is complete");
  assert.deepEqual(view.milestones.next, { target: 5, remaining: 2, percent: 60 });

  // Two more first-attempt, on-time passes reach three milestones at once; nothing is awarded twice.
  for (let index = 0; index < 2; index += 1) await completeCourse(driver, { driverId: "DRV-LOCAL" });
  const final = await overview(driver);
  const earned = new Set(final.badges.filter((badge) => badge.earned).map((badge) => badge.key));
  for (const key of ["five-courses", "on-time-3", "prepared-3", "high-marks-3", "fully-current", "first-course", "perfect-score", "challenge-1"]) {
    assert.ok(earned.has(key), `${key} earned`);
  }
  assert.equal(final.milestones.track.find((step) => step.target === 5).reached, true);
  assert.equal(await count("SELECT count(*)::int AS count FROM learner_achievements WHERE user_id=$1", [driverUser.id]), earned.size);
  assert.deepEqual((await evaluateAchievements(db, user)).earned, []);
  assert.equal(await count("SELECT count(*)::int AS count FROM learner_achievements WHERE user_id=$1", [driverUser.id]), earned.size);
});
