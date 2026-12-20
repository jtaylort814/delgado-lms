import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createInitialState } from "../../assets/model.js";
import { createApp } from "../../server/app.js";
import { initializeDatabase } from "../../server/database.js";
import { createObjectStore } from "../../server/object-store.js";

let db;
let server;
let baseUrl;
let adminCookie;
let storageDir;
const admin = { email: "admin@delgado.local", password: "local-only-change-me" };

async function request(path, { cookie = adminCookie, ...options } = {}) {
  const headers = new Headers(options.headers || {});
  if (cookie) headers.set("cookie", cookie);
  if (options.body && typeof options.body === "string" && !headers.has("content-type")) headers.set("content-type", "application/json");
  const response = await fetch(`${baseUrl}${path}`, { ...options, headers });
  const type = response.headers.get("content-type") || "";
  const body = response.status === 204 ? null : type.includes("json") ? await response.json() : Buffer.from(await response.arrayBuffer());
  return { response, body };
}

async function signIn(credentials) {
  const { response } = await request("/api/auth/local", { cookie: "", method: "POST", body: JSON.stringify(credentials) });
  return response.headers.getSetCookie().find((value) => value.startsWith("delgado_session=")).split(";")[0];
}

// The browser-local prototype workspace a user would import (seeded demo data plus one authored course with a file).
function prototypeWorkspace() {
  const state = createInitialState(new Date("2026-12-01T12:00:00Z"));
  state.courses.push({
    id: "COURSE-CUSTOM-7",
    title: "Yard Spotter Orientation",
    category: "Operations",
    duration: 25,
    description: "Authored in the browser with an uploaded presentation.",
    lesson: "",
    acknowledgment: true,
    passThreshold: 70,
    maxAttempts: 2,
    expirationDays: 180,
    content: [
      { id: "CONTENT-CUSTOM-7A", title: "Yard spotter deck", type: "pptx", required: true, fileId: "FILE-7A", fileName: "yard-spotter.pptx", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", size: 12 },
      { id: "CONTENT-CUSTOM-7B", title: "Orientation notes", type: "text", required: false, fileId: "" }
    ],
    questions: [
      { prompt: "Spotters must wear high-visibility clothing.", options: ["True", "False"], answer: 0 },
      { prompt: "Before backing a trailer you should:", options: ["Sound the horn once", "Walk the path", "Accelerate"], answer: 1 },
      { prompt: "Who controls yard traffic?", options: ["Visitors", "The yard spotter", "Nobody"], answer: 1 }
    ]
  });
  return state;
}

before(async () => {
  db = new PGlite();
  await initializeDatabase(db);
  storageDir = await mkdtemp(join(tmpdir(), "delgado-course-files-"));
  server = createApp({ db, objectStore: createObjectStore({ localPath: storageDir, bucket: "" }), staticPath: "/nonexistent-static-directory" }).listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  adminCookie = await signIn(admin);
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await db?.close();
  await rm(storageDir, { recursive: true, force: true });
});

test("prototype workspace import preserves course ids, builds banks and assessments, and records assignments and completions", async () => {
  const workspace = prototypeWorkspace();
  const before = (await request("/api/courses")).body.courses.length;
  const first = await request("/api/courses/import", { method: "POST", body: JSON.stringify(workspace) });
  assert.equal(first.response.status, 201, JSON.stringify(first.body));
  const summary = first.body.summary;
  assert.deepEqual(summary.courses, { imported: 7, existing: 0 });
  assert.equal(summary.questions.imported, 15);
  assert.equal(summary.drivers.imported, 4);
  assert.equal(summary.officeEmployees.imported, 3);
  assert.equal(summary.assignments.imported, 8);
  assert.deepEqual(summary.content.filesPending, [{ courseId: "COURSE-CUSTOM-7", contentId: "CONTENT-CUSTOM-7A", fileId: "FILE-7A", fileName: "yard-spotter.pptx" }]);
  assert.equal(summary.published.length, 7, "every imported course with enough questions is assignable");

  const courses = (await request("/api/courses")).body.courses;
  assert.equal(courses.length, before + 7);
  const hos = courses.find((course) => course.id === "COURSE-001");
  assert.equal(hos.title, "Hours of Service Essentials");
  assert.equal(hos.source, "prototype-import");
  assert.equal(hos.activeQuestionCount, 2);
  assert.deepEqual(hos.assessment, { questionCount: 2, passingScore: 80, randomSelection: false, randomizeQuestions: false, randomizeAnswers: false, maxAttempts: 3, timeLimitMinutes: null });
  assert.equal(hos.published, true);
  assert.equal(hos.content.length, 1);
  assert.equal(hos.content[0].id, "CONTENT-001");
  const custom = courses.find((course) => course.id === "COURSE-CUSTOM-7");
  assert.equal(custom.durationMinutes, 25);
  assert.equal(custom.expirationDays, 180);
  assert.equal(custom.acknowledgmentRequired, true);
  assert.equal(custom.content.find((item) => item.id === "CONTENT-CUSTOM-7A").hasFile, false);

  // Personnel and training records keep their original identifiers.
  const drivers = (await request("/api/drivers")).body.drivers;
  assert.ok(drivers.some((driver) => driver.id === "DRV-101" && driver.name === "Avery Morgan"));
  const assignments = (await request("/api/training-assignments")).body.assignments;
  const completed = assignments.find((assignment) => assignment.id === "ASN-004");
  assert.equal(completed.status, "Completed");
  const completedRow = (await db.query("SELECT score, completed_at FROM training_assignments WHERE id='ASN-004'")).rows[0];
  assert.equal(completedRow.score, 100);
  assert.ok(completedRow.completed_at);
  assert.equal(assignments.filter((assignment) => assignment.id.startsWith("ASN-")).length, 8);

  // Re-importing the same workspace creates nothing new.
  const second = await request("/api/courses/import", { method: "POST", body: JSON.stringify(workspace) });
  assert.equal(second.response.status, 201);
  assert.deepEqual(second.body.summary.courses, { imported: 0, existing: 7 });
  assert.equal(second.body.summary.questions.imported, 0);
  assert.equal(second.body.summary.assignments.imported, 0);
  assert.equal((await request("/api/courses")).body.courses.length, before + 7);
  assert.equal((await db.query("SELECT count(*)::int AS count FROM questions")).rows[0].count, 15);

  // Dashboard statistics come from the same server records as the course library.
  const { stats } = (await request("/api/admin/dashboard")).body;
  assert.equal(stats.activeCourses, before + 7);
  assert.equal(stats.archivedCourses, 0);
  assert.equal(stats.pendingAssignments, 7);
  assert.equal(stats.completionRate, Math.round(1 / 8 * 100));
  assert.ok(stats.overdueAssignments >= 1);
  assert.equal(stats.drivers, 3 + 1, "three active imported drivers plus the seeded local driver");
  await request("/api/courses/COURSE-006/archive", { method: "POST", body: JSON.stringify({ archived: true }) });
  const after = (await request("/api/admin/dashboard")).body.stats;
  assert.equal(after.archivedCourses, 1);
  assert.equal(after.activeCourses, before + 6);
  assert.equal((await request("/api/courses")).body.courses.length, before + 6);
});

test("uploaded presentations and documents are stored on the server and served back", async () => {
  const bytes = Buffer.from("PK\u0003\u0004 fake pptx payload for test");
  const upload = await request("/api/courses/COURSE-CUSTOM-7/content/CONTENT-CUSTOM-7A/file", {
    method: "PUT",
    headers: { "content-type": "application/vnd.openxmlformats-officedocument.presentationml.presentation", "x-file-name": encodeURIComponent("yard-spotter.pptx") },
    body: bytes
  });
  assert.equal(upload.response.status, 200, JSON.stringify(upload.body));
  const item = upload.body.course.content.find((content) => content.id === "CONTENT-CUSTOM-7A");
  assert.equal(item.hasFile, true);
  assert.equal(item.size, bytes.length);
  assert.equal(item.type, "pptx");

  const download = await request("/api/courses/COURSE-CUSTOM-7/content/CONTENT-CUSTOM-7A/file");
  assert.equal(download.response.status, 200);
  assert.equal(download.response.headers.get("content-type"), "application/vnd.openxmlformats-officedocument.presentationml.presentation");
  assert.ok(Buffer.isBuffer(download.body) && download.body.equals(bytes));

  // Participants can read content only for courses assigned to them, and can never manage it.
  const driverCookie = await signIn({ email: "driver@delgado.local", password: "local-only-change-me" });
  assert.equal((await request("/api/courses/COURSE-CUSTOM-7/content/CONTENT-CUSTOM-7A/file", { cookie: driverCookie })).response.status, 403);
  const custom = (await request("/api/courses/COURSE-CUSTOM-7")).body.course;
  const assigned = await request("/api/training-assignments", { method: "POST", body: JSON.stringify({ driverId: "DRV-LOCAL", testId: custom.testId, dueDate: "2030-01-31" }) });
  assert.equal(assigned.response.status, 201, JSON.stringify(assigned.body));
  assert.equal((await request("/api/courses/COURSE-CUSTOM-7/content/CONTENT-CUSTOM-7A/file", { cookie: driverCookie })).response.status, 200);
  assert.equal((await request("/api/courses/COURSE-CUSTOM-7/content/CONTENT-CUSTOM-7A", { cookie: driverCookie, method: "DELETE" })).response.status, 403);

  // New content can be added to a course and removed by administrators.
  const added = await request("/api/courses/COURSE-001/content", { method: "POST", body: JSON.stringify({ title: "HOS reference sheet", fileName: "hos.pdf", mimeType: "application/pdf" }) });
  assert.equal(added.response.status, 201);
  assert.equal(added.body.course.content.length, 2);
  const removed = await request(`/api/courses/COURSE-001/content/${added.body.contentId}`, { method: "DELETE" });
  assert.equal(removed.body.course.content.length, 1);
});
