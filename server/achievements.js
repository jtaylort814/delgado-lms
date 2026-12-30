// Learner gamification: achievement badges, completion milestones, personal learning goals, and monthly
// learning / safety challenges for drivers and office employees.
//
// Principles
//  - Every award is derived from the learner's own verified training records (training_assignments with a
//    recorded completion, graded test_attempts). Nothing is awarded for speed: no "fastest completion",
//    no time-on-page, no skipping ahead. First-attempt and high-score badges reward preparation, on-time
//    and multi-month badges reward planning and consistency, safety badges reward completed safety training.
//  - Awards are persisted once per learner (UNIQUE constraints) and inserted with ON CONFLICT DO NOTHING, so
//    re-evaluation — on every qualifying event or as a catch-up on the learner's own visit — can never
//    duplicate a badge. The recorded earned_at is the moment the criteria were actually met.
//  - Reads for the Developer's read-only "View as learner" preview never evaluate, insert, or acknowledge.
import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import { ClientError, NotFoundError } from "./errors.js";
import { participantScope } from "./learning.js";

export const MILESTONE_TRACK = [1, 5, 10, 25];
export const MAX_ACTIVE_GOALS = 3;

export const CATEGORY_LABELS = {
  milestone: "Milestone",
  quality: "Assessment quality",
  consistency: "Consistency",
  safety: "Safety & compliance",
  challenge: "Challenges"
};

// Shapes (not colours) distinguish categories on screen; glyphs are plain text for screen readers and
// colour-blind users. Audience limits a badge to the role whose training it describes.
export const ACHIEVEMENT_CATALOG = [
  { key: "first-course", title: "First Course Complete", category: "milestone", audience: "Both", rule: "completed_courses", target: 1, glyph: "1",
    description: "Your first verified course completion is on record.", criteria: "Complete and pass one assigned course." },
  { key: "five-courses", title: "Five Courses Complete", category: "milestone", audience: "Both", rule: "completed_courses", target: 5, glyph: "5",
    description: "Five assigned courses completed and passed.", criteria: "Complete and pass 5 assigned courses." },
  { key: "ten-courses", title: "Ten Courses Complete", category: "milestone", audience: "Both", rule: "completed_courses", target: 10, glyph: "10",
    description: "Ten assigned courses completed and passed.", criteria: "Complete and pass 10 assigned courses." },
  { key: "twenty-five-courses", title: "Twenty-Five Courses Complete", category: "milestone", audience: "Both", rule: "completed_courses", target: 25, glyph: "25",
    description: "Twenty-five assigned courses completed and passed.", criteria: "Complete and pass 25 assigned courses." },
  { key: "fully-current", title: "Fully Current", category: "milestone", audience: "Both", rule: "all_assigned_complete", target: 2, glyph: "✓",
    description: "Every course assigned to you was completed, with nothing open, failed, or expired.", criteria: "Complete every assigned course (at least 2) with no open, failed, or expired assignments remaining." },
  { key: "on-time-3", title: "On-Time Finisher", category: "consistency", audience: "Both", rule: "on_time_completions", target: 3, glyph: "⏲",
    description: "Three courses completed on or before their due dates.", criteria: "Complete 3 courses on or before their due dates." },
  { key: "on-time-10", title: "Deadline Dependable", category: "consistency", audience: "Both", rule: "on_time_completions", target: 10, glyph: "⏲",
    description: "Ten courses completed on or before their due dates.", criteria: "Complete 10 courses on or before their due dates." },
  { key: "steady-3", title: "Steady Learner", category: "consistency", audience: "Both", rule: "active_months", target: 3, glyph: "▤",
    description: "Courses completed in three different calendar months.", criteria: "Complete at least one course in each of 3 different calendar months." },
  { key: "steady-6", title: "Consistent Learner", category: "consistency", audience: "Both", rule: "active_months", target: 6, glyph: "▤",
    description: "Courses completed in six different calendar months.", criteria: "Complete at least one course in each of 6 different calendar months." },
  { key: "prepared-3", title: "Prepared and Passed", category: "quality", audience: "Both", rule: "first_attempt_passes", target: 3, glyph: "★",
    description: "Three assessments passed on the first attempt after completing the required training material.", criteria: "Pass 3 course assessments on the first attempt." },
  { key: "high-marks-3", title: "High Marks", category: "quality", audience: "Both", rule: "high_scores", target: 3, config: { minScore: 90 }, glyph: "90",
    description: "Three courses passed with a score of 90% or higher.", criteria: "Pass 3 course assessments with a score of 90% or higher." },
  { key: "perfect-score", title: "Perfect Score", category: "quality", audience: "Both", rule: "high_scores", target: 1, config: { minScore: 100 }, glyph: "100",
    description: "A course assessment passed with every question correct.", criteria: "Pass a course assessment with a score of 100%." },
  { key: "safety-3", title: "Safety Focused", category: "safety", audience: "Both", rule: "category_completions", target: 3, config: { category: "Safety" }, glyph: "⛨",
    description: "Three Safety courses completed and passed.", criteria: "Complete and pass 3 courses in the Safety category." },
  { key: "road-safety-5", title: "Road Safety Champion", category: "safety", audience: "Drivers", rule: "category_completions", target: 5, config: { category: "Safety" }, glyph: "⛨",
    description: "Five Safety courses completed and passed.", criteria: "Complete and pass 5 courses in the Safety category." },
  { key: "compliance-3", title: "Compliance Ready", category: "safety", audience: "Office Employees", rule: "category_completions", target: 3, config: { category: "Compliance" }, glyph: "§",
    description: "Three Compliance courses completed and passed.", criteria: "Complete and pass 3 courses in the Compliance category." },
  { key: "challenge-1", title: "Challenge Accepted", category: "challenge", audience: "Both", rule: "challenges_completed", target: 1, glyph: "◆",
    description: "A monthly learning or safety challenge completed.", criteria: "Complete 1 monthly challenge." },
  { key: "challenge-3", title: "Challenge Champion", category: "challenge", audience: "Both", rule: "challenges_completed", target: 3, glyph: "◆",
    description: "Three monthly challenges completed.", criteria: "Complete 3 monthly challenges." },
  { key: "interactive-1", title: "Interactive Learner", category: "milestone", audience: "Both", rule: "interactive_completions", target: 1, glyph: "▶",
    description: "Completed your first interactive learning activity.", criteria: "Complete 1 interactive practice activity." },
  { key: "interactive-5", title: "Learning Explorer", category: "milestone", audience: "Both", rule: "interactive_completions", target: 5, glyph: "5",
    description: "Completed five interactive learning activities.", criteria: "Complete 5 interactive practice activities." }
];

