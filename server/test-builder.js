import { randomInt, randomUUID } from "node:crypto";
import { parseCsv } from "./csv.js";
import { ClientError, NotFoundError } from "./errors.js";

const TYPES = new Set(["multiple-choice", "true-false"]);

function assertText(value, label) {
  const text = String(value ?? "").trim();
  if (!text) throw new ClientError(`${label} is required.`);
  return text;
}

function shuffled(items) {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swap = randomInt(index + 1);
    [result[index], result[swap]] = [result[swap], result[index]];
  }
  return result;
}

function normalizeQuestion(input) {
  const prompt = assertText(input.prompt, "Question");
  const type = input.type || input.questionType;
  if (!TYPES.has(type)) throw new ClientError("Choose multiple-choice or true/false.");
  const options = type === "true-false" ? ["True", "False"] : input.options;
  if (!Array.isArray(options) || options.length < 2 || options.length > 6 ||
    options.some((option) => !String(option ?? "").trim())) {
    throw new ClientError("Multiple-choice questions need between 2 and 6 non-empty options.");
  }
  const correctAnswer = Number(input.correctAnswer ?? input.correctAnswerIndex);
  if (!Number.isInteger(correctAnswer) || correctAnswer < 0 || correctAnswer >= options.length) {
    throw new ClientError("Select a valid correct answer.");
  }
  return {
    prompt,
    type,
    options: options.map((option) => String(option).trim()),
    correctAnswer,
    explanation: String(input.explanation ?? "").trim()
  };
}

