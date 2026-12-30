// Course delivery for authenticated drivers and office employees. Every query is scoped to the training
// assignments that belong to the signed-in participant, so one employee can never read or change another
// employee's assignments, progress, or attempts. Content progress and assessment outcomes are written to
// PostgreSQL (course_progress, test_attempts, training_assignments) so administrator reports stay current.
import { randomUUID } from "node:crypto";
import { ClientError, NotFoundError } from "./errors.js";
import { startTestAttempt, submitTestAttempt, transaction } from "./test-builder.js";

/** Resolves the personnel record column the participant's assignments are keyed by. */
export function participantScope(user) {
  if (user?.role === "driver" && user.driver_id) return { column: "driver_id", id: user.driver_id };
  if (user?.role === "office_employee" && user.office_employee_id) return { column: "office_employee_id", id: user.office_employee_id };
  throw new ClientError("Only drivers and office employees have training assignments.", 403);
}

const assignmentSelect = `
  SELECT ta.id AS assignment_id, ta.due_date, ta.status, ta.source, ta.created_at AS assigned_at, ta.completed_at, ta.score,
    ta.best_score, ta.progress_percent, ta.started_at, ta.attempt_count, ta.last_attempt_at, ta.last_attempt_passed,
    t.id AS test_id, t.title AS test_title, t.description AS test_description, t.published, t.passing_score, t.max_attempts,
    t.time_limit_minutes, t.question_count, t.multiple_choice_count, t.true_false_count, t.random_selection,
    t.randomize_questions, t.randomize_answers,
    c.id AS course_id, c.title AS course_title, c.category, c.description, c.lesson, c.duration_minutes, c.expiration_days,
    c.acknowledgment_required, c.require_uploads, c.resource_url, c.archived_at,
    (SELECT count(*)::int FROM course_content cc WHERE cc.course_id = c.id) AS content_count,
    (SELECT count(*)::int FROM course_content cc WHERE cc.course_id = c.id AND cc.required) AS required_content_count,
    (SELECT count(*)::int FROM course_progress cp JOIN course_content cc ON cc.id = cp.content_id
       WHERE cp.assignment_id = ta.id AND cc.course_id = c.id AND cp.percent >= 100) AS completed_content_count,
    (SELECT count(*)::int FROM course_progress cp JOIN course_content cc ON cc.id = cp.content_id
       WHERE cp.assignment_id = ta.id AND cc.course_id = c.id AND cc.required AND cp.percent >= 100) AS completed_required_count,
    (SELECT count(*)::int FROM course_interactive_components ic WHERE ic.course_id = c.id) AS interactive_count,
    (SELECT count(*)::int FROM course_interactive_components ic WHERE ic.course_id = c.id AND ic.required) AS required_interactive_count,
    (SELECT count(*)::int FROM course_interactive_responses ir JOIN course_interactive_components ic ON ic.id = ir.component_id
       WHERE ir.assignment_id = ta.id AND ic.course_id = c.id AND ir.completed) AS completed_interactive_count,
    (SELECT count(*)::int FROM course_interactive_responses ir JOIN course_interactive_components ic ON ic.id = ir.component_id
       WHERE ir.assignment_id = ta.id AND ic.course_id = c.id AND ic.required AND ir.completed) AS completed_required_interactive_count,
    (SELECT count(*)::int FROM test_attempts a WHERE a.assignment_id = ta.id AND a.status = 'in-progress') AS in_progress_attempts,
    (SELECT count(*)::int FROM test_attempts a WHERE a.assignment_id = ta.id AND a.status <> 'in-progress') AS attempts_used,
    (SELECT json_build_object('contentId', cp.content_id, 'title', cc.title, 'type', cc.content_type, 'percent', cp.percent,
                              'position', cp.position, 'savedAt', cp.updated_at)
       FROM course_progress cp JOIN course_content cc ON cc.id = cp.content_id
       WHERE cp.assignment_id = ta.id AND cc.course_id = c.id AND cp.percent < 100
       ORDER BY cp.updated_at DESC LIMIT 1) AS resume_point,
    (SELECT max(cp.updated_at) FROM course_progress cp WHERE cp.assignment_id = ta.id) AS last_progress_at
  FROM training_assignments ta
  JOIN tests t ON t.id = ta.test_id
  LEFT JOIN courses c ON c.id = t.course_id`;

