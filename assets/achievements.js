// Learner gamification (drivers and office employees): My achievements page, the dashboard "next
// achievement" strip, and the brief completion celebration shown after a passed assessment.
//
// Everything rendered here comes from /api/my/achievements, which the server derives from the learner's
// own verified training records. Earned / locked state is always conveyed with text and a glyph (never
// colour alone), progress is repeated as numbers, and motion is disabled under prefers-reduced-motion.
import { apiRequest } from "./backend.js?v=20261229";
import { formatDate } from "./learning.js?v=20261229";

let ui = { main: null, toast: null, readOnly: () => false, onViewAchievements: null };
let overview = null;
let badgeFilter = "all";
let pageUser = null;

export function configureAchievementsUi(elements) {
  ui = { ...ui, ...elements };
}

function isReadOnly() {
  return typeof ui.readOnly === "function" ? Boolean(ui.readOnly()) : Boolean(ui.readOnly);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#039;");
}

function announce(message, isError = false) {
  if (!ui.toast) return;
  ui.toast.textContent = message;
  ui.toast.classList.add("show");
  ui.toast.classList.toggle("error-toast", isError);
  clearTimeout(announce.timer);
  announce.timer = setTimeout(() => ui.toast.classList.remove("show", "error-toast"), 4000);
}

