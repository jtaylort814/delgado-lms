// Training-specific messages share the existing SES transport. Simulated and account
// messages are never automatically replayed when live delivery is switched on.
import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import { deliverWithSes, emailDeliveryConfigured, renderTemplate } from "./mailer.js";

const trainingTypes = new Set(["assignment", "upcoming", "overdue", "completion", "remedial", "recurring", "test"]);
const fallbackUrl = "https://delgado-logistics.example/lms";
const utcDate = value => value instanceof Date ? value.toISOString().slice(0, 10) : String(value || "").slice(0, 10);

export function deadlineForDate(value, timeZone = config.trainingTimeZone) {
  // Interpret DATE as a calendar day, not an instant. The deadline is 11:59:59 PM in
  // the fleet's configured timezone; the database stores reminder instants in UTC.
  const day = utcDate(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const target = Date.parse(`${day}T23:59:59Z`);
  if (!Number.isFinite(target)) return null;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  });
  let instant = target;
  for (let n = 0; n < 3; n++) {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(instant)).map(p => [p.type, p.value]));
    const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
    instant += target - wall;
  }
  return new Date(instant);
}

export function reminderDates(dueDate, template, now = new Date(), timeZone = config.trainingTimeZone) {
  const due = deadlineForDate(dueDate, timeZone);
  if (!due || !["upcoming", "overdue", "recurring"].includes(template.notification_type)) return [];
  const before = template.notification_type === "upcoming";
  const dates = new Set();
  for (const reminder of Array.isArray(template.reminders) ? template.reminders : []) {
    const amount = Number(reminder?.amount);
    if (!Number.isFinite(amount) || amount <= 0 || !["hours", "days"].includes(reminder?.unit)) continue;
    const interval = amount * (reminder.unit === "hours" ? 3600000 : 86400000);
    if (!Number.isFinite(interval) || interval > 3650 * 86400000) continue;
    const count = !before && reminder.recurring ? 6 : 1;
    for (let i = 0; i < count; i++) {
      const timestamp = due.getTime() + (before ? -1 : i + 1) * interval;
      if (timestamp <= now.getTime() || (before && timestamp >= due.getTime())) continue;
      dates.add(timestamp);
    }
  }
  return [...dates].sort((a, b) => a - b).map(value => new Date(value));
}

export async function notificationContext(db, assignmentId) {
  return (await db.query(
    `SELECT ta.*, t.title AS course_name, d.name AS driver_name, d.email AS driver_email,
            d.status AS driver_status, oe.first_name, oe.last_name, oe.email AS office_email,
            oe.employment_status, oe.deleted_at
     FROM training_assignments ta JOIN tests t ON t.id=ta.test_id
     LEFT JOIN drivers d ON d.id=ta.driver_id
     LEFT JOIN office_employees oe ON oe.id=ta.office_employee_id
     WHERE ta.id=$1`, [assignmentId]
  )).rows[0];
}

function recipientFor(assignment) {
  if (!assignment) return null;
  if (assignment.driver_id && assignment.driver_status === "Active" && assignment.driver_email)
    return { email: assignment.driver_email, name: assignment.driver_name };
  if (assignment.office_employee_id && assignment.employment_status === "Active" &&
      !assignment.deleted_at && assignment.office_email)
    return { email: assignment.office_email, name: [assignment.first_name, assignment.last_name].filter(Boolean).join(" ") };
  return null;
}

function valuesFor(assignment, person) {
  const link = process.env.PUBLIC_LMS_URL || fallbackUrl;
  return {
    "{{driverName}}": person.name, "{{employeeName}}": person.name,
    "{{courseName}}": assignment.course_name || "Assigned training",
    "{{dueDate}}": utcDate(assignment.due_date) || "Not specified",
    "{{assignmentDate}}": utcDate(assignment.created_at),
    "{{companyName}}": "Delgado Logistics", "{{lmsLoginLink}}": link, "{{lmsLink}}": link
  };
}

async function enabledSetting(db, type) {
  return (await db.query("SELECT * FROM notification_settings WHERE notification_type=$1", [type])).rows[0];
}