export const CHALLENGE_RULES = {
  completed_courses: { label: "Complete courses", describe: (target) => `Complete and pass ${count(target, "assigned course")}` },
  on_time_completions: { label: "Complete courses on time", describe: (target) => `Complete ${count(target, "course")} on or before the due date` },
  first_attempt_passes: { label: "Pass on the first attempt", describe: (target) => `Pass ${count(target, "course assessment")} on the first attempt` },
  category_completions: { label: "Complete courses in a category", describe: (target, cfg) => `Complete and pass ${count(target, `${cfg.category || "category"} course`)}` },
  high_scores: { label: "Score at or above a minimum", describe: (target, cfg) => `Pass ${count(target, "course assessment")} with a score of ${cfg.minScore ?? 90}% or higher` },
  interactive_completions: { label: "Complete interactive activities", describe: (target) => `Complete ${count(target, "interactive practice activity")}` }
};

function count(number, singular) {
  return `${number} ${singular}${number === 1 ? "" : "s"}`;
}

function audienceFor(user) {
  return user?.role === "office_employee" ? "Office Employees" : "Drivers";
}

export function appliesToRole(audience, user) {
  return audience === "Both" || audience === audienceFor(user);
}

const dateFormatter = new Intl.DateTimeFormat("en-CA", { timeZone: config.trainingTimeZone, year: "numeric", month: "2-digit", day: "2-digit" });

/** Calendar date (YYYY-MM-DD) of an instant in the company's training time zone. */
export function localDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return dateFormatter.format(date);
}

