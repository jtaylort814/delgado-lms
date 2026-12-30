import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createApp } from "../../server/app.js";
import { initializeDatabase } from "../../server/database.js";
import { createObjectStore } from "../../server/object-store.js";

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
  if (options.body && !headers.has("content-type") && !(options.body instanceof Buffer)) headers.set("content-type", "application/json");
  const response = await fetch(`${baseUrl}${path}`, { ...options, headers });
  const body = response.status === 204 ? null : await response.json().catch(() => null);
  return { response, body };
}

async function signIn(credentials) {
  const { response } = await request("/api/auth/local", { cookie: "", method: "POST", body: JSON.stringify(credentials) });
  return response.headers.getSetCookie().find((value) => value.startsWith("delgado_session=")).split(";")[0];
}

async function createCourse(title = "Interactive Cargo Securement") {
  const created = await request("/api/courses", { method: "POST", body: JSON.stringify({ title, category: "Safety", audience: "Both", questionCount: 1, passingScore: 80, maxAttempts: 3, requireUploads: true }) });
  assert.equal(created.response.status, 201, JSON.stringify(created.body));
  const question = await request(`/api/question-banks/${created.body.course.questionBankId}/questions`, { method: "POST", body: JSON.stringify({ prompt: "Before movement, secure the cargo?", type: "true-false", correctAnswer: 0 }) });
  assert.equal(question.response.status, 201, JSON.stringify(question.body));
  const published = await request(`/api/courses/${created.body.course.id}/publish`, { method: "POST" });
  assert.equal(published.response.status, 200, JSON.stringify(published.body));
  return published.body.course;
}

async function assign(course) {
  const result = await request("/api/training-assignments", { method: "POST", body: JSON.stringify({ driverId: "DRV-LOCAL", testId: course.testId, dueDate: "2030-01-31" }) });
  assert.equal(result.response.status, 201, JSON.stringify(result.body));
  return result.body.assignment;
}