async function immediateTemplate(db, type) {
  const setting = await enabledSetting(db, type);
  if (!setting?.enabled) return null;
  // The editable template cards are authoritative for supported immediate messages.
  // The legacy settings table still supplies the remedial type, which has no card.
  if (type === "remedial") return { subject: setting.template_subject, body: setting.template_body };
  return (await db.query(
    `SELECT subject, body FROM notification_templates
     WHERE notification_type=$1 AND enabled=TRUE ORDER BY updated_at DESC, id LIMIT 1`,
    [type]
  )).rows[0] || null;
}

async function finishDelivery(db, row, deliver) {
  let status = "Sent", error = "", messageId = null;
  try {
    messageId = await deliver({ recipient: row.recipient, subject: row.subject, body: row.body });
  } catch (err) {
    status = "Failed";
    error = String(err?.message || "Email delivery failed.").slice(0, 1000);
  }
  return (await db.query(
    `UPDATE notification_outbox SET delivery_status=$2, last_error=$3,
       sent_at=CASE WHEN $2='Sent' THEN now() ELSE NULL END, ses_message_id=$4
     WHERE id=$1 AND delivery_status='Sending' RETURNING *`,
    [row.id, status, error, messageId || null]
  )).rows[0];
}

// Reserve a unique message before contacting SES. A concurrent request or worker
// seeing the same key cannot send it again. Never auto-retry an ambiguous Sending row.
export async function sendTrainingEmail(db, message, {
  live = emailDeliveryConfigured(), deliver = deliverWithSes
} = {}) {
  if (!trainingTypes.has(message.type)) throw new Error("Unsupported training notification type.");
  const key = message.key || `${message.type}:${randomUUID()}`;
  const reserved = (await db.query(
    `INSERT INTO notification_outbox
     (id, notification_type, driver_id, office_employee_id, course_id, recipient, subject, body, delivery_status, attempts, notification_key)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10)
     ON CONFLICT (notification_key) DO NOTHING RETURNING *`,
    [randomUUID(), message.type, message.driverId || null, message.officeEmployeeId || null,
      message.courseId || null, message.recipient, message.subject, message.body, live ? "Sending" : "Simulated", key]
  )).rows[0];
  if (!reserved) return (await db.query("SELECT * FROM notification_outbox WHERE notification_key=$1", [key])).rows[0];
  return live ? finishDelivery(db, reserved, deliver) : reserved;
}

export function canRetryTraining(row) {
  return Boolean(row && trainingTypes.has(row.notification_type) && row.delivery_status === "Failed");
}

export async function retryTrainingEmail(db, id, {
  live = emailDeliveryConfigured(), deliver = deliverWithSes
} = {}) {
  if (!live) throw Object.assign(new Error("Live email delivery is disabled."), { status: 409 });
  const row = (await db.query("SELECT * FROM notification_outbox WHERE id=$1", [id])).rows[0];
  if (!row) throw Object.assign(new Error("Notification not found."), { status: 404 });
  if (!canRetryTraining(row)) throw Object.assign(new Error("Only failed training or test emails can be retried. Use account management to issue a new invitation or reset link."), { status: 409 });
  const reminderKey = row.notification_key?.startsWith("reminder:") ? row.notification_key.slice("reminder:".length) : null;
  if (reminderKey) {
    const reminder = (await db.query("SELECT * FROM notification_reminders WHERE notification_key=$1", [reminderKey])).rows[0];
    const assignment = reminder && await notificationContext(db, reminder.assignment_id);
    const person = recipientFor(assignment);
    if (reminder?.status !== "Failed" || !person || assignment.status !== "Open" || person.email !== row.recipient)
      throw Object.assign(new Error("The reminder is no longer valid for this assignment or recipient."), { status: 409 });
    const template = (await db.query("SELECT * FROM notification_templates WHERE id=$1", [reminder.template_id])).rows[0];
    const setting = await enabledSetting(db, reminder.notification_type);
    const deadline = deadlineForDate(assignment.due_date);
    if (!template?.enabled || !setting?.enabled || template.notification_type !== reminder.notification_type ||
        !deadline || (reminder.notification_type === "upcoming" ? new Date() >= deadline : new Date() <= deadline) ||
        !reminderDates(assignment.due_date, template, new Date(0)).some(date => date.getTime() === new Date(reminder.scheduled_at).getTime()))
      throw Object.assign(new Error("This reminder has been disabled or is no longer timely."), { status: 409 });
  }
  if (row.notification_key?.startsWith("training:")) {
    const assignmentId = row.notification_key.split(":").slice(2).join(":");
    const assignment = await notificationContext(db, assignmentId);
    const person = recipientFor(assignment);
    if (!person || person.email !== row.recipient || (row.notification_type === "assignment" && assignment.status !== "Open"))
      throw Object.assign(new Error("The recipient or assignment has changed. The previous message cannot be safely retried."), { status: 409 });
  }
  const claimed = (await db.query(
    `UPDATE notification_outbox SET delivery_status='Sending', attempts=attempts+1, last_error='', sent_at=NULL, ses_message_id=NULL
     WHERE id=$1 AND delivery_status='Failed' RETURNING *`, [id]
  )).rows[0];
  if (!claimed) throw Object.assign(new Error("Another request already claimed this notification."), { status: 409 });
  const result = await finishDelivery(db, claimed, deliver);
  if (reminderKey && result) await db.query(
    `UPDATE notification_reminders SET status=$2, last_error=$3, sent_at=$4, updated_at=now()
     WHERE notification_key=$1 AND status='Failed'`,
    [reminderKey, result.delivery_status, result.last_error || "", result.sent_at || null]
  );
  return result;
}

