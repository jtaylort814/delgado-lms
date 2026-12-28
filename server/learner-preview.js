// Developer-only "View as learner": a time-limited, read-only preview of one driver's or office
// employee's actual training portal (assignments, progress, assessment history, scores, certificates).
//
// Security model
//  - The Developer keeps their own authenticated identity. No learner password is read or reset, no
//    Cognito session is impersonated, and the Developer's session cookie is never replaced. The preview
//    is a separate server-side record bound to the Developer's user id, referenced by its own cookie.
//  - Every request made while the preview is active is read-only: the server refuses all non-safe HTTP
//    methods except ending the preview and signing out, so the preview can never change course progress,
//    submit assessments, alter accounts, or trigger notifications — even if the browser is bypassed.
//  - Learner-portal reads (/api/my/*, /api/driver|office/tests) are served for the selected learner
//    without the side effects their own visit would cause (no stale-attempt sweep).
//  - Previews expire server-side; starting, ending, expiry, denied starts and blocked writes are audited.
import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import { ClientError, NotFoundError } from "./errors.js";
import { roleAllowed } from "./staff-access.js";

export const PREVIEW_COOKIE = "delgado_preview";
export const PREVIEW_START_PATH = "/api/developer/learner-preview";
export const PREVIEW_EXIT_PATH = "/api/developer/learner-preview/exit";
// Requests a preview session may still send with a non-safe method: ending the preview, signing out,
// and the browser's own sign-in/sign-out audit events for the Developer's session.
const PREVIEW_WRITE_ALLOWLIST = new Set([PREVIEW_EXIT_PATH, "/api/auth/logout", "/api/audit-log"]);
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function previewDurationMinutes() {
  return config.learnerPreviewMinutes;
}

function cookieAttributes(maxAge) {
  return `Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`;
}

export function setPreviewCookie(res, previewId, expiresAt) {
  const maxAge = Math.max(1, Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 1000));
  res.append("Set-Cookie", `${PREVIEW_COOKIE}=${encodeURIComponent(previewId)}; ${cookieAttributes(maxAge)}`);
}

export function clearPreviewCookie(res) {
  res.append("Set-Cookie", `${PREVIEW_COOKIE}=; ${cookieAttributes(0)}`);
}

export function readPreviewCookie(req) {
  const value = String(req.headers.cookie || "").split(";").map((part) => part.trim())
    .find((part) => part.startsWith(`${PREVIEW_COOKIE}=`))?.slice(PREVIEW_COOKIE.length + 1);
  return value ? decodeURIComponent(value) : "";
}

export function isPreviewWriteAllowed(method, path) {
  return SAFE_METHODS.has(String(method || "GET").toUpperCase()) || PREVIEW_WRITE_ALLOWLIST.has(path);
}

async function auditPreviewEvent(db, actor, req, { action, learnerId, status = "success", denialReason = null, values = null }) {
  await db.query(
    `INSERT INTO audit_events (id, actor_id, actor_name, action, affected_record, affected_record_type, affected_user_id, status, denial_reason, updated_values, ip_address, user_agent)
     VALUES ($1, $2, $3, $4, $5, 'learner_preview', $6, $7, $8, $9, $10, $11)`,
    [randomUUID(), actor?.id || null, actor?.email || "System", action, learnerId || "learner_preview", learnerId || null, status, denialReason,
      values ? JSON.stringify(values) : null, req?.ip || null, req?.get?.("user-agent") || null]
  );
}

const LEARNER_QUERY = `
  SELECT u.id, u.email, u.role, u.driver_id, u.office_employee_id, u.account_status, u.staff_access,
         d.name AS driver_name, d.employee_id AS driver_employee_id,
         o.first_name, o.last_name, o.department, o.employee_id AS office_employee_code
  FROM users u
  LEFT JOIN drivers d ON d.id = u.driver_id
  LEFT JOIN office_employees o ON o.id = u.office_employee_id
  WHERE u.id = $1`;

/** The learner as the participant record learning.js scopes its reads by, plus display details for the banner. */
export function mapLearner(row) {
  const isOffice = row.role === "office_employee";
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    driver_id: row.driver_id,
    office_employee_id: row.office_employee_id,
    driverId: row.driver_id,
    officeEmployeeId: row.office_employee_id,
    displayName: isOffice ? `${row.first_name || ""} ${row.last_name || ""}`.trim() : row.driver_name || "",
    employeeId: (isOffice ? row.office_employee_code : row.driver_employee_id) || row.office_employee_id || row.driver_id || "",
    department: row.department || "",
    accountStatus: row.account_status
  };
}

export function mapPreview(row, learner) {
  return {
    id: row.id,
    startedAt: row.started_at,
    expiresAt: row.expires_at,
    readOnly: true,
    learner: {
      id: learner.id, email: learner.email, role: learner.role, driverId: learner.driverId, officeEmployeeId: learner.officeEmployeeId,
      displayName: learner.displayName, employeeId: learner.employeeId, department: learner.department, accountStatus: learner.accountStatus
    }
  };
}

