const questionFilters = { search: "", bankId: "", course: "", category: "", type: "", includeArchived: false };
let backendUi;
let banks = [];
let courses = [];

/** Pre-selects a course's dedicated bank before the Question bank page is shown. */
export function focusQuestionBank(bankId) {
  questionFilters.bankId = bankId || "";
  questionFilters.course = "";
  questionFilters.category = "";
}
let driverTimer;
let activeAttempt;

// API version reported by GET /api/health at start-up, used to explain stale-backend failures precisely.
let backendApiVersion = "";
export function setBackendApiVersion(version) {
  backendApiVersion = String(version || "");
}

export async function apiRequest(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body && typeof options.body !== "string") {
    headers.set("content-type", "application/json");
    options = { ...options, body: JSON.stringify(options.body) };
  }
  const response = await fetch(path, { ...options, headers, credentials: "same-origin" });
  if (response.status === 204) {
    if (!response.ok) throw new Error("The server could not complete this request.");
    return null;
  }
  const payload = await response.json().catch(() => ({}));
  if (response.status === 404 && payload.error === "API route not found.") {
    // The route exists in the current code base, so the running backend process predates it.
    const method = (options.method || "GET").toUpperCase();
    throw new Error(`API route not found (${method} ${path.split("?")[0]}). The Node.js backend serving this page${backendApiVersion ? ` (API ${backendApiVersion})` : ""} predates it — run "npm run start:backend", which stops the stale backend process and starts the current code with its routes and database migrations.`);
  }
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status}).`);
  return payload;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#039;");
}

function announce(message, isError = false) {
  const { toast } = backendUi;
  toast.textContent = message;
  toast.classList.add("show");
  toast.classList.toggle("error-toast", isError);
  clearTimeout(announce.timer);
  announce.timer = setTimeout(() => toast.classList.remove("show", "error-toast"), 4000);
}

function showDialog(title, body, wide = false) {
  const { dialog } = backendUi;
  dialog.classList.toggle("wide", wide);
  dialog.innerHTML = `<div class="dialog-head"><h2 id="dialog-title">${escapeHtml(title)}</h2><button class="dialog-close" aria-label="Close dialog" data-close-dialog>×</button></div><div class="dialog-body">${body}</div>`;
  dialog.showModal();
}

// Drivers and office employees share the participant UI but use their own API namespace.
let participantRole = "driver";
export function setParticipantRole(role) {
  participantRole = role === "office_employee" ? "office_employee" : "driver";
}
// Developer "View as learner" preview: the server refuses every write, so the UI never offers to start a test.
let participantPreview = false;
export function setParticipantPreview(active) {
  participantPreview = Boolean(active);
}
function participantApi() {
  return participantRole === "office_employee" ? "/api/office" : "/api/driver";
}

export function configureBackendUi(elements) {
  backendUi = elements;
  document.addEventListener("click", handleClick);
  document.addEventListener("submit", handleSubmit);
  document.addEventListener("change", handleChange);
  document.addEventListener("input", handleInput);
}

export function renderQuestionBank() {
  questionFilters.search = "";
  backendUi.main.innerHTML = `
    <div class="page-head">
      <div><h1>Question bank</h1><p class="lead">Build reusable question collections organized by course and category.</p></div>
      <div class="actions page-actions"><button class="btn secondary" data-backend-action="new-bank">Create question bank</button><button class="btn" data-backend-action="new-question">Add question</button></div>
    </div>
    <div class="notice section">CSV columns: <code>question,type,option_a,option_b,option_c,option_d,correct_answer,explanation</code>. Use <code>multiple-choice</code> or <code>true-false</code>; correct answer is A–F, 1–6, True, or False. Imports go to the selected question bank.</div>
    <div id="question-bank-context"></div>
    <div class="toolbar section question-filters">
      <label class="sr-only" for="question-search">Search questions</label><input id="question-search" type="search" placeholder="Search question text">
      <label class="sr-only" for="question-course-bank">Course question bank</label><select id="question-course-bank"><option value="">Select a course…</option></select>
      <label class="sr-only" for="question-bank-filter">Question bank</label><select id="question-bank-filter"><option value="">All banks</option></select>
      <label class="sr-only" for="question-course-filter">Training course</label><select id="question-course-filter"><option value="">All courses</option></select>
      <label class="sr-only" for="question-category-filter">Category</label><select id="question-category-filter"><option value="">All categories</option></select>
      <label class="sr-only" for="question-type-filter">Question type</label><select id="question-type-filter"><option value="">All types</option><option value="multiple-choice">Multiple choice</option><option value="true-false">True / false</option></select>
      <label class="field-inline"><input id="question-archived-filter" type="checkbox"> Include archived</label>
      <label class="btn secondary small csv-picker" for="question-import">Import CSV</label>
      <input id="question-import" class="sr-only" type="file" accept=".csv,text/csv">
    </div>
    <div id="question-bank-content"><div class="card empty">Loading question banks…</div></div>`;
  loadQuestionBank().catch((error) => showLoadError("question-bank-content", error));
}

async function loadQuestionBank() {
  const [bankResponse, courseResponse, questionResponse] = await Promise.all([
    apiRequest("/api/question-banks"),
    apiRequest("/api/courses?includeArchived=true"),
    apiRequest(`/api/questions${questionQuery()}`)
  ]);
  banks = bankResponse.banks;
  courses = courseResponse.courses;
  updateFilterOptions();
  renderQuestionBankContext();
  renderQuestions(questionResponse.questions);
}

function selectedBank() {
  return banks.find((bank) => bank.id === questionFilters.bankId) || null;
}

function renderQuestionBankContext() {
  const target = document.querySelector("#question-bank-context");
  if (!target) return;
  const bank = selectedBank();
  const course = bank?.courseId ? courses.find((item) => item.id === bank.courseId) : null;
  if (!bank) {
    target.innerHTML = "";
    return;
  }
  target.innerHTML = course
    ? `<div class="notice section question-bank-banner"><strong>Managing the question bank for “${escapeHtml(course.title)}”</strong> · ${bank.activeQuestionCount} active of ${bank.questionCount} question${bank.questionCount === 1 ? "" : "s"} · assessment uses ${course.assessment.questionCount} ${course.assessment.randomSelection ? "randomly selected" : "fixed, in the order below"} · ${course.published ? "Published" : "Draft"}${course.readyToPublish ? "" : ` · <span class="text-warning">needs ${course.assessment.questionCount - bank.activeQuestionCount} more active question${course.assessment.questionCount - bank.activeQuestionCount === 1 ? "" : "s"} to publish</span>`} <button class="btn secondary small" type="button" data-view="courses">Back to course library</button></div>`
    : `<div class="notice section question-bank-banner"><strong>Managing “${escapeHtml(bank.name)}”</strong> · ${bank.activeQuestionCount} active of ${bank.questionCount} question${bank.questionCount === 1 ? "" : "s"} · standalone bank (not linked to a course)</div>`;
}

function questionQuery() {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(questionFilters)) {
    if (value) params.set(key === "includeArchived" ? key : key, value === true ? "true" : value);
  }
  return params.size ? `?${params}` : "";
}

function updateFilterOptions() {
  const current = {
    bank: questionFilters.bankId,
    course: questionFilters.course,
    category: questionFilters.category
  };
  const courseNames = [...new Set(banks.map((bank) => bank.courseName))].sort();
  const categories = [...new Set(banks.map((bank) => bank.category))].sort();
  setOptions("question-course-bank", courses.filter((course) => course.questionBankId).map((course) => [course.questionBankId, `${course.title}${course.archived ? " (archived)" : ""}`]), "Select a course…", current.bank);
  setOptions("question-bank-filter", banks.map((bank) => [bank.id, `${bank.name} · ${bank.courseName}`]), "All banks", current.bank);
  setOptions("question-course-filter", courseNames.map((course) => [course, course]), "All courses", current.course);
  setOptions("question-category-filter", categories.map((category) => [category, category]), "All categories", current.category);
}

function setOptions(id, items, allLabel, selected = "") {
  const select = document.getElementById(id);
  if (!select) return;
  select.innerHTML = `<option value="">${escapeHtml(allLabel)}</option>${items.map(([value, label]) => `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`).join("")}`;
  select.value = items.some(([value]) => value === selected) ? selected : "";
}

function renderQuestions(questions) {
  const target = document.querySelector("#question-bank-content");
  if (!target) return;
  const ordering = Boolean(selectedBank()) && !questionFilters.search && !questionFilters.type;
  target.innerHTML = questions.length ? `<div class="table-wrap"><table class="data-table">
    <thead><tr>${ordering ? "<th>Order</th>" : ""}<th>Question</th><th>Course / category</th><th>Type</th><th>Status</th><th>Actions</th></tr></thead>
    <tbody>${questions.map((question, index) => `<tr data-question-row="${question.id}">
      ${ordering ? `<td><div class="compact-actions order-controls"><span class="muted">${index + 1}</span><button class="btn secondary small" type="button" data-backend-action="move-question" data-id="${question.id}" data-direction="-1" aria-label="Move question ${index + 1} up" ${index === 0 ? "disabled" : ""}>↑</button><button class="btn secondary small" type="button" data-backend-action="move-question" data-id="${question.id}" data-direction="1" aria-label="Move question ${index + 1} down" ${index === questions.length - 1 ? "disabled" : ""}>↓</button></div></td>` : ""}
      <td><strong>${escapeHtml(question.prompt)}</strong><br><span class="muted">${question.options.map(escapeHtml).join(" · ")}</span></td>
      <td>${escapeHtml(question.courseName)}<br><span class="muted">${escapeHtml(question.category)} · ${escapeHtml(question.bankName)}</span></td>
      <td>${question.type === "multiple-choice" ? "Multiple choice" : "True / false"}</td>
      <td>${question.archived ? '<span class="badge expired">Archived</span>' : '<span class="badge completed">Active</span>'}</td>
      <td><div class="actions compact-actions">
        <button class="btn secondary small" data-backend-action="edit-question" data-id="${question.id}">Edit</button>
        <button class="btn secondary small" data-backend-action="duplicate-question" data-id="${question.id}">Duplicate</button>
        <button class="btn secondary small" data-backend-action="archive-question" data-id="${question.id}" data-archived="${question.archived}">${question.archived ? "Restore" : "Archive"}</button>
        <button class="btn danger small" data-backend-action="delete-question" data-id="${question.id}">Delete</button>
      </div></td>
    </tr>`).join("")}</tbody></table></div>` :
    '<div class="card empty">No questions match these filters. Add a question or import a CSV.</div>';
}

function showLoadError(elementId, error) {
  const target = document.getElementById(elementId);
  if (target) target.innerHTML = `<div class="notice error">${escapeHtml(error.message)}</div>`;
}

function bankForm() {
  showDialog("Create question bank", `<form id="bank-form" class="form-grid">
    <div class="field full"><label for="bank-name">Question bank name</label><input id="bank-name" name="name" required></div>
    <div class="field"><label for="bank-course">Training course</label><input id="bank-course" name="courseName" required></div>
    <div class="field"><label for="bank-category">Category</label><input id="bank-category" name="category" required></div>
    <div class="actions field full"><button class="btn" type="submit">Create question bank</button><button class="btn secondary" type="button" data-close-dialog>Cancel</button></div>
  </form>`);
}

function questionForm(question = null) {
  if (!banks.length) {
    announce("Create a question bank before adding questions.", true);
    bankForm();
    return;
  }
  const bankId = question?.bankId || questionFilters.bankId || banks[0].id;
  const options = question?.options || ["", "", "", ""];
  showDialog(question ? "Edit question" : "Add question", `<form id="question-form" class="form-grid" data-id="${question?.id || ""}">
    <div class="field full"><label for="question-bank">Question bank</label><select id="question-bank" name="bankId" required>${banks.map((bank) => `<option value="${bank.id}" ${bank.id === bankId ? "selected" : ""}>${escapeHtml(bank.name)} · ${escapeHtml(bank.courseName)} · ${escapeHtml(bank.category)}${bank.courseId ? " · course bank" : ""}</option>`).join("")}</select></div>
    <div class="field full"><label for="question-prompt">Question</label><textarea id="question-prompt" name="prompt" required>${escapeHtml(question?.prompt || "")}</textarea></div>
    <div class="field"><label for="question-kind">Question type</label><select id="question-kind" name="type"><option value="multiple-choice" ${question?.type !== "true-false" ? "selected" : ""}>Multiple choice</option><option value="true-false" ${question?.type === "true-false" ? "selected" : ""}>True / false</option></select></div>
    <div class="field"><label for="question-correct">Correct answer number</label><input id="question-correct" name="correctAnswer" type="number" min="1" max="6" value="${Number(question?.correctAnswer ?? 0) + 1}" required><small id="question-correct-help" class="muted">Choose the option number (1–6).</small></div>
    <div class="field full"><label for="question-options">Answer options (one per line; 2–6)</label><textarea id="question-options" name="options" rows="5">${escapeHtml(question?.type === "true-false" ? "True\nFalse" : options.join("\n"))}</textarea></div>
    <div class="field full"><label for="question-explanation">Answer explanation (optional)</label><textarea id="question-explanation" name="explanation">${escapeHtml(question?.explanation || "")}</textarea></div>
    <div class="actions field full"><button class="btn" type="submit">${question ? "Save question" : "Add question"}</button><button class="btn secondary" type="button" data-close-dialog>Cancel</button></div>
  </form>`);
  syncQuestionType();
}

function syncQuestionType() {
  const type = document.querySelector("#question-kind")?.value;
  const options = document.querySelector("#question-options");
  const answer = document.querySelector("#question-correct");
  const hint = document.querySelector("#question-correct-help");
  if (!options || !answer) return;
  if (type === "true-false") {
    options.value = "True\nFalse";
    options.disabled = true;
    answer.max = "2";
    hint.textContent = "1 = True; 2 = False.";
  } else {
    options.disabled = false;
    answer.max = "6";
    hint.textContent = "Choose the option number (1–6).";
  }
}

function testCard(test) {
  const composition = test.questionCount > 0
    ? `${test.questionCount} question${test.questionCount === 1 ? "" : "s"} · ${test.randomSelection ? "random selection" : "fixed selection"}`
    : `${test.multipleChoiceCount} multiple choice · ${test.trueFalseCount} true/false`;
  return `<article class="card test-card">
    <div class="test-card-head"><span class="badge ${test.published ? "completed" : "open"}">${test.published ? "Published" : "Draft"}</span>${test.courseId ? `<span class="badge course-badge">Course: ${escapeHtml(test.courseTitle || "")}</span>` : ""}<h2>${escapeHtml(test.title)}</h2></div>
    <p>${escapeHtml(test.description || "No description")}</p>
    <div class="meta">${composition} · ${test.passingScore}% pass · ${test.timeLimitMinutes ? `${test.timeLimitMinutes} min` : "No time limit"} · ${test.maxAttempts} attempts</div>
    <div class="actions">
      <button class="btn secondary small" data-backend-action="preview-test" data-id="${test.id}">Preview</button>
      ${test.courseId
        ? `<button class="btn secondary small" type="button" data-view="courses">Course settings</button>`
        : `<button class="btn secondary small" data-backend-action="edit-test" data-id="${test.id}">Edit</button>
      <button class="btn secondary small" data-backend-action="duplicate-test" data-id="${test.id}">Duplicate</button>`}
      <button class="btn secondary small" data-backend-action="attempts" data-id="${test.id}">Attempts</button>
      ${test.published ? "" : `<button class="btn small" data-backend-action="publish-test" data-id="${test.id}">Publish</button>`}
      ${test.courseId ? "" : `<button class="btn danger small" data-backend-action="delete-test" data-id="${test.id}">Delete</button>`}
    </div>
  </article>`;
}

export function renderTestBuilder() {
  backendUi.main.innerHTML = `
    <div class="page-head"><div><h1>Test builder</h1><p class="lead">Select question banks, set test rules, preview a random draw, and publish.</p></div><button class="btn" data-backend-action="new-test">Create test</button></div>
    <div class="notice warning">Publishing checks the live, unarchived question counts. Each attempt gets a server-selected set saved with the attempt; completed attempts retain their exact questions and scoring rules. Assessments marked “Course” are configured from the course's Assessment settings.</div>
    <div id="test-builder-content" class="grid two section"><div class="card empty">Loading tests…</div></div>`;
  loadTestBuilder().catch((error) => showLoadError("test-builder-content", error));
}

async function loadTestBuilder() {
  const [testResponse, bankResponse] = await Promise.all([apiRequest("/api/tests"), apiRequest("/api/question-banks")]);
  banks = bankResponse.banks;
  document.querySelector("#test-builder-content").innerHTML = testResponse.tests.length
    ? testResponse.tests.map(testCard).join("")
    : '<div class="card empty">No tests yet. Create a test to get started.</div>';
}

function testForm(test = null) {
  if (!banks.length) {
    announce("Create a question bank and add questions before building a test.", true);
    return;
  }
  const selected = new Set(test?.bankIds || [banks[0].id]);
  showDialog(test ? "Edit test" : "Create test", `<form id="test-form" class="form-grid" data-id="${test?.id || ""}">
    <div class="field full"><label for="test-title">Test title</label><input id="test-title" name="title" value="${escapeHtml(test?.title || "")}" required></div>
    <div class="field full"><label for="test-description">Description (optional)</label><textarea id="test-description" name="description">${escapeHtml(test?.description || "")}</textarea></div>
    <fieldset class="field full bank-choice"><legend>Question banks</legend>${banks.map((bank) => `<label class="option"><input type="checkbox" name="bankIds" value="${bank.id}" ${selected.has(bank.id) ? "checked" : ""}><span>${escapeHtml(bank.name)} · ${escapeHtml(bank.courseName)} · ${escapeHtml(bank.category)} (${bank.questionCount} questions)</span></label>`).join("")}</fieldset>
    <div class="field"><label for="test-mc-count">Multiple-choice questions</label><input id="test-mc-count" name="multipleChoiceCount" type="number" min="0" value="${test?.multipleChoiceCount ?? 0}" required></div>
    <div class="field"><label for="test-tf-count">True/false questions</label><input id="test-tf-count" name="trueFalseCount" type="number" min="0" value="${test?.trueFalseCount ?? 0}" required></div>
    <div class="field"><label for="test-passing-score">Passing score (%)</label><input id="test-passing-score" name="passingScore" type="number" min="1" max="100" value="${test?.passingScore ?? 80}" required></div>
    <div class="field"><label for="test-time-limit">Time limit in minutes (optional)</label><input id="test-time-limit" name="timeLimitMinutes" type="number" min="1" max="600" value="${test?.timeLimitMinutes ?? ""}"></div>
    <div class="field"><label for="test-max-attempts">Maximum attempts</label><input id="test-max-attempts" name="maxAttempts" type="number" min="1" max="20" value="${test?.maxAttempts ?? 3}" required></div>
    <div class="field"><label>Randomization</label><label class="option"><input name="randomizeQuestions" type="checkbox" ${test?.randomizeQuestions !== false ? "checked" : ""}><span>Randomize question order</span></label><label class="option"><input name="randomizeAnswers" type="checkbox" ${test?.randomizeAnswers !== false ? "checked" : ""}><span>Randomize multiple-choice answers</span></label></div>
    <div class="actions field full"><button class="btn" type="submit">${test ? "Save test" : "Create test draft"}</button><button class="btn secondary" type="button" data-close-dialog>Cancel</button></div>
  </form>`);
}

function testPreviewMarkup(test, questions) {
  return `<div class="notice">Admin-only preview · Correct answers are intentionally visible only in this preview.</div>
    <p><strong>${escapeHtml(test.title)}</strong> · ${test.passingScore}% passing score · ${test.maxAttempts} maximum attempts</p>
    ${questions.map((question, index) => `<fieldset class="quiz-question admin-preview-question"><legend>${index + 1}. ${escapeHtml(question.prompt)}</legend>
      ${question.options.map((option, optionIndex) => `<div class="option ${optionIndex === question.correctAnswer ? "correct-preview-answer" : ""}">${escapeHtml(option)}${optionIndex === question.correctAnswer ? " · Correct answer" : ""}</div>`).join("")}
      ${question.explanation ? `<p class="muted"><strong>Explanation:</strong> ${escapeHtml(question.explanation)}</p>` : ""}
    </fieldset>`).join("")}
    <div class="actions"><button class="btn" data-backend-action="publish-test" data-id="${test.id}">Publish test</button><button class="btn secondary" type="button" data-close-dialog>Close preview</button></div>`;
}

async function showTestPreview(testId) {
  const response = await apiRequest(`/api/tests/${testId}/preview`, { method: "POST" });
  showDialog(`Preview: ${response.test.title}`, testPreviewMarkup(response.test, response.questions), true);
}

async function showTestAttempts(testId) {
  const { attempts } = await apiRequest(`/api/tests/${testId}/attempts`);
  showDialog("Test attempt records", attempts.length ? `<div class="table-wrap"><table>
    <thead><tr><th>Started</th><th>Driver account</th><th>Score</th><th>Result</th><th>Saved questions</th></tr></thead>
    <tbody>${attempts.map((attempt) => `<tr><td>${escapeHtml(new Date(attempt.startedAt).toLocaleString())}</td><td>${escapeHtml(attempt.userId)}</td>
    <td>${attempt.score == null ? "—" : `${attempt.score}%`}</td><td>${attempt.passed == null ? escapeHtml(attempt.status) : attempt.passed ? "Passed" : "Failed"}</td>
    <td><details><summary>View snapshot</summary><p>${escapeHtml(attempt.configSnapshot.title)} · ${attempt.configSnapshot.passingScore}% passing</p>
    ${attempt.questions.map((question, index) => `<p>${index + 1}. ${escapeHtml(question.prompt)}<br><span class="muted">${escapeHtml(question.options[question.correctAnswer])} · Correct</span></p>`).join("")}</details></td></tr>`).join("")}</tbody></table></div>` : '<div class="empty">No test attempts have been submitted.</div>', true);
}

function assessmentStatus(test) {
  if (test.status === "Completed") return { text: "Passed", css: "completed" };
  if (test.status === "Failed") return { text: "Not passed", css: "failed" };
  if (test.status === "Expired") return { text: "Expired", css: "expired" };
  if (test.hasInProgress) return { text: "In progress", css: "in-progress" };
  if (!test.canStartAssessment && test.requireContentBeforeAssessment && !test.requiredContentComplete) return { text: "Training required", css: "locked" };
  if (test.overdue) return { text: "Overdue", css: "overdue" };
  return { text: `${test.attemptsRemaining} attempt${test.attemptsRemaining === 1 ? "" : "s"} remaining`, css: test.attemptsRemaining ? "open" : "expired" };
}

function assessmentCard(test) {
  const status = assessmentStatus(test);
  const locked = test.status === "Open" && !test.canStartAssessment;
  const pending = Math.max(0, test.requiredContentCount - test.completedRequiredCount);
  let detail = "";
  if (test.status === "Open" && test.requireContentBeforeAssessment && !test.requiredContentComplete) {
    detail = `<div class="notice warning assessment-lock">Complete the training material first (${pending} required item${pending === 1 ? "" : "s"} remaining). <button class="btn secondary small" type="button" data-learning-action="open" data-assignment-id="${escapeHtml(test.assignmentId)}">Open course</button></div>`;
  } else if (test.status === "Open" && !test.published) {
    detail = '<div class="notice warning assessment-lock">This assessment is not available yet.</div>';
  } else if (test.status === "Completed") {
    detail = `<p class="assessment-result passed">Passed with ${test.score}%${test.completedAt ? ` on ${new Date(test.completedAt).toLocaleDateString()}` : ""}.</p>`;
  } else if (test.status === "Failed") {
    detail = `<p class="assessment-result failed">Latest score ${test.score}% · all ${test.maxAttempts} attempt${test.maxAttempts === 1 ? "" : "s"} used.</p>`;
  } else if (test.score != null) {
    detail = `<p class="assessment-result failed">Latest score ${test.score}% · ${test.passingScore}% required.</p>`;
  }
  const button = test.status === "Open"
    ? (participantPreview
      ? `<button class="btn" type="button" disabled title="Assessments cannot be started in learner preview">${test.hasInProgress ? "Resume test" : test.attemptsUsed ? "Retake test" : "Start test"}</button>`
      : `<button class="btn" data-backend-action="start-test" data-id="${escapeHtml(test.id)}" ${locked ? "disabled" : ""}>${test.hasInProgress ? "Resume test" : test.attemptsUsed ? "Retake test" : "Start test"}</button>`)
    : `<button class="btn secondary" type="button" data-learning-action="open" data-assignment-id="${escapeHtml(test.assignmentId)}">Review course</button>`;
  return `<article class="card test-card" data-assignment-id="${escapeHtml(test.assignmentId)}" data-test-id="${escapeHtml(test.id)}">
    <span class="badge ${status.css}">${status.text}</span>
    <h2>${escapeHtml(test.title)}</h2><p>${escapeHtml(test.description || "Training assessment")}</p>
    <div class="meta">${test.courseTitle ? `${escapeHtml(test.courseTitle)} · ` : ""}${test.questionCount} question${test.questionCount === 1 ? "" : "s"} · ${test.passingScore}% to pass · ${test.timeLimitMinutes ? `${test.timeLimitMinutes} minute limit` : "No time limit"}${test.dueDate ? ` · Due ${escapeHtml(test.dueDate)}` : ""}</div>
    ${detail}
    <div class="actions">${button}</div>
  </article>`;
}

export function renderDriverTests() {
  clearInterval(driverTimer);
  backendUi.main.innerHTML = `<div class="page-head"><div><h1>My tests</h1><p class="lead">Assessments for the courses assigned to you. Each one unlocks after its training material is complete and is generated and graded by the Delgado LMS server.</p></div></div>${participantPreview ? '<div class="notice warning preview-readonly-notice">Learner preview is read-only: assessments cannot be started or submitted on this learner\'s behalf.</div>' : ""}<div id="driver-test-content"><div class="card empty">Loading your assessments…</div></div>`;
  apiRequest(`${participantApi()}/tests`).then(({ tests }) => {
    const target = document.querySelector("#driver-test-content");
    if (!target) return;
    target.innerHTML = tests.length
      ? `<div class="grid two">${tests.map(assessmentCard).join("")}</div>`
      : '<div class="card empty">No assessments have been assigned to you.</div>';
  }).catch((error) => showLoadError("driver-test-content", error));
}

async function startDriverTest(testId) {
  if (participantPreview) {
    announce("Learner preview is read-only. Assessments cannot be started.", true);
    return;
  }
  const { attempt } = await apiRequest(`${participantApi()}/tests/${testId}/attempts`, { method: "POST" });
  activeAttempt = attempt;
  showDriverAttempt();
}

function showDriverAttempt(result = null) {
  clearInterval(driverTimer);
  if (result) {
    backendUi.main.innerHTML = `<div class="page-head"><div><h1>Test result</h1><p class="lead">${escapeHtml(activeAttempt?.title || "")}</p></div></div>
      <div class="card result-card"><strong class="metric-value">${result.score}%</strong><h2>${result.passed ? "Passed" : "Not passed"}</h2><p>${result.correctCount} of ${result.questionCount} correct · Passing score ${result.passingScore}%</p><button class="btn" data-view="my-tests">Return to my tests</button></div>`;
    activeAttempt = null;
    return;
  }
  const attempt = activeAttempt;
  if (!attempt) return renderDriverTests();
  const questions = attempt.questions;
  backendUi.main.innerHTML = `<div class="page-head"><div><span class="eyebrow">DELGADO LOGISTICS · TEST IN PROGRESS</span><h1>${escapeHtml(attempt.title)}</h1></div>
      ${attempt.timeLimitMinutes ? `<div id="test-countdown" class="timer" role="timer" aria-live="polite"></div>` : ""}</div>
    <form id="driver-test-form" class="quiz-list" data-attempt-id="${attempt.id}">
      ${questions.map((question, index) => `<fieldset class="quiz-question"><legend>${index + 1}. ${escapeHtml(question.prompt)}</legend>
        ${question.options.map((option, optionIndex) => `<label class="option"><input type="radio" name="answer-${question.id}" value="${optionIndex}" required><span>${escapeHtml(option)}</span></label>`).join("")}
      </fieldset>`).join("")}
      ${attempt.acknowledgmentRequired ? '<label class="option acknowledgment"><input type="checkbox" name="acknowledged" required><span>I acknowledge that I reviewed the required training content for this course.</span></label>' : ""}
      <div class="actions"><button class="btn" type="submit">Submit test</button></div>
    </form>`;
  if (attempt.timeLimitMinutes) {
    const deadline = Date.parse(attempt.startedAt) + attempt.timeLimitMinutes * 60_000;
    const updateTimer = () => {
      const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      const clock = document.querySelector("#test-countdown");
      if (clock) clock.textContent = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")} remaining`;
      if (!remaining) {
        clearInterval(driverTimer);
        const form = document.querySelector("#driver-test-form");
        if (form) submitDriverTest(form, true);
      }
    };
    updateTimer();
    driverTimer = setInterval(updateTimer, 1000);
  }
}