function mapQuestion(row) {
  return {
    id: row.id,
    bankId: row.bank_id,
    bankName: row.bank_name,
    courseName: row.course_name,
    category: row.category,
    prompt: row.prompt,
    type: row.question_type,
    options: row.options,
    correctAnswer: row.correct_answer,
    explanation: row.explanation,
    archived: Boolean(row.archived_at),
    sortOrder: Number(row.sort_order || 0),
    courseId: row.course_id || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapBank(row) {
  return {
    id: row.id,
    name: row.name,
    courseName: row.course_name,
    category: row.category,
    courseId: row.course_id || null,
    questionCount: Number(row.question_count || 0),
    activeQuestionCount: Number(row.active_question_count ?? row.question_count ?? 0),
    createdAt: row.created_at
  };
}

function mapTest(row) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    audience: row.audience || "Both",
    bankIds: row.bank_ids,
    multipleChoiceCount: row.multiple_choice_count,
    trueFalseCount: row.true_false_count,
    randomizeQuestions: row.randomize_questions,
    randomizeAnswers: row.randomize_answers,
    passingScore: row.passing_score,
    timeLimitMinutes: row.time_limit_minutes,
    maxAttempts: row.max_attempts,
    published: row.published,
    courseId: row.course_id || null,
    courseTitle: row.course_title || null,
    questionCount: Number(row.question_count || 0),
    randomSelection: row.random_selection !== false,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

async function transaction(db, work) {
  const client = db.connect ? await db.connect() : db;
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    if (db.connect) client.release();
  }
}

export async function listBanks(db) {
  const result = await db.query(
    `SELECT b.*, count(q.id)::int AS question_count,
       count(q.id) FILTER (WHERE q.archived_at IS NULL)::int AS active_question_count
     FROM question_banks b LEFT JOIN questions q ON q.bank_id = b.id
     GROUP BY b.id ORDER BY b.course_name, b.category, b.name`
  );
  return result.rows.map(mapBank);
}

export async function createBank(db, input, userId) {
  const values = [
    randomUUID(),
    assertText(input.name, "Question bank name"),
    assertText(input.courseName, "Training course"),
    assertText(input.category, "Category"),
    userId
  ];
  const result = await db.query(
    `INSERT INTO question_banks (id, name, course_name, category, created_by)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    values
  );
  return mapBank({ ...result.rows[0], question_count: 0 });
}

const questionSelect = `SELECT q.*, b.name AS bank_name, b.course_name, b.category, b.course_id
  FROM questions q JOIN question_banks b ON b.id = q.bank_id`;

export async function listQuestions(db, filters = {}) {
  const clauses = [];
  const values = [];
  if (!filters.includeArchived) clauses.push("q.archived_at IS NULL");
  if (filters.bankId) {
    values.push(filters.bankId);
    clauses.push(`q.bank_id = $${values.length}`);
  }
  if (filters.courseName) {
    values.push(filters.courseName);
    clauses.push(`b.course_name = $${values.length}`);
  }
  if (filters.category) {
    values.push(filters.category);
    clauses.push(`b.category = $${values.length}`);
  }
  if (filters.type) {
    values.push(filters.type);
    clauses.push(`q.question_type = $${values.length}`);
  }
  if (filters.search) {
    values.push(`%${filters.search}%`);
    clauses.push(`q.prompt ILIKE $${values.length}`);
  }
  const result = await db.query(
    `${questionSelect} ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
     ORDER BY b.course_name, b.category, q.sort_order, q.created_at`,
    values
  );
  return result.rows.map(mapQuestion);
}

/** Administrator-defined order used when random selection is disabled. */
export async function reorderQuestions(db, bankId, questionIds) {
  const ids = [...new Set((Array.isArray(questionIds) ? questionIds : []).map(String))];
  if (!ids.length) throw new ClientError("Provide the ordered question ids.");
  const existing = await db.query("SELECT id FROM questions WHERE bank_id=$1 AND id = ANY($2::text[])", [bankId, ids]);
  if (existing.rows.length !== ids.length) throw new ClientError("Every question must belong to this question bank.");
  return transaction(db, async (client) => {
    for (const [index, id] of ids.entries()) {
      await client.query("UPDATE questions SET sort_order=$2, updated_at=now() WHERE id=$1", [id, index + 1]);
    }
    return listQuestions(client, { bankId, includeArchived: true });
  });
}

export async function createQuestion(db, bankId, input) {
  const question = normalizeQuestion(input);
  const bank = await db.query("SELECT id FROM question_banks WHERE id=$1", [bankId]);
  if (!bank.rows.length) throw new NotFoundError("Question bank not found.");
  const id = randomUUID();
  const result = await db.query(
    `INSERT INTO questions (id, bank_id, prompt, question_type, options, correct_answer, explanation, sort_order)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, (SELECT COALESCE(max(sort_order), 0) + 1 FROM questions WHERE bank_id=$2))
     RETURNING id`,
    [id, bankId, question.prompt, question.type, JSON.stringify(question.options), question.correctAnswer, question.explanation]
  );
  if (!result.rows.length) throw new NotFoundError("Question bank not found.");
  const rows = await db.query(`${questionSelect} WHERE q.id = $1`, [result.rows[0].id]);
  return mapQuestion(rows.rows[0]);
}

export async function updateQuestion(db, questionId, input) {
  const question = normalizeQuestion(input);
  const result = await db.query(
    `UPDATE questions SET prompt = $2, question_type = $3, options = $4::jsonb,
      correct_answer = $5, explanation = $6, updated_at = now()
     WHERE id = $1 RETURNING id`,
    [questionId, question.prompt, question.type, JSON.stringify(question.options), question.correctAnswer, question.explanation]
  );
  if (!result.rows.length) throw new NotFoundError("Question not found.");
  const rows = await db.query(`${questionSelect} WHERE q.id = $1`, [questionId]);
  return mapQuestion(rows.rows[0]);
}

export async function duplicateQuestion(db, questionId) {
  const id = randomUUID();
  const result = await db.query(
    `INSERT INTO questions (id, bank_id, prompt, question_type, options, correct_answer, explanation, sort_order)
     SELECT $2, bank_id, prompt || ' (copy)', question_type, options, correct_answer, explanation,
       (SELECT COALESCE(max(sort_order), 0) + 1 FROM questions siblings WHERE siblings.bank_id = questions.bank_id)
     FROM questions WHERE id = $1 RETURNING id`,
    [questionId, id]
  );
  if (!result.rows.length) throw new NotFoundError("Question not found.");
  const rows = await db.query(`${questionSelect} WHERE q.id = $1`, [id]);
  return mapQuestion(rows.rows[0]);
}

export async function archiveQuestion(db, questionId, archived) {
  const result = await db.query(
    `UPDATE questions SET archived_at = ${archived ? "now()" : "NULL"}, updated_at = now()
     WHERE id = $1 RETURNING id`,
    [questionId]
  );
  if (!result.rows.length) throw new NotFoundError("Question not found.");
  const rows = await db.query(`${questionSelect} WHERE q.id = $1`, [questionId]);
  return mapQuestion(rows.rows[0]);
}

export async function deleteQuestion(db, questionId) {
  const result = await db.query("DELETE FROM questions WHERE id = $1 RETURNING id", [questionId]);
  if (!result.rows.length) throw new NotFoundError("Question not found.");
}

function csvQuestion(row) {
  const type = row.type?.toLowerCase().replaceAll("_", "-");
  if (!["multiple-choice", "true-false"].includes(type)) {
    throw new ClientError(`CSV row ${row.rowNumber}: type must be multiple-choice or true-false.`);
  }
  const options = type === "true-false"
    ? ["True", "False"]
    : ["option_a", "option_b", "option_c", "option_d", "option_e", "option_f"]
      .map((key) => row[key]).filter(Boolean);
  const rawAnswer = String(row.correct_answer || "").trim();
  const correctAnswer = type === "true-false"
    ? ({ true: 0, false: 1 }[rawAnswer.toLowerCase()] ?? -1)
    : (() => {
      const letter = rawAnswer.toUpperCase();
      const asLetter = /^[A-F]$/.test(letter) ? letter.charCodeAt(0) - 65 : -1;
      if (asLetter >= 0 && asLetter < options.length) return asLetter;
      const asNumber = Number(rawAnswer) - 1;
      if (Number.isInteger(asNumber) && asNumber >= 0 && asNumber < options.length) return asNumber;
      return options.indexOf(rawAnswer);
    })();
  try {
    return normalizeQuestion({
      prompt: row.question,
      type,
      options,
      correctAnswer,
      explanation: row.explanation
    });
  } catch (error) {
    throw new ClientError(`CSV row ${row.rowNumber}: ${error.message}`);
  }
}

export async function importQuestionsCsv(db, bankId, text) {
  const rows = parseCsv(text);
  const required = ["question", "type", "correct_answer"];
  const missing = required.filter((name) => !rows.headers.includes(name));
  if (missing.length) throw new ClientError(`CSV is missing required columns: ${missing.join(", ")}.`);
  if (!rows.length) throw new ClientError("CSV contains headers but no question rows.");
  const parsed = rows.map(csvQuestion);
  return transaction(db, async (client) => {
    const bank = await client.query("SELECT id FROM question_banks WHERE id = $1", [bankId]);
    if (!bank.rows.length) throw new NotFoundError("Question bank not found.");
    for (const question of parsed) {
      await client.query(
        `INSERT INTO questions (id, bank_id, prompt, question_type, options, correct_answer, explanation, sort_order)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, (SELECT COALESCE(max(sort_order), 0) + 1 FROM questions WHERE bank_id=$2))`,
        [randomUUID(), bankId, question.prompt, question.type, JSON.stringify(question.options), question.correctAnswer, question.explanation]
      );
    }
    return parsed.length;
  });
}

export function normalizeTest(input) {
  const bankIds = [...new Set((Array.isArray(input.bankIds) ? input.bankIds : []).map(String).filter(Boolean))];
  const audience = ["Drivers", "Office Employees", "Both"].includes(input.audience) ? input.audience : "Both";
  if (!bankIds.length) throw new ClientError("Select at least one question bank.");
  const multipleChoiceCount = input.multipleChoiceCount == null || input.multipleChoiceCount === ""
    ? 0
    : Number(input.multipleChoiceCount);
  const trueFalseCount = input.trueFalseCount == null || input.trueFalseCount === ""
    ? 0
    : Number(input.trueFalseCount);
  const questionCount = input.questionCount == null || input.questionCount === "" ? 0 : Number(input.questionCount);
  if (!Number.isInteger(questionCount) || questionCount < 0 || questionCount > 200) {
    throw new ClientError("Number of questions must be a whole number up to 200.");
  }
  if (!Number.isInteger(multipleChoiceCount) || multipleChoiceCount < 0 ||
      !Number.isInteger(trueFalseCount) || trueFalseCount < 0 ||
      (questionCount < 1 && multipleChoiceCount + trueFalseCount < 1)) {
    throw new ClientError("Set a positive number of questions to include.");
  }
  const passingScore = Number(input.passingScore);
  const maxAttempts = Number(input.maxAttempts);
  const timeLimit = input.timeLimitMinutes === "" || input.timeLimitMinutes == null
    ? null
    : Number(input.timeLimitMinutes);
  if (!Number.isInteger(passingScore) || passingScore < 1 || passingScore > 100) {
    throw new ClientError("Passing score must be between 1 and 100.");
  }
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20) {
    throw new ClientError("Maximum attempts must be between 1 and 20.");
  }
  if (timeLimit !== null && (!Number.isInteger(timeLimit) || timeLimit < 1 || timeLimit > 600)) {
    throw new ClientError("Time limit must be between 1 and 600 minutes.");
  }
  for (const [name, value] of [
    ["Randomize question order", input.randomizeQuestions],
    ["Randomize answer order", input.randomizeAnswers],
    ["Random question selection", input.randomSelection]
  ]) {
    if (value !== undefined && typeof value !== "boolean") {
      throw new ClientError(`${name} must be a boolean value.`);
    }
  }
  return {
    title: assertText(input.title, "Test title"),
    description: String(input.description ?? "").trim(),
    audience,
    bankIds,
    multipleChoiceCount,
    trueFalseCount,
    randomizeQuestions: input.randomizeQuestions ?? true,
    randomizeAnswers: input.randomizeAnswers ?? true,
    randomSelection: input.randomSelection ?? true,
    questionCount,
    courseId: input.courseId ? String(input.courseId) : null,
    passingScore,
    timeLimitMinutes: timeLimit,
    maxAttempts
  };
}

const testColumns = `id, title, description, audience, bank_ids, multiple_choice_count,
  true_false_count, randomize_questions, randomize_answers, passing_score,
  time_limit_minutes, max_attempts, published, course_id, question_count, random_selection, created_at, updated_at`;
const testSelect = `SELECT t.*, c.title AS course_title FROM tests t LEFT JOIN courses c ON c.id = t.course_id`;

export async function listTests(db) {
  const result = await db.query(`${testSelect} ORDER BY t.created_at DESC`);
  return result.rows.map(mapTest);
}

export async function saveTest(db, input, userId, testId = "", options = {}) {
  const test = normalizeTest(input);
  const existingBanks = await db.query(
    "SELECT id FROM question_banks WHERE id = ANY($1::text[])",
    [test.bankIds]
  );
  if (existingBanks.rows.length !== test.bankIds.length) {
    throw new ClientError("One or more selected question banks no longer exist.");
  }
  // Course assessments are managed through their course; keep the published flag unless asked otherwise.
  const unpublish = options.keepPublished ? "" : ", published=FALSE";
  if (testId) {
    const result = await db.query(
      `UPDATE tests SET title=$2, description=$3, audience=$4, bank_ids=$5::jsonb,
       multiple_choice_count=$6, true_false_count=$7, randomize_questions=$8,
       randomize_answers=$9, passing_score=$10, time_limit_minutes=$11,
       max_attempts=$12, question_count=$13, random_selection=$14, course_id=$15${unpublish}, updated_at=now()
       WHERE id=$1 RETURNING id`,
      [testId, test.title, test.description, test.audience, JSON.stringify(test.bankIds),
        test.multipleChoiceCount, test.trueFalseCount, test.randomizeQuestions,
        test.randomizeAnswers, test.passingScore, test.timeLimitMinutes, test.maxAttempts,
        test.questionCount, test.randomSelection, test.courseId]
    );
    if (!result.rows.length) throw new NotFoundError("Test not found.");
    return getTest(db, testId);
  }
  const id = randomUUID();
  await db.query(
    `INSERT INTO tests (id, title, description, audience, bank_ids, multiple_choice_count,
      true_false_count, randomize_questions, randomize_answers, passing_score,
      time_limit_minutes, max_attempts, created_by, question_count, random_selection, course_id)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [id, test.title, test.description, test.audience, JSON.stringify(test.bankIds),
      test.multipleChoiceCount, test.trueFalseCount, test.randomizeQuestions,
      test.randomizeAnswers, test.passingScore, test.timeLimitMinutes, test.maxAttempts, userId,
      test.questionCount, test.randomSelection, test.courseId]
  );
  return getTest(db, id);
}