function isoDate(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function todayLocal() {
  return localDate(new Date());
}

// ---------------------------------------------------------------------------------------------
// Training record
// ---------------------------------------------------------------------------------------------

/** The learner's non-canceled assignments with the facts every rule reads; completions carry a recorded date. */
export async function loadTrainingRecord(db, user) {
  const scope = participantScope(user);
  const rows = (await db.query(
    `SELECT ta.id, ta.status, ta.completed_at, ta.due_date, ta.score, ta.best_score, ta.created_at,
            COALESCE(c.category, 'General') AS category, COALESCE(c.title, t.title) AS title,
            (SELECT count(*)::int FROM test_attempts a WHERE a.assignment_id = ta.id AND a.status <> 'in-progress') AS attempts_used,
            (SELECT bool_or(a.passed) FROM test_attempts a WHERE a.assignment_id = ta.id) AS has_passed_attempt
     FROM training_assignments ta
     JOIN tests t ON t.id = ta.test_id
     LEFT JOIN courses c ON c.id = t.course_id
     WHERE ta.${scope.column} = $1 AND ta.status <> 'Canceled'
     ORDER BY ta.completed_at NULLS LAST, ta.created_at`,
    [scope.id]
  )).rows;
  const assignments = rows.map((row) => {
    const completedAt = row.status === "Completed" && row.completed_at ? new Date(row.completed_at) : null;
    const completedDate = localDate(completedAt);
    const dueDate = isoDate(row.due_date);
    return {
      assignmentId: row.id,
      title: row.title,
      category: String(row.category || "General"),
      status: row.status,
      completedAt,
      completedDate,
      dueDate,
      onTime: Boolean(completedDate && dueDate && completedDate <= dueDate),
      score: row.score ?? row.best_score ?? null,
      attemptsUsed: Number(row.attempts_used || 0),
      firstAttemptPass: Boolean(completedAt) && Number(row.attempts_used || 0) === 1 && row.has_passed_attempt === true
    };
  });
  const interactiveRows = (await db.query(
    `SELECT updated_at FROM course_interactive_responses WHERE user_id=$1 AND completed=true ORDER BY updated_at`,
    [user.id]
  )).rows;
  const interactiveCompletions = interactiveRows.map((row) => ({ completedAt: new Date(row.updated_at) }));
  return { assignments, completions: assignments.filter((item) => item.completedAt).sort((a, b) => a.completedAt - b.completedAt), interactiveCompletions };
}

// ---------------------------------------------------------------------------------------------
// Rules: each returns the qualifying instants in ascending order so the Nth one dates the award.
// ---------------------------------------------------------------------------------------------

function sameCategory(a, b) {
  return String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
}

const RULES = {
  completed_courses: ({ completions }) => completions.map((item) => item.completedAt),
  on_time_completions: ({ completions }) => completions.filter((item) => item.onTime).map((item) => item.completedAt),
  first_attempt_passes: ({ completions }) => completions.filter((item) => item.firstAttemptPass).map((item) => item.completedAt),
  high_scores: ({ completions }, cfg) => completions.filter((item) => item.score != null && Number(item.score) >= Number(cfg.minScore ?? 90)).map((item) => item.completedAt),
  category_completions: ({ completions }, cfg) => completions.filter((item) => sameCategory(item.category, cfg.category)).map((item) => item.completedAt),
  active_months: ({ completions }) => {
    const firstInMonth = new Map();
    for (const item of completions) {
      const month = item.completedDate.slice(0, 7);
      if (!firstInMonth.has(month)) firstInMonth.set(month, item.completedAt);
    }
    return [...firstInMonth.values()].sort((a, b) => a - b);
  },
  challenges_completed: ({ challengeCompletions }) => challengeCompletions.map((item) => item.completedAt).sort((a, b) => a - b),
  interactive_completions: ({ interactiveCompletions }) => (interactiveCompletions || []).map((item) => item.completedAt).sort((a, b) => a - b)
};

/** Progress toward a rule: how many qualifying records exist, how many are needed, and when the target was met. */
export function evaluateRule(rule, target, cfg, record) {
  if (rule === "all_assigned_complete") {
    const total = record.assignments.length;
    const completed = record.completions.length;
    const qualified = total >= target && completed === total;
    return {
      current: completed,
      target: Math.max(target, total),
      qualified,
      qualifiedAt: qualified ? record.completions[record.completions.length - 1].completedAt : null,
      detail: total < target ? `${total} of ${target} courses assigned so far` : `${completed} of ${total} assigned courses complete`
    };
  }
  const instants = (RULES[rule] || (() => []))(record, cfg || {});
  const qualified = instants.length >= target;
  return { current: Math.min(instants.length, target), target, qualified, qualifiedAt: qualified ? instants[target - 1] : null, total: instants.length };
}

function withinPeriod(record, periodStart, periodEnd) {
  const start = isoDate(periodStart);
  const end = isoDate(periodEnd);
  const completions = record.completions.filter((item) => item.completedDate >= start && item.completedDate <= end);
  return { ...record, completions };
}

// ---------------------------------------------------------------------------------------------
// Challenges
// ---------------------------------------------------------------------------------------------

export function challengeCriteria(challenge) {
  const rule = CHALLENGE_RULES[challenge.rule_type || challenge.rule];
  const cfg = challenge.rule_config || challenge.config || {};
  return rule ? rule.describe(Number(challenge.target), cfg) : "";
}

export function mapChallenge(row) {
  return {
    id: row.id,
    title: row.title,
    description: row.description || "",
    type: row.challenge_type,
    audience: row.audience,
    rule: row.rule_type,
    target: Number(row.target),
    config: row.rule_config || {},
    criteria: challengeCriteria(row),
    periodStart: isoDate(row.period_start),
    periodEnd: isoDate(row.period_end),
    active: row.active !== false,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completions: row.completion_count == null ? undefined : Number(row.completion_count)
  };
}

function monthBounds(month) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(month || "").trim());
  if (!match) throw new ClientError("Choose the challenge month as YYYY-MM.");
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  if (monthIndex < 0 || monthIndex > 11) throw new ClientError("Choose a valid challenge month.");
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  return { periodStart: `${match[1]}-${match[2]}-01`, periodEnd: `${match[1]}-${match[2]}-${String(lastDay).padStart(2, "0")}` };
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Validates administrator input for a challenge; `current` supplies the existing values when patching. */
export function normalizeChallengeInput(input = {}, current = null) {
  const pick = (key, fallback) => (input[key] === undefined ? fallback : input[key]);
  const title = String(pick("title", current?.title) ?? "").trim();
  if (title.length < 3 || title.length > 120) throw new ClientError("Challenge title must be between 3 and 120 characters.");
  const description = String(pick("description", current?.description) ?? "").trim().slice(0, 600);
  const type = String(pick("type", current?.challenge_type) ?? "learning");
  if (!["learning", "safety"].includes(type)) throw new ClientError("Challenge type must be learning or safety.");
  const audience = String(pick("audience", current?.audience) ?? "Both");
  if (!["Drivers", "Office Employees", "Both"].includes(audience)) throw new ClientError("Choose Drivers, Office Employees, or Both.");
  const rule = String(pick("rule", current?.rule_type) ?? "completed_courses");
  if (!CHALLENGE_RULES[rule]) throw new ClientError("Choose a supported challenge rule.");
  const target = Number(pick("target", current?.target) ?? 1);
  if (!Number.isInteger(target) || target < 1 || target > 50) throw new ClientError("Challenge target must be a whole number between 1 and 50.");
  const rawConfig = pick("config", current?.rule_config) || {};
  const ruleConfig = {};
  if (rule === "category_completions") {
    const category = String(rawConfig.category || "").trim();
    if (!category || category.length > 60) throw new ClientError("Choose the course category the challenge counts.");
    ruleConfig.category = category;
  }
  if (rule === "high_scores") {
    const minScore = Number(rawConfig.minScore ?? 90);
    if (!Number.isInteger(minScore) || minScore < 1 || minScore > 100) throw new ClientError("Minimum score must be a whole number between 1 and 100.");
    ruleConfig.minScore = minScore;
  }
  let periodStart = isoDate(current?.period_start);
  let periodEnd = isoDate(current?.period_end);
  if (input.month !== undefined) ({ periodStart, periodEnd } = monthBounds(input.month));
  if (input.periodStart !== undefined) periodStart = String(input.periodStart || "").trim();
  if (input.periodEnd !== undefined) periodEnd = String(input.periodEnd || "").trim();
  if (!DATE_ONLY.test(periodStart || "") || !DATE_ONLY.test(periodEnd || "")) throw new ClientError("Choose the challenge period (a month, or start and end dates).");
  if (periodEnd < periodStart) throw new ClientError("The challenge must end on or after the day it starts.");
  const active = pick("active", current?.active ?? true);
  if (typeof active !== "boolean") throw new ClientError("Active must be true or false.");
  return { title, description, type, audience, rule, target, ruleConfig, periodStart, periodEnd, active };
}