function showDriverExpired(message) {
  clearInterval(driverTimer);
  activeAttempt = null;
  backendUi.main.innerHTML = `<div class="notice warning">${escapeHtml(message)}</div><button class="btn section" data-view="my-tests">Return to my tests</button>`;
}

async function submitDriverTest(form, expired = false) {
  const answers = {};
  for (const question of activeAttempt.questions) {
    const selected = form.querySelector(`[name="answer-${CSS.escape(question.id)}"]:checked`);
    if (selected) answers[question.id] = Number(selected.value);
  }
  const submit = form.querySelector('[type="submit"]');
  if (submit) submit.disabled = true;
  try {
    const { result } = await apiRequest(`${participantApi()}/attempts/${activeAttempt.id}/submit`, {
      method: "POST",
      body: { answers, acknowledged: form.querySelector("[name='acknowledged']")?.checked === true }
    });
    showDriverAttempt(result);
  } catch (error) {
    if (expired || /time limit has expired/i.test(error.message)) showDriverExpired(error.message);
    else {
      if (submit) submit.disabled = false;
      announce(error.message, true);
    }
  }
}

async function handleClick(event) {
  const button = event.target.closest("[data-backend-action]");
  if (!button) return;
  const { backendAction: action, id } = button.dataset;
  try {
    if (action === "new-bank") bankForm();
    if (action === "new-question") questionForm();
    if (action === "edit-question") {
      const question = (await apiRequest(`/api/questions?includeArchived=true`)).questions.find((item) => item.id === id);
      if (!question) throw new Error("Question not found.");
      questionForm(question);
    }
    if (action === "duplicate-question") {
      await apiRequest(`/api/questions/${id}/duplicate`, { method: "POST" });
      announce("Question duplicated.");
      await loadQuestionBank();
    }
    if (action === "archive-question") {
      await apiRequest(`/api/questions/${id}/archive`, { method: "POST", body: { archived: button.dataset.archived !== "true" } });
      announce(button.dataset.archived === "true" ? "Question restored." : "Question archived.");
      await loadQuestionBank();
    }
    if (action === "move-question") {
      const rows = [...document.querySelectorAll("#question-bank-content tr[data-question-row]")].map((row) => row.dataset.questionRow);
      const from = rows.indexOf(id);
      const to = from + Number(button.dataset.direction);
      if (from < 0 || to < 0 || to >= rows.length) return;
      [rows[from], rows[to]] = [rows[to], rows[from]];
      await apiRequest(`/api/question-banks/${questionFilters.bankId}/order`, { method: "PATCH", body: { questionIds: rows } });
      await loadQuestionBank();
    }
    if (action === "delete-question" && window.confirm("Permanently delete this question? Completed test attempts keep their saved snapshot.")) {
      await apiRequest(`/api/questions/${id}`, { method: "DELETE" });
      announce("Question deleted.");
      await loadQuestionBank();
    }
    if (action === "new-test") {
      const { banks: availableBanks } = await apiRequest("/api/question-banks");
      banks = availableBanks;
      testForm();
    }
    if (action === "edit-test" || action === "duplicate-test") {
      const { tests } = await apiRequest("/api/tests");
      const selectedTest = tests.find((test) => test.id === id);
      if (!selectedTest) throw new Error("Test not found.");
      if (action === "edit-test") testForm(selectedTest);
      else {
        await apiRequest(`/api/tests/${id}/duplicate`, { method: "POST" });
        announce("Test duplicated as an unpublished draft.");
        await loadTestBuilder();
      }
    }
    if (action === "preview-test") await showTestPreview(id);
    if (action === "publish-test") {
      const { test } = await apiRequest(`/api/tests/${id}/publish`, { method: "POST" });
      backendUi.dialog.close();
      announce(`"${test.title}" is published.`);
      await loadTestBuilder();
    }
    if (action === "delete-test" && window.confirm("Delete this test? Existing completion records and snapshots will be retained.")) {
      await apiRequest(`/api/tests/${id}`, { method: "DELETE" });
      announce("Test deleted.");
      await loadTestBuilder();
    }
    if (action === "attempts") await showTestAttempts(id);
    if (action === "start-test") await startDriverTest(id);
  } catch (error) {
    announce(error.message, true);
  }
}