export async function duplicateTest(db, testId, userId) {
  const current = await getTest(db, testId);
  // A copy is a standalone draft: a course can only have one assessment.
  return saveTest(db, { ...current, title: `${current.title} (copy)`, published: false, courseId: null }, userId);
}

export async function getTest(db, testId) {
  const result = await db.query(`${testSelect} WHERE t.id=$1`, [testId]);
  if (!result.rows.length) throw new NotFoundError("Test not found.");
  return mapTest(result.rows[0]);
}

export async function deleteTest(db, testId) {
  const result = await db.query("DELETE FROM tests WHERE id=$1 RETURNING id", [testId]);
  if (!result.rows.length) throw new NotFoundError("Test not found.");
}

/**
 * Active questions an assessment may draw from. Course assessments use only the course's dedicated
 * question bank, so questions from unrelated courses can never appear.
 */
export async function eligibleQuestions(db, test) {
  if (test.courseId) {
    const result = await db.query(
      `SELECT q.id, q.bank_id, q.prompt, q.question_type, q.options, q.correct_answer, q.explanation
       FROM questions q JOIN question_banks b ON b.id = q.bank_id
       WHERE b.course_id = $1 AND q.archived_at IS NULL
       ORDER BY q.sort_order, q.created_at`,
      [test.courseId]
    );
    return result.rows;
  }
  const types = test.questionCount > 0
    ? ["multiple-choice", "true-false"]
    : [...(test.multipleChoiceCount ? ["multiple-choice"] : []), ...(test.trueFalseCount ? ["true-false"] : [])];
  const result = await db.query(
    `SELECT id, bank_id, prompt, question_type, options, correct_answer, explanation
     FROM questions WHERE bank_id = ANY($1::text[]) AND archived_at IS NULL
     AND question_type = ANY($2::text[]) ORDER BY sort_order, created_at`,
    [test.bankIds, types]
  );
  return result.rows;
}