export async function queueAssignmentEmail(db, { type, assignmentId }, options) {
  const assignment = await notificationContext(db, assignmentId);
  const person = recipientFor(assignment);
  if (!person) return null;
  const template = await immediateTemplate(db, type);
  if (!template) return null;
  const rendered = renderTemplate(template.subject, template.body, valuesFor(assignment, person));
  return sendTrainingEmail(db, {
    type, key: `training:${type}:${assignment.id}`, driverId: assignment.driver_id,
    officeEmployeeId: assignment.office_employee_id, courseId: assignment.test_id,
    recipient: person.email, ...rendered
  }, options);
}

export async function scheduleReminders(db, assignment, now = new Date(), templateId = null) {
  if (assignment.status !== "Open") return [];
  const templates = (await db.query(
    `SELECT nt.* FROM notification_templates nt
     JOIN notification_settings ns ON ns.notification_type=nt.notification_type
     WHERE nt.enabled=TRUE AND ns.enabled=TRUE AND nt.notification_type IN ('upcoming','overdue','recurring')
       AND ($1::text IS NULL OR nt.id=$1)`, [templateId]
  )).rows;
  const scheduled = [];
  for (const template of templates) {
    for (const date of reminderDates(assignment.due_date, template, now)) {
      const key = `v2:${template.id}:${assignment.id}:${date.toISOString()}`;
      const result = await db.query(
        `INSERT INTO notification_reminders
         (id, assignment_id, template_id, driver_id, office_employee_id, course_id, notification_type,
          scheduled_at, status, notification_key, worker_enabled)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'Pending',$9,TRUE)
         ON CONFLICT (notification_key) DO UPDATE SET status='Pending', updated_at=now()
           WHERE notification_reminders.status='Canceled'
         RETURNING *`,
        [randomUUID(), assignment.id, template.id, assignment.driver_id || null,
          assignment.office_employee_id || null, assignment.test_id, template.notification_type, date.toISOString(), key]
      );
      if (result.rows[0]) scheduled.push(result.rows[0]);
    }
  }
  return scheduled;
}

// Rebuild future schedules after a template edit for assignments already enrolled
// in this delivery version. Historical simulator-only assignments are not backfilled.
export async function rescheduleTemplateReminders(db, templateId, now = new Date()) {
  const assignments = (await db.query(
    `SELECT ta.* FROM training_assignments ta WHERE ta.status='Open' AND (
       EXISTS (SELECT 1 FROM notification_reminders nr WHERE nr.assignment_id=ta.id AND nr.worker_enabled=TRUE)
       OR EXISTS (SELECT 1 FROM notification_outbox no WHERE no.notification_key='training:assignment:' || ta.id)
     )`
  )).rows;
  for (const assignment of assignments) {
    await db.query(
      `UPDATE notification_reminders SET status='Canceled', updated_at=now()
       WHERE assignment_id=$1 AND template_id=$2 AND worker_enabled=TRUE AND status='Pending'`,
      [assignment.id, templateId]
    );
    await scheduleReminders(db, assignment, now, templateId);
  }
}