function isoDate(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

/** Start / Continue / Review is derived from the saved record, never from client state. */
export function actionFor(summary) {
  if (summary.status === "Completed" || summary.status === "Failed" || summary.status === "Expired") return "review";
  if (summary.attemptsRemaining <= 0 && !summary.hasInProgressAttempt) return "review";
  if (summary.progressPercent > 0 || summary.startedAt || summary.attemptsUsed > 0 || summary.hasInProgressAttempt) return "continue";
  return "start";
}

const POSITION_KEY = /^[a-z][a-zA-Z0-9]{0,31}$/;

/**
 * A saved position is a small flat object of non-negative finite numbers keyed by the viewer that wrote it
 * (for example { page, pageCount }, { slide, slideCount } or { seconds, duration }). Anything else is rejected
 * so the record can never carry arbitrary client payloads.
 */
export function normalizePosition(input) {
  if (input === undefined || input === null) return null;
  if (typeof input !== "object" || Array.isArray(input)) throw new ClientError("Position must be an object of numeric values.");
  const entries = Object.entries(input);
  if (!entries.length) return null;
  if (entries.length > 8) throw new ClientError("Position may contain at most 8 values.");
  const position = {};
  for (const [key, value] of entries) {
    if (!POSITION_KEY.test(key)) throw new ClientError(`Position key "${key}" is not allowed.`);
    const number = Number(value);
    if (typeof value !== "number" || !Number.isFinite(number) || number < 0) throw new ClientError(`Position "${key}" must be a non-negative number.`);
    position[key] = Math.round(number * 1000) / 1000;
  }
  return position;
}

/** The place Resume Course returns to: the most recently saved, still-unfinished content item (open assignments only). */
function mapResumePoint(row) {
  const point = row.resume_point;
  if (!point || row.status !== "Open" || row.archived_at) return null;
  return {
    contentId: point.contentId,
    title: point.title,
    type: point.type,
    percent: Number(point.percent || 0),
    position: point.position || null,
    savedAt: point.savedAt
  };
}

export function mapAssignment(row) {
  const questionCount = Number(row.question_count || 0) || Number(row.multiple_choice_count || 0) + Number(row.true_false_count || 0);
  const attemptsUsed = Number(row.attempts_used || 0);
  const summary = {
    assignmentId: row.assignment_id,
    courseId: row.course_id || null,
    testId: row.test_id,
    title: row.course_title || row.test_title,
    category: row.category || "General",
    description: row.description || row.test_description || "",
    durationMinutes: row.duration_minutes ?? null,
    expirationDays: row.expiration_days ?? null,
    dueDate: isoDate(row.due_date),
    assignedAt: row.assigned_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    status: row.status,
    source: row.source,
    overdue: row.status === "Open" && Boolean(row.due_date) && isoDate(row.due_date) < todayIso(),
    progressPercent: Number(row.progress_percent || 0),
    contentCount: Number(row.content_count || 0),
    requiredContentCount: Number(row.required_content_count || 0) + Number(row.required_interactive_count || 0),
    completedContentCount: Number(row.completed_content_count || 0) + Number(row.completed_interactive_count || 0),
    completedRequiredCount: Number(row.completed_required_count || 0) + Number(row.completed_required_interactive_count || 0),
    interactiveCount: Number(row.interactive_count || 0),
    requiredContentComplete: (Number(row.completed_required_count || 0) + Number(row.completed_required_interactive_count || 0)) >= (Number(row.required_content_count || 0) + Number(row.required_interactive_count || 0)),
    score: row.score ?? null,
    bestScore: row.best_score ?? null,
    lastAttemptAt: row.last_attempt_at,
    lastAttemptPassed: row.last_attempt_passed,
    attemptsUsed,
    attemptsRemaining: Math.max(0, Number(row.max_attempts || 0) - attemptsUsed),
    hasInProgressAttempt: Number(row.in_progress_attempts || 0) > 0,
    assessment: {
      questionCount,
      passingScore: row.passing_score,
      maxAttempts: row.max_attempts,
      timeLimitMinutes: row.time_limit_minutes,
      randomSelection: row.random_selection !== false,
      randomizeQuestions: row.randomize_questions,
      randomizeAnswers: row.randomize_answers,
      published: Boolean(row.published)
    },
    acknowledgmentRequired: Boolean(row.acknowledgment_required),
    requireContentBeforeAssessment: row.require_uploads !== false,
    resourceUrl: row.resource_url || "",
    archived: Boolean(row.archived_at),
    lastProgressAt: row.last_progress_at || null,
    resume: mapResumePoint(row)
  };
  summary.action = actionFor(summary);
  summary.canStartAssessment = summary.status === "Open" && !summary.archived && summary.assessment.published
    && (summary.hasInProgressAttempt || summary.attemptsRemaining > 0)
    && (!summary.requireContentBeforeAssessment || summary.requiredContentComplete);
  return summary;
}

// Time-limited attempts that ran out while the participant was away are closed before anything is listed.
async function expireStaleAttempts(db, userId) {
  await db.query(
    `UPDATE test_attempts SET status='expired', submitted_at=now()
     WHERE user_id=$1 AND status='in-progress'
       AND (config_snapshot->>'timeLimitMinutes') IS NOT NULL
       AND started_at + ((config_snapshot->>'timeLimitMinutes')::int * interval '1 minute') < now()`,
    [userId]
  );
}

// `readOnly` (Developer "View as learner" previews) skips the stale-attempt sweep so a preview never writes
// to the learner's records; such attempts are still reported as in progress until the learner's own visit.
export async function listMyCourses(db, user, { readOnly = false } = {}) {
  const scope = participantScope(user);
  if (!readOnly) await expireStaleAttempts(db, user.id);
  const result = await db.query(
    `${assignmentSelect} WHERE ta.${scope.column} = $1 AND ta.status <> 'Canceled'
     ORDER BY (ta.status = 'Open') DESC, ta.due_date, COALESCE(c.title, t.title)`,
    [scope.id]
  );
  return result.rows.map(mapAssignment);
}

async function assignmentRow(db, user, assignmentId) {
  const scope = participantScope(user);
  const result = await db.query(`${assignmentSelect} WHERE ta.${scope.column} = $1 AND ta.id = $2 AND ta.status <> 'Canceled'`, [scope.id, assignmentId]);
  // A 404 (rather than 403) keeps other employees' assignment identifiers unguessable.
  if (!result.rows[0]) throw new NotFoundError("Training assignment not found.");
  return result.rows[0];
}

function mapContent(row) {
  return {
    id: row.id,
    title: row.title,
    type: row.content_type,
    fileName: row.file_name,
    mimeType: row.mime_type,
    size: Number(row.size_bytes || 0),
    required: row.required,
    position: row.position,
    hasFile: Boolean(row.object_key),
    percent: Number(row.percent || 0),
    completed: Number(row.percent || 0) >= 100,
    completedAt: row.completed_at || null,
    position: row.position || null
  };
}

function mapAttempt(row) {
  return {
    id: row.id,
    startedAt: row.started_at,
    submittedAt: row.submitted_at,
    score: row.score,
    passed: row.passed,
    status: row.status,
    passingScore: row.config_snapshot?.passingScore ?? null,
    questionCount: Array.isArray(row.question_snapshot) ? row.question_snapshot.length : null
  };
}

/** Full course record for the viewer: content with per-item progress, lesson text, and the attempt history. */
export async function getMyCourse(db, user, assignmentId, { readOnly = false } = {}) {
  if (!readOnly) await expireStaleAttempts(db, user.id);
  const row = await assignmentRow(db, user, assignmentId);
  const summary = mapAssignment(row);
  const content = row.course_id
    ? (await db.query(
      `SELECT cc.*, cp.percent, cp.completed_at, cp.position
       FROM course_content cc
       LEFT JOIN course_progress cp ON cp.content_id = cc.id AND cp.assignment_id = $1
       WHERE cc.course_id = $2
       ORDER BY cc.position, cc.created_at`,
      [assignmentId, row.course_id]
    )).rows.map(mapContent)
    : [];
  const attempts = (await db.query(
    `SELECT id, started_at, submitted_at, score, passed, status, config_snapshot, question_snapshot
     FROM test_attempts WHERE assignment_id = $1 AND user_id = $2 ORDER BY started_at DESC`,
    [assignmentId, user.id]
  )).rows.map(mapAttempt);
  const interactiveRows = row.course_id
    ? (await db.query(
      `SELECT ic.*, ir.response, ir.correct, ir.completed, ir.attempt_count, ir.updated_at AS response_updated_at
       FROM course_interactive_components ic
       LEFT JOIN course_interactive_responses ir ON ir.component_id = ic.id AND ir.assignment_id = $1
       WHERE ic.course_id = $2
       ORDER BY ic.position, ic.created_at`,
      [assignmentId, row.course_id]
    )).rows
    : [];
  const interactive = interactiveRows.map((item) => ({
    id: item.id,
    title: item.title,
    type: item.component_type,
    config: item.config || {},
    required: item.required,
    position: item.position,
    response: item.response || null,
    correct: item.correct ?? null,
    completed: Boolean(item.completed),
    attemptCount: Number(item.attempt_count || 0),
    responseUpdatedAt: item.response_updated_at || null
  }));
  return { ...summary, lesson: row.lesson || "", content, interactive, attempts };
}

/** Recomputes the assignment's stored completion percentage and attempt count from the saved records. */
export async function refreshAssignmentProgress(db, assignmentId) {
  const assignment = (await db.query(
    `SELECT ta.id, ta.status, t.course_id FROM training_assignments ta JOIN tests t ON t.id = ta.test_id WHERE ta.id = $1`,
    [assignmentId]
  )).rows[0];
  if (!assignment) return null;
  const content = assignment.course_id
    ? (await db.query(
      `SELECT COALESCE(cp.percent, 0)::int AS percent FROM course_content cc
       LEFT JOIN course_progress cp ON cp.content_id = cc.id AND cp.assignment_id = $1
       WHERE cc.course_id = $2`,
      [assignmentId, assignment.course_id]
    )).rows
    : [];
  const interactive = assignment.course_id
    ? (await db.query(
      `SELECT bool_or(ir.completed) AS completed FROM course_interactive_components ic
       LEFT JOIN course_interactive_responses ir ON ir.component_id = ic.id AND ir.assignment_id = $1
       WHERE ic.course_id = $2`,
      [assignmentId, assignment.course_id]
    )).rows
    : [];
  const attempts = (await db.query(
    `SELECT count(*) FILTER (WHERE status <> 'in-progress')::int AS used, bool_or(passed) AS passed
     FROM test_attempts WHERE assignment_id = $1`,
    [assignmentId]
  )).rows[0];
  // The assessment counts as one more step alongside every content item and interactive lesson.
  const interactiveCount = assignment.course_id
    ? (await db.query("SELECT count(*)::int AS count FROM course_interactive_components WHERE course_id=$1", [assignment.course_id])).rows[0].count
    : 0;
  const completedInteractive = assignment.course_id
    ? (await db.query("SELECT count(*)::int AS count FROM course_interactive_responses ir JOIN course_interactive_components ic ON ic.id=ir.component_id WHERE ir.assignment_id=$1 AND ic.course_id=$2 AND ir.completed", [assignmentId, assignment.course_id])).rows[0].count
    : 0;
  const steps = content.length + interactiveCount + 1;
  const earned = content.reduce((sum, item) => sum + Number(item.percent || 0), 0) + (completedInteractive * 100) + (attempts.passed ? 100 : 0);
  const percent = assignment.status === "Completed" ? 100 : Math.min(100, Math.round(earned / steps));
  await db.query(
    `UPDATE training_assignments SET progress_percent = $2, attempt_count = $3,
       started_at = COALESCE(started_at, CASE WHEN $2 > 0 OR $3 > 0 THEN now() END), updated_at = now()
     WHERE id = $1`,
    [assignmentId, percent, attempts.used]
  );
  return percent;
}

export async function submitInteractiveResponse(db, user, assignmentId, componentId, response) {
  const row = await assignmentRow(db, user, assignmentId);
  if (row.status !== "Open" || row.archived_at) throw new ClientError("This interactive activity is not available.", 409);
  const component = (await db.query(
    "SELECT * FROM course_interactive_components WHERE id=$1 AND course_id=$2",
    [componentId, row.course_id]
  )).rows[0];
  if (!component) throw new NotFoundError("Interactive component not found.");

  const config = component.config || {};
  let correct = false;
  const answer = response?.answer;
  if (component.component_type === "text" || component.component_type === "image" || component.component_type === "video") {
    correct = true;
  } else if (component.component_type === "multiple-choice" || component.component_type === "true-false") {
    const expected = config.correctAnswer ?? config.correctIndex ?? config.answer;
    correct = String(answer) === String(expected);
  } else if (component.component_type === "multiple-selection") {
    const expected = Array.isArray(config.correctAnswers) ? config.correctAnswers : [];
    correct = Array.isArray(answer) && expected.length === answer.length && expected.every((value) => answer.includes(value));
  } else if (component.component_type === "sorting") {
    const expected = Array.isArray(config.correctOrder) ? config.correctOrder : [];
    correct = Array.isArray(answer) && expected.length === answer.length && expected.every((value, index) => String(value) === String(answer[index]));
  } else if (component.component_type === "hotspot") {
    const expected = Array.isArray(config.correctHotspots) ? config.correctHotspots : [];
    correct = Array.isArray(answer) && expected.length === answer.length && expected.every((value) => answer.includes(value));
  } else if (component.component_type === "scenario") {
    const chosen = typeof answer === "object" && answer !== null ? (answer.choiceId ?? answer.choice ?? answer.answer) : answer;
    const preferred = config.correctChoice ?? config.correctChoiceId;
    if (Array.isArray(config.steps) && typeof answer === "object" && answer !== null) {
      const step = config.steps.find((candidate) => candidate.id === answer.stepId) || config.steps.find((candidate) => candidate.id === config.startStepId);
      const choice = step?.choices?.find((candidate) => candidate.id === chosen);
      correct = choice?.outcome === "correct" || (preferred && String(chosen) === String(preferred));
    } else {
      correct = String(chosen) === String(preferred);
    }
  } else if (component.component_type === "matching") {
    const expected = config.correctPairs && typeof config.correctPairs === "object" ? config.correctPairs : {};
    correct = answer && typeof answer === "object" && !Array.isArray(answer)
      && Object.keys(expected).length === Object.keys(answer).length
      && Object.keys(expected).every((key) => String(answer[key]) === String(expected[key]));
  }

  if (["multiple-choice", "true-false", "multiple-selection", "sorting", "hotspot", "scenario", "matching"].includes(component.component_type) && answer === undefined) {
    throw new ClientError("A response is required for this activity.");
  }
  const allowComplete = config.allowIncorrectComplete === true;
  const completed = correct || allowComplete;
  await db.query(
    `INSERT INTO course_interactive_responses (id, assignment_id, component_id, user_id, response, correct, completed, attempt_count)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,1)
     ON CONFLICT (assignment_id, component_id) DO UPDATE SET
       response=EXCLUDED.response, correct=EXCLUDED.correct,
       completed=course_interactive_responses.completed OR EXCLUDED.completed,
       attempt_count=course_interactive_responses.attempt_count+1, updated_at=now()`,
    [randomUUID(), assignmentId, componentId, user.id, JSON.stringify(response || {}), correct, completed]
  );
  await refreshAssignmentProgress(db, assignmentId);
  const feedback = correct
    ? (config.correctFeedback || "Correct. You have completed this activity.")
    : (config.incorrectFeedback || "That response is not correct. Review the guidance and try again.");
  return { correct, completed, feedback, course: await getMyCourse(db, user, assignmentId) };
}

/**
 * Saves progress for one content item; progress only ever moves forward. The optional position records
 * where the participant is inside the item (page, slide, seconds) and follows the furthest point reached,
 * so a later visit to an earlier page never moves the resume point backwards.
 */
export async function saveContentProgress(db, user, assignmentId, contentId, percentInput, positionInput) {
  const percent = Number(percentInput);
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) throw new ClientError("Progress must be a whole number between 0 and 100.");
  const position = normalizePosition(positionInput);
  const row = await assignmentRow(db, user, assignmentId);
  if (!row.course_id) throw new ClientError("This assignment has no training content.", 409);
  const content = (await db.query("SELECT id FROM course_content WHERE id = $1 AND course_id = $2", [contentId, row.course_id])).rows[0];
  if (!content) throw new NotFoundError("Training content not found.");
  if (row.status === "Open" && !row.archived_at) {
    await db.query(
      `INSERT INTO course_progress (id, assignment_id, content_id, user_id, percent, completed_at, position)
       VALUES ($1, $2, $3, $4, $5, CASE WHEN $5 >= 100 THEN now() END, $6::jsonb)
       ON CONFLICT (assignment_id, content_id) DO UPDATE SET
         percent = GREATEST(course_progress.percent, EXCLUDED.percent),
         completed_at = CASE WHEN GREATEST(course_progress.percent, EXCLUDED.percent) >= 100
           THEN COALESCE(course_progress.completed_at, now()) ELSE course_progress.completed_at END,
         position = CASE WHEN EXCLUDED.percent >= course_progress.percent
           THEN COALESCE(EXCLUDED.position, course_progress.position) ELSE course_progress.position END,
         updated_at = now()`,
      [randomUUID(), assignmentId, contentId, user.id, percent, position ? JSON.stringify(position) : null]
    );
    await refreshAssignmentProgress(db, assignmentId);
  }
  return getMyCourse(db, user, assignmentId);
}