export function ensureQuestionCounts(test, questions) {
  if (test.questionCount > 0) {
    const unique = new Set(questions.map((question) => question.id)).size;
    if (unique < test.questionCount) {
      throw new ClientError(`Insufficient active questions: ${test.questionCount} requested, ${unique} available in the course question bank.`, 409);
    }
    return;
  }
  const available = questions.reduce((counts, question) => {
    counts[question.question_type] = (counts[question.question_type] || 0) + 1;
    return counts;
  }, {});
  const missing = [];
  if ((available["multiple-choice"] || 0) < test.multipleChoiceCount) {
    missing.push(`${test.multipleChoiceCount} multiple-choice requested, ${available["multiple-choice"] || 0} available`);
  }
  if ((available["true-false"] || 0) < test.trueFalseCount) {
    missing.push(`${test.trueFalseCount} true/false requested, ${available["true-false"] || 0} available`);
  }
  if (missing.length) throw new ClientError(`Insufficient eligible questions: ${missing.join("; ")}.`, 409);
}

export async function testPreview(db, test) {
  const questions = await eligibleQuestions(db, test);
  ensureQuestionCounts(test, questions);
  return chooseQuestions(test, questions);
}

function chooseQuestions(test, pool) {
  // Never include the same question twice, even if a pool somehow contains duplicates.
  const seen = new Set();
  const uniquePool = pool.filter((question) => !seen.has(question.id) && seen.add(question.id));
  const picked = test.questionCount > 0
    ? (test.randomSelection ? shuffled(uniquePool) : uniquePool).slice(0, test.questionCount)
    : [
      ...shuffled(uniquePool.filter((item) => item.question_type === "multiple-choice")).slice(0, test.multipleChoiceCount),
      ...shuffled(uniquePool.filter((item) => item.question_type === "true-false")).slice(0, test.trueFalseCount)
    ];
  const selected = picked.map((question) => {
    let options = question.options;
    let correctAnswer = question.correct_answer;
    if (test.randomizeAnswers && question.question_type === "multiple-choice") {
      const shuffledPairs = shuffled(options.map((text, index) => ({ text, index })));
      correctAnswer = shuffledPairs.findIndex((option) => option.index === correctAnswer);
      options = shuffledPairs.map((option) => option.text);
    }
    return {
      id: question.id,
      bankId: question.bank_id,
      prompt: question.prompt,
      type: question.question_type,
      options: [...options],
      correctAnswer,
      explanation: question.explanation
    };
  });
  return test.randomizeQuestions ? shuffled(selected) : selected;
}