async function loadLearner(db, userId) {
  const row = (await db.query(LEARNER_QUERY, [userId])).rows[0];
  if (!row) throw new NotFoundError("Learner account not found.");
  return row;
}

/** Ends every open preview the Developer holds; returns the ended rows. */
async function endOpenPreviews(db, developer, req, reason, onlyId = null) {
  const result = await db.query(
    `UPDATE learner_preview_sessions SET ended_at = now(), end_reason = $2
     WHERE developer_user_id = $1 AND ended_at IS NULL ${onlyId ? "AND id = $3" : ""}
     RETURNING id, learner_user_id, started_at, expires_at`,
    onlyId ? [developer.id, reason, onlyId] : [developer.id, reason]
  );
  for (const row of result.rows) {
    await auditPreviewEvent(db, developer, req, {
      action: "Learner preview ended", learnerId: row.learner_user_id,
      values: { previewId: row.id, reason, durationSeconds: Math.max(0, Math.round((Date.now() - new Date(row.started_at).getTime()) / 1000)) }
    });
  }
  return result.rows;
}

/**
 * Starts a preview of the given learner account for the Developer. Only Developers may start one; the
 * target must be an existing driver or office employee account (never an administrator or the Developer).
 */
export async function startLearnerPreview(db, developer, learnerUserId, req) {
  if (!roleAllowed(developer, "developer")) {
    await auditPreviewEvent(db, developer, req, {
      action: "Learner preview denied", learnerId: learnerUserId || null, status: "denied",
      denialReason: "Only the Developer may view the portal as a learner."
    });
    throw new ClientError("You are not authorized to perform this action.", 403);
  }
  const id = String(learnerUserId || "").trim();
  if (!id) throw new ClientError("Choose a driver or office employee account to preview.");
  const row = await loadLearner(db, id);
  if (!["driver", "office_employee"].includes(row.role) || row.id === developer.id) {
    throw new ClientError("Only driver and office employee accounts have a learner portal to preview.", 409);
  }
  if ((row.role === "driver" && !row.driver_id) || (row.role === "office_employee" && !row.office_employee_id)) {
    throw new ClientError("This account is not linked to a personnel record, so it has no training portal.", 409);
  }
  const learner = mapLearner(row);
  await endOpenPreviews(db, developer, req, "replaced");
  const preview = (await db.query(
    `INSERT INTO learner_preview_sessions (id, developer_user_id, learner_user_id, learner_role, expires_at, ip_address, user_agent)
     VALUES ($1, $2, $3, $4, now() + ($5 * interval '1 minute'), $6, $7)
     RETURNING id, started_at, expires_at`,
    [randomUUID(), developer.id, learner.id, learner.role, previewDurationMinutes(), req?.ip || null, req?.get?.("user-agent") || null]
  )).rows[0];
  await auditPreviewEvent(db, developer, req, {
    action: "Learner preview started", learnerId: learner.id,
    values: { previewId: preview.id, learnerEmail: learner.email, learnerRole: learner.role, expiresAt: preview.expires_at, readOnly: true }
  });
  return mapPreview(preview, learner);
}

/** Ends the Developer's active preview (if any). Safe to call when none is active. */
export async function endLearnerPreview(db, developer, req, reason = "exit") {
  if (!developer) return false;
  const ended = await endOpenPreviews(db, developer, req, reason);
  return ended.length > 0;
}

/**
 * Resolves the preview referenced by the request cookie for the authenticated Developer. Returns null (and
 * clears the cookie) when there is none, it belongs to someone else, it was ended, or it has expired.
 */
export async function resolveLearnerPreview(db, user, req, res) {
  const previewId = readPreviewCookie(req);
  if (!previewId) return null;
  if (!user || !roleAllowed(user, "developer")) {
    if (res) clearPreviewCookie(res);
    return null;
  }
  const row = (await db.query(
    `SELECT id, developer_user_id, learner_user_id, started_at, expires_at, ended_at FROM learner_preview_sessions WHERE id = $1`,
    [previewId]
  )).rows[0];
  if (!row || row.developer_user_id !== user.id || row.ended_at) {
    if (res) clearPreviewCookie(res);
    return null;
  }
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    await endOpenPreviews(db, user, req, "expired", row.id);
    if (res) clearPreviewCookie(res);
    return null;
  }
  const learner = mapLearner(await loadLearner(db, row.learner_user_id));
  return { ...mapPreview(row, learner), participant: learner };
}

/** Records a refused write made while a preview was active. */
export async function auditBlockedPreviewWrite(db, user, req, preview) {
  await auditPreviewEvent(db, user, req, {
    action: "Learner preview write blocked", learnerId: preview.learner.id, status: "denied",
    denialReason: "Preview mode is read-only.", values: { previewId: preview.id, method: req.method, path: req.originalUrl || req.path }
  });
}