/** Starts (or resumes) the course assessment once the assignment's prerequisites are met. */
export async function startCourseAssessment(db, user, assignmentId) {
  const course = await getMyCourse(db, user, assignmentId);
  if (course.status !== "Open") throw new ClientError("This training assignment is no longer open.", 409);
  if (course.archived) throw new ClientError("This course has been archived by an administrator.", 409);
  if (!course.assessment.published) throw new ClientError("The assessment for this course is not available yet.", 409);
  if (course.requireContentBeforeAssessment && !course.requiredContentComplete) {
    throw new ClientError("Complete all required training content before starting the assessment.", 409);
  }
  if (!course.hasInProgressAttempt && course.attemptsRemaining <= 0) throw new ClientError("The maximum number of attempts has been reached.", 409);
  const attempt = await startTestAttempt(db, user.id, course.testId, { assignmentId });
  await db.query("UPDATE training_assignments SET started_at = COALESCE(started_at, now()), updated_at = now() WHERE id = $1", [assignmentId]);
  return { ...attempt, assignmentId, acknowledgmentRequired: course.acknowledgmentRequired };
}

/** Grades the attempt server-side and records score, pass/fail, and completion on the assignment. */
export async function submitCourseAssessment(db, user, assignmentId, attemptId, { answers, acknowledged } = {}) {
  const course = await getMyCourse(db, user, assignmentId);
  const attempt = (await db.query(
    "SELECT id, status FROM test_attempts WHERE id = $1 AND user_id = $2 AND assignment_id = $3",
    [attemptId, user.id, assignmentId]
  )).rows[0];
  if (!attempt) throw new NotFoundError("Test attempt not found.");
  if (attempt.status === "expired") {
    // The time limit ran out before this submission arrived (closed by the stale-attempt sweep above).
    await refreshAssignmentProgress(db, assignmentId);
    return { expired: true, course: await getMyCourse(db, user, assignmentId) };
  }
  if (course.acknowledgmentRequired && acknowledged !== true && attempt.status === "in-progress") {
    throw new ClientError("Acknowledge that you reviewed the required training before submitting.");
  }
  const result = await submitTestAttempt(db, user.id, attemptId, answers);
  if (result.expired) {
    await refreshAssignmentProgress(db, assignmentId);
    return { expired: true, course: await getMyCourse(db, user, assignmentId) };
  }
  await transaction(db, async (client) => {
    const current = (await client.query("SELECT * FROM training_assignments WHERE id = $1 FOR UPDATE", [assignmentId])).rows[0];
    const used = (await client.query(
      "SELECT count(*)::int AS used FROM test_attempts WHERE assignment_id = $1 AND status <> 'in-progress'",
      [assignmentId]
    )).rows[0].used;
    const exhausted = used >= Number(course.assessment.maxAttempts || 0);
    const nextStatus = current.status !== "Open" ? current.status : result.passed ? "Completed" : exhausted ? "Failed" : "Open";
    await client.query(
      `UPDATE training_assignments SET score = $2, best_score = GREATEST(COALESCE(best_score, 0), $2), attempt_count = $3,
         last_attempt_at = now(), last_attempt_passed = $4, status = $5,
         completed_at = CASE WHEN $5 = 'Completed' THEN COALESCE(completed_at, now()) ELSE completed_at END,
         started_at = COALESCE(started_at, now()), updated_at = now()
       WHERE id = $1`,
      [assignmentId, result.score, used, result.passed, nextStatus]
    );
  });
  await refreshAssignmentProgress(db, assignmentId);
  return { result, course: await getMyCourse(db, user, assignmentId) };
}