export async function listChallenges(db) {
  const rows = (await db.query(
    `SELECT lc.*, (SELECT count(*)::int FROM learner_challenge_completions cc WHERE cc.challenge_id = lc.id) AS completion_count
     FROM learning_challenges lc ORDER BY lc.period_start DESC, lc.created_at DESC`
  )).rows;
  return rows.map(mapChallenge);
}

export async function createChallenge(db, actor, input) {
  const challenge = normalizeChallengeInput(input);
  const row = (await db.query(
    `INSERT INTO learning_challenges (id, title, description, challenge_type, audience, rule_type, target, rule_config, period_start, period_end, active, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12) RETURNING *`,
    [randomUUID(), challenge.title, challenge.description, challenge.type, challenge.audience, challenge.rule, challenge.target,
      JSON.stringify(challenge.ruleConfig), challenge.periodStart, challenge.periodEnd, challenge.active, actor?.id || null]
  )).rows[0];
  return mapChallenge(row);
}

export async function updateChallenge(db, challengeId, input) {
  const current = (await db.query("SELECT * FROM learning_challenges WHERE id = $1", [challengeId])).rows[0];
  if (!current) throw new NotFoundError("Challenge not found.");
  const challenge = normalizeChallengeInput(input, current);
  const row = (await db.query(
    `UPDATE learning_challenges SET title=$2, description=$3, challenge_type=$4, audience=$5, rule_type=$6, target=$7, rule_config=$8::jsonb,
       period_start=$9, period_end=$10, active=$11, updated_at=now() WHERE id=$1 RETURNING *`,
    [challengeId, challenge.title, challenge.description, challenge.type, challenge.audience, challenge.rule, challenge.target,
      JSON.stringify(challenge.ruleConfig), challenge.periodStart, challenge.periodEnd, challenge.active]
  )).rows[0];
  return { previous: mapChallenge(current), challenge: mapChallenge(row) };
}

