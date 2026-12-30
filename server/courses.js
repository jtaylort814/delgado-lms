// Courses: each course owns one dedicated question bank (question_banks.course_id) and one assessment
// (tests.course_id). Assessment settings live on the course and are mirrored onto its test row so the
// existing assignment, attempt, grading, and portal code keeps working unchanged.
import { randomUUID } from "node:crypto";
import { ClientError, NotFoundError } from "./errors.js";
import { eligibleQuestions, ensureQuestionCounts, getTest, publishTest, saveTest } from "./test-builder.js";
import { personnelCounts } from "./personnel.js";

const AUDIENCES = ["Drivers", "Office Employees", "Both"];

function text(value, fallback = "") {
  return String(value ?? fallback).trim();
}

function integer(value, label, min, max, fallback) {
  if (value === undefined || value === null || value === "") {
    if (fallback !== undefined) return fallback;
    throw new ClientError(`${label} is required.`);
  }
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new ClientError(`${label} must be a whole number between ${min} and ${max}.`);
  return number;
}

function flag(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "on" || value === 1 || value === "1") return true;
  if (value === "false" || value === "off" || value === 0 || value === "0") return false;
  throw new ClientError("Assessment toggles must be true or false.");
}

export function normalizeCourse(input, current = null) {
  const title = text(input.title ?? current?.title);
  if (!title) throw new ClientError("Course title is required.");
  const audience = input.audience ?? current?.audience ?? "Both";
  if (!AUDIENCES.includes(audience)) throw new ClientError("Choose a valid training audience.");
  const timeLimitRaw = input.timeLimitMinutes === undefined ? current?.timeLimitMinutes ?? null : input.timeLimitMinutes;
  const timeLimitMinutes = timeLimitRaw === null || timeLimitRaw === "" ? null : integer(timeLimitRaw, "Time limit", 1, 600);
  return {
    title,
    category: text(input.category ?? current?.category, "General") || "General",
    description: text(input.description ?? current?.description),
    lesson: text(input.lesson ?? current?.lesson),
    audience,
    durationMinutes: integer(input.durationMinutes ?? input.duration, "Duration", 1, 10000, current?.durationMinutes ?? 10),
    expirationDays: integer(input.expirationDays, "Default expiration", 1, 3650, current?.expirationDays ?? 365),
    acknowledgmentRequired: flag(input.acknowledgmentRequired ?? input.acknowledgment, current?.acknowledgmentRequired ?? false),
    requireUploads: flag(input.requireUploads, current?.requireUploads ?? true),
    resourceUrl: text(input.resourceUrl ?? current?.resourceUrl),
    questionCount: integer(input.questionCount, "Number of questions", 1, 200, current?.questionCount ?? 10),
    passingScore: integer(input.passingScore, "Minimum passing percentage", 1, 100, current?.passingScore ?? 80),
    randomSelection: flag(input.randomSelection, current?.randomSelection ?? true),
    randomizeQuestions: flag(input.randomizeQuestions, current?.randomizeQuestions ?? true),
    randomizeAnswers: flag(input.randomizeAnswers, current?.randomizeAnswers ?? true),
    maxAttempts: integer(input.maxAttempts, "Maximum attempts", 1, 20, current?.maxAttempts ?? 3),
    timeLimitMinutes
  };
}

const courseSelect = `
  SELECT c.*, b.id AS bank_id, b.name AS bank_name, t.id AS test_id, t.published,
    (SELECT count(*)::int FROM questions q WHERE q.bank_id = b.id AND q.archived_at IS NULL) AS active_question_count,
    (SELECT count(*)::int FROM questions q WHERE q.bank_id = b.id) AS total_question_count,
    (SELECT count(*)::int FROM training_assignments a WHERE a.test_id = t.id) AS assignment_count,
    (SELECT count(*)::int FROM test_attempts ta WHERE ta.test_id = t.id AND ta.status <> 'in-progress') AS attempt_count,
    (SELECT count(*)::int FROM training_assignments a WHERE a.test_id = t.id AND a.status = 'Completed') AS completed_assignment_count,
    (SELECT COALESCE(json_agg(json_build_object('id', cc.id, 'title', cc.title, 'type', cc.content_type, 'fileName', cc.file_name,
        'mimeType', cc.mime_type, 'size', cc.size_bytes, 'required', cc.required, 'position', cc.position, 'hasFile', cc.object_key IS NOT NULL)
        ORDER BY cc.position, cc.created_at), '[]'::json)
       FROM course_content cc WHERE cc.course_id = c.id) AS content,
    (SELECT COALESCE(json_agg(json_build_object('id', ic.id, 'title', ic.title, 'type', ic.component_type,
        'config', ic.config, 'required', ic.required, 'position', ic.position, 'createdAt', ic.created_at)
        ORDER BY ic.position, ic.created_at), '[]'::json)
       FROM course_interactive_components ic WHERE ic.course_id = c.id) AS interactive
  FROM courses c
  LEFT JOIN question_banks b ON b.course_id = c.id
  LEFT JOIN tests t ON t.course_id = c.id`;

