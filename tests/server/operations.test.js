import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createApp } from "../../server/app.js";
import { hashPassword, initializeDatabase } from "../../server/database.js";
import { pruneOperationTelemetry, recordOperationError, runMonitoredReminder, startOperationRetention } from "../../server/operations.js";

let db, server, base, developer, admin, driver, office;
const secret = "password=secret-token driver@example.invalid";

async function request(path, cookie = developer, options = {}) {
  const response = await fetch(base + path, { ...options, headers: { cookie: cookie || "", ...options.headers } });
  return { response, body: await response.json() };
}

async function login(email) {
  const { response } = await request("/api/auth/local", "", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "local-only-change-me" })
  });
  assert.equal(response.status, 200);
  return response.headers.getSetCookie().find(value => value.startsWith("delgado_session=")).split(";")[0];
}

before(async () => {
  db = new PGlite();
  await initializeDatabase(db);
  await db.query("INSERT INTO users (id,email,role,staff_access,password_hash) VALUES ($1,$2,'admin','none',$3)",
    [randomUUID(), "ordinary-admin@example.invalid", await hashPassword("local-only-change-me")]);
  server = createApp({ db, objectStore: null, staticPath: "/nonexistent-static-directory" }).listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${server.address().port}`;
  developer = await login("admin@delgado.local");
  admin = await login("ordinary-admin@example.invalid");
  driver = await login("driver@delgado.local");
  office = await login("office@delgado.local");
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await db?.close();
});

test("operations are developer-only, read-only and audited without recording filter values", async () => {
  for (const cookie of [admin, driver, office]) {
    for (const section of ["summary", "errors", "emails", "jobs"]) {
      assert.equal((await request(`/api/developer/operations?section=${section}`, cookie)).response.status, 403);
    }
  }
  assert.equal((await request("/api/developer/operations", "")).response.status, 401);
  assert.equal((await request("/api/developer/operations", developer, { method: "POST" })).response.status, 404);
  const result = await request("/api/developer/operations?section=summary");
  assert.equal(result.response.status, 200);
  assert.equal(result.response.headers.get("cache-control"), "no-store");
  const audit = (await db.query("SELECT updated_values FROM audit_events WHERE action='Developer operations accessed'")).rows;
  assert.deepEqual(audit.at(-1).updated_values, { section: "summary" });
});

test("API failures receive a correlation ID and retain no error, request or personnel data", async () => {
  const original = db.query.bind(db);
  let fail = true;
  db.query = (...args) => {
    if (fail && args[0] === "SELECT 1") {
      fail = false;
      throw new Error(secret);
    }
    return original(...args);
  };
  try {
    const result = await request("/api/developer/diagnostics?token=hidden", developer);
    assert.equal(result.response.status, 500);
    const id = result.response.headers.get("x-correlation-id");
    assert.match(id, /^[0-9a-f-]{36}$/);
    // The response-finish listener records asynchronously.
    for (let attempt = 0; attempt < 50; attempt++) {
      if ((await original("SELECT id FROM operation_errors WHERE id=$1", [id])).rows.length) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const errors = await request("/api/developer/operations?section=errors&component=API");
    assert.ok(errors.body.rows.some(row => row.id === id && row.error_code === "HTTP 500"));
    assert.ok(!JSON.stringify(errors.body).includes("secret"));
    assert.ok(!JSON.stringify(errors.body).includes("hidden"));
    assert.ok(!JSON.stringify(errors.body).includes("driver@example.invalid"));
  } finally {
    db.query = original;
  }
});

test("error filtering, bounded pagination and retention use only approved classifications", async () => {
  for (let i = 0; i < 21; i++) await recordOperationError(db, { component: "API", code: "HTTP 503" });
  await assert.rejects(recordOperationError(db, { component: secret, code: "HTTP 500" }), /Invalid/);
  await db.query("INSERT INTO operation_errors (id,occurred_at,severity,component,error_code) VALUES ($1,now()-interval '31 days','error','API','HTTP 503')", [randomUUID()]);
  const first = (await request("/api/developer/operations?section=errors&component=API&page=1")).body;
  const second = (await request("/api/developer/operations?section=errors&component=API&page=2")).body;
  assert.equal(first.rows.length, 20);
  assert.ok(second.rows.length >= 1);
  assert.equal(first.rows.find(row => row.error_code === "HTTP 503").frequency, 21);
  assert.equal((await request("/api/developer/operations?section=errors&page=-1")).response.status, 400);
  assert.equal((await request("/api/developer/operations?section=errors&component=secret")).response.status, 400);
  await pruneOperationTelemetry(db);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM operation_errors WHERE occurred_at < now()-interval '30 days'")).rows[0].n, 0);
});

test("email monitoring omits message contents and recipient and distinguishes submission from delivery", async () => {
  await db.query(`INSERT INTO notification_outbox
    (id,notification_type,recipient,subject,body,delivery_status,attempts,last_error,notification_key)
    VALUES ($1,'account_invitation',$2,$2,$2,'Sent',1,$2,$3)`, [randomUUID(), secret, `invite:${randomUUID()}`]);
  const result = await request("/api/developer/operations?section=emails&status=Sent");
  assert.equal(result.response.status, 200);
  assert.equal(result.body.deliveryEvents, "unavailable");
  assert.ok(result.body.rows.some(row => row.type === "account_invitation" && row.delivery_status === "Sent"));
  assert.ok(!JSON.stringify(result.body).includes(secret));
  assert.equal((await request("/api/developer/operations?section=emails&status=Delivered")).response.status, 400);
});

test("worker execution records success and failure without exception messages", async () => {
  const next = new Date(Date.now() + 60_000).toISOString();
  await runMonitoredReminder(db, async () => {}, next);
  await assert.rejects(runMonitoredReminder(db, async () => { throw new Error(secret); }, next), /secret-token/);
  const jobs = await request("/api/developer/operations?section=jobs");
  assert.deepEqual(new Set(jobs.body.rows.map(row => row.status)), new Set(["success", "failure"]));
  assert.ok(jobs.body.rows.every(row => row.duration_ms >= 0 && row.next_at));
  assert.ok(!JSON.stringify(jobs.body).includes(secret));
  const errors = await request("/api/developer/operations?section=errors&component=Reminder%20worker");
  assert.equal(errors.body.rows[0].error_code, "WORKER_FAILURE");
  assert.ok(!JSON.stringify(errors.body).includes(secret));
});

test("retention runs at startup and reports its own execution", async () => {
  const stop = startOperationRetention(db);
  await stop();
  const jobs = (await request("/api/developer/operations?section=jobs")).body;
  assert.equal(jobs.retention.status, "success");
  assert.ok(jobs.rows.some(row => row.job_name === "Telemetry retention"));
});