// Challenges a learner can see: active, for their role, and either current, upcoming, or ended within the
// last two months (so a challenge finished late in a month still shows as completed in the next).
async function loadLearnerChallenges(db, user) {
  const today = todayLocal();
  const rows = (await db.query(
    `SELECT lc.*, cc.completed_at AS my_completed_at, cc.acknowledged_at AS my_acknowledged_at
     FROM learning_challenges lc
     LEFT JOIN learner_challenge_completions cc ON cc.challenge_id = lc.id AND cc.user_id = $1
     WHERE lc.active AND lc.audience IN ('Both', $2)
       AND lc.period_end >= ($3::date - interval '62 days')::date
       AND lc.period_start <= ($3::date + interval '62 days')::date
     ORDER BY lc.period_start DESC, lc.created_at`,
    [user.id, audienceFor(user), today]
  )).rows;
  return rows;
}

async function loadChallengeCompletions(db, userId) {
  return (await db.query(
    "SELECT challenge_id, completed_at FROM learner_challenge_completions WHERE user_id = $1 ORDER BY completed_at",
    [userId]
  )).rows.map((row) => ({ challengeId: row.challenge_id, completedAt: new Date(row.completed_at) }));
}

// ---------------------------------------------------------------------------------------------
// Goals
// ---------------------------------------------------------------------------------------------

