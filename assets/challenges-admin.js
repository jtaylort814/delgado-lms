// Staff configuration of monthly learning and safety challenges (administrators and the Developer).
// Challenges are evaluated by the server against each learner's verified completions inside the period;
// the rules offered here are the only ones the server accepts, and none of them rewards speed.
import { apiRequest } from "./backend.js?v=20261229";
import { formatDate } from "./learning.js?v=20261229";

let ui = { main: null, toast: null };
let challenges = [];

export function configureChallengeAdminUi(elements) {
  ui = { ...ui, ...elements };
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

const RULE_LABELS = {
  completed_courses: "Complete courses",
  on_time_completions: "Complete courses on or before the due date",
  first_attempt_passes: "Pass assessments on the first attempt",
  category_completions: "Complete courses in a category",
  high_scores: "Pass with a minimum score"
};

// Role-appropriate starting points; every value stays editable before the challenge is created.
const PRESETS = {
  "driver-safety": { title: "Safety Spotlight", type: "safety", audience: "Drivers", rule: "category_completions", target: 1, category: "Safety", description: "Complete and pass one assigned Safety course this month." },
  "office-compliance": { title: "Compliance Focus", type: "safety", audience: "Office Employees", rule: "category_completions", target: 1, category: "Compliance", description: "Complete and pass one assigned Compliance course this month." },
  "on-time": { title: "On-Time Month", type: "learning", audience: "Both", rule: "on_time_completions", target: 2, description: "Complete two assigned courses on or before their due dates this month." },
  "prepared": { title: "Prepared and Passed", type: "learning", audience: "Both", rule: "first_attempt_passes", target: 1, description: "Review the training material and pass an assessment on the first attempt this month." }
};

function currentMonth() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function tableMarkup() {
  if (!challenges.length) return '<div class="card empty">No challenges have been scheduled yet. Use the form to publish this month\'s learning and safety challenges.</div>';
  return `<div class="table-wrap"><table class="challenge-table">
    <thead><tr><th>Challenge</th><th>Audience</th><th>Criteria</th><th>Period</th><th>Completions</th><th>Status</th><th></th></tr></thead>
    <tbody>${challenges.map((challenge) => `<tr data-challenge-id="${escapeHtml(challenge.id)}">
      <td><strong>${escapeHtml(challenge.title)}</strong><br><span class="muted">${challenge.type === "safety" ? "Safety" : "Learning"} challenge${challenge.description ? ` · ${escapeHtml(challenge.description)}` : ""}</span></td>
      <td>${escapeHtml(challenge.audience)}</td>
      <td>${escapeHtml(challenge.criteria)}</td>
      <td>${escapeHtml(formatDate(challenge.periodStart))} – ${escapeHtml(formatDate(challenge.periodEnd))}</td>
      <td>${challenge.completions ?? 0}</td>
      <td><span class="badge ${challenge.active ? "completed" : "expired"}">${challenge.active ? "✓ Active" : "○ Inactive"}</span></td>
      <td><button class="btn secondary small" type="button" data-challenge-admin-action="toggle" data-id="${escapeHtml(challenge.id)}">${challenge.active ? "Deactivate" : "Reactivate"}</button></td>
    </tr>`).join("")}</tbody>
  </table></div>`;
}

function formMarkup() {
  return `<form id="challenge-form" class="form-grid" aria-label="Schedule a challenge">
    <div class="field full"><label for="challenge-preset">Start from</label>
      <select id="challenge-preset" name="preset">
        <option value="">Blank challenge</option>
        <option value="driver-safety">Drivers · Safety Spotlight (one Safety course)</option>
        <option value="office-compliance">Office Employees · Compliance Focus (one Compliance course)</option>
        <option value="on-time">Both · On-Time Month (two courses on time)</option>
        <option value="prepared">Both · Prepared and Passed (first-attempt pass)</option>
      </select></div>
    <div class="field"><label for="challenge-title">Title</label><input id="challenge-title" name="title" minlength="3" maxlength="120" required></div>
    <div class="field"><label for="challenge-month">Month</label><input id="challenge-month" name="month" type="month" value="${currentMonth()}" required></div>
    <div class="field"><label for="challenge-type">Type</label><select id="challenge-type" name="type"><option value="learning">Learning</option><option value="safety">Safety</option></select></div>
    <div class="field"><label for="challenge-audience">Audience</label><select id="challenge-audience" name="audience"><option value="Both">Drivers and office employees</option><option value="Drivers">Drivers</option><option value="Office Employees">Office employees</option></select></div>
    <div class="field"><label for="challenge-rule">Completion criteria</label><select id="challenge-rule" name="rule">${Object.entries(RULE_LABELS).map(([value, label]) => `<option value="${value}">${label}</option>`).join("")}</select></div>
    <div class="field"><label for="challenge-target">Target count</label><input id="challenge-target" name="target" type="number" min="1" max="50" value="1" required></div>
    <div class="field challenge-category-field" hidden><label for="challenge-category">Course category</label><input id="challenge-category" name="category" maxlength="60" placeholder="e.g. Safety"></div>
    <div class="field challenge-score-field" hidden><label for="challenge-score">Minimum score (%)</label><input id="challenge-score" name="minScore" type="number" min="1" max="100" value="90"></div>
    <div class="field full"><label for="challenge-description">Description shown to learners (optional)</label><textarea id="challenge-description" name="description" rows="2" maxlength="600"></textarea></div>
    <div class="actions field full"><button class="btn" type="submit">Publish challenge</button></div>
  </form>`;
}

function syncRuleFields(form) {
  const rule = form.elements.rule.value;
  form.querySelector(".challenge-category-field").hidden = rule !== "category_completions";
  form.querySelector(".challenge-score-field").hidden = rule !== "high_scores";
  form.elements.category.required = rule === "category_completions";
}

function applyPreset(form, key) {
  const preset = PRESETS[key];
  if (!preset) return;
  form.elements.title.value = preset.title;
  form.elements.type.value = preset.type;
  form.elements.audience.value = preset.audience;
  form.elements.rule.value = preset.rule;
  form.elements.target.value = String(preset.target);
  form.elements.category.value = preset.category || "";
  form.elements.description.value = preset.description || "";
  syncRuleFields(form);
}

export async function renderChallengeAdmin() {
  if (!ui.main) return;
  ui.main.innerHTML = `<div class="page-head"><div><h1>Monthly challenges</h1><p class="lead">Schedule learning and safety challenges for drivers and office employees. Completion is verified by the server from recorded, passed training inside the challenge period; no challenge rewards speed.</p></div></div>
    <section class="section"><h2>Scheduled challenges</h2><div id="challenge-table"><div class="card empty">Loading challenges…</div></div></section>
    <section class="section card"><h2>Publish a challenge</h2>${formMarkup()}</section>`;
  const form = ui.main.querySelector("#challenge-form");
  syncRuleFields(form);
  form.elements.rule.addEventListener("change", () => syncRuleFields(form));
  form.elements.preset.addEventListener("change", () => applyPreset(form, form.elements.preset.value));
  try {
    ({ challenges } = await apiRequest("/api/learning-challenges"));
    const table = ui.main.querySelector("#challenge-table");
    if (table) table.innerHTML = tableMarkup();
  } catch (error) {
    const table = ui.main.querySelector("#challenge-table");
    if (table) table.innerHTML = `<div class="notice error">${escapeHtml(error.message)}</div>`;
  }
}

document.addEventListener("submit", async (event) => {
  if (event.target.id !== "challenge-form") return;
  event.preventDefault();
  const form = event.target;
  const submit = form.querySelector("[type='submit']");
  const rule = form.elements.rule.value;
  const body = {
    title: form.elements.title.value.trim(),
    description: form.elements.description.value.trim(),
    type: form.elements.type.value,
    audience: form.elements.audience.value,
    rule,
    target: Number(form.elements.target.value),
    month: form.elements.month.value,
    config: rule === "category_completions" ? { category: form.elements.category.value.trim() } : rule === "high_scores" ? { minScore: Number(form.elements.minScore.value) } : {}
  };
  if (submit) submit.disabled = true;
  try {
    await apiRequest("/api/learning-challenges", { method: "POST", body });
    announce(`Challenge "${body.title}" published.`);
    await renderChallengeAdmin();
  } catch (error) {
    if (submit) submit.disabled = false;
    announce(error.message, true);
  }
});

document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-challenge-admin-action]");
  if (!button) return;
  const challenge = challenges.find((item) => item.id === button.dataset.id);
  if (!challenge) return;
  button.disabled = true;
  try {
    await apiRequest(`/api/learning-challenges/${encodeURIComponent(challenge.id)}`, { method: "PATCH", body: { active: !challenge.active } });
    announce(`Challenge "${challenge.title}" ${challenge.active ? "deactivated" : "reactivated"}.`);
    await renderChallengeAdmin();
  } catch (error) {
    button.disabled = false;
    announce(error.message, true);
  }
});