async function handleSubmit(event) {
  const form = event.target;
  if (form.id === "bank-form") {
    event.preventDefault();
    try {
      await apiRequest("/api/question-banks", { method: "POST", body: Object.fromEntries(new FormData(form)) });
      backendUi.dialog.close();
      announce("Question bank created.");
      await loadQuestionBank();
    } catch (error) {
      announce(error.message, true);
    }
  }
  if (form.id === "question-form") {
    event.preventDefault();
    const data = new FormData(form);
    const type = data.get("type");
    const input = {
      prompt: data.get("prompt"),
      type,
      options: type === "true-false" ? ["True", "False"] : String(data.get("options")).split("\n").map((option) => option.trim()).filter(Boolean),
      correctAnswer: Number(data.get("correctAnswer")) - 1,
      explanation: data.get("explanation")
    };
    try {
      if (form.dataset.id) await apiRequest(`/api/questions/${form.dataset.id}`, { method: "PATCH", body: input });
      else await apiRequest(`/api/question-banks/${data.get("bankId")}/questions`, { method: "POST", body: input });
      backendUi.dialog.close();
      announce(form.dataset.id ? "Question updated." : "Question added.");
      await loadQuestionBank();
    } catch (error) {
      announce(error.message, true);
    }
  }
  if (form.id === "test-form") {
    event.preventDefault();
    const data = new FormData(form);
    const input = {
      title: data.get("title"),
      description: data.get("description"),
      bankIds: data.getAll("bankIds"),
      multipleChoiceCount: data.get("multipleChoiceCount"),
      trueFalseCount: data.get("trueFalseCount"),
      passingScore: data.get("passingScore"),
      timeLimitMinutes: data.get("timeLimitMinutes") || null,
      maxAttempts: data.get("maxAttempts"),
      randomizeQuestions: form.elements.randomizeQuestions.checked,
      randomizeAnswers: form.elements.randomizeAnswers.checked
    };
    try {
      await apiRequest(form.dataset.id ? `/api/tests/${form.dataset.id}` : "/api/tests", {
        method: form.dataset.id ? "PATCH" : "POST",
        body: input
      });
      backendUi.dialog.close();
      announce(form.dataset.id ? "Test saved as a draft. Preview it before publishing." : "Test draft created. Preview it before publishing.");
      await loadTestBuilder();
    } catch (error) {
      announce(error.message, true);
    }
  }
  if (form.id === "driver-test-form") {
    event.preventDefault();
    await submitDriverTest(form);
  }
}