function goalProgress(goal, record) {
  if (goal.goal_type === "clear_assigned") {
    const ids = new Set(Array.isArray(goal.assignment_ids) ? goal.assignment_ids : []);
    const tracked = record.assignments.filter((item) => ids.has(item.assignmentId));
    const done = tracked.filter((item) => item.completedAt);
    const qualified = ids.size > 0 && done.length === ids.size;
    return { current: done.length, target: ids.size, qualified, qualifiedAt: qualified ? done.map((item) => item.completedAt).sort((a, b) => a - b)[ids.size - 1] : null };
  }
  const since = new Date(goal.created_at).getTime();
  const matching = record.completions.filter((item) => item.completedAt.getTime() >= since && (!goal.category || sameCategory(item.category, goal.category)));
  const qualified = matching.length >= goal.target;
  return { current: Math.min(matching.length, goal.target), target: goal.target, qualified, qualifiedAt: qualified ? matching[goal.target - 1].completedAt : null };
}

export function describeGoal(goal) {
  if (goal.goal_type === "clear_assigned") return `Complete the ${count(Number(goal.target), "course")} assigned to me`;
  return `Complete ${count(Number(goal.target), goal.category ? `${goal.category} course` : "course")}`;
}

function mapGoal(row, progress) {
  const percent = progress.target ? Math.round(progress.current / progress.target * 100) : 0;
  const targetDate = isoDate(row.target_date);
  return {
    id: row.id,
    type: row.goal_type,
    title: describeGoal(row),
    target: Number(row.target),
    category: row.category || null,
    targetDate,
    status: row.status,
    achievedAt: row.achieved_at,
    createdAt: row.created_at,
    pastDue: row.status === "active" && Boolean(targetDate) && targetDate < todayLocal(),
    progress: { current: progress.current, target: progress.target, percent: Math.min(100, percent) }
  };
}

export async function createGoal(db, user, input = {}) {
  participantScope(user);
  const type = String(input.type || "complete_courses");
  if (!["complete_courses", "clear_assigned"].includes(type)) throw new ClientError("Choose a supported goal type.");
  const active = (await db.query("SELECT count(*)::int AS count FROM learner_goals WHERE user_id = $1 AND status = 'active'", [user.id])).rows[0].count;
  if (active >= MAX_ACTIVE_GOALS) throw new ClientError(`You can have up to ${MAX_ACTIVE_GOALS} active goals. Archive one to add another.`, 409);
  let targetDate = null;
  if (input.targetDate !== undefined && input.targetDate !== null && String(input.targetDate).trim() !== "") {
    targetDate = String(input.targetDate).trim();
    if (!DATE_ONLY.test(targetDate)) throw new ClientError("Target date must be a calendar date (YYYY-MM-DD).");
    if (targetDate < todayLocal()) throw new ClientError("Choose a target date that is today or later.");
  }
  let target;
  let category = null;
  let assignmentIds = [];
  if (type === "clear_assigned") {
    const record = await loadTrainingRecord(db, user);
    assignmentIds = record.assignments.filter((item) => item.status === "Open").map((item) => item.assignmentId);
    if (!assignmentIds.length) throw new ClientError("You have no open assignments to include in this goal.", 409);
    target = assignmentIds.length;
  } else {
    target = Number(input.target);
    if (!Number.isInteger(target) || target < 1 || target > 50) throw new ClientError("Goal target must be a whole number between 1 and 50.");
    category = String(input.category || "").trim().slice(0, 60) || null;
  }
  const row = (await db.query(
    `INSERT INTO learner_goals (id, user_id, goal_type, target, category, target_date, assignment_ids)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb) RETURNING *`,
    [randomUUID(), user.id, type, target, category, targetDate, JSON.stringify(assignmentIds)]
  )).rows[0];
  return mapGoal(row, { current: 0, target });
}

export async function archiveGoal(db, user, goalId) {
  const result = await db.query(
    "UPDATE learner_goals SET status='archived', updated_at=now() WHERE id=$1 AND user_id=$2 AND status<>'archived' RETURNING id",
    [goalId, user.id]
  );
  if (!result.rows.length) throw new NotFoundError("Goal not found.");
  return true;
}

// ---------------------------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------------------------

async function auditAward(db, user, action, key, values) {
  await db.query(
    `INSERT INTO audit_events (id, actor_id, actor_name, action, affected_record, affected_record_type, affected_user_id, updated_values)
     VALUES ($1, $2, $3, $4, $5, 'achievement', $6, $7)`,
    [randomUUID(), user.id, user.email || "Learner", action, key, user.id, JSON.stringify(values)]
  );
}