export async function publishTest(db, testId) {
  const test = await getTest(db, testId);
  const questions = await eligibleQuestions(db, test);
  ensureQuestionCounts(test, questions);
  const result = await db.query(
    "UPDATE tests SET published=TRUE, updated_at=now() WHERE id=$1 RETURNING id",
    [testId]
  );
  return result.rows[0].id;
}

function safeQuestion(question) {
  return { id: question.id, prompt: question.prompt, type: question.type, options: question.options };
}

export async function listDriverTests(db, userId) {
  const activeAttempts = await db.query(
    `SELECT id, started_at, config_snapshot FROM test_attempts
     WHERE user_id=$1 AND status='in-progress'`,
    [userId]
  );
  for (const attempt of activeAttempts.rows) {
    const limit = attempt.config_snapshot.timeLimitMinutes;
    if (limit && Date.now() > new Date(attempt.started_at).getTime() + limit * 60_000) {
      await db.query(
        "UPDATE test_attempts SET status='expired', submitted_at=now() WHERE id=$1",
        [attempt.id]
      );
    }
  }
  const result = await db.query(
    `SELECT t.*, c.title AS course_title, count(a.id)::int AS attempt_count,
       count(a.id) FILTER (WHERE a.status='in-progress')::int AS in_progress_count,
       count(a.id) FILTER (WHERE a.passed=TRUE)::int AS passed_count
     FROM tests t LEFT JOIN courses c ON c.id = t.course_id
     LEFT JOIN test_attempts a ON a.test_id=t.id AND a.user_id=$1
     WHERE t.published=TRUE OR EXISTS (
       SELECT 1 FROM test_attempts active WHERE active.test_id=t.id
       AND active.user_id=$1 AND active.status='in-progress'
     )
     GROUP BY t.id, c.title ORDER BY t.title`,
    [userId]
  );
  return result.rows.map((row) => ({
    ...mapTest(row),
    attemptsUsed: row.attempt_count,
    hasInProgress: row.in_progress_count > 0,
    passed: row.passed_count > 0,
    attemptsRemaining: Math.max(0, row.max_attempts - row.attempt_count)
  }));
}