/** True when the participant holds any assignment for the course (used to authorize content downloads). */
export async function participantHasCourseAccess(db, user, courseId) {
  let scope;
  try {
    scope = participantScope(user);
  } catch {
    return false;
  }
  const result = await db.query(
    `SELECT 1 FROM training_assignments ta JOIN tests t ON t.id = ta.test_id
     WHERE ta.${scope.column} = $1 AND t.course_id = $2 AND ta.status <> 'Canceled' LIMIT 1`,
    [scope.id, courseId]
  );
  return result.rows.length > 0;
}

/** The participant's assignment for a test (an open one when it exists, otherwise the most recent). */
export async function findAssignmentForTest(db, user, testId) {
  const scope = participantScope(user);
  const result = await db.query(
    `SELECT id FROM training_assignments WHERE ${scope.column} = $1 AND test_id = $2 AND status <> 'Canceled'
     ORDER BY (status = 'Open') DESC, created_at DESC LIMIT 1`,
    [scope.id, testId]
  );
  return result.rows[0]?.id || null;
}

/** "My tests" card shape: one entry per assigned assessment, carrying the eligibility the UI must respect. */
export function assessmentCard(course) {
  return {
    id: course.testId,
    assignmentId: course.assignmentId,
    courseId: course.courseId,
    title: course.title,
    description: course.description,
    courseTitle: course.courseId ? course.title : null,
    category: course.category,
    dueDate: course.dueDate,
    status: course.status,
    action: course.action,
    overdue: course.overdue,
    questionCount: course.assessment.questionCount,
    passingScore: course.assessment.passingScore,
    maxAttempts: course.assessment.maxAttempts,
    timeLimitMinutes: course.assessment.timeLimitMinutes,
    randomSelection: course.assessment.randomSelection,
    published: course.assessment.published,
    attemptsUsed: course.attemptsUsed,
    attemptsRemaining: course.attemptsRemaining,
    hasInProgress: course.hasInProgressAttempt,
    passed: course.status === "Completed",
    score: course.score,
    completedAt: course.completedAt,
    contentCount: course.contentCount,
    requiredContentCount: course.requiredContentCount,
    completedRequiredCount: course.completedRequiredCount,
    requiredContentComplete: course.requiredContentComplete,
    requireContentBeforeAssessment: course.requireContentBeforeAssessment,
    acknowledgmentRequired: course.acknowledgmentRequired,
    canStartAssessment: course.canStartAssessment,
    progressPercent: course.progressPercent
  };
}

/** Assessments visible in "My tests": only those attached to the participant's own training assignments. */
export async function listAssignedAssessments(db, user, options = {}) {
  return (await listMyCourses(db, user, options)).map(assessmentCard);
}