export function badgeView(definition, progress, earnedRow = null) {
  const percent = progress.target ? Math.round(progress.current / progress.target * 100) : 0;
  return {
    key: definition.key,
    title: definition.title,
    description: definition.description,
    criteria: definition.criteria,
    category: definition.category,
    categoryLabel: CATEGORY_LABELS[definition.category],
    audience: definition.audience,
    glyph: definition.glyph,
    earned: Boolean(earnedRow),
    earnedAt: earnedRow?.earned_at || null,
    isNew: Boolean(earnedRow) && !earnedRow.acknowledged_at,
    progress: { current: progress.current, target: progress.target, percent: Math.min(100, percent), detail: progress.detail || "" }
  };
}

/**
 * Awards everything the learner's current record qualifies for and has not yet received. Safe to call
 * repeatedly; returns only what was newly awarded by this call.
 */
export async function evaluateAchievements(db, user, { trigger = "catch-up", assignmentId = null } = {}) {
  const record = await loadTrainingRecord(db, user);
  const awarded = { earned: [], challengesCompleted: [], goalsAchieved: [] };

  // Challenges first so a newly completed challenge can count toward the challenge badges below.
  for (const row of await loadLearnerChallenges(db, user)) {
    if (row.my_completed_at) continue;
    const progress = evaluateRule(row.rule_type, Number(row.target), row.rule_config, withinPeriod(record, row.period_start, row.period_end));
    if (!progress.qualified) continue;
    const inserted = (await db.query(
      `INSERT INTO learner_challenge_completions (id, challenge_id, user_id, completed_at, evidence)
       VALUES ($1, $2, $3, $4, $5::jsonb) ON CONFLICT (challenge_id, user_id) DO NOTHING RETURNING id, completed_at`,
      [randomUUID(), row.id, user.id, progress.qualifiedAt, JSON.stringify({ trigger, assignmentId, current: progress.current, target: progress.target })]
    )).rows[0];
    if (!inserted) continue;
    const challenge = { ...mapChallenge(row), completed: true, completedAt: inserted.completed_at, isNew: true };
    awarded.challengesCompleted.push(challenge);
    await auditAward(db, user, "Challenge completed", row.id, { title: row.title, trigger, assignmentId, completedAt: inserted.completed_at });
  }

  const challengeCompletions = await loadChallengeCompletions(db, user.id);
  const earnedRows = (await db.query("SELECT achievement_key FROM learner_achievements WHERE user_id = $1", [user.id])).rows;
  const earnedKeys = new Set(earnedRows.map((row) => row.achievement_key));
  for (const definition of ACHIEVEMENT_CATALOG) {
    if (earnedKeys.has(definition.key) || !appliesToRole(definition.audience, user)) continue;
    const progress = evaluateRule(definition.rule, definition.target, definition.config, { ...record, challengeCompletions });
    if (!progress.qualified) continue;
    const inserted = (await db.query(
      `INSERT INTO learner_achievements (id, user_id, achievement_key, earned_at, source_assignment_id, evidence)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb) ON CONFLICT (user_id, achievement_key) DO NOTHING RETURNING *`,
      [randomUUID(), user.id, definition.key, progress.qualifiedAt || new Date(), assignmentId,
        JSON.stringify({ trigger, rule: definition.rule, target: definition.target, current: progress.current })]
    )).rows[0];
    if (!inserted) continue;
    awarded.earned.push(badgeView(definition, progress, inserted));
    await auditAward(db, user, "Achievement earned", definition.key, { title: definition.title, trigger, assignmentId, earnedAt: inserted.earned_at });
  }

  const goals = (await db.query("SELECT * FROM learner_goals WHERE user_id = $1 AND status = 'active'", [user.id])).rows;
  for (const goal of goals) {
    const progress = goalProgress(goal, record);
    if (!progress.qualified) continue;
    const updated = (await db.query(
      "UPDATE learner_goals SET status='achieved', achieved_at=$2, updated_at=now() WHERE id=$1 AND status='active' RETURNING *",
      [goal.id, progress.qualifiedAt || new Date()]
    )).rows[0];
    if (updated) awarded.goalsAchieved.push(mapGoal(updated, progress));
  }
  return awarded;
}