export async function startTestAttempt(db, userId, testId) {
  return transaction(db, async (client) => {
    const lockedTest = await client.query("SELECT id FROM tests WHERE id=$1 FOR UPDATE", [testId]);
    if (!lockedTest.rows.length) throw new NotFoundError("Test not found.");
    const test = await getTest(client, testId);
    const active = await client.query(
      `SELECT * FROM test_attempts WHERE user_id=$1 AND test_id=$2
       AND status='in-progress' ORDER BY started_at DESC LIMIT 1`,
      [userId, testId]
    );
    if (active.rows.length) {
      const current = active.rows[0];
      const limit = current.config_snapshot.timeLimitMinutes;
      const expired = limit && Date.now() > new Date(current.started_at).getTime() + limit * 60_000;
      if (expired) {
        await client.query(
          "UPDATE test_attempts SET status='expired', submitted_at=now() WHERE id=$1",
          [current.id]
        );
      } else {
        return {
          id: current.id,
          title: current.test_title,
          startedAt: current.started_at,
          timeLimitMinutes: limit,
          questions: current.question_snapshot.map(safeQuestion)
        };
      }
    }
    if (!test.published) throw new ClientError("This test is not available.", 404);
    const prior = await client.query(
      `SELECT count(*)::int AS used,
       count(*) FILTER (WHERE status='in-progress')::int AS in_progress
       FROM test_attempts WHERE user_id=$1 AND test_id=$2`,
      [userId, testId]
    );
    if (prior.rows[0].used >= test.maxAttempts) throw new ClientError("The maximum number of attempts has been reached.");
    const selection = await testPreview(client, test);
    const id = randomUUID();
    const configSnapshot = {
      testId: test.id,
      title: test.title,
      bankIds: test.bankIds,
      multipleChoiceCount: test.multipleChoiceCount,
      trueFalseCount: test.trueFalseCount,
      randomizeQuestions: test.randomizeQuestions,
      randomizeAnswers: test.randomizeAnswers,
      randomSelection: test.randomSelection,
      courseId: test.courseId,
      passingScore: test.passingScore,
      timeLimitMinutes: test.timeLimitMinutes,
      maxAttempts: test.maxAttempts,
      questionCount: selection.length
    };
    const result = await client.query(
      `INSERT INTO test_attempts
       (id, test_id, test_title, user_id, config_snapshot, question_snapshot, status)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,'in-progress')
       RETURNING started_at`,
      [id, test.id, test.title, userId, JSON.stringify(configSnapshot), JSON.stringify(selection)]
    );
    return {
      id,
      title: test.title,
      startedAt: result.rows[0].started_at,
      timeLimitMinutes: test.timeLimitMinutes,
      questions: selection.map(safeQuestion)
    };
  });
}

