import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import { emailDeliveryConfigured } from "./mailer.js";

const RETENTION_DAYS = 30;
const PERIOD_MS = 60_000;

// Only fixed classifications are stored; exception messages, URLs and request data are never telemetry.
export async function recordOperationError(db, { id = randomUUID(), component, code }) {
  if (!["API", "Reminder worker", "Telemetry retention"].includes(component) ||
      !/^(HTTP 5\d\d|WORKER_FAILURE)$/.test(code)) throw new Error("Invalid operation error classification.");
  await db.query(
    "INSERT INTO operation_errors (id, severity, component, error_code) VALUES ($1,'error',$2,$3)",
    [id, component, code]
  );
}

async function runMonitoredJob(db, { jobName, component }, task, nextAt) {
  const id = randomUUID();
  const started = Date.now();
  try {
    await task();
    await db.query(
      `INSERT INTO operation_job_runs (id, job_name, started_at, finished_at, duration_ms, status, next_at)
       VALUES ($1,$2,$3,now(),$4,'success',$5)`,
      [id, jobName, new Date(started).toISOString(), Date.now() - started, nextAt]
    ).catch(() => console.error("Could not record background job execution telemetry."));
  } catch (error) {
    await db.query(
      `INSERT INTO operation_job_runs (id, job_name, started_at, finished_at, duration_ms, status, next_at)
       VALUES ($1,$2,$3,now(),$4,'failure',$5)`,
      [id, jobName, new Date(started).toISOString(), Date.now() - started, nextAt]
    ).catch(() => console.error("Could not record background job execution telemetry."));
    await recordOperationError(db, { id, component, code: "WORKER_FAILURE" })
      .catch(() => console.error("Could not record background job error telemetry."));
    throw error;
  }
}

export function runMonitoredReminder(db, task, nextAt) {
  return runMonitoredJob(db, { jobName: "Training reminders", component: "Reminder worker" }, task, nextAt);
}

export async function pruneOperationTelemetry(db) {
  await db.query(`DELETE FROM operation_errors WHERE occurred_at < now() - interval '${RETENTION_DAYS} days'`);
  await db.query(`DELETE FROM operation_job_runs WHERE started_at < now() - interval '${RETENTION_DAYS} days'`);
}

export function startOperationRetention(db) {
  let inFlight;
  const tick = () => {
    if (inFlight) return;
    inFlight = runMonitoredJob(db, { jobName: "Telemetry retention", component: "Telemetry retention" },
      () => pruneOperationTelemetry(db), new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString())
      .catch(() => console.error("Could not prune operations telemetry."))
      .finally(() => { inFlight = null; });
  };
  tick();
  const timer = setInterval(tick, 24 * 60 * 60 * 1000);
  timer.unref?.();
  return async () => { clearInterval(timer); await inFlight; };
}

function pageNumber(value) {
  if (value === undefined) return 1;
  if (typeof value !== "string" || !/^[1-9]\d{0,3}$/.test(value)) {
    throw Object.assign(new Error("Invalid page number."), { status: 400 });
  }
  return Number(value);
}

export async function operationData(db, query) {
  const section = query.section || "summary";
  if (!["summary", "errors", "emails", "jobs"].includes(section)) {
    throw Object.assign(new Error("Invalid operations section."), { status: 400 });
  }
  const page = pageNumber(query.page);
  const limit = 20;
  const offset = (page - 1) * limit;
  const enabled = config.trainingRemindersEnabled && emailDeliveryConfigured();
  if (section === "errors") {
    const component = query.component || "";
    if (!["", "API", "Reminder worker", "Telemetry retention"].includes(component)) {
      throw Object.assign(new Error("Invalid error component."), { status: 400 });
    }
    const where = `occurred_at >= now() - interval '30 days' AND ($1 = '' OR component = $1)`;
    const rows = (await db.query(
      `SELECT id, occurred_at, severity, component, error_code,
        (SELECT count(*)::int FROM operation_errors e2 WHERE e2.component=e.component AND e2.error_code=e.error_code
          AND e2.occurred_at >= now() - interval '30 days') AS frequency
       FROM operation_errors e WHERE ${where} ORDER BY occurred_at DESC, id DESC LIMIT $2 OFFSET $3`,
      [component, limit, offset]
    )).rows;
    const total = (await db.query(`SELECT count(*)::int AS count FROM operation_errors WHERE ${where}`, [component])).rows[0].count;
    return { rows, total, page, limit };
  }
  if (section === "emails") {
    const status = query.status || "";
    if (!["", "Sent", "Failed", "Sending", "Simulated"].includes(status)) {
      throw Object.assign(new Error("Invalid email status."), { status: 400 });
    }
    const where = `created_at >= now() - interval '30 days' AND ($1 = '' OR delivery_status = $1)`;
    const rows = (await db.query(
      `SELECT CASE WHEN notification_type IN ('account_invitation','password_reset','assignment','upcoming','overdue','completion','remedial','recurring','test','mfa_enrollment_invitation')
          THEN notification_type ELSE 'other' END AS type,
        CASE WHEN notification_key LIKE 'reminder:%' THEN true ELSE false END AS reminder,
        created_at, delivery_status, attempts
       FROM notification_outbox WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`,
      [status, limit, offset]
    )).rows;
    const total = (await db.query(`SELECT count(*)::int AS count FROM notification_outbox WHERE ${where}`, [status])).rows[0].count;
    return { rows, total, page, limit, deliveryEvents: "unavailable" };
  }
  if (section === "jobs") {
    const rows = (await db.query(
      `SELECT job_name, started_at, finished_at, duration_ms, status, next_at FROM operation_job_runs
       WHERE started_at >= now() - interval '30 days'
       ORDER BY started_at DESC, id DESC LIMIT $1 OFFSET $2`, [limit, offset]
    )).rows;
    const total = (await db.query("SELECT count(*)::int AS count FROM operation_job_runs WHERE started_at >= now() - interval '30 days'")).rows[0].count;
    const latest = (await db.query("SELECT started_at, status, next_at FROM operation_job_runs WHERE job_name='Training reminders' ORDER BY started_at DESC LIMIT 1")).rows[0] || null;
    const retention = (await db.query("SELECT started_at, status, next_at FROM operation_job_runs WHERE job_name='Telemetry retention' ORDER BY started_at DESC LIMIT 1")).rows[0] || null;
    return { rows, total, page, limit, enabled, latest,
      retention, schedule: "Every 60 seconds while the worker is running", retries: "Not available" };
  }
  const errors = (await db.query("SELECT count(*)::int AS count FROM operation_errors WHERE occurred_at >= now() - interval '24 hours'")).rows[0].count;
  const email = (await db.query(
    `SELECT delivery_status, count(*)::int AS count FROM notification_outbox
     WHERE created_at >= now() - interval '24 hours' GROUP BY delivery_status`
  )).rows;
  const lastJob = (await db.query("SELECT started_at, status, next_at FROM operation_job_runs WHERE job_name='Training reminders' ORDER BY started_at DESC LIMIT 1")).rows[0] || null;
  return { errors, email, job: { enabled, lastJob }, retentionDays: RETENTION_DAYS, intervalMs: PERIOD_MS, deliveryEvents: "unavailable" };
}