/** Marks every unacknowledged award as seen (the learner dismissed the celebration). */
export async function acknowledgeAchievements(db, user) {
  const badges = await db.query("UPDATE learner_achievements SET acknowledged_at = now() WHERE user_id = $1 AND acknowledged_at IS NULL RETURNING achievement_key", [user.id]);
  const challenges = await db.query("UPDATE learner_challenge_completions SET acknowledged_at = now() WHERE user_id = $1 AND acknowledged_at IS NULL RETURNING challenge_id", [user.id]);
  return { badges: badges.rows.length, challenges: challenges.rows.length };
}

// ---------------------------------------------------------------------------------------------
// Read model for the "My achievements" page and the dashboard strip
// ---------------------------------------------------------------------------------------------

/**
 * Everything the portal shows. The learner's own visit first awards anything their record already
 * qualifies for (catch-up); a read-only preview only computes the view and never writes.
 */
export async function getAchievementOverview(db, user, { readOnly = false } = {}) {
  if (!readOnly) await evaluateAchievements(db, user, { trigger: "visit" });
  const record = await loadTrainingRecord(db, user);
  const challengeCompletions = await loadChallengeCompletions(db, user.id);
  const earnedRows = (await db.query("SELECT * FROM learner_achievements WHERE user_id = $1", [user.id])).rows;
  const earnedByKey = new Map(earnedRows.map((row) => [row.achievement_key, row]));
  const badges = ACHIEVEMENT_CATALOG.filter((definition) => appliesToRole(definition.audience, user)).map((definition) => {
    const progress = evaluateRule(definition.rule, definition.target, definition.config, { ...record, challengeCompletions });
    return badgeView(definition, progress, earnedByKey.get(definition.key) || null);
  });
  const earned = badges.filter((badge) => badge.earned).sort((a, b) => new Date(b.earnedAt) - new Date(a.earnedAt));
  const locked = badges.filter((badge) => !badge.earned);
  const nextUp = [...locked].sort((a, b) => b.progress.percent - a.progress.percent || a.progress.target - b.progress.target).slice(0, 3);

  const completed = record.completions.length;
  const track = MILESTONE_TRACK.map((target) => ({
    target,
    reached: completed >= target,
    reachedAt: completed >= target ? record.completions[target - 1].completedAt : null
  }));
  const nextMilestone = MILESTONE_TRACK.find((target) => completed < target) || null;

  const today = todayLocal();
  const challenges = (await loadLearnerChallenges(db, user)).map((row) => {
    const progress = evaluateRule(row.rule_type, Number(row.target), row.rule_config, withinPeriod(record, row.period_start, row.period_end));
    const periodStart = isoDate(row.period_start);
    const periodEnd = isoDate(row.period_end);
    return {
      ...mapChallenge(row),
      completed: Boolean(row.my_completed_at),
      completedAt: row.my_completed_at || null,
      isNew: Boolean(row.my_completed_at) && !row.my_acknowledged_at,
      current: periodStart <= today && periodEnd >= today,
      upcoming: periodStart > today,
      ended: periodEnd < today,
      progress: { current: progress.current, target: progress.target, percent: progress.target ? Math.min(100, Math.round(progress.current / progress.target * 100)) : 0 }
    };
  });

  const goals = (await db.query(
    "SELECT * FROM learner_goals WHERE user_id = $1 AND status <> 'archived' ORDER BY (status = 'active') DESC, created_at DESC",
    [user.id]
  )).rows.map((row) => mapGoal(row, goalProgress(row, record)));

  return {
    readOnly,
    summary: {
      earned: earned.length,
      total: badges.length,
      newCount: earned.filter((badge) => badge.isNew).length + challenges.filter((item) => item.isNew).length,
      completedCourses: completed,
      assignedCourses: record.assignments.length,
      onTimeCompletions: record.completions.filter((item) => item.onTime).length,
      challengesCompleted: challengeCompletions.length,
      activeGoals: goals.filter((goal) => goal.status === "active").length
    },
    milestones: {
      completed,
      track,
      next: nextMilestone ? { target: nextMilestone, remaining: nextMilestone - completed, percent: Math.round(completed / nextMilestone * 100) } : null
    },
    nextUp,
    recentlyEarned: earned.slice(0, 5),
    badges,
    challenges,
    goals
  };
}