export async function runDueReminders(db, { now = new Date(), live = emailDeliveryConfigured(), deliver = deliverWithSes } = {}) {
  if (!live) return;
  // Old, unverified schedules are deliberately ineligible. Collapse missed recurring
  // reminders to the latest due occurrence to avoid flooding inboxes after downtime.
  await db.query(
    `UPDATE notification_reminders old SET status='Canceled', updated_at=now()
     WHERE old.worker_enabled=TRUE AND old.status='Pending' AND old.scheduled_at<=$1
       AND EXISTS (SELECT 1 FROM notification_reminders newer
         WHERE newer.worker_enabled=TRUE AND newer.status='Pending' AND newer.assignment_id=old.assignment_id
           AND newer.template_id=old.template_id AND newer.scheduled_at<= $1 AND newer.scheduled_at>old.scheduled_at)`,
    [now.toISOString()]
  );
  const due = (await db.query(
    `SELECT * FROM notification_reminders WHERE worker_enabled=TRUE AND status='Pending' AND scheduled_at<=$1
     ORDER BY scheduled_at LIMIT 25`, [now.toISOString()]
  )).rows;
  for (const reminder of due) {
    const assignment = await notificationContext(db, reminder.assignment_id);
    const recipient = recipientFor(assignment);
    const template = (await db.query("SELECT * FROM notification_templates WHERE id=$1", [reminder.template_id])).rows[0];
    const setting = await enabledSetting(db, reminder.notification_type);
    const deadline = assignment && deadlineForDate(assignment.due_date);
    const current = (await db.query("SELECT status FROM notification_reminders WHERE id=$1", [reminder.id])).rows[0];
    if (current?.status !== "Pending") continue;
    if (!recipient || assignment.status !== "Open" || !template?.enabled || !setting?.enabled ||
        template.notification_type !== reminder.notification_type || !deadline ||
        (reminder.notification_type === "upcoming" ? now >= deadline : now <= deadline)) {
      await db.query("UPDATE notification_reminders SET status='Canceled', updated_at=now() WHERE id=$1 AND status='Pending'", [reminder.id]);
      continue;
    }
    const rendered = renderTemplate(template.subject, template.body, valuesFor(assignment, recipient));
    const row = await sendTrainingEmail(db, {
      type: reminder.notification_type, key: `reminder:${reminder.notification_key}`,
      driverId: assignment.driver_id, officeEmployeeId: assignment.office_employee_id, courseId: assignment.test_id,
      recipient: recipient.email, ...rendered
    }, { live, deliver });
    if (!row) continue;
    if (row.delivery_status === "Sending") {
      // A crashed process may have sent the email but not recorded the provider response.
      // Remove the old reminder from the polling queue without sending it again.
      if (now.getTime() - new Date(row.created_at).getTime() > 10 * 60_000) {
        await db.query(
          "UPDATE notification_reminders SET status='Failed', last_error=$2, updated_at=now() WHERE id=$1 AND status='Pending'",
          [reminder.id, "SES sending outcome is uncertain; review the outbox before issuing another message."]
        );
      }
      continue;
    }
    await db.query(
      `UPDATE notification_reminders SET status=$2, last_error=$3, sent_at=$4, updated_at=now()
       WHERE id=$1 AND status='Pending'`,
      [reminder.id, row.delivery_status === "Sent" ? "Sent" : "Failed", row.last_error || "", row.sent_at || null]
    );
  }
}

// One in-flight tick per process. The unique outbox key also prevents duplicate
// sends if two Render instances briefly overlap during a rolling deployment.
export function startReminderWorker(db) {
  if (!config.trainingRemindersEnabled || !emailDeliveryConfigured()) return () => {};
  let inFlight = null;
  const tick = () => {
    if (inFlight) return;
    inFlight = runDueReminders(db)
      .catch(err => console.error("Training reminder worker:", err.message))
      .finally(() => { inFlight = null; });
  };
  const timer = setInterval(tick, 60_000);
  timer.unref?.();
  tick();
  return async () => { clearInterval(timer); await inFlight; };
}