export async function submitTestAttempt(db, userId, attemptId, answers) {
  return transaction(db, async (client) => {
    const result = await client.query(
      "SELECT * FROM test_attempts WHERE id=$1 AND user_id=$2 FOR UPDATE",
      [attemptId, userId]
    );
    if (!result.rows.length) throw new NotFoundError("Test attempt not found.");
    const attempt = result.rows[0];
    if (attempt.status !== "in-progress") throw new ClientError("This test attempt has already been submitted.", 409);
    const snapshot = attempt.question_snapshot;
    const timeLimit = attempt.config_snapshot.timeLimitMinutes;
    const deadline = timeLimit ? new Date(new Date(attempt.started_at).getTime() + timeLimit * 60_000) : null;
    if (deadline && Date.now() > deadline.getTime()) {
      await client.query(
        "UPDATE test_attempts SET status='expired', submitted_at=now(), answers=$2::jsonb WHERE id=$1",
        [attemptId, JSON.stringify(answers || {})]
      );
      return { expired: true };
    }
    if (!answers || typeof answers !== "object" || Array.isArray(answers)) {
      throw new ClientError("Submit an answer for every test question.");
    }
    if (Object.keys(answers).length !== snapshot.length ||
        snapshot.some((question) => !Number.isInteger(Number(answers[question.id])) ||
          Number(answers[question.id]) < 0 || Number(answers[question.id]) >= question.options.length)) {
      throw new ClientError("Answer every question using one of its listed choices.");
    }
    const correct = snapshot.reduce(
      (score, question) => score + (Number(answers[question.id]) === question.correctAnswer ? 1 : 0),
      0
    );
    const score = Math.round(correct / snapshot.length * 100);
    const passed = score >= attempt.config_snapshot.passingScore;
    await client.query(
      `UPDATE test_attempts SET status='completed', submitted_at=now(),
       answers=$2::jsonb, score=$3, passed=$4 WHERE id=$1`,
      [attemptId, JSON.stringify(answers), score, passed]
    );
    return {
      attemptId,
      score,
      passed,
      passingScore: attempt.config_snapshot.passingScore,
      correctCount: correct,
      questionCount: snapshot.length,
      completedAt: new Date().toISOString()
    };
  });
}

export async function listTestAttempts(db, testId) {
  const result = await db.query(
    `SELECT id, test_title, user_id, started_at, submitted_at, config_snapshot,
       question_snapshot, answers, score, passed, status
     FROM test_attempts WHERE test_id=$1 ORDER BY started_at DESC`,
    [testId]
  );
  return result.rows.map((row) => ({
    id: row.id,
    testTitle: row.test_title,
    userId: row.user_id,
    startedAt: row.started_at,
    submittedAt: row.submitted_at,
    configSnapshot: row.config_snapshot,
    questions: row.question_snapshot,
    answers: row.answers,
    score: row.score,
    passed: row.passed,
    status: row.status
  }));
}