function handleChange(event) {
  if (event.target.id === "question-kind") syncQuestionType();
  if (event.target.id === "question-course-bank") {
    focusQuestionBank(event.target.value);
    loadQuestionBank().catch((error) => showLoadError("question-bank-content", error));
    return;
  }
  const filterIds = {
    "question-bank-filter": "bankId",
    "question-course-filter": "course",
    "question-category-filter": "category",
    "question-type-filter": "type"
  };
  if (filterIds[event.target.id]) {
    questionFilters[filterIds[event.target.id]] = event.target.value;
    loadQuestionBank().catch((error) => showLoadError("question-bank-content", error));
  }
  if (event.target.id === "question-archived-filter") {
    questionFilters.includeArchived = event.target.checked;
    loadQuestionBank().catch((error) => showLoadError("question-bank-content", error));
  }
  if (event.target.id === "question-import" && event.target.files?.[0]) {
    const file = event.target.files[0];
    const bankId = document.querySelector("#question-bank-filter")?.value || banks[0]?.id;
    if (!bankId) {
      announce("Create a question bank before importing questions.", true);
      return;
    }
    file.text().then(async (csv) => {
      const result = await apiRequest(`/api/question-banks/${bankId}/import`, { method: "POST", body: { csv } });
      announce(`${result.imported} questions imported.`);
      await loadQuestionBank();
    }).catch((error) => announce(error.message, true)).finally(() => { event.target.value = ""; });
  }
}

function handleInput(event) {
  if (event.target.id !== "question-search") return;
  clearTimeout(handleInput.timer);
  handleInput.timer = setTimeout(() => {
    questionFilters.search = event.target.value.trim();
    loadQuestionBank().catch((error) => showLoadError("question-bank-content", error));
  }, 220);
}