export function mapCourse(row) {
  const active = Number(row.active_question_count || 0);
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    description: row.description,
    lesson: row.lesson,
    audience: row.audience,
    durationMinutes: row.duration_minutes,
    expirationDays: row.expiration_days,
    acknowledgmentRequired: row.acknowledgment_required,
    requireUploads: row.require_uploads,
    resourceUrl: row.resource_url || "",
    source: row.source || "server",
    content: Array.isArray(row.content) ? row.content : [],
    interactive: Array.isArray(row.interactive) ? row.interactive : [],
    questionBankId: row.bank_id || null,
    questionBankName: row.bank_name || null,
    testId: row.test_id || null,
    published: Boolean(row.published),
    archived: Boolean(row.archived_at),
    assessment: {
      questionCount: row.question_count,
      passingScore: row.passing_score,
      randomSelection: row.random_selection,
      randomizeQuestions: row.randomize_questions,
      randomizeAnswers: row.randomize_answers,
      maxAttempts: row.max_attempts,
      timeLimitMinutes: row.time_limit_minutes
    },
    activeQuestionCount: active,
    totalQuestionCount: Number(row.total_question_count || 0),
    readyToPublish: row.source !== "builder-draft" && active >= Number(row.question_count || 0),
    assignmentCount: Number(row.assignment_count || 0),
    completedAssignmentCount: Number(row.completed_assignment_count || 0),
    attemptCount: Number(row.attempt_count || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export async function listCourses(db, { includeArchived = false } = {}) {
  const result = await db.query(`${courseSelect} ${includeArchived ? "" : "WHERE c.archived_at IS NULL"} ORDER BY c.title`);
  return result.rows.map(mapCourse);
}

export async function getCourse(db, courseId) {
  const result = await db.query(`${courseSelect} WHERE c.id = $1`, [courseId]);
  if (!result.rows[0]) throw new NotFoundError("Course not found.");
  return mapCourse(result.rows[0]);
}

async function ensureCourseBank(db, course, userId) {
  const existing = await db.query("SELECT id FROM question_banks WHERE course_id=$1", [course.id]);
  if (existing.rows[0]) {
    await db.query("UPDATE question_banks SET course_name=$2, category=$3, updated_at=now() WHERE id=$1", [existing.rows[0].id, course.title, course.category]);
    return existing.rows[0].id;
  }
  const id = randomUUID();
  await db.query(
    `INSERT INTO question_banks (id, name, course_name, category, created_by, course_id) VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, `${course.title} question bank`, course.title, course.category, userId, course.id]
  );
  return id;
}

async function syncCourseAssessment(db, course, bankId, userId) {
  const existing = await db.query("SELECT id, published FROM tests WHERE course_id=$1", [course.id]);
  const settings = {
    title: course.title,
    description: course.description,
    audience: course.audience,
    bankIds: [bankId],
    multipleChoiceCount: 0,
    trueFalseCount: 0,
    questionCount: course.questionCount,
    randomSelection: course.randomSelection,
    randomizeQuestions: course.randomizeQuestions,
    randomizeAnswers: course.randomizeAnswers,
    passingScore: course.passingScore,
    timeLimitMinutes: course.timeLimitMinutes,
    maxAttempts: course.maxAttempts,
    courseId: course.id
  };
  const test = await saveTest(db, settings, userId, existing.rows[0]?.id || "", { keepPublished: true });
  // A published assessment that can no longer be filled from the bank is pulled back to draft.
  if (test.published) {
    try {
      ensureQuestionCounts(test, await eligibleQuestions(db, test));
    } catch (error) {
      if (error.status !== 409) throw error;
      await db.query("UPDATE tests SET published=FALSE, updated_at=now() WHERE id=$1", [test.id]);
      return { test: { ...test, published: false }, warning: `${error.message} The assessment was unpublished until enough active questions exist.` };
    }
  }
  return { test, warning: null };
}

/** Creates a course together with its dedicated question bank and assessment draft. */
export async function createCourse(db, input, userId) {
  const course = normalizeCourse(input);
  const id = input.id && /^[A-Za-z0-9_-]{1,64}$/.test(String(input.id)) ? String(input.id) : randomUUID();
  await insertCourseRow(db, id, course, userId, input.source || "server");
  const bankId = await ensureCourseBank(db, { id, ...course }, userId);
  await syncCourseAssessment(db, { id, ...course }, bankId, userId);
  return { course: await getCourse(db, id), warning: null };
}

async function insertCourseRow(db, id, course, userId, source) {
  await db.query(
    `INSERT INTO courses (id, title, category, description, lesson, audience, question_count, passing_score,
       random_selection, randomize_questions, randomize_answers, max_attempts, time_limit_minutes, created_by,
       duration_minutes, expiration_days, acknowledgment_required, require_uploads, resource_url, source)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
    [id, course.title, course.category, course.description, course.lesson, course.audience, course.questionCount,
      course.passingScore, course.randomSelection, course.randomizeQuestions, course.randomizeAnswers, course.maxAttempts,
      course.timeLimitMinutes, userId, course.durationMinutes, course.expirationDays, course.acknowledgmentRequired,
      course.requireUploads, course.resourceUrl, source]
  );
}

export async function updateCourse(db, courseId, input, userId) {
  const current = await getCourse(db, courseId);
  if (current.source === "builder-draft" && input.title !== undefined && !text(input.title)) {
    throw new ClientError("Course title is required.");
  }
  const course = normalizeCourse(input, { ...current, ...current.assessment });
  const source = current.source === "builder-draft" && input.title !== undefined ? "server" : current.source;
  await db.query(
    `UPDATE courses SET title=$2, category=$3, description=$4, lesson=$5, audience=$6, question_count=$7, passing_score=$8,
       random_selection=$9, randomize_questions=$10, randomize_answers=$11, max_attempts=$12, time_limit_minutes=$13,
       duration_minutes=$14, expiration_days=$15, acknowledgment_required=$16, require_uploads=$17, resource_url=$18, source=$19, updated_at=now()
     WHERE id=$1`,
    [courseId, course.title, course.category, course.description, course.lesson, course.audience, course.questionCount,
      course.passingScore, course.randomSelection, course.randomizeQuestions, course.randomizeAnswers, course.maxAttempts,
      course.timeLimitMinutes, course.durationMinutes, course.expirationDays, course.acknowledgmentRequired, course.requireUploads,
      course.resourceUrl, source]
  );
  if (current.source === "builder-draft" && source === "server") {
    await db.query("UPDATE question_banks SET name=$2 WHERE course_id=$1 AND name=$3", [
      courseId, `${course.title} question bank`, "Untitled course draft question bank"
    ]);
  }
  const bankId = await ensureCourseBank(db, { id: courseId, ...course }, userId);
  const { warning } = await syncCourseAssessment(db, { id: courseId, ...course }, bankId, userId);
  return { course: await getCourse(db, courseId), warning };
}

/** Publishing is blocked (409) unless the course bank holds enough active questions. */
export async function publishCourse(db, courseId, userId) {
  const course = await getCourse(db, courseId);
  if (course.archived) throw new ClientError("Restore the course before publishing it.", 409);
  let testId = course.testId;
  if (!testId) {
    const bankId = await ensureCourseBank(db, { ...course, ...course.assessment }, userId);
    ({ test: { id: testId } } = await syncCourseAssessment(db, { ...course, ...course.assessment }, bankId, userId));
  }
  await publishTest(db, testId);
  return getCourse(db, courseId);
}

export async function unpublishCourse(db, courseId) {
  const course = await getCourse(db, courseId);
  if (course.testId) await db.query("UPDATE tests SET published=FALSE, updated_at=now() WHERE id=$1", [course.testId]);
  return getCourse(db, courseId);
}

/** Archiving hides the course and its assessment from participants; records and attempts are kept. */
export async function archiveCourse(db, courseId, archived) {
  const course = await getCourse(db, courseId);
  await db.query(`UPDATE courses SET archived_at=${archived ? "now()" : "NULL"}, updated_at=now() WHERE id=$1`, [courseId]);
  if (archived && course.testId) await db.query("UPDATE tests SET published=FALSE, updated_at=now() WHERE id=$1", [course.testId]);
  return getCourse(db, courseId);
}

/** Admin preview of a generated assessment (correct answers visible to administrators only). */
export async function previewCourseAssessment(db, courseId) {
  const course = await getCourse(db, courseId);
  if (!course.testId) throw new ClientError("This course has no assessment yet.", 409);
  return getTest(db, course.testId);
}

/**
 * Non-destructive migration for databases created before courses existed: every legacy bank course_name
 * becomes a course, its first bank becomes the dedicated bank, and legacy tests that draw only from that
 * course's bank(s) become the course assessment. Safe to run repeatedly.
 */
export async function migrateLegacyCourses(db) {
  const banks = await db.query(
    "SELECT * FROM question_banks WHERE course_id IS NULL ORDER BY created_at, id"
  );
  for (const bank of banks.rows) {
    const title = String(bank.course_name || "").trim();
    if (!title) continue;
    let course = (await db.query("SELECT id FROM courses WHERE lower(title)=lower($1) LIMIT 1", [title])).rows[0];
    if (!course) {
      course = { id: randomUUID() };
      await db.query(
        `INSERT INTO courses (id, title, category, description, created_by) VALUES ($1, $2, $3, $4, $5)`,
        [course.id, title, String(bank.category || "General").trim() || "General", "", bank.created_by || null]
      );
    }
    const linked = await db.query("SELECT id FROM question_banks WHERE course_id=$1", [course.id]);
    if (!linked.rows.length) await db.query("UPDATE question_banks SET course_id=$2, updated_at=now() WHERE id=$1", [bank.id, course.id]);
  }
  const tests = await db.query("SELECT id, bank_ids, passing_score, max_attempts, randomize_questions, randomize_answers, time_limit_minutes, multiple_choice_count, true_false_count FROM tests WHERE course_id IS NULL");
  for (const test of tests.rows) {
    const bankIds = Array.isArray(test.bank_ids) ? test.bank_ids : [];
    if (!bankIds.length) continue;
    const courses = await db.query(
      "SELECT DISTINCT course_id FROM question_banks WHERE id = ANY($1::text[])",
      [bankIds]
    );
    const courseIds = courses.rows.map((row) => row.course_id);
    if (courseIds.length !== 1 || !courseIds[0]) continue;
    const taken = await db.query("SELECT id FROM tests WHERE course_id=$1", [courseIds[0]]);
    if (taken.rows.length) continue;
    await db.query("UPDATE tests SET course_id=$2, updated_at=now() WHERE id=$1", [test.id, courseIds[0]]);
    await db.query(
      `UPDATE courses SET passing_score=$2, max_attempts=$3, randomize_questions=$4, randomize_answers=$5, time_limit_minutes=$6,
         question_count=GREATEST(1, $7), updated_at=now() WHERE id=$1`,
      [courseIds[0], test.passing_score, test.max_attempts, test.randomize_questions, test.randomize_answers, test.time_limit_minutes,
        Number(test.multiple_choice_count || 0) + Number(test.true_false_count || 0)]
    );
  }
}

// ---------------------------------------------------------------------------------------------
// Training content files
// ---------------------------------------------------------------------------------------------
const CONTENT_TYPES = new Set(["text", "pdf", "pptx", "ppt", "video", "image", "document"]);
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp"]);

export function contentTypeFor(fileName, mimeType, declared) {
  if (CONTENT_TYPES.has(declared)) return declared;
  const extension = String(fileName || "").toLowerCase().split(".").pop();
  if (extension === "pdf") return "pdf";
  if (extension === "pptx") return "pptx";
  if (extension === "ppt") return "ppt";
  if (extension === "mp4" || extension === "webm" || String(mimeType).startsWith("video/")) return "video";
  if (IMAGE_EXTENSIONS.has(extension) || String(mimeType).startsWith("image/")) return "image";
  return fileName ? "document" : "text";
}

function safeFileName(name) {
  const cleaned = String(name || "file").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
  return cleaned || "file";
}

export async function addCourseContent(db, courseId, input) {
  await getCourse(db, courseId);
  const title = text(input.title) || text(input.fileName) || "Training content";
  const id = input.id && /^[A-Za-z0-9_-]{1,64}$/.test(String(input.id)) ? String(input.id) : randomUUID();
  const existing = await db.query("SELECT id FROM course_content WHERE id=$1", [id]);
  if (existing.rows[0]) return existing.rows[0].id;
  await db.query(
    `INSERT INTO course_content (id, course_id, title, content_type, file_name, mime_type, size_bytes, required, position)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, (SELECT COALESCE(max(position), 0) + 1 FROM course_content WHERE course_id=$2))`,
    [id, courseId, title, contentTypeFor(input.fileName, input.mimeType, input.type), text(input.fileName), text(input.mimeType),
      Number(input.size || 0), input.required !== false]
  );
  return id;
}

export async function storeCourseContentFile(db, objectStore, courseId, contentId, { fileName, mimeType, body }) {
  const row = (await db.query("SELECT * FROM course_content WHERE id=$1 AND course_id=$2", [contentId, courseId])).rows[0];
  if (!row) throw new NotFoundError("Course content not found.");
  if (!body?.length) throw new ClientError("The uploaded file is empty.");
  const name = safeFileName(fileName || row.file_name || row.title);
  const key = await objectStore.put(`courses/${courseId}/${contentId}/${name}`, body, mimeType || row.mime_type || "application/octet-stream");
  await db.query(
    `UPDATE course_content SET object_key=$2, file_name=$3, mime_type=$4, size_bytes=$5, content_type=$6, updated_at=now() WHERE id=$1`,
    [contentId, key, name, mimeType || row.mime_type || "application/octet-stream", body.length, contentTypeFor(name, mimeType, row.content_type === "text" ? "" : row.content_type)]
  );
  return getCourse(db, courseId);
}

export async function readCourseContentFile(db, objectStore, courseId, contentId) {
  const row = (await db.query("SELECT * FROM course_content WHERE id=$1 AND course_id=$2", [contentId, courseId])).rows[0];
  if (!row?.object_key) throw new NotFoundError("No file has been uploaded for this content item.");
  const stored = await objectStore.get(row.object_key);
  return { ...stored, fileName: row.file_name || "file", contentType: row.mime_type || stored.contentType };
}

export async function removeCourseContent(db, objectStore, courseId, contentId) {
  const row = (await db.query("SELECT * FROM course_content WHERE id=$1 AND course_id=$2", [contentId, courseId])).rows[0];
  if (!row) throw new NotFoundError("Course content not found.");
  if (row.object_key) await objectStore.delete(row.object_key).catch(() => {});
  await db.query("DELETE FROM course_content WHERE id=$1", [contentId]);
  return getCourse(db, courseId);
}

// ---------------------------------------------------------------------------------------------
// Interactive lesson components (practice activities, separate from official scored assessments)
// ---------------------------------------------------------------------------------------------
const INTERACTIVE_TYPES = new Set([
  "text", "image", "video", "multiple-choice", "true-false", "multiple-selection",
  "sorting", "hotspot", "scenario", "matching"
]);

function normalizeInteractiveComponent(input, current = null) {
  const title = text(input.title ?? current?.title);
  if (!title) throw new ClientError("Interactive component title is required.");
  const componentType = text(input.type ?? input.componentType ?? current?.type);
  if (!INTERACTIVE_TYPES.has(componentType)) throw new ClientError("Choose a supported interactive component type.");
  const config = input.config ?? current?.config ?? {};
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new ClientError("Component configuration must be an object.");
  const serialized = JSON.stringify(config);
  if (serialized.length > 50000) throw new ClientError("Component configuration is too large.");

  const requireArray = (value, label, min = 1) => {
    if (!Array.isArray(value) || value.length < min) throw new ClientError(`${label} must contain at least ${min} item${min === 1 ? "" : "s"}.`);
  };
  if (componentType === "multiple-choice") {
    requireArray(config.options, "Answer choices", 2);
    if (!Number.isInteger(config.correctAnswer) || config.correctAnswer < 0 || config.correctAnswer >= config.options.length) throw new ClientError("Select one valid correct answer.");
  }
  if (componentType === "true-false") {
    if (!String(config.statement || "").trim()) throw new ClientError("Enter a true/false statement.");
    if (typeof config.correctAnswer !== "boolean") throw new ClientError("Select the correct true or false response.");
  }
  if (componentType === "multiple-selection") {
    requireArray(config.options, "Choices", 2);
    if (!Array.isArray(config.correctAnswers) || !config.correctAnswers.length) throw new ClientError("Select at least one correct choice.");
    if (config.correctAnswers.some((index) => !Number.isInteger(index) || index < 0 || index >= config.options.length)) throw new ClientError("Multiple-selection answers contain an invalid choice.");
  }
  if (componentType === "sorting") {
    requireArray(config.items, "Sortable items", 2);
    if (!Array.isArray(config.correctOrder) || config.correctOrder.length !== config.items.length) throw new ClientError("Define a complete correct sort order.");
    const ids = config.items.map((item) => String(item.id));
    if (new Set(config.correctOrder.map(String)).size !== ids.length || config.correctOrder.some((id) => !ids.includes(String(id)))) throw new ClientError("The sort order must reference every sortable item exactly once.");
  }
  if (componentType === "hotspot") {
    requireArray(config.hotspots, "Hotspots", 1);
    if (!Array.isArray(config.correctHotspots) || !config.correctHotspots.length) throw new ClientError("Identify at least one correct hotspot.");
    for (const spot of config.hotspots) {
      for (const key of ["x", "y", "width", "height"]) {
        if (spot[key] === undefined) continue;
        const number = Number(spot[key]);
        if (!Number.isFinite(number) || number < 0 || number > 1) throw new ClientError("Hotspot coordinates must be normalized between 0 and 1.");
      }
    }
  }
  if (componentType === "matching") {
    requireArray(config.pairs, "Matching pairs", 1);
    if (!config.correctPairs || typeof config.correctPairs !== "object" || Array.isArray(config.correctPairs)) throw new ClientError("Define matching pair answers visually.");
  }
  if (componentType === "scenario" && Array.isArray(config.steps)) {
    requireArray(config.steps, "Scenario steps", 1);
    const ids = new Set(config.steps.map((step) => String(step.id)));
    if (!config.startStepId || !ids.has(String(config.startStepId))) throw new ClientError("Choose a valid starting scenario step.");
    const adjacency = new Map();
    for (const step of config.steps) {
      if (!String(step.id || "").trim() || !String(step.title || "").trim() || !String(step.body || "").trim()) throw new ClientError("Every scenario step needs an identifier, title, and instruction.");
      adjacency.set(String(step.id), []);
      for (const choice of step.choices || []) {
        if (choice.nextStepId) {
          if (!ids.has(String(choice.nextStepId))) throw new ClientError("A scenario choice references a missing step.");
          adjacency.get(String(step.id)).push(String(choice.nextStepId));
        }
      }
    }
    const visited = new Set();
    const stack = new Set();
    function visit(id) {
      if (stack.has(id)) throw new ClientError("Scenario choices must not create an infinite loop.");
      if (visited.has(id)) return;
      visited.add(id);
      stack.add(id);
      for (const next of adjacency.get(id) || []) visit(next);
      stack.delete(id);
    }
    visit(String(config.startStepId));
    for (const step of config.steps) if (!visited.has(String(step.id))) throw new ClientError("Every scenario step must be reachable from the starting step.");
  }
  return {
    title,
    componentType,
    config,
    required: input.required === true || input.required === "true" || input.required === 1 || input.required === "1"
  };
}

function draftTypeNeedsMedia(type) {
  return type === "image" || type === "video" || type === "hotspot";
}

export async function createInteractiveComponent(db, courseId, input, userId) {
  await getCourse(db, courseId);
  const component = normalizeInteractiveComponent(input);
  const id = randomUUID();
  await db.query(
    `INSERT INTO course_interactive_components (id, course_id, title, component_type, config, required, position, created_by)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,(SELECT COALESCE(max(position),0)+1 FROM course_interactive_components WHERE course_id=$2),$7)`,
    [id, courseId, component.title, component.componentType, JSON.stringify(component.config), component.required, userId]
  );
  return getCourse(db, courseId);
}

export async function updateInteractiveComponent(db, courseId, componentId, input) {
  const row = (await db.query("SELECT * FROM course_interactive_components WHERE id=$1 AND course_id=$2", [componentId, courseId])).rows[0];
  if (!row) throw new NotFoundError("Interactive component not found.");
  const component = normalizeInteractiveComponent(input, { title: row.title, type: row.component_type, config: row.config, required: row.required });
  await db.query(
    `UPDATE course_interactive_components SET title=$3, component_type=$4, config=$5::jsonb, required=$6, updated_at=now()
     WHERE id=$1 AND course_id=$2`,
    [componentId, courseId, component.title, component.componentType, JSON.stringify(component.config), component.required]
  );
  return getCourse(db, courseId);
}

export async function duplicateInteractiveComponent(db, courseId, componentId, userId) {
  const row = (await db.query("SELECT * FROM course_interactive_components WHERE id=$1 AND course_id=$2", [componentId, courseId])).rows[0];
  if (!row) throw new NotFoundError("Interactive component not found.");
  await db.query(
    `INSERT INTO course_interactive_components (id, course_id, title, component_type, config, required, position, created_by)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,(SELECT COALESCE(max(position),0)+1 FROM course_interactive_components WHERE course_id=$2),$7)`,
    [randomUUID(), courseId, `${row.title} (Copy)`, row.component_type, JSON.stringify(row.config), row.required, userId]
  );
  return getCourse(db, courseId);
}

export async function removeInteractiveComponent(db, courseId, componentId) {
  const result = await db.query("DELETE FROM course_interactive_components WHERE id=$1 AND course_id=$2", [componentId, courseId]);
  if (!result.rowCount) throw new NotFoundError("Interactive component not found.");
  return getCourse(db, courseId);
}

export async function reorderInteractiveComponents(db, courseId, componentIds) {
  if (!Array.isArray(componentIds) || componentIds.length > 200) throw new ClientError("Component order must be an array of component identifiers.");
  const existing = (await db.query("SELECT id FROM course_interactive_components WHERE course_id=$1", [courseId])).rows.map((row) => row.id);
  if (new Set(componentIds).size !== componentIds.length || componentIds.some((id) => !existing.includes(id)) || existing.length !== componentIds.length) {
    throw new ClientError("Component order must include every component exactly once.");
  }
  for (let index = 0; index < componentIds.length; index += 1) {
    await db.query("UPDATE course_interactive_components SET position=$2, updated_at=now() WHERE id=$1 AND course_id=$3", [componentIds[index], index + 1, courseId]);
  }
  return getCourse(db, courseId);
}

// ---------------------------------------------------------------------------------------------
// Import of browser-local prototype records (idempotent; original identifiers are preserved)
// ---------------------------------------------------------------------------------------------
function prototypeAssessment(course) {
  const questionTotal = Array.isArray(course.questions) ? course.questions.length : 0;
  return {
    questionCount: Math.max(1, questionTotal),
    passingScore: Number(course.passThreshold) || 80,
    maxAttempts: Math.min(20, Math.max(1, Number(course.maxAttempts) || 3)),
    // The prototype presented every question in its authored order with fixed answer choices.
    randomSelection: false,
    randomizeQuestions: false,
    randomizeAnswers: false,
    timeLimitMinutes: null
  };
}

export async function importPrototypeWorkspace(db, payload, userId) {
  const summary = {
    courses: { imported: 0, existing: 0 },
    questions: { imported: 0, skipped: 0 },
    content: { imported: 0, existing: 0, filesPending: [] },
    drivers: { imported: 0, existing: 0 },
    officeEmployees: { imported: 0, existing: 0 },
    assignments: { imported: 0, existing: 0, skipped: [] },
    published: [],
    warnings: []
  };
  const courses = Array.isArray(payload?.courses) ? payload.courses : [];
  const testIdsByCourse = new Map();

  for (const raw of courses) {
    const courseId = String(raw.id || "").trim();
    if (!courseId || !/^[A-Za-z0-9_-]{1,64}$/.test(courseId)) { summary.warnings.push(`Course "${raw.title || raw.id}" has an unsupported identifier and was skipped.`); continue; }
    const existing = await db.query("SELECT id FROM courses WHERE id=$1", [courseId]);
    let course;
    if (existing.rows[0]) {
      summary.courses.existing += 1;
      course = await getCourse(db, courseId);
    } else {
      const normalized = normalizeCourse({
        title: raw.title, category: raw.category, description: raw.description, lesson: raw.lesson, audience: raw.audience || "Both",
        duration: raw.duration, expirationDays: raw.expirationDays, acknowledgment: raw.acknowledgment, requireUploads: raw.requireUploads,
        resourceUrl: raw.resourceUrl, ...prototypeAssessment(raw)
      });
      await insertCourseRow(db, courseId, normalized, userId, "prototype-import");
      if (raw.archived) await db.query("UPDATE courses SET archived_at=now() WHERE id=$1", [courseId]);
      summary.courses.imported += 1;
      course = await getCourse(db, courseId);
    }
    const bankId = await ensureCourseBank(db, { ...course, ...course.assessment }, userId);

    // Questions: add any prompt not already present in the course bank.
    const existingPrompts = new Set((await db.query("SELECT lower(prompt) AS prompt FROM questions WHERE bank_id=$1", [bankId])).rows.map((row) => row.prompt));
    for (const question of Array.isArray(raw.questions) ? raw.questions : []) {
      const prompt = text(question.prompt);
      const options = Array.isArray(question.options) ? question.options.map((option) => text(option)).filter(Boolean) : [];
      const answer = Number(question.answer ?? question.correctAnswer);
      if (!prompt || options.length < 2 || !Number.isInteger(answer) || answer < 0 || answer >= options.length) { summary.questions.skipped += 1; continue; }
      if (existingPrompts.has(prompt.toLowerCase())) { summary.questions.skipped += 1; continue; }
      const isTrueFalse = options.length === 2 && options.map((option) => option.toLowerCase()).join() === "true,false";
      await db.query(
        `INSERT INTO questions (id, bank_id, prompt, question_type, options, correct_answer, explanation, sort_order)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, '', (SELECT COALESCE(max(sort_order), 0) + 1 FROM questions WHERE bank_id=$2))`,
        [randomUUID(), bankId, prompt, isTrueFalse ? "true-false" : "multiple-choice", JSON.stringify(isTrueFalse ? ["True", "False"] : options), answer]
      );
      existingPrompts.add(prompt.toLowerCase());
      summary.questions.imported += 1;
    }

    // Content items keep their ids; binary files are uploaded separately by the browser.
    for (const item of Array.isArray(raw.content) ? raw.content : []) {
      const contentId = String(item.id || "").trim();
      if (!contentId) continue;
      const already = await db.query("SELECT id, object_key FROM course_content WHERE id=$1", [contentId]);
      if (already.rows[0]) summary.content.existing += 1;
      else {
        await addCourseContent(db, courseId, { id: contentId, title: item.title, type: item.type, fileName: item.fileName, mimeType: item.mimeType, size: item.size, required: item.required });
        summary.content.imported += 1;
      }
      if (item.fileId && !already.rows[0]?.object_key) summary.content.filesPending.push({ courseId, contentId, fileId: item.fileId, fileName: item.fileName || item.title });
    }

    // Keep the assessment in sync and publish when the bank can satisfy it (prototype courses were assignable).
    const { test } = await syncCourseAssessment(db, { ...course, ...course.assessment, id: courseId }, bankId, userId);
    testIdsByCourse.set(courseId, test.id);
    if (!course.archived && !test.published) {
      try {
        ensureQuestionCounts(test, await eligibleQuestions(db, test));
        await db.query("UPDATE tests SET published=TRUE, updated_at=now() WHERE id=$1", [test.id]);
        summary.published.push(course.title);
      } catch (error) {
        if (error.status !== 409) throw error;
        summary.warnings.push(`"${course.title}": ${error.message}`);
      }
    }
  }

  for (const driver of Array.isArray(payload?.drivers) ? payload.drivers : []) {
    const id = String(driver.id || driver.employeeId || "").trim().toUpperCase();
    if (!id || !text(driver.name)) continue;
    const found = await db.query("SELECT id FROM drivers WHERE id=$1 OR upper(employee_id)=$1", [id]);
    if (found.rows[0]) { summary.drivers.existing += 1; continue; }
    await db.query(
      `INSERT INTO drivers (id, employee_id, name, truck_number, email, phone, status) VALUES ($1, $1, $2, $3, $4, $5, $6)`,
      [id, text(driver.name), text(driver.truckNumber), text(driver.email), String(driver.phone || "").replace(/\D/g, ""), driver.status === "Inactive" ? "Inactive" : "Active"]
    );
    summary.drivers.imported += 1;
  }

  for (const employee of Array.isArray(payload?.officeEmployees) ? payload.officeEmployees : []) {
    const id = String(employee.employeeId || employee.id || "").trim().toUpperCase();
    if (!id || !text(employee.firstName) || !text(employee.lastName)) continue;
    const found = await db.query("SELECT id FROM office_employees WHERE id=$1 OR upper(employee_id)=$1", [id]);
    if (found.rows[0]) { summary.officeEmployees.existing += 1; continue; }
    await db.query(
      `INSERT INTO office_employees (id, employee_id, first_name, last_name, email, phone, job_title, department, hire_date, employment_status)
       VALUES ($1, $1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [id, text(employee.firstName), text(employee.lastName), text(employee.email), String(employee.phone || "").replace(/\D/g, ""),
        text(employee.jobTitle), text(employee.department), employee.hireDate || null, employee.status === "Inactive" ? "Inactive" : "Active"]
    );
    summary.officeEmployees.imported += 1;
  }

  const attempts = Array.isArray(payload?.attempts) ? payload.attempts : [];
  for (const assignment of Array.isArray(payload?.assignments) ? payload.assignments : []) {
    const id = String(assignment.id || "").trim();
    const testId = testIdsByCourse.get(String(assignment.courseId || ""));
    if (!id || !testId) { summary.assignments.skipped.push({ id: id || "(no id)", reason: "Course is not on the server." }); continue; }
    const existing = await db.query("SELECT id FROM training_assignments WHERE id=$1", [id]);
    if (existing.rows[0]) { summary.assignments.existing += 1; continue; }
    const driverId = assignment.driverId ? String(assignment.driverId).toUpperCase() : null;
    const officeId = assignment.officeEmployeeId ? String(assignment.officeEmployeeId).toUpperCase() : null;
    const driverRow = driverId ? (await db.query("SELECT id FROM drivers WHERE id=$1 OR upper(employee_id)=$1", [driverId])).rows[0] : null;
    const officeRow = officeId ? (await db.query("SELECT id FROM office_employees WHERE id=$1 OR upper(employee_id)=$1", [officeId])).rows[0] : null;
    if (!driverRow && !officeRow) { summary.assignments.skipped.push({ id, reason: "Assigned person is not on the server." }); continue; }
    const status = assignment.status === "Completed" ? "Completed" : assignment.status === "Expired" ? "Expired" : "Open";
    if (status === "Open") {
      const openDuplicate = await db.query(
        driverRow ? "SELECT id FROM training_assignments WHERE driver_id=$1 AND test_id=$2 AND status='Open'" : "SELECT id FROM training_assignments WHERE office_employee_id=$1 AND test_id=$2 AND status='Open'",
        [driverRow ? driverRow.id : officeRow.id, testId]
      );
      if (openDuplicate.rows[0]) { summary.assignments.existing += 1; continue; }
    }
    const latestAttempt = attempts.filter((attempt) => attempt.assignmentId === id).sort((a, b) => String(b.attemptedAt).localeCompare(String(a.attemptedAt)))[0];
    await db.query(
      `INSERT INTO training_assignments (id, driver_id, office_employee_id, test_id, due_date, status, source, assigned_by, created_at, completed_at, score)
       VALUES ($1, $2, $3, $4, $5, $6, 'Imported', $7, COALESCE($8::timestamptz, now()), $9, $10)`,
      [id, driverRow?.id || null, officeRow?.id || null, testId, assignment.dueDate, status, userId,
        assignment.assignedAt ? new Date(assignment.assignedAt).toISOString() : null,
        status === "Completed" ? new Date(assignment.completedAt || assignment.assignedAt || Date.now()).toISOString() : null,
        assignment.score ?? latestAttempt?.score ?? null]
    );
    summary.assignments.imported += 1;
  }
  return summary;
}

// ---------------------------------------------------------------------------------------------
// Administrator dashboard statistics (server records are the single source of truth)
// ---------------------------------------------------------------------------------------------
// Human-readable descriptions for audit actions that are stored as event codes.
const ACTIVITY_DESCRIPTIONS = {
  user_login: "User logged in",
  user_logout: "User logged out",
  inactivity_timeout: "User logged out after inactivity",
  inactivity_logout: "User logged out after inactivity",
  user_created: "User account created",
  user_deactivated: "User account deactivated",
  user_reactivated: "User account reactivated",
  password_reset_requested: "Password reset requested",
  password_reset_completed: "Password reset completed",
  password_changed: "Password changed",
  mfa_setup_started: "Multi-factor authentication setup started",
  mfa_enabled: "Multi-factor authentication enabled"
};

export function describeActivity(action) {
  const raw = String(action || "").trim();
  if (!raw) return "Activity recorded";
  if (ACTIVITY_DESCRIPTIONS[raw]) return ACTIVITY_DESCRIPTIONS[raw];
  if (/^[a-z0-9]+(_[a-z0-9]+)+$/.test(raw)) {
    const words = raw.replaceAll("_", " ");
    return words.charAt(0).toUpperCase() + words.slice(1);
  }
  return raw;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Session events store the record as "user:<id>"; other writers store the bare id.
export function auditRecordKey(affectedRecord) {
  const raw = String(affectedRecord || "");
  const match = raw.match(/^[a-z_]+:(.+)$/i);
  return match ? match[1] : raw;
}

export function isOpaqueIdentifier(value) {
  const text = String(value || "").trim();
  return UUID_PATTERN.test(text) || UUID_PATTERN.test(auditRecordKey(text));
}

// Deleted or renamed records no longer resolve by id, but the audit snapshot still carries their name.
function snapshotName(snapshot) {
  if (!snapshot) return "";
  let values = snapshot;
  if (typeof values === "string") {
    try { values = JSON.parse(values); } catch { return ""; }
  }
  if (!values || typeof values !== "object") return "";
  const first = String(values.firstName || "").trim();
  if (first) return `${first} ${String(values.lastName || "").trim()}`.trim();
  return String(values.name || values.title || values.email || "").trim();
}

// Builds the people-friendly labels for one audit row without discarding what was recorded. Exported so the
// resolution rules can be unit tested without a database.
export function presentActivity(row) {
  const personName = (first, last, driverName, displayName, email) =>
    (first ? `${first} ${last || ""}`.trim() : "") || driverName || displayName || email || "";
  const storedActorName = String(row.actor_name || "").trim();
  const actor = personName(row.actor_office_first, row.actor_office_last, row.actor_driver_name, row.actor_display_name, row.actor_email)
    || storedActorName || "System";
  const subject = personName(row.subject_office_first, row.subject_office_last, row.subject_driver_name, row.subject_display_name, row.subject_email)
    || personName(row.record_office_first, row.record_office_last, row.record_driver_name, null, row.record_user_email)
    || row.record_course_title || row.record_test_title
    || snapshotName(row.updated_values) || snapshotName(row.previous_values) || "";
  const recordKey = auditRecordKey(row.affected_record);
  const subjectIsActor = Boolean(subject) && (subject === actor
    || (row.affected_user_id && row.actor_id && row.affected_user_id === row.actor_id)
    || (row.actor_id && recordKey === row.actor_id));
  let detail;
  if (subject && !subjectIsActor) detail = `${actor} · ${subject}`;
  else if (subject || isOpaqueIdentifier(row.affected_record) || !row.affected_record) detail = actor;
  else detail = `${actor} · ${row.affected_record}`;
  return {
    id: row.id,
    at: row.occurred_at,
    action: row.action,
    description: describeActivity(row.action),
    actor,
    actorId: row.actor_id || null,
    actorName: row.actor_name || null,
    actorEmail: row.actor_email || null,
    subject: subjectIsActor ? null : subject || null,
    detail,
    affectedRecord: row.affected_record,
    affectedRecordType: row.affected_record_type,
    affectedUserId: row.affected_user_id,
    status: row.status || "success"
  };
}

async function recentActivity(db, limit = 10) {
  // Resolve ids to people/course names wherever the record can be found; raw values are returned alongside.
  const result = await db.query(
    `WITH recent AS (
       SELECT e.*,
         CASE WHEN e.affected_record ~ '^[A-Za-z_]+:' THEN substring(e.affected_record from position(':' in e.affected_record) + 1)
              ELSE e.affected_record END AS record_key
       FROM audit_events e
       ORDER BY e.occurred_at DESC LIMIT $1
     )
     SELECT e.id, e.occurred_at, e.actor_id, e.actor_name, e.action, e.affected_record, e.affected_record_type, e.affected_user_id, e.status,
       e.previous_values, e.updated_values,
       actor.email AS actor_email, actor.display_name AS actor_display_name,
       actor_driver.name AS actor_driver_name, actor_office.first_name AS actor_office_first, actor_office.last_name AS actor_office_last,
       subject.email AS subject_email, subject.display_name AS subject_display_name,
       subject_driver.name AS subject_driver_name, subject_office.first_name AS subject_office_first, subject_office.last_name AS subject_office_last,
       record_user.email AS record_user_email, record_driver.name AS record_driver_name,
       record_office.first_name AS record_office_first, record_office.last_name AS record_office_last,
       record_course.title AS record_course_title, record_test.title AS record_test_title
     FROM recent e
     LEFT JOIN users actor ON actor.id = e.actor_id
     LEFT JOIN drivers actor_driver ON actor_driver.id = actor.driver_id
     LEFT JOIN office_employees actor_office ON actor_office.id = actor.office_employee_id
     LEFT JOIN users subject ON subject.id = e.affected_user_id
     LEFT JOIN drivers subject_driver ON subject_driver.id = subject.driver_id
     LEFT JOIN office_employees subject_office ON subject_office.id = subject.office_employee_id
     LEFT JOIN users record_user ON record_user.id = e.record_key
     LEFT JOIN drivers record_driver ON record_driver.id = e.record_key
     LEFT JOIN office_employees record_office ON record_office.id = e.record_key
     LEFT JOIN courses record_course ON record_course.id = e.record_key
     LEFT JOIN tests record_test ON record_test.id = e.record_key
     ORDER BY e.occurred_at DESC`,
    [limit]
  );
  return result.rows.map(presentActivity);
}

export async function dashboardStatistics(db) {
  const [personnel, courses, assignments, activity] = await Promise.all([
    // Personnel counts are derived from the very same listings the Drivers and Office Employees pages render
    // (non-deleted records, one per employee ID). Only "Active" personnel count toward Active Users; standalone
    // administrator accounts live in the users table and are never counted.
    personnelCounts(db),
    db.query("SELECT count(*)::int AS total, count(*) FILTER (WHERE archived_at IS NULL)::int AS active, count(*) FILTER (WHERE archived_at IS NOT NULL)::int AS archived FROM courses"),
    db.query(`SELECT count(*)::int AS total,
       count(*) FILTER (WHERE status='Open')::int AS pending,
       count(*) FILTER (WHERE status='Open' AND due_date < CURRENT_DATE)::int AS overdue,
       count(*) FILTER (WHERE status='Completed')::int AS completed
       FROM training_assignments WHERE status <> 'Canceled'`),
    recentActivity(db, 10)
  ]);
  const totalAssignments = assignments.rows[0].total;
  const { drivers, officeEmployees } = personnel;
  return {
    activeUsers: drivers.active + officeEmployees.active,
    drivers: drivers.active,
    officeEmployees: officeEmployees.active,
    inactiveDrivers: drivers.inactive,
    inactiveOfficeEmployees: officeEmployees.inactive,
    totalDrivers: drivers.total,
    totalOfficeEmployees: officeEmployees.total,
    totalCourses: courses.rows[0].total,
    activeCourses: courses.rows[0].active,
    archivedCourses: courses.rows[0].archived,
    pendingAssignments: assignments.rows[0].pending,
    overdueAssignments: assignments.rows[0].overdue,
    completionRate: totalAssignments ? Math.round(assignments.rows[0].completed / totalAssignments * 100) : 0,
    recentActivity: activity
  };
}