function plural(count, singular, pluralForm = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

export async function loadAchievements() {
  ({ achievements: overview } = await apiRequest("/api/my/achievements"));
  return overview;
}

export function currentAchievements() {
  return overview;
}

// ---------------------------------------------------------------------------------------------
// Shared markup
// ---------------------------------------------------------------------------------------------

/** Accessible progress bar with the numbers repeated as text. */
function progressBar(progress, label) {
  const percent = Math.max(0, Math.min(100, Number(progress?.percent) || 0));
  return `<div class="achievement-progress">
    <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}" aria-label="${escapeHtml(label)}"><span style="width:${percent}%"></span></div>
    <small>${progress.detail ? escapeHtml(progress.detail) : `${progress.current} of ${progress.target}`}</small>
  </div>`;
}

/** One badge: shape per category, glyph, text state (Earned / Locked / New), criteria, date or progress. */
export function badgeMarkup(badge, { compact = false } = {}) {
  const state = badge.earned ? (badge.isNew ? "new" : "earned") : "locked";
  const stateLabel = badge.earned ? (badge.isNew ? "New" : "Earned") : "Locked";
  return `<article class="achievement-badge ${state} category-${escapeHtml(badge.category)}" data-badge-key="${escapeHtml(badge.key)}" data-badge-state="${badge.earned ? "earned" : "locked"}" aria-label="${escapeHtml(badge.title)}: ${stateLabel}">
    <div class="badge-emblem" aria-hidden="true"><span class="badge-glyph">${escapeHtml(badge.glyph)}</span>${badge.earned ? '<span class="badge-check">✓</span>' : '<span class="badge-lock">🔒</span>'}</div>
    <div class="badge-body">
      <div class="badge-head"><span class="badge-state">${badge.earned ? "✓ " : "🔒 "}${stateLabel}</span><span class="badge-category">${escapeHtml(badge.categoryLabel)}</span></div>
      <h3>${escapeHtml(badge.title)}</h3>
      ${compact ? "" : `<p class="badge-description">${escapeHtml(badge.description)}</p>`}
      <p class="badge-criteria"><strong>How to earn:</strong> ${escapeHtml(badge.criteria)}</p>
      ${badge.earned
        ? `<p class="badge-date">Earned ${escapeHtml(formatDate(badge.earnedAt))}</p>`
        : progressBar(badge.progress, `${badge.title} progress`)}
    </div>
  </article>`;
}

/**
 * Brief, professional celebration for newly earned awards (shown with the assessment result and at the top
 * of the portal until acknowledged). Returns "" when there is nothing to celebrate.
 */
export function celebrationMarkup(awards, { acknowledgeable = true, heading = "Achievement earned" } = {}) {
  const badges = awards?.earned || [];
  const challenges = awards?.challengesCompleted || [];
  const goals = awards?.goalsAchieved || [];
  const total = badges.length + challenges.length + goals.length;
  if (!total) return "";
  const items = [
    ...badges.map((badge) => `<li><span class="celebration-glyph category-${escapeHtml(badge.category)}" aria-hidden="true">${escapeHtml(badge.glyph)}</span><div><strong>${escapeHtml(badge.title)}</strong><span>${escapeHtml(badge.description)}</span></div></li>`),
    ...challenges.map((challenge) => `<li><span class="celebration-glyph category-challenge" aria-hidden="true">◆</span><div><strong>Challenge complete: ${escapeHtml(challenge.title)}</strong><span>${escapeHtml(challenge.criteria)}</span></div></li>`),
    ...goals.map((goal) => `<li><span class="celebration-glyph category-goal" aria-hidden="true">◎</span><div><strong>Goal reached: ${escapeHtml(goal.title)}</strong><span>Set ${escapeHtml(formatDate(goal.createdAt))}</span></div></li>`)
  ];
  return `<section class="card celebration" role="status" aria-live="polite" aria-label="${escapeHtml(heading)}">
    <div class="celebration-head"><span class="eyebrow">${total === 1 ? heading.toUpperCase() : `${total} ${heading.toUpperCase()}S`}</span><h2>Well done — your training record has been updated.</h2></div>
    <ul class="celebration-list">${items.join("")}</ul>
    <div class="actions celebration-actions">
      <button class="btn secondary small" type="button" data-achievement-action="view">View my achievements</button>
      ${acknowledgeable && !isReadOnly() ? '<button class="btn small" type="button" data-achievement-action="acknowledge">Got it</button>' : ""}
    </div>
  </section>`;
}

/** Dashboard strip: unacknowledged awards, then progress toward the closest locked badge. */
export function achievementStripMarkup(data, { loadError = null } = {}) {
  if (loadError) return `<section class="card achievement-strip" aria-label="Achievements"><p class="text-muted">Achievements could not be loaded: ${escapeHtml(loadError.message)}</p></section>`;
  if (!data) return "";
  const fresh = {
    earned: data.badges.filter((badge) => badge.isNew),
    challengesCompleted: data.challenges.filter((challenge) => challenge.isNew),
    goalsAchieved: []
  };
  const next = data.nextUp[0] || null;
  const milestone = data.milestones.next;
  return `${celebrationMarkup(fresh, { heading: "New achievement" })}
    <section class="card achievement-strip" aria-labelledby="achievement-strip-title">
      <div class="achievement-strip-summary">
        <span class="eyebrow">MY ACHIEVEMENTS</span>
        <h2 id="achievement-strip-title">${plural(data.summary.earned, "badge")} earned of ${data.summary.total}</h2>
        <p class="text-muted">${milestone
          ? `${plural(milestone.remaining, "more verified course completion")} to the ${milestone.target}-course milestone.`
          : "Every completion milestone has been reached."}</p>
      </div>
      <div class="achievement-strip-next">
        ${next ? `<span class="strip-label">Next achievement</span>
          <strong>${escapeHtml(next.title)}</strong>
          <span class="text-muted">${escapeHtml(next.criteria)}</span>
          ${progressBar(next.progress, `${next.title} progress`)}` : '<span class="strip-label">All available badges earned</span>'}
      </div>
      <div class="achievement-strip-actions"><button class="btn secondary" type="button" data-achievement-action="view">View my achievements</button></div>
    </section>`;
}

// ---------------------------------------------------------------------------------------------
// My achievements page
// ---------------------------------------------------------------------------------------------

function milestoneTrackMarkup(milestones) {
  return `<ol class="milestone-track" aria-label="Course completion milestones">${milestones.track.map((step) => `
    <li class="milestone ${step.reached ? "reached" : "pending"}" aria-label="${step.target} ${step.target === 1 ? "course" : "courses"}: ${step.reached ? `reached ${formatDate(step.reachedAt)}` : "not yet reached"}">
      <span class="milestone-marker" aria-hidden="true">${step.reached ? "✓" : step.target}</span>
      <span class="milestone-label">${step.target} ${step.target === 1 ? "course" : "courses"}</span>
      <span class="milestone-date">${step.reached ? escapeHtml(formatDate(step.reachedAt)) : "Not yet"}</span>
    </li>`).join("")}</ol>`;
}

function challengeMarkup(challenge) {
  const state = challenge.completed ? "completed" : challenge.ended ? "ended" : challenge.upcoming ? "upcoming" : "open";
  const stateLabel = challenge.completed ? "✓ Completed" : challenge.ended ? "⏱ Ended" : challenge.upcoming ? "○ Upcoming" : "◐ In progress";
  return `<article class="card challenge-card ${state} ${escapeHtml(challenge.type)}" data-challenge-id="${escapeHtml(challenge.id)}" data-challenge-state="${state}">
    <div class="challenge-head"><span class="tag">${challenge.type === "safety" ? "Safety challenge" : "Learning challenge"}</span><span class="badge ${challenge.completed ? "completed" : state === "open" ? "in-progress" : state === "ended" ? "expired" : "not-started"}">${stateLabel}${challenge.isNew ? " · New" : ""}</span></div>
    <h3>${escapeHtml(challenge.title)}</h3>
    ${challenge.description ? `<p>${escapeHtml(challenge.description)}</p>` : ""}
    <p class="badge-criteria"><strong>To complete:</strong> ${escapeHtml(challenge.criteria)} between ${escapeHtml(formatDate(challenge.periodStart))} and ${escapeHtml(formatDate(challenge.periodEnd))}.</p>
    ${challenge.completed ? `<p class="badge-date">Completed ${escapeHtml(formatDate(challenge.completedAt))}</p>` : progressBar(challenge.progress, `${challenge.title} progress`)}
  </article>`;
}

function goalMarkup(goal) {
  const state = goal.status === "achieved" ? "achieved" : goal.pastDue ? "past-due" : "active";
  const stateLabel = goal.status === "achieved" ? "✓ Achieved" : goal.pastDue ? "! Target date passed" : "◐ Active";
  return `<li class="goal-item ${state}" data-goal-id="${escapeHtml(goal.id)}">
    <div class="goal-main">
      <span class="badge ${goal.status === "achieved" ? "completed" : goal.pastDue ? "overdue" : "in-progress"}">${stateLabel}</span>
      <strong>${escapeHtml(goal.title)}</strong>
      <span class="history-meta">${[
        goal.targetDate ? `Target date ${formatDate(goal.targetDate)}` : "No target date",
        goal.status === "achieved" ? `Achieved ${formatDate(goal.achievedAt)}` : `Set ${formatDate(goal.createdAt)}`
      ].join(" · ")}</span>
      ${goal.status === "achieved" ? "" : progressBar(goal.progress, `${goal.title} progress`)}
    </div>
    ${isReadOnly() ? "" : `<div class="goal-actions"><button class="btn secondary small" type="button" data-achievement-action="archive-goal" data-goal-id="${escapeHtml(goal.id)}">${goal.status === "achieved" ? "Remove" : "Archive"}</button></div>`}
  </li>`;
}

function goalFormMarkup(data) {
  if (isReadOnly()) return '<p class="text-muted">Learner preview is read-only: goals are shown as the learner sees them and cannot be added on their behalf.</p>';
  if (data.summary.activeGoals >= 3) return '<p class="text-muted">You have three active goals. Archive one to set another.</p>';
  return `<form id="learning-goal-form" class="form-grid goal-form" aria-label="Set a learning goal">
    <div class="field"><label for="goal-type">Goal</label>
      <select id="goal-type" name="type">
        <option value="complete_courses">Complete a number of courses</option>
        <option value="clear_assigned">Complete everything currently assigned to me</option>
      </select></div>
    <div class="field goal-target-field"><label for="goal-target">How many courses</label><input id="goal-target" name="target" type="number" min="1" max="50" value="1" required></div>
    <div class="field goal-category-field"><label for="goal-category">Category (optional)</label><input id="goal-category" name="category" maxlength="60" placeholder="e.g. Safety"></div>
    <div class="field"><label for="goal-date">Target date (optional)</label><input id="goal-date" name="targetDate" type="date"></div>
    <div class="actions field full"><button class="btn" type="submit">Set goal</button></div>
  </form>`;
}

function filterChip(filter, label, count) {
  const active = badgeFilter === filter;
  return `<button class="filter-chip ${active ? "active" : ""}" type="button" data-badge-filter="${filter}" aria-pressed="${active}">${label} <span class="filter-count">${count}</span></button>`;
}

export function achievementsPageMarkup(user, data, { loadError = null } = {}) {
  const isOffice = user?.role === "office_employee";
  if (loadError) {
    return `<div class="page-head"><div><h1>My achievements</h1><p class="lead">Badges, milestones, goals, and monthly challenges earned from your verified training record.</p></div></div>
      <div class="notice error">${escapeHtml(loadError.message)}</div>`;
  }
  const earned = data.badges.filter((badge) => badge.earned);
  const locked = data.badges.filter((badge) => !badge.earned);
  const currentChallenges = data.challenges.filter((challenge) => challenge.current || challenge.upcoming);
  const pastChallenges = data.challenges.filter((challenge) => challenge.ended && !challenge.current);
  const fresh = { earned: data.badges.filter((badge) => badge.isNew), challengesCompleted: data.challenges.filter((challenge) => challenge.isNew), goalsAchieved: [] };
  return `
    <div class="page-head"><div><h1>My achievements</h1><p class="lead">Badges, milestones, goals, and monthly challenges earned from your verified ${isOffice ? "office" : "driver"} training record. Nothing here rewards speed — only completed, passed training.</p></div></div>
    ${isReadOnly() ? '<div class="notice warning preview-readonly-notice">Learner preview is read-only: achievements are shown exactly as the learner sees them. Nothing is awarded, acknowledged, or changed on their behalf.</div>' : ""}
    ${celebrationMarkup(fresh, { heading: "New achievement" })}

    <section class="card achievement-summary" aria-label="Achievement summary">
      <div class="achievement-summary-grid">
        <div class="summary-item"><span class="summary-value">${data.summary.earned}<span class="summary-of"> / ${data.summary.total}</span></span><span class="summary-label">Badges earned</span></div>
        <div class="summary-item"><span class="summary-value">${data.summary.completedCourses}</span><span class="summary-label">Verified completions</span></div>
        <div class="summary-item"><span class="summary-value">${data.summary.onTimeCompletions}</span><span class="summary-label">Completed on time</span></div>
        <div class="summary-item"><span class="summary-value">${data.summary.challengesCompleted}</span><span class="summary-label">Challenges completed</span></div>
      </div>
      <div class="achievement-milestones">
        <h2>Completion milestones</h2>
        <p class="text-muted">${data.milestones.next
          ? `${plural(data.milestones.next.remaining, "more verified completion")} to reach the ${data.milestones.next.target}-course milestone.`
          : "You have reached every completion milestone."}</p>
        ${milestoneTrackMarkup(data.milestones)}
      </div>
    </section>

    <section class="section achievement-next" aria-labelledby="achievement-next-title">
      <h2 id="achievement-next-title">Up next</h2>
      ${data.nextUp.length
        ? `<div class="achievement-grid next-up">${data.nextUp.map((badge) => badgeMarkup(badge, { compact: true })).join("")}</div>`
        : '<div class="card empty">You have earned every badge available to you.</div>'}
    </section>

    <div class="dashboard-sections">
      <section class="section achievement-challenges" aria-labelledby="achievement-challenges-title">
        <h2 id="achievement-challenges-title">Monthly challenges</h2>
        ${currentChallenges.length
          ? `<div class="challenge-list">${currentChallenges.map(challengeMarkup).join("")}</div>`
          : '<div class="card empty">No learning or safety challenges have been published for this month. New challenges appear here when an administrator schedules them.</div>'}
        ${pastChallenges.length ? `<details class="past-challenges"><summary>Recent challenges (${pastChallenges.length})</summary><div class="challenge-list">${pastChallenges.map(challengeMarkup).join("")}</div></details>` : ""}
      </section>

      <section class="section achievement-goals" aria-labelledby="achievement-goals-title">
        <h2 id="achievement-goals-title">My learning goals</h2>
        <p class="text-muted">Personal goals count only courses you complete after setting them.</p>
        ${data.goals.length ? `<ul class="goal-list">${data.goals.map(goalMarkup).join("")}</ul>` : '<p class="card empty">No goals set yet.</p>'}
        <div class="card goal-form-card">${goalFormMarkup(data)}</div>
      </section>
    </div>

    <section class="section achievement-badges" aria-labelledby="achievement-badges-title">
      <div class="section-head">
        <h2 id="achievement-badges-title">All badges</h2>
        <div class="course-filters" role="group" aria-label="Show badges">
          ${filterChip("all", "All", data.badges.length)}${filterChip("earned", "Earned", earned.length)}${filterChip("locked", "Locked", locked.length)}
        </div>
      </div>
      <div id="achievement-badge-grid" class="achievement-grid">${[...earned, ...locked].map((badge) => badgeMarkup(badge)).join("")}</div>
    </section>`;
}

function applyBadgeFilter(filter) {
  badgeFilter = filter;
  document.querySelectorAll("#achievement-badge-grid .achievement-badge").forEach((card) => {
    card.hidden = filter !== "all" && card.dataset.badgeState !== filter;
  });
  document.querySelectorAll(".achievement-badges .filter-chip").forEach((chip) => {
    const active = chip.dataset.badgeFilter === filter;
    chip.classList.toggle("active", active);
    chip.setAttribute("aria-pressed", String(active));
  });
}

function syncGoalForm(form) {
  const clear = form.elements.type.value === "clear_assigned";
  form.querySelector(".goal-target-field").hidden = clear;
  form.querySelector(".goal-category-field").hidden = clear;
  form.elements.target.required = !clear;
}

/** Full-page render of the learner's achievements into the shell's main element. */
export async function renderAchievementsPage(user) {
  if (!ui.main) return;
  pageUser = user;
  ui.main.innerHTML = '<div class="page-head"><div><h1>My achievements</h1><p class="lead">Loading your achievements…</p></div></div>';
  let data = null;
  let loadError = null;
  try {
    data = await loadAchievements();
  } catch (error) {
    loadError = error;
  }
  if (!ui.main.querySelector(".page-head h1")?.textContent.startsWith("My achievements")) return;
  badgeFilter = "all";
  ui.main.innerHTML = achievementsPageMarkup(user, data, { loadError });
  const form = ui.main.querySelector("#learning-goal-form");
  if (form) {
    syncGoalForm(form);
    form.elements.type.addEventListener("change", () => syncGoalForm(form));
  }
}

async function acknowledge() {
  if (isReadOnly()) return;
  await apiRequest("/api/my/achievements/acknowledge", { method: "POST" });
  document.querySelectorAll(".celebration").forEach((element) => element.remove());
  document.querySelectorAll(".achievement-badge.new").forEach((card) => {
    card.classList.replace("new", "earned");
    const state = card.querySelector(".badge-state");
    if (state) state.textContent = "✓ Earned";
  });
  if (overview) {
    overview.badges.forEach((badge) => { badge.isNew = false; });
    overview.challenges.forEach((challenge) => { challenge.isNew = false; });
    overview.summary.newCount = 0;
  }
}

document.addEventListener("click", async (event) => {
  const chip = event.target.closest("[data-badge-filter]");
  if (chip) {
    applyBadgeFilter(chip.dataset.badgeFilter);
    return;
  }
  const button = event.target.closest("[data-achievement-action]");
  if (!button) return;
  const { achievementAction: action, goalId } = button.dataset;
  try {
    if (action === "view") ui.onViewAchievements?.();
    if (action === "acknowledge") await acknowledge();
    if (action === "archive-goal") {
      if (isReadOnly()) return announce("Learner preview is read-only.", true);
      button.disabled = true;
      await apiRequest(`/api/my/goals/${encodeURIComponent(goalId)}`, { method: "DELETE" });
      announce("Goal archived.");
      await renderAchievementsPage(pageUser);
    }
  } catch (error) {
    button.disabled = false;
    announce(error.message, true);
  }
});

document.addEventListener("submit", async (event) => {
  if (event.target.id !== "learning-goal-form") return;
  event.preventDefault();
  if (isReadOnly()) return announce("Learner preview is read-only.", true);
  const form = event.target;
  const submit = form.querySelector("[type='submit']");
  const body = {
    type: form.elements.type.value,
    target: Number(form.elements.target.value),
    category: form.elements.category.value.trim() || undefined,
    targetDate: form.elements.targetDate.value || undefined
  };
  if (submit) submit.disabled = true;
  try {
    const { goal } = await apiRequest("/api/my/goals", { method: "POST", body });
    announce(`Goal set: ${goal.title}.`);
    await renderAchievementsPage(pageUser);
  } catch (error) {
    if (submit) submit.disabled = false;
    announce(error.message, true);
  }
});