before(async () => {
  db = new PGlite();
  await initializeDatabase(db);
  storagePath = await mkdtemp(join(tmpdir(), "delgado-interactive-"));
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

test("developer CRUD supports all interactive component types and role authorization", async () => {
  const course = await createCourse("Interactive Component Matrix");
  const types = ["text", "image", "video", "multiple-choice", "true-false", "multiple-selection", "sorting", "hotspot", "scenario", "matching"];
  for (const type of types) {
    const validConfig = {
      "multiple-choice": { options: ["A", "B"], correctAnswer: 0 },
      "true-false": { statement: "This statement is true.", correctAnswer: true },
      "multiple-selection": { options: ["A", "B"], correctAnswers: [0] },
      "sorting": { items: [{ id: "a", label: "A" }, { id: "b", label: "B" }], correctOrder: ["a", "b"] },
      "hotspot": { hotspots: [{ id: "a", label: "A", correct: true }], correctHotspots: ["a"] },
      "scenario": { choices: [{ id: "a", label: "A" }], correctChoice: "a" },
      "matching": { pairs: [{ id: "p", left: "A", right: "A" }], correctPairs: { p: "right-p" } }
    }[type] || { body: `${type} instructional content` };
    const created = await request(`/api/courses/${course.id}/interactive`, { method: "POST", body: JSON.stringify({ title: `${type} activity`, type, required: false, config: validConfig }) });
    assert.equal(created.response.status, 201, `${type}: ${JSON.stringify(created.body)}`);
  }
  const unauthorized = await request(`/api/courses/${course.id}/interactive`, { cookie: driverCookie, method: "POST", body: JSON.stringify({ title: "Denied", type: "text", config: {} }) });
  assert.equal(unauthorized.response.status, 403);
  const fresh = await request(`/api/courses/${course.id}`);
  assert.equal(fresh.body.course.interactive.length, types.length);
});

test("interactive responses validate practice answers and required components gate assessments server-side", async () => {
  const course = await createCourse("Required Interactive Check");
  const component = await request(`/api/courses/${course.id}/interactive`, { method: "POST", body: JSON.stringify({ title: "Securement check", type: "multiple-choice", required: true, config: { options: ["Inspect", "Depart"], correctAnswer: 0, correctFeedback: "Correct.", incorrectFeedback: "Review the securement procedure." } }) });
  assert.equal(component.response.status, 201);
  const assignment = await assign(course);
  const opened = await request(`/api/my/courses/${assignment.id}`, { cookie: driverCookie });
  assert.equal(opened.body.course.canStartAssessment, false);

  const wrong = await request(`/api/my/courses/${assignment.id}/interactive/${component.body.course.interactive[0].id}/response`, { cookie: driverCookie, method: "POST", body: JSON.stringify({ answer: 1 }) });
  assert.equal(wrong.response.status, 200);
  assert.equal(wrong.body.correct, false);
  assert.equal(wrong.body.completed, false);
  assert.match(wrong.body.feedback, /Review/i);

  const right = await request(`/api/my/courses/${assignment.id}/interactive/${component.body.course.interactive[0].id}/response`, { cookie: driverCookie, method: "POST", body: JSON.stringify({ answer: 0 }) });
  assert.equal(right.response.status, 200);
  assert.equal(right.body.correct, true);
  assert.equal(right.body.completed, true);
  assert.equal(right.body.course.canStartAssessment, true);

  const persisted = await request(`/api/my/courses/${assignment.id}`, { cookie: driverCookie });
  assert.equal(persisted.body.course.interactive[0].completed, true);
});

test("branching, sorting, matching, hotspot, and multiple-selection responses are validated", async () => {
  const course = await createCourse("Interactive Validation Matrix");
  const specs = [
    ["sorting", { items: [{ id: "a", label: "A" }, { id: "b", label: "B" }], correctOrder: ["a", "b"] }],
    ["matching", { pairs: [{ id: "one", left: "A", rightOptions: [{ id: "x", label: "X" }] }], correctPairs: { one: "x" } }],
    ["hotspot", { hotspots: [{ id: "wheel", label: "Wheel" }], correctHotspots: ["wheel"] }],
    ["scenario", { choices: [{ id: "stop", label: "Stop" }], correctChoice: "stop" }],
    ["multiple-selection", { options: ["A", "B"], correctAnswers: [0, 1] }]
  ];
  const ids = [];
  for (const [type, config] of specs) {
    const created = await request(`/api/courses/${course.id}/interactive`, { method: "POST", body: JSON.stringify({ title: type, type, config }) });
    assert.equal(created.response.status, 201);
    ids.push(created.body.course.interactive.find((item) => item.title === type).id);
  }
  const assignment = await assign(course);
  const answers = [
    { id: ids[0], answer: ["a", "b"] },
    { id: ids[1], answer: { one: "x" } },
    { id: ids[2], answer: ["wheel"] },
    { id: ids[3], answer: "stop" },
    { id: ids[4], answer: [0, 1] }
  ];
  for (const entry of answers) {
    const result = await request(`/api/my/courses/${assignment.id}/interactive/${entry.id}/response`, { cookie: driverCookie, method: "POST", body: JSON.stringify(entry) });
    assert.equal(result.response.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.correct, true);
  }
});

test("visual hotspot coordinates and scenario graphs reject invalid configuration server-side", async () => {
  const course = await createCourse("Invalid Visual Configuration Check");
  const badHotspot = await request(`/api/courses/${course.id}/interactive`, { method: "POST", body: JSON.stringify({ title: "Bad hotspot", type: "hotspot", config: { imageUrl: "/test-image.jpg", hotspots: [{ id: "a", label: "A", x: 1.5, y: .5, width: .1, height: .1, correct: true }], correctHotspots: ["a"] } }) });
  assert.equal(badHotspot.response.status, 400);

  const brokenScenario = await request(`/api/courses/${course.id}/interactive`, { method: "POST", body: JSON.stringify({ title: "Broken scenario", type: "scenario", config: { startStepId: "start", steps: [{ id: "start", title: "Start", body: "Choose", choices: [{ id: "a", label: "A", outcome: "alternative", nextStepId: "missing" }] }] } }) });
  assert.equal(brokenScenario.response.status, 400);

  const loopScenario = await request(`/api/courses/${course.id}/interactive`, { method: "POST", body: JSON.stringify({ title: "Loop scenario", type: "scenario", config: { startStepId: "start", steps: [{ id: "start", title: "Start", body: "Choose", choices: [{ id: "a", label: "A", outcome: "alternative", nextStepId: "start" }] }] } }) });
  assert.equal(loopScenario.response.status, 400);
});

test("duplicate component actions and reorder are deterministic and preview writes remain blocked", async () => {
  const course = await createCourse("Interactive Reorder And Preview");
  const first = await request(`/api/courses/${course.id}/interactive`, { method: "POST", body: JSON.stringify({ title: "First", type: "text", config: { body: "Review this content." } }) });
  const second = await request(`/api/courses/${course.id}/interactive`, { method: "POST", body: JSON.stringify({ title: "Second", type: "true-false", config: { statement: "True statement", correctAnswer: true } }) });
  const ids = [first.body.course.interactive[0].id, second.body.course.interactive[1].id];
  const reordered = await request(`/api/courses/${course.id}/interactive-order`, { method: "PATCH", body: JSON.stringify({ componentIds: [ids[1], ids[0]] }) });
  assert.equal(reordered.response.status, 200);
  assert.deepEqual(reordered.body.course.interactive.map((item) => item.title), ["Second", "First"]);
  const duplicated = await request(`/api/courses/${course.id}/interactive/${ids[0]}/duplicate`, { method: "POST" });
  assert.equal(duplicated.response.status, 201);
  assert.equal(duplicated.body.course.interactive.length, 3);

  const assignment = await assign(course);
  const previewWrite = await request(`/api/my/courses/${assignment.id}/interactive/${ids[0]}/response`, { cookie: officeCookie, method: "POST", body: JSON.stringify({ answer: "viewed" }) });
  assert.notEqual(previewWrite.response.status, 200);
});
