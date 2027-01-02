import * as pdfjs from "./vendor/pdf.mjs";
import {
  STORAGE_KEY,
  assignmentStatus,
  courseProgress,
  createAssignment,
  createCourse,
  createBulkAssignments,
  createDriver,
  createOfficeEmployee,
  createOfficeEmployeeAssignment,
  createBulkOfficeAssignments,
  createInitialState,
  exportCsv,
  filterReportAssignments,
  loadState,
  requiredContentComplete,
  saveState,
  submitAttempt,
  updateCourse,
  updateContentProgress,
  updateDriver,
  updateOfficeEmployee,
  deactivateOfficeEmployee,
  reactivateOfficeEmployee,
  deleteOfficeEmployee,
  officeEmployeeDashboard,
  deleteAssignment,
  deleteCourse,
  deleteDriver,
  normalizePhone,
  formatPhone,
  normalizeHireDate,
  formatHireDate,
  summarizePersonnel
} from "./model.js?v=20261219";
import { clearFiles, deleteFile, getFile, storeFile } from "./storage.js?v=20261216";
import {
  apiRequest,
  configureBackendUi,
  focusQuestionBank,
  renderDriverTests,
  renderQuestionBank,
  renderTestBuilder,
  setBackendApiVersion,
  setParticipantPreview,
  setParticipantRole
} from "./backend.js?v=20261229";
import { initializeSessionManager, getSessionManager, destroySessionManager } from "./session-manager.js?v=20261217";
import { AuditLogger } from "./audit-logger.js?v=20261217";
import {
  renderLearnerPortal,
  setupDashboardHandlers
} from "./dashboard-ui.js?v=20261229";
import {
  activeCourse,
  configureLearningUi,
  loadMyCourses,
  openCourse
} from "./learning.js?v=20261229";
import { certificateListMarkup } from "./certificate.js?v=20261220";
import {
  achievementStripMarkup,
  configureAchievementsUi,
  loadAchievements,
  renderAchievementsPage
} from "./achievements.js?v=20261229";
import { configureChallengeAdminUi, renderChallengeAdmin } from "./challenges-admin.js?v=20261229";

pdfjs.GlobalWorkerOptions.workerSrc = "./assets/vendor/pdf.worker.mjs";

const main = document.querySelector("#main");
const nav = document.querySelector("#nav");
const dropdownNav = document.querySelector("#dropdown-nav");
const breadcrumb = document.querySelector("#breadcrumb");
const roleSelect = document.querySelector("#role");
const dialog = document.querySelector("#dialog");
const toast = document.querySelector("#toast");
const navToggle = document.querySelector("#nav-toggle");
const sidebarBrandToggle = document.querySelector("#sidebar-brand-toggle");
const sidebar = document.querySelector("#sidebar");
const shell = document.querySelector(".shell");

let state = loadState(localStorage);
let view = "dashboard";
let selectedRole = "admin";
let backendMode = false;
let backendAuthMode = "local";
let cognitoMfaEnrollmentEnabled = false;
let signOutInProgress = false;
let backendUser = null;
let personalWorkspace = false;
// Developer "View as learner": the server-issued preview (learner details + expiry). While set, the shell
// renders the selected learner's portal read-only; the Developer's own session and identity are unchanged.
let learnerPreview = null;
let previewTimer;
const hasStaffAccess = () => ["admin", "developer"].includes(backendUser?.staffAccess);
const isStaffWorkspace = () => backendMode && hasStaffAccess() && !personalWorkspace && !learnerPreview;
const isDeveloperWorkspace = () => isStaffWorkspace() && backendUser?.staffAccess === "developer";
const canSwitchWorkspace = () => hasStaffAccess() && backendUser?.role === "office_employee" && !learnerPreview;
// The person whose learner portal is on screen: the previewed learner, otherwise the signed-in user.
const portalUser = () => (learnerPreview ? { ...learnerPreview.learner, staffAccess: "none" } : backendUser);
// Supplied by the authentication system so sign-out returns to the branded login page
let onAuthenticationRequired = null;
let toastTimer;
let activeAssignmentId = "";
let previewCourseId = "";
let previewProgress = {};
let activePdf = null;
let activePdfPage = 1;
let activePptx = null;
let activePptxSlide = 0;
let activeContentId = "";
let courseDraftContent = [];
let courseDraftFiles = new Map();
let reportFilters = { driverId: "all", courseId: "all", status: "all" };

// Two navigation surfaces share one role-based item list and are never open at the same time:
//  - desktop (> 1100px): the blue sidebar expands as an overlay (hover / click / keyboard);
//  - compact (<= 1100px, tablets and phones): the white dropdown under the brand button in the top bar.
// At compact widths the sidebar is removed from the layout entirely (display: none), so it can never open.
function isCompactNavigation() {
  return window.matchMedia("(max-width: 1100px)").matches;
}

function setNavigationOpen(open) {
  if (!sidebarBrandToggle) return;
  const expanded = Boolean(open) && !isCompactNavigation();
  sidebar.classList.toggle("is-open", expanded);
  shell.classList.toggle("sidebar-open", expanded);
  sidebarBrandToggle.setAttribute("aria-expanded", String(expanded));
  if (expanded) setDropdownOpen(false);
}

function setDropdownOpen(open) {
  if (!dropdownNav || !navToggle) return;
  const expanded = Boolean(open) && isCompactNavigation();
  dropdownNav.classList.toggle("is-open", expanded);
  navToggle.setAttribute("aria-expanded", String(expanded));
  if (expanded) {
    fitDropdownToViewport();
    setNavigationOpen(false);
  } else {
    dropdownNav.style.maxHeight = "";
    dropdownNav.style.maxWidth = "";
  }
}

function closeAllNavigation() {
  setNavigationOpen(false);
  setDropdownOpen(false);
}

function closeDesktopNavigationWhenOutside() {
  if (isCompactNavigation()) return;
  if (sidebar.contains(document.activeElement) && document.activeElement !== sidebarBrandToggle) {
    sidebarBrandToggle.focus({ preventScroll: true });
  }
  setNavigationOpen(false);
}

const adminViews = [
  ["dashboard", "Dashboard"],
  ["courses", "Course library"],
  ["drivers", "Drivers"],
  ["office-employees", "Office Employees"],
  ["assignments", "Assignments"],
  ["reports", "Reports"],
  ["notifications", "Notifications"],
  ["audit-log", "Audit log"],
  ["integrations", "Integrations"]
];

// Icon mapping for navigation items
const navigationIcons = {
  "dashboard": "📊",
  "courses": "📚",
  "drivers": "👥",
  "office-employees": "👔",
  "assignments": "✓",
  "reports": "📋",
  "notifications": "🔔",
  "audit-log": "🔍",
  "integrations": "⚙️",
  "my-training": "📚",
  "my-tests": "📝",
  "certificate": "🏆",
  "achievements": "🏅",
  "challenges": "◆",
  "question-bank": "❓",
  "test-builder": "🔨",
  "accounts": "🔐",
  "developer-tools": "🛠",
  "system-settings": "⚙",
  "personal-workspace": "📚",
  "staff-workspace": "↔",
  "security-settings": "🔒"
};

// The copyright year is taken from the clock at load time, so the notice never goes stale.
const copyrightYear = document.querySelector("#copyright-year");
if (copyrightYear) copyrightYear.textContent = String(new Date().getFullYear());

configureBackendUi({ main, dialog, toast });
configureLearningUi({
  main,
  toast,
  readOnly: () => Boolean(learnerPreview),
  onOpen: () => {
    view = "my-course";
    renderNav();
    window.scrollTo({ top: 0, behavior: "smooth" });
  },
  onReturn: () => setView("dashboard")
});
configureAchievementsUi({ main, toast, readOnly: () => Boolean(learnerPreview), onViewAchievements: () => setView("achievements") });
configureChallengeAdminUi({ main, toast });

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function emailLink(email) {
  const value = String(email || "").trim();
  return value
    ? `<a href="mailto:${escapeHtml(value)}">${escapeHtml(value)}</a>`
    : "<span class=\"muted\">—</span>";
}

function phoneText(phone) {
  const value = formatPhone(phone);
  return value ? escapeHtml(value) : "<span class=\"muted\">—</span>";
}

function formatDate(value) {
  if (!value) return "—";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(`${value}T00:00:00`));
}

function courseFor(id) {
  return state.courses.find((course) => course.id === id);
}

function driverFor(id) {
  return state.drivers.find((driver) => driver.id === id);
}

function assignmentFor(id) {
  return state.assignments.find((assignment) => assignment.id === id);
}

function persist() {
  saveState(localStorage, state);
}

function notify(message) {
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 3200);
}

function setView(nextView) {
  if (backendMode && ["personal-workspace", "staff-workspace"].includes(nextView)) {
    if (!canSwitchWorkspace()) return;
    personalWorkspace = nextView === "personal-workspace";
    if (dialog.open) dialog.close();
    dialog.innerHTML = "";
    nextView = "dashboard";
  }
  view = nextView;
  render();
  main.focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function renderRoleOptions() {
  if (backendMode) {
    roleSelect.hidden = true;
    document.querySelector("#backend-logout").hidden = !backendUser;
    renderProfileAvatar(learnerPreview ? backendUser.staffAccess : isStaffWorkspace() ? backendUser.staffAccess : backendUser?.role || null);
    document.querySelector(".workspace").innerHTML = backendUser
      ? `<span class="status-dot"></span> ${learnerPreview
        ? `Developer · previewing ${escapeHtml(learnerPreview.learner.displayName || learnerPreview.learner.email)}`
        : `${escapeHtml(isDeveloperWorkspace() ? "Developer" : isStaffWorkspace() ? "Administrator" : backendUser.role === "office_employee" ? "Office employee" : "Driver")} account`}`
      : '<span class="status-dot"></span> Sign-in required';
    document.querySelector(".footer-note").textContent = backendUser
      ? "Delgado Logistics LMS · Authenticated backend · Server-managed test records"
      : "Delgado Logistics LMS · Sign in required";
    document.querySelector("#reset").hidden = true;
    return;
  }
  roleSelect.hidden = false;
  document.querySelector("#backend-logout").hidden = true;
  document.querySelector("#reset").hidden = false;
  renderProfileAvatar(selectedRole === "admin" ? "admin" : state.officeEmployees?.some((employee) => employee.id === selectedRole) ? "office_employee" : "driver");
  roleSelect.innerHTML = [
    '<option value="admin">Admin demo view</option>',
    ...state.drivers.map((driver) => `<option value="${escapeHtml(driver.id)}">${escapeHtml(driver.name)} (driver)</option>`),
    ...state.officeEmployees.map((employee) => `<option value="${escapeHtml(employee.id)}">${escapeHtml(employee.firstName)} ${escapeHtml(employee.lastName)} (office employee)</option>`)
  ].join("");
  roleSelect.value = selectedRole;
}

// Role-specific profile icons shown in the circular indicator in the top bar
const PROFILE_ICONS = {
  admin: {
    label: "Administrator",
    svg: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="9" cy="7.5" r="3.5"/><path d="M2.5 20v-1.2c0-3 2.6-5.3 6.5-5.3 1 0 1.9.1 2.7.4"/><path d="M17.5 11.5l4 1.6v3.2c0 2.6-1.7 4.4-4 5.2-2.3-.8-4-2.6-4-5.2v-3.2z"/><path d="M15.8 16.3l1.3 1.3 2.3-2.4"/></svg>'
  },
  developer: {
    label: "Developer",
    svg: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m7 6-5 6 5 6m10-12 5 6-5 6m-3-15-4 18"/></svg>'
  },
  driver: {
    label: "Driver",
    svg: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 7.5h10.5v8H3z"/><path d="M13.5 10.5h3.6l3.4 3.2v1.8h-7"/><circle cx="7" cy="17" r="1.8"/><circle cx="17" cy="17" r="1.8"/></svg>'
  },
  office_employee: {
    label: "Office Employee",
    svg: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="3" y="7.5" width="18" height="12" rx="2"/><path d="M9 7.5V5.5a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 5.5v2"/><path d="M3 12.5h18"/><path d="M11 12.5v2h2v-2"/></svg>'
  }
};

function renderProfileAvatar(role) {
  const avatar = document.querySelector("#profile-avatar");
  if (!avatar) return;
  const icon = PROFILE_ICONS[role];
  if (!icon) {
    avatar.hidden = true;
    avatar.innerHTML = "";
    return;
  }
  const label = `${icon.label} account`;
  avatar.hidden = false;
  avatar.dataset.role = role;
  avatar.setAttribute("aria-label", label);
  avatar.setAttribute("title", label);
  avatar.innerHTML = icon.svg;
}

// Driver and office employee portals share one menu: My training, My tests, My certificates, My achievements.
const participantViews = (trainingLabel) => [["dashboard", trainingLabel], ["my-tests", "My tests"], ["certificate", "My certificates"], ["achievements", "My achievements"]];
const PARTICIPANT_TAB_VIEWS = ["dashboard", "my-tests", "certificate", "achievements"];

function isParticipantNavigation() {
  return backendMode ? !isStaffWorkspace() : selectedRole !== "admin";
}

// The participant dashboard is "My training", so it uses the training icon rather than the admin chart.
function navigationIcon(id) {
  if (id === "dashboard" && isParticipantNavigation()) return navigationIcons["my-training"];
  return navigationIcons[id] || "•";
}

function availableViews() {
  if (!backendMode) return selectedRole === "admin" ? adminViews : [["dashboard", "My training"], ["certificate", "My certificates"]];
  if (backendUser?.mfaSetupRequired) return [["security-settings", "Security Settings"]];
  // A learner preview shows exactly the learner's three destinations; Developer tools return on exit.
  if (learnerPreview) return participantViews(learnerPreview.learner.role === "office_employee" ? "My office training" : "My training");
  if (isStaffWorkspace()) {
    const items = isDeveloperWorkspace()
      ? [...adminViews, ["challenges", "Monthly challenges"], ["question-bank", "Question bank"], ["test-builder", "Test builder"], ["accounts", "Account management"], ["developer-tools", "Developer tools"], ["system-settings", "System settings"]]
      : [...adminViews.filter(([id]) => ["dashboard", "drivers", "office-employees", "assignments", "reports"].includes(id)), ["challenges", "Monthly challenges"]];
    if (canSwitchWorkspace()) items.push(["personal-workspace", "My office training"]);
    if (cognitoMfaEnrollmentEnabled) items.push(["security-settings", "Security Settings"]);
    return items;
  }
  const items = participantViews(backendUser?.role === "office_employee" ? "My office training" : "My training");
  if (canSwitchWorkspace()) items.push(["staff-workspace", "Administrator workspace"]);
  if (cognitoMfaEnrollmentEnabled) items.push(["security-settings", "Security Settings"]);
  return items;
}

function renderNav() {
  const items = availableViews();
  nav.innerHTML = items.map(([id, label]) =>
    `<button class="nav-btn ${view === id ? "active" : ""}" data-view="${id}"><span class="nav-icon" aria-hidden="true">${navigationIcon(id)}</span><span class="nav-label">${label}</span></button>`
  ).join("");
  breadcrumb.textContent = items.find(([id]) => id === view)?.[1] || "Training";
  
  // Also render the dropdown menu
  renderDropdownNav(items);
  renderMobileNav(items);
}

// Phones: drivers and office employees get a thumb-reachable tab bar for their four destinations. The
// admin workspace has too many destinations for a tab bar and keeps the dropdown only.
const mobileNav = document.querySelector("#mobile-nav");
function renderMobileNav(items) {
  if (!mobileNav) return;
  const tabs = isParticipantNavigation() && !backendUser?.mfaSetupRequired
    ? items.filter(([id]) => PARTICIPANT_TAB_VIEWS.includes(id))
    : [];
  const activeView = view === "my-course" ? "dashboard" : view;
  mobileNav.innerHTML = tabs.map(([id, label]) =>
    `<button class="mobile-nav-item ${activeView === id ? "active" : ""}" type="button" data-view="${id}" ${activeView === id ? 'aria-current="page"' : ""}><span class="mobile-nav-icon" aria-hidden="true">${navigationIcon(id)}</span><span class="mobile-nav-label">${label}</span></button>`
  ).join("");
  mobileNav.hidden = !tabs.length;
  document.body.classList.toggle("has-mobile-nav", tabs.length > 0);
}

function renderDropdownNav(items) {
  if (!dropdownNav) return;
  dropdownNav.innerHTML = items.map(([id, label]) =>
    `<button class="dropdown-menu-item ${view === id ? "active" : ""}" data-view="${id}"><span class="dropdown-icon" aria-hidden="true">${navigationIcon(id)}</span><span class="dropdown-label">${label}</span></button>`
  ).join("");
}

function metric(label, value, note) {
  return `<article class="card metric"><span class="metric-label">${label}</span><strong class="metric-value">${value}</strong><span class="metric-note">${note}</span></article>`;
}

function statusBadge(assignment) {
  const status = assignmentStatus(assignment);
  return `<span class="badge ${status.toLowerCase().replaceAll(" ", "-")}">${status}</span>`;
}

function calculateAdminDashboardStats() {
  // Prototype mode mirrors the server rules: counts come from the same records as the Drivers and Office
  // Employees pages, one person per employee ID, with inactive personnel excluded from Active Users.
  const drivers = summarizePersonnel(state.drivers);
  const officeEmployees = summarizePersonnel(state.officeEmployees || []);
  const activeCourses = state.courses.filter((course) => !course.archived).length;
  const archivedCourses = state.courses.filter((course) => course.archived).length;
  
  const pendingAssignments = state.assignments.filter((item) => item.status !== "Completed").length;
  const overdueAssignments = state.assignments.filter((item) => assignmentStatus(item) === "Overdue").length;
  
  const completed = state.assignments.filter((item) => item.status === "Completed").length;
  const completionRate = state.assignments.length ? Math.round(completed / state.assignments.length * 100) : 0;
  
  return {
    activeUsers: drivers.active + officeEmployees.active,
    drivers: drivers.active,
    officeEmployees: officeEmployees.active,
    inactiveDrivers: drivers.inactive,
    inactiveOfficeEmployees: officeEmployees.inactive,
    totalDrivers: drivers.total,
    totalOfficeEmployees: officeEmployees.total,
    totalCourses: state.courses.length,
    activeCourses: activeCourses,
    archivedCourses: archivedCourses,
    pendingAssignments: pendingAssignments,
    overdueAssignments: overdueAssignments,
    completionRate: completionRate
  };
}

// The dashboard re-reads its numbers whenever a personnel record changes (any page, any tab) or the admin
// returns to the tab, so the Active Users card never lags behind the Drivers / Office Employees pages.
const PERSONNEL_CHANGED_EVENT = "delgado:personnel-changed";
const PERSONNEL_SYNC_KEY = "delgado-lms-personnel-changed";
let dashboardRefreshPending = false;

function notifyPersonnelChanged() {
  document.dispatchEvent(new CustomEvent(PERSONNEL_CHANGED_EVENT));
  try { localStorage.setItem(PERSONNEL_SYNC_KEY, String(Date.now())); } catch { /* storage unavailable */ }
}

function refreshDashboardIfVisible() {
  const isAdminDashboard = view === "dashboard" && (backendMode ? isStaffWorkspace() : selectedRole === "admin");
  if (!isAdminDashboard || dashboardRefreshPending) return;
  dashboardRefreshPending = true;
  queueMicrotask(() => {
    dashboardRefreshPending = false;
    if (backendMode) refreshBackendAdminDashboard();
    else renderAdminDashboardUI();
  });
}

document.addEventListener(PERSONNEL_CHANGED_EVENT, refreshDashboardIfVisible);
window.addEventListener("storage", (event) => { if (event.key === PERSONNEL_SYNC_KEY) refreshDashboardIfVisible(); });
window.addEventListener("focus", () => { if (backendMode) refreshDashboardIfVisible(); });
document.addEventListener("visibilitychange", () => { if (backendMode && document.visibilityState === "visible") refreshDashboardIfVisible(); });

// Authenticated mode: statistics and activity come from the server, the same records as the Course library.
async function renderBackendAdminDashboard() {
  main.innerHTML = '<div class="card empty">Loading dashboard…</div>';
  try {
    const { stats } = await apiRequest("/api/admin/dashboard");
    if (view !== "dashboard" || !isStaffWorkspace()) return;
    renderAdminDashboardUI(stats, stats.recentActivity);
  } catch (error) {
    main.innerHTML = `<div class="notice error">${escapeHtml(error.message)}</div>`;
  }
}

// Re-fetch without blanking the page so the counts update in place.
async function refreshBackendAdminDashboard() {
  try {
    const { stats } = await apiRequest("/api/admin/dashboard");
    if (view !== "dashboard" || !isStaffWorkspace()) return;
    renderAdminDashboardUI(stats, stats.recentActivity);
  } catch {
    /* keep the current dashboard; the next navigation reloads it */
  }
}

function activeUsersDetail(stats) {
  const inactive = (stats.inactiveDrivers || 0) + (stats.inactiveOfficeEmployees || 0);
  const summary = `${stats.drivers} driver${stats.drivers === 1 ? "" : "s"}, ${stats.officeEmployees} office staff`;
  return inactive ? `${summary} · ${inactive} inactive not counted` : summary;
}

function renderActivityList(activity) {
  if (!activity.length) return '<p class="text-muted">No activity recorded yet.</p>';
  return activity.slice(0, 10).map((item) => {
    const when = new Date(item.at);
    // Server items arrive with a resolved detail (people, not ids); prototype items carry a plain detail string.
    const who = item.detail || (item.subject ? `${item.actor || ""} · ${item.subject}` : item.actor || "");
    const rawRecord = item.affectedRecord || "";
    return `
      <article class="activity-item" ${item.action ? `data-action="${escapeHtml(item.action)}"` : ""} ${item.id ? `data-activity-id="${escapeHtml(item.id)}"` : ""}>
        <time class="activity-time" datetime="${escapeHtml(Number.isNaN(when.getTime()) ? "" : when.toISOString())}">${escapeHtml(Number.isNaN(when.getTime()) ? String(item.at || "") : when.toLocaleString())}</time>
        <div class="activity-action">${escapeHtml(item.description || describeActivityLabel(item.action))}</div>
        <div class="activity-detail" ${rawRecord ? `title="${escapeHtml(`Record: ${rawRecord}`)}" data-record="${escapeHtml(rawRecord)}"` : ""}>${escapeHtml(who || "—")}</div>
      </article>`;
  }).join("");
}

// Client-side fallback for prototype activity items that carry only an event code.
function describeActivityLabel(action) {
  const raw = String(action || "").trim();
  if (!raw) return "Activity recorded";
  const known = { user_login: "User logged in", user_logout: "User logged out", inactivity_timeout: "User logged out after inactivity", inactivity_logout: "User logged out after inactivity" };
  if (known[raw]) return known[raw];
  if (/^[a-z0-9]+(_[a-z0-9]+)+$/.test(raw)) {
    const words = raw.replaceAll("_", " ");
    return words.charAt(0).toUpperCase() + words.slice(1);
  }
  return raw;
}

function renderAdminDashboardUI(stats = calculateAdminDashboardStats(), activity = state.activity) {
  
  // Build HTML directly without awaiting async function
  const html = `
    <div class="dashboard-header">
      <div class="dashboard-title">
        <h1>${isDeveloperWorkspace() ? "Developer" : "Administrator"} Dashboard</h1>
        <p class="lead">Fleet Training & Compliance Management</p>
      </div>
      <div class="dashboard-actions">
        <button class="btn secondary" id="admin-action-users">Manage Users</button>
        <button class="btn" id="admin-action-reports">View Reports</button>
      </div>
    </div>

    <div class="dashboard-grid">
      <div class="stat-card">
        <div class="stat-icon">👥</div>
        <div class="stat-content">
          <h3>Active Users</h3>
          <div class="stat-value">${stats.activeUsers}</div>
          <p class="stat-detail">${escapeHtml(activeUsersDetail(stats))}</p>
        </div>
      </div>

      <div class="stat-card">
        <div class="stat-icon">📚</div>
        <div class="stat-content">
          <h3>Courses</h3>
          <div class="stat-value">${stats.totalCourses}</div>
          <p class="stat-detail">${stats.activeCourses} active, ${stats.archivedCourses} archived</p>
        </div>
      </div>

      <div class="stat-card">
        <div class="stat-icon">📋</div>
        <div class="stat-content">
          <h3>Pending Assignments</h3>
          <div class="stat-value">${stats.pendingAssignments}</div>
          <p class="stat-detail">${stats.overdueAssignments} overdue</p>
        </div>
      </div>

      <div class="stat-card">
        <div class="stat-icon">✅</div>
        <div class="stat-content">
          <h3>Completion Rate</h3>
          <div class="stat-value">${stats.completionRate}%</div>
          <p class="stat-detail">Last 30 days</p>
        </div>
      </div>
    </div>

    <div class="dashboard-sections">
      <div class="section">
        <h2>Quick Actions</h2>
        <div class="actions-grid">
          ${(!backendMode || isDeveloperWorkspace()) ? `<button class="action-card" id="admin-action-create-course">
            <span class="action-icon">📖</span>
            <span class="action-label">Create Course</span>
          </button>` : ""}
          <button class="action-card" id="admin-action-assign-training">
            <span class="action-icon">🎯</span>
            <span class="action-label">Assign Training</span>
          </button>
          <button class="action-card" id="admin-action-view-reports">
            <span class="action-icon">📊</span>
            <span class="action-label">View Reports</span>
          </button>
          <button class="action-card" id="admin-action-manage-users">
            <span class="action-icon">👤</span>
            <span class="action-label">Manage Users</span>
          </button>
          ${(!backendMode || isDeveloperWorkspace()) ? `<button class="action-card" id="admin-action-audit-log">
            <span class="action-icon">🔍</span>
            <span class="action-label">Audit Log</span>
          </button>` : ""}
          ${(!backendMode || isDeveloperWorkspace()) ? `<button class="action-card" id="admin-action-question-bank">
            <span class="action-icon">❓</span>
            <span class="action-label">Question Bank</span>
          </button>` : ""}
        </div>
      </div>

      ${(!backendMode || isDeveloperWorkspace()) ? `<div class="section">
        <h2>Recent Activity</h2>
        <div id="admin-recent-activity" class="activity-list">
          <p class="text-muted">Loading activity...</p>
        </div>
      </div>` : ""}
    </div>
  `;
  
  main.innerHTML = html;
  
  // Setup event handlers for dashboard buttons
  setupDashboardHandlers({
    onAdminUsers: () => setView(backendMode && isDeveloperWorkspace() ? "accounts" : "drivers"),
    onAdminReports: () => setView("reports"),
    onCreateCourse: () => (backendMode ? startBackendCourseBuilder() : courseForm()),
    onAssignTraining: () => setView("assignments"),
    onViewReports: () => setView("reports"),
    onManageUsers: () => setView(backendMode && isDeveloperWorkspace() ? "accounts" : "drivers"),
    onAuditLog: () => setView("audit-log"),
    onQuestionBank: () => setView("question-bank")
  });
  
  // Populate recent activity
  const activityList = document.getElementById("admin-recent-activity");
  if (activityList) activityList.innerHTML = renderActivityList(activity || []);
}

function renderDashboard() {
  if (backendMode && backendUser && !isStaffWorkspace()) return renderBackendPortal();
  if (selectedRole !== "admin") {
    if (state.officeEmployees?.some((employee) => employee.id === selectedRole)) return renderOfficeEmployeeDashboard();
    return renderDriverDashboard();
  }
  
  // Use new dashboard UI for admin
  if (backendMode) return renderBackendAdminDashboard();
  renderAdminDashboardUI();
}

// Authenticated driver / office employee portal: every course assigned to the signed-in employee, read
// from the server with saved progress, scores, completion status, and the last saved resume position.
async function renderBackendPortal() {
  const user = portalUser();
  const preview = learnerPreview;
  main.innerHTML = '<div class="card empty">Loading your training portal…</div>';
  let courses = [];
  let loadError = null;
  let achievements = null;
  let achievementsError = null;
  // Achievements load alongside the courses; a gamification failure never hides the training portal.
  const achievementsRequest = loadAchievements().then((data) => { achievements = data; }, (error) => { achievementsError = error; });
  try {
    courses = await loadMyCourses();
  } catch (error) {
    loadError = error;
  }
  await achievementsRequest;
  if (learnerPreview !== preview || (!preview && backendUser !== user) || view !== "dashboard" || isStaffWorkspace()) return;
  try {
    main.innerHTML = renderLearnerPortal(user, { courses, loadError, achievementsMarkup: loadError ? "" : achievementStripMarkup(achievements, { loadError: achievementsError }) });
  } catch (error) {
    main.innerHTML = `<div class="notice error">The training portal could not be displayed: ${escapeHtml(error.message)}</div>`;
    return;
  }
  setupDashboardHandlers({});
}

function renderDriverDashboard() {
  const driver = driverFor(selectedRole);
  const assignments = state.assignments.filter((item) => item.driverId === selectedRole);
  const completed = assignments.filter((item) => item.status === "Completed").length;
  const overdue = assignments.filter((item) => assignmentStatus(item) === "Overdue").length;
  
  // Calculate driver stats for dashboard UI
  const dueThisWeek = assignments.filter((item) => {
    const daysUntilDue = (new Date(item.dueDate) - Date.now()) / (1000 * 60 * 60 * 24);
    return daysUntilDue >= 0 && daysUntilDue <= 7;
  }).length;
  
  const stats = {
    assignedCourses: assignments.length,
    completedCourses: completed,
    dueThisWeek: dueThisWeek,
    overdue: overdue,
    completionPercentage: assignments.length ? Math.round(completed / assignments.length * 100) : 0,
    certificates: state.assignments.filter((item) => item.driverId === selectedRole && item.status === "Completed").length
  };
  
  // For now, keep the existing UI since the dashboard-ui components are designed for different layout
  main.innerHTML = `
    <div class="page-head">
      <div><h1>Welcome, ${escapeHtml(driver?.name || "Driver")}</h1><p class="lead">Complete required content before the assessment. Progress is saved in this browser.</p></div>
    </div>
    <div class="grid cards">
      ${metric("Assigned", assignments.length, "Current demo assignments")}
      ${metric("Completed", completed, "Passing attempts")}
      ${metric("Open", assignments.length - completed, "Coursework remaining")}
      ${metric("Overdue", overdue, "Requires attention")}
    </div>
    <section class="section">
      <h2>My training</h2>
      ${assignments.length ? `<div class="table-wrap"><table>
        <thead><tr><th>Course</th><th>Due / expires</th><th>Progress</th><th>Status</th><th></th></tr></thead>
        <tbody>${assignments.map((assignment) => {
          const course = courseFor(assignment.courseId);
          const progress = courseProgress(state, assignment);
          return `<tr><td><strong>${escapeHtml(course?.title)}</strong><br><span class="muted">${escapeHtml(course?.category)} · ${course?.duration} min</span></td><td>${formatDate(assignment.dueDate)}<br><span class="muted">Expires ${formatDate(assignment.expirationDate)}</span></td><td><div class="progress" aria-label="${progress}% complete"><span style="width:${progress}%"></span></div><small>${progress}%</small></td><td>${statusBadge(assignment)}</td><td>${assignment.status === "Completed"
            ? `<button class="btn secondary small" data-certificate="${assignment.id}">Certificate</button>`
            : `<button class="btn small" data-start="${assignment.id}">${progress ? "Resume" : "Start"}</button>`}</td></tr>`;
        }).join("")}</tbody>
      </table></div>` : '<div class="card empty">No assignments for this demo driver.</div>'}
    </section>`;
}

function renderOfficeEmployeeDashboard() {
  const employee = state.officeEmployees.find((item) => item.id === selectedRole);
  if (!employee) return;
  const dashboard = officeEmployeeDashboard(state, employee.id);
  const assignments = state.assignments.filter((item) => item.officeEmployeeId === employee.id);
  main.innerHTML = `
    <div class="page-head"><div><h1>Welcome, ${escapeHtml(employee.firstName)} ${escapeHtml(employee.lastName)}</h1><p class="lead">Complete assigned office training and review assessment results.</p></div></div>
    <div class="grid cards">
      ${metric("Completion rate", `${dashboard.completionRate}%`, "Assigned office training")}
      ${metric("Pending", dashboard.pending, "Coursework remaining")}
      ${metric("Overdue", dashboard.overdue, "Requires attention")}
      ${metric("Assessments", dashboard.assessmentResults.length, "Recorded attempts")}
    </div>
    <section class="section"><h2>My training</h2>${assignments.length ? `<div class="table-wrap"><table><thead><tr><th>Course</th><th>Due</th><th>Status</th><th>Latest score</th><th></th></tr></thead><tbody>${assignments.map((assignment) => {
      const course = courseFor(assignment.courseId);
      const attempts = state.attempts.filter((item) => item.assignmentId === assignment.id);
      return `<tr><td><strong>${escapeHtml(course?.title)}</strong></td><td>${formatDate(assignment.dueDate)}</td><td>${statusBadge(assignment)}</td><td>${attempts.at(-1)?.score ?? "—"}${attempts.length ? "%" : ""}</td><td>${assignment.status === "Completed" ? "Completed" : `<button class="btn small" data-start="${assignment.id}">Start / Resume</button>`}</td></tr>`;
    }).join("")}</tbody></table></div>` : '<div class="card empty">No office training assignments.</div>'}</section>`;
}

function renderCourses() {
  if (backendMode) return renderBackendCourses();
  main.innerHTML = `
    <div class="page-head">
      <div><h1>Course library</h1><p class="lead">Upload content, organize lessons, configure assessments, and preview before assignment.</p></div>
      <button class="btn" data-open="course-form">Create course</button>
    </div>
    <div class="grid two">${state.courses.map((course) => `
      <article class="card course-card">
        <span class="tag">${escapeHtml(course.category)}</span>
        <h2>${escapeHtml(course.title)}</h2>
        <p>${escapeHtml(course.description)}</p>
        ${course.content.some((item) => item.fileId) ? `<ul class="course-files">${course.content.filter((item) => item.fileId).map((item) => `<li>${escapeHtml(item.fileName || item.title)} <span>${contentLabel(item.type)}</span></li>`).join("")}</ul>` : ""}
        <div class="meta">${course.duration} minutes · ${course.content.length} content item${course.content.length === 1 ? "" : "s"} · ${course.questions.length} question${course.questions.length === 1 ? "" : "s"} · ${course.passThreshold}% pass · ${course.maxAttempts} attempts</div>
        <div class="actions"><button class="btn secondary small" data-preview="${course.id}">Preview course</button><button class="btn secondary small" data-edit-course="${course.id}">Edit course</button><button class="btn danger small" data-delete-course="${course.id}">Delete course</button></div>
      </article>`).join("")}</div>`;
}

// ---------------------------------------------------------------------------------------------
// Authenticated Course library: server-managed courses, each with a dedicated question bank and
// an assessment generated exclusively from that bank.
// ---------------------------------------------------------------------------------------------
let backendCourses = [];
let visualInteractiveDraft = null;
let visualInteractiveDirty = false;
let visualInteractiveSnapshot = "";
let initializingCourseBuilder = false;
const backendCourseFields = ["title", "category", "audience", "description", "lesson", "durationMinutes", "expirationDays", "acknowledgmentRequired", "requireUploads", "questionCount", "passingScore", "maxAttempts", "timeLimitMinutes", "randomSelection", "randomizeQuestions", "randomizeAnswers"];

function backendCourseValues(form) {
  return backendCourseFields.map((name) => {
    const field = form.elements.namedItem(name);
    return [name, field.type === "checkbox" ? field.checked : field.value];
  });
}

function confirmLeavingCourseBuilder() {
  const form = dialog.open && dialog.querySelector("#backend-course-form");
  if (visualInteractiveDirty && visualInteractiveDraft && !window.confirm("Discard unsaved component changes?")) return false;
  if (form && JSON.stringify(backendCourseValues(form)) !== form.dataset.savedValues &&
      !window.confirm("Discard unsaved course information and assessment settings? Saved components and files remain in the draft.")) return false;
  return true;
}

async function startBackendCourseBuilder() {
  if (initializingCourseBuilder) return;
  initializingCourseBuilder = true;
  openDialog("Create course", '<div id="course-builder-loading" class="notice">Preparing your course builder…</div>', true);
  const loading = dialog.querySelector("#course-builder-loading");
  try {
    const { course } = await apiRequest("/api/courses/drafts", { method: "POST" });
    backendCourses = [...backendCourses, course];
    if (dialog.open && loading.isConnected) backendCourseForm(course);
    if (view === "courses") await loadBackendCourses();
  } catch (error) {
    if (dialog.open && loading.isConnected) loading.textContent = `Unable to prepare the course builder: ${error.message}`;
    else notify(error.message);
  } finally {
    initializingCourseBuilder = false;
  }
}

function assessmentSummary(course) {
  const settings = course.assessment;
  return [
    `${settings.questionCount} question${settings.questionCount === 1 ? "" : "s"} per assessment`,
    `${settings.passingScore}% to pass`,
    `${settings.maxAttempts} attempt${settings.maxAttempts === 1 ? "" : "s"}`,
    settings.randomSelection ? "random selection" : "fixed question set",
    settings.randomizeQuestions ? "shuffled order" : "fixed order",
    settings.timeLimitMinutes ? `${settings.timeLimitMinutes} min limit` : "no time limit"
  ].join(" · ");
}

async function renderBackendCourses() {
  main.innerHTML = `
    <div class="page-head">
      <div><h1>Course library</h1><p class="lead">Each course has its own question bank and assessment settings. Assessments are generated on the server from the course's bank only.</p></div>
      <div class="actions"><label class="checkbox"><input id="course-show-archived" type="checkbox"> Show archived</label><button class="btn" data-open="course-form">Create course</button></div>
    </div>
    <div id="course-import-notice"></div>
    <div id="backend-course-list" class="grid two"><div class="card empty">Loading courses…</div></div>`;
  await loadBackendCourses();
}

// Courses that only exist in this browser's prototype workspace (localStorage / IndexedDB)
function localCoursesMissingFromServer() {
  const serverIds = new Set(backendCourses.map((course) => course.id));
  return state.courses.filter((course) => !serverIds.has(course.id));
}

function renderImportNotice() {
  const target = document.querySelector("#course-import-notice");
  if (!target) return;
  const pending = localCoursesMissingFromServer();
  target.innerHTML = pending.length ? `<div class="notice warning section" id="course-import-pending">
      <strong>${pending.length} course${pending.length === 1 ? "" : "s"} exist only in this browser's prototype workspace</strong> (${pending.map((course) => escapeHtml(course.title)).join(", ")}).
      Import them so the server becomes the single source for the Course library, dashboard statistics, assignments, and training records. Original IDs, uploaded files, assignments, and completions are kept; nothing is deleted. A JSON backup of the browser data downloads first.
      <div class="actions"><button class="btn" type="button" data-course-action="import-local">Import browser courses to the server</button></div>
    </div>` : "";
}

function downloadJson(fileName, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5_000);
}

async function importLocalWorkspace() {
  const payload = {
    courses: state.courses,
    drivers: state.drivers,
    officeEmployees: state.officeEmployees,
    assignments: state.assignments,
    attempts: state.attempts
  };
  downloadJson(`delgado-lms-browser-backup-${new Date().toISOString().slice(0, 19).replaceAll(":", "-")}.json`, payload);
  const result = await apiRequest("/api/courses/import", { method: "POST", body: payload });
  const summary = result.summary;
  const uploaded = [];
  const failedUploads = [];
  for (const pending of summary.content.filesPending) {
    try {
      const file = await getFile(pending.fileId);
      if (!file) { failedUploads.push(`${pending.fileName}: file is no longer in this browser's storage`); continue; }
      const response = await fetch(`/api/courses/${encodeURIComponent(pending.courseId)}/content/${encodeURIComponent(pending.contentId)}/file`, {
        method: "PUT",
        credentials: "same-origin",
        headers: { "content-type": file.type || "application/octet-stream", "x-file-name": encodeURIComponent(file.name || pending.fileName || "file") },
        body: file
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `Upload failed (${response.status}).`);
      uploaded.push(pending.fileName);
    } catch (error) {
      failedUploads.push(`${pending.fileName}: ${error.message}`);
    }
  }
  openDialog("Import complete", `
    <div class="grid cards">
      ${metric("Courses", summary.courses.imported, `${summary.courses.existing} already on the server`)}
      ${metric("Questions", summary.questions.imported, `${summary.questions.skipped} already present`)}
      ${metric("Files", uploaded.length, `${failedUploads.length} could not be uploaded`)}
      ${metric("Assignments", summary.assignments.imported, `${summary.assignments.existing} already on the server`)}
    </div>
    <p class="section muted">Drivers imported: ${summary.drivers.imported} · Office employees imported: ${summary.officeEmployees.imported} · Published: ${summary.published.length}</p>
    ${summary.warnings.length ? `<section class="section"><h2>Needs attention</h2><ul>${summary.warnings.map((warning) => `<li>${escapeHtml(warning)}</li>`).join("")}</ul></section>` : ""}
    ${failedUploads.length ? `<section class="section"><h2>Files not uploaded</h2><ul>${failedUploads.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul></section>` : ""}
    ${summary.assignments.skipped.length ? `<section class="section"><h2>Assignments skipped</h2><ul>${summary.assignments.skipped.map((item) => `<li>${escapeHtml(item.id)}: ${escapeHtml(item.reason)}</li>`).join("")}</ul></section>` : ""}
    <div class="actions section"><button class="btn" type="button" data-close-dialog>Done</button></div>`, true);
  notifyPersonnelChanged();
  await loadBackendCourses();
}

async function loadBackendCourses() {
  const target = document.querySelector("#backend-course-list");
  if (!target) return;
  const includeArchived = document.querySelector("#course-show-archived")?.checked;
  try {
    ({ courses: backendCourses } = await apiRequest(`/api/courses${includeArchived ? "?includeArchived=true" : ""}`));
  } catch (error) {
    target.innerHTML = `<div class="notice error">${escapeHtml(error.message)}</div>`;
    return;
  }
  renderImportNotice();
  target.innerHTML = backendCourses.length ? backendCourses.map((course) => `
    <article class="card course-card" data-course-card="${escapeHtml(course.id)}">
      <span class="tag">${escapeHtml(course.category)}</span>
      <h2>${escapeHtml(course.title)}</h2>
      <p>${escapeHtml(course.description || "No description yet.")}</p>
      ${course.content.length ? `<ul class="course-files">${course.content.map((item) => `<li>${item.hasFile ? `<a href="/api/courses/${encodeURIComponent(course.id)}/content/${encodeURIComponent(item.id)}/file" target="_blank" rel="noopener">${escapeHtml(item.fileName || item.title)}</a>` : escapeHtml(item.title)} <span>${contentLabel(item.type)}</span></li>`).join("")}</ul>` : ""}
      <div class="course-status-row">
        <span class="badge ${course.archived ? "expired" : course.published ? "completed" : "open"}">${course.archived ? "Archived" : course.published ? "Published" : "Draft"}</span>
        <span class="badge ${course.readyToPublish ? "completed" : "overdue"}">${course.activeQuestionCount} active question${course.activeQuestionCount === 1 ? "" : "s"}${course.readyToPublish ? "" : ` · need ${course.assessment.questionCount}`}</span>
        <span class="muted">${escapeHtml(course.audience)}</span>
      </div>
      <div class="meta">${course.durationMinutes} minutes · ${course.content.length} content item${course.content.length === 1 ? "" : "s"} · ${escapeHtml(assessmentSummary(course))}</div>
      <div class="meta">${course.assignmentCount} assignment${course.assignmentCount === 1 ? "" : "s"} · ${course.completedAssignmentCount} completed · ${course.attemptCount} graded attempt${course.attemptCount === 1 ? "" : "s"}</div>
      <div class="actions">
        <button class="btn secondary small" data-course-action="edit" data-course-id="${escapeHtml(course.id)}">Edit course</button>
        <button class="btn secondary small" data-course-action="manage-bank" data-course-id="${escapeHtml(course.id)}">Manage question bank</button>
        <button class="btn secondary small" data-course-action="preview" data-course-id="${escapeHtml(course.id)}">Preview assessment</button>
        ${course.archived
          ? `<button class="btn small" data-course-action="restore" data-course-id="${escapeHtml(course.id)}">Restore</button>`
          : course.published
            ? `<button class="btn secondary small" data-course-action="unpublish" data-course-id="${escapeHtml(course.id)}">Unpublish</button><button class="btn danger small" data-course-action="archive" data-course-id="${escapeHtml(course.id)}">Archive</button>`
            : `<button class="btn small" data-course-action="publish" data-course-id="${escapeHtml(course.id)}" ${course.readyToPublish ? "" : `disabled title="${course.source === "builder-draft" ? "Save course information first" : `Add at least ${course.assessment.questionCount} active questions first`}"`}>Publish</button><button class="btn danger small" data-course-action="archive" data-course-id="${escapeHtml(course.id)}">Archive</button>`}
      </div>
    </article>`).join("") : '<div class="card empty">No courses yet. Create a course to provision its question bank and assessment.</div>';
}

function backendCourseForm(course = null, { preserveChanges = false } = {}) {
  const previousForm = dialog.querySelector("#backend-course-form");
  if (preserveChanges && (!dialog.open || previousForm?.dataset.courseId !== course?.id)) return;
  const savedValues = previousForm?.dataset.savedValues;
  const values = preserveChanges && previousForm?.dataset.courseId === course?.id
    ? backendCourseValues(previousForm)
    : [];
  const scrollTop = values.length ? dialog.scrollTop : 0;
  const settings = course?.assessment || { questionCount: 10, passingScore: 80, randomSelection: true, randomizeQuestions: true, randomizeAnswers: true, maxAttempts: 3, timeLimitMinutes: null };
  openDialog(course?.source === "builder-draft" ? "Create course" : "Edit course", `
    <form id="backend-course-form" class="form-grid" data-course-id="${escapeHtml(course?.id || "")}">
      ${course?.source === "builder-draft" ? '<div class="field full notice">This unpublished draft is saved in the course library. Components and files save as you add them; course information and assessment settings require Save course. Cancel or closing keeps the draft, which can be archived from the library.</div>' : ""}
      <div class="field full"><label for="course-title">Course title</label><input id="course-title" name="title" value="${escapeHtml(course?.source === "builder-draft" ? "" : course?.title || "")}" required></div>
      <div class="field"><label for="course-category">Category</label><input id="course-category" name="category" value="${escapeHtml(course?.category || "General")}"></div>
      <div class="field"><label for="course-audience">Training audience</label><select id="course-audience" name="audience"><option value="Drivers" ${course?.audience === "Drivers" ? "selected" : ""}>Drivers</option><option value="Office Employees" ${course?.audience === "Office Employees" ? "selected" : ""}>Office Employees</option><option value="Both" ${(course?.audience || "Both") === "Both" ? "selected" : ""}>Both</option></select></div>
      <div class="field full"><label for="course-description">Description</label><textarea id="course-description" name="description">${escapeHtml(course?.description || "")}</textarea></div>
      <div class="field full"><label for="course-lesson">Optional introductory text</label><textarea id="course-lesson" name="lesson">${escapeHtml(course?.lesson || "")}</textarea></div>
      <div class="field"><label for="course-duration">Duration (minutes)</label><input id="course-duration" name="durationMinutes" type="number" min="1" max="10000" value="${course?.durationMinutes ?? 10}" required></div>
      <div class="field"><label for="course-expiration">Default expiration (days)</label><input id="course-expiration" name="expirationDays" type="number" min="1" max="3650" value="${course?.expirationDays ?? 365}" required></div>
      <div class="field full"><label class="checkbox"><input name="acknowledgmentRequired" type="checkbox" ${course?.acknowledgmentRequired ? "checked" : ""}> Require acknowledgment</label><label class="checkbox"><input name="requireUploads" type="checkbox" ${course?.requireUploads !== false ? "checked" : ""}> Require all uploaded/interactive training content before assessment</label><small class="muted">This setting gates required course files and required interactive activities before the official assessment can start.</small></div>
      ${course ? `<div class="field full"><strong>Training content</strong>
        <ol class="course-edit-list" id="backend-course-content">${course.content.length ? course.content.map((item) => `<li class="course-content-row"><div class="course-content-name"><strong>${escapeHtml(item.fileName || item.title)}</strong><small>${contentLabel(item.type)}${item.size ? ` · ${Math.round(item.size / 1024)} KB` : ""}${item.hasFile ? "" : item.type === "text" ? "" : " · no file uploaded"}</small></div><div class="course-content-actions">${item.hasFile ? `<a class="btn secondary small" href="/api/courses/${encodeURIComponent(course.id)}/content/${encodeURIComponent(item.id)}/file" target="_blank" rel="noopener">Open</a>` : ""}<button class="btn danger small" type="button" data-course-action="remove-content" data-course-id="${escapeHtml(course.id)}" data-content-id="${escapeHtml(item.id)}">Remove</button></div></li>`).join("") : '<li class="muted">No training content yet.</li>'}</ol>
        <label for="backend-course-files" class="btn secondary small csv-picker">Add training files</label><input id="backend-course-files" class="sr-only" type="file" accept=".ppt,.pptx,.pdf,.mp4,.webm,.png,.jpg,.jpeg,.gif,.webp,.svg,.doc,.docx,.xls,.xlsx,.txt" multiple data-course-id="${escapeHtml(course.id)}"><small class="muted">PowerPoint, PDF, image, video (MP4/WebM), and document files are stored on the server and shown to employees in the course viewer.</small></div>` : ""}
      ${course ? `<div class="field full visual-interactive-builder" id="visual-interactive-builder" data-course-id="${escapeHtml(course.id)}">
        <div class="visual-builder-head"><div><strong>Interactive lesson components</strong><small class="muted">Visual authoring · no JSON required</small></div><button class="btn secondary small" type="button" data-course-action="preview-course-interactive" data-course-id="${escapeHtml(course.id)}">Preview course</button></div>
        <div class="visual-builder-layout">
          <aside class="visual-component-library" aria-label="Component library">
            <strong>Add a component</strong>
            <div class="visual-component-grid">
              ${visualComponentCatalog().map((item) => `<button type="button" class="visual-component-button" data-course-action="new-interactive" data-course-id="${escapeHtml(course.id)}" data-component-type="${item.type}" title="${escapeHtml(item.description)}"><span aria-hidden="true">${item.icon}</span><span><strong>${escapeHtml(item.label)}</strong><small>${escapeHtml(item.description)}</small></span></button>`).join("")}
            </div>
          </aside>
          <div class="visual-component-canvas">
            <ol class="visual-component-list" id="backend-interactive-list">${course.interactive?.length ? course.interactive.map((item, index) => visualComponentListMarkup(item, index, course.interactive.length)).join("") : '<li class="muted visual-empty">No interactive components yet. Choose a component type to begin.</li>'}</ol>
          </div>
        </div>
        <div id="interactive-editor-panel" class="visual-editor-panel" hidden></div>
      </div>` : ""}
      <fieldset class="field full assessment-settings">
        <legend>Assessment settings</legend>
        <div class="form-grid">
          <div class="field"><label for="course-question-count">Number of questions to include</label><input id="course-question-count" name="questionCount" type="number" min="1" max="200" value="${settings.questionCount}" required></div>
          <div class="field"><label for="course-pass">Minimum passing percentage</label><input id="course-pass" name="passingScore" type="number" min="1" max="100" value="${settings.passingScore}" required></div>
          <div class="field"><label for="course-attempts">Maximum allowed attempts</label><input id="course-attempts" name="maxAttempts" type="number" min="1" max="20" value="${settings.maxAttempts}" required></div>
          <div class="field"><label for="course-time-limit">Time limit in minutes (optional)</label><input id="course-time-limit" name="timeLimitMinutes" type="number" min="1" max="600" value="${settings.timeLimitMinutes ?? ""}"></div>
          <div class="field full">
            <label class="checkbox"><input name="randomSelection" type="checkbox" ${settings.randomSelection ? "checked" : ""}> Randomly select questions from the course question bank for each new attempt</label>
            <label class="checkbox"><input name="randomizeQuestions" type="checkbox" ${settings.randomizeQuestions ? "checked" : ""}> Randomize question order</label>
            <label class="checkbox"><input name="randomizeAnswers" type="checkbox" ${settings.randomizeAnswers ? "checked" : ""}> Randomize multiple-choice answer order</label>
            <small class="muted">When random selection is off, the assessment uses the first questions in the administrator-defined order of the course question bank.</small>
          </div>
        </div>
      </fieldset>
      ${course ? `<div class="field full"><div class="notice">${course.activeQuestionCount} active question${course.activeQuestionCount === 1 ? "" : "s"} in <strong>${escapeHtml(course.questionBankName || "the course question bank")}</strong>. <button class="btn secondary small" type="button" data-course-action="manage-bank" data-course-id="${escapeHtml(course.id)}">Manage question bank</button></div></div>` : '<div class="field full"><p class="muted">Create a draft to open the full course builder. A dedicated question bank and an assessment draft are created automatically; the course must be published before it can be assigned.</p></div>'}
      <div class="actions field full"><button class="btn" type="submit">${course ? "Save course" : "Create course"}</button><button class="btn secondary" type="button" data-close-dialog>Cancel</button></div>
    </form>`, true);
  const form = dialog.querySelector("#backend-course-form");
  for (const [name, value] of values) {
    const field = form.elements.namedItem(name);
    if (field.type === "checkbox") field.checked = value;
    else field.value = value;
  }
  form.dataset.savedValues = values.length ? savedValues : JSON.stringify(backendCourseValues(form));
  if (values.length) dialog.scrollTop = scrollTop;
}

function visualComponentCatalog() {
  return [
    { type: "text", label: "Text lesson", icon: "T", description: "Instructional text" },
    { type: "image", label: "Image lesson", icon: "I", description: "Image with guidance" },
    { type: "video", label: "Video lesson", icon: "V", description: "Hosted course video" },
    { type: "multiple-choice", label: "Multiple choice", icon: "MC", description: "One correct answer" },
    { type: "true-false", label: "True / false", icon: "TF", description: "Statement check" },
    { type: "multiple-selection", label: "Multiple selection", icon: "MS", description: "Several correct answers" },
    { type: "sorting", label: "Sorting activity", icon: "S", description: "Sequence items in order" },
    { type: "hotspot", label: "Image hotspot", icon: "H", description: "Click regions on an image" },
    { type: "scenario", label: "Decision scenario", icon: "D", description: "Branching consequences" },
    { type: "matching", label: "Matching activity", icon: "M", description: "Match related items" }
  ];
}

function visualComponentName(type) {
  return visualComponentCatalog().find((item) => item.type === type)?.label || type;
}

function visualComponentListMarkup(item, index, count) {
  const catalog = visualComponentCatalog().find((entry) => entry.type === item.type);
  return `<li class="visual-component-card" draggable="true" data-visual-component-id="${escapeHtml(item.id)}">
    <span class="visual-component-drag" aria-hidden="true">⋮⋮</span>
    <span class="visual-component-icon" aria-hidden="true">${catalog?.icon || "•"}</span>
    <div class="visual-component-name"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(catalog?.label || item.type)}${item.required ? " · Required" : " · Optional"}</small></div>
    <div class="visual-component-actions">
      <button class="btn secondary small" type="button" data-course-action="move-interactive" data-component-id="${escapeHtml(item.id)}" data-direction="-1" ${index === 0 ? "disabled" : ""} aria-label="Move ${escapeHtml(item.title)} up">↑</button>
      <button class="btn secondary small" type="button" data-course-action="move-interactive" data-component-id="${escapeHtml(item.id)}" data-direction="1" ${index === count - 1 ? "disabled" : ""} aria-label="Move ${escapeHtml(item.title)} down">↓</button>
      <button class="btn secondary small" type="button" data-course-action="edit-interactive" data-component-id="${escapeHtml(item.id)}">Edit</button>
      <button class="btn secondary small" type="button" data-course-action="preview-interactive" data-component-id="${escapeHtml(item.id)}">Preview</button>
      <button class="btn secondary small" type="button" data-course-action="duplicate-interactive" data-component-id="${escapeHtml(item.id)}">Duplicate</button>
      <button class="btn danger small" type="button" data-course-action="remove-interactive" data-component-id="${escapeHtml(item.id)}">Remove</button>
    </div>
  </li>`;
}

function defaultVisualConfig(type) {
  if (type === "multiple-choice") return { body: "", options: ["First answer", "Second answer"], correctAnswer: 0, correctFeedback: "Correct.", incorrectFeedback: "That is not correct. Review the instruction and try again.", allowIncorrectComplete: false, retryEnabled: true };
  if (type === "true-false") return { body: "", statement: "", correctAnswer: true, correctFeedback: "Correct.", incorrectFeedback: "That is not correct.", allowIncorrectComplete: false, retryEnabled: true };
  if (type === "multiple-selection") return { body: "", options: ["First choice", "Second choice"], correctAnswers: [0], correctFeedback: "Correct.", incorrectFeedback: "Review all choices and try again.", allowIncorrectComplete: false, retryEnabled: true };
  if (type === "sorting") return { body: "", items: [{ id: "item-1", label: "First item" }, { id: "item-2", label: "Second item" }], correctOrder: ["item-1", "item-2"], correctFeedback: "Correct.", incorrectFeedback: "The sequence is not complete. Try again.", allowIncorrectComplete: false, retryEnabled: true };
  if (type === "hotspot") return { body: "", imageUrl: "", alt: "", hotspots: [], correctFeedback: "Correct.", incorrectFeedback: "Try another area.", allowIncorrectComplete: false, retryEnabled: true };
  if (type === "scenario") return { body: "", steps: [{ id: "start", title: "Decision point", body: "", mediaUrl: "", choices: [{ id: "choice-1", label: "First choice", consequence: "", feedback: "", outcome: "alternative", nextStepId: "", correct: false }] }], startStepId: "start", correctChoice: "choice-1", correctFeedback: "Correct.", incorrectFeedback: "That choice is not the preferred response.", allowIncorrectComplete: false, retryEnabled: true };
  if (type === "matching") return { body: "", pairs: [{ id: "pair-1", left: "First item", right: "Matching item" }], rightOptions: [{ id: "right-1", label: "Matching item" }], correctPairs: { "pair-1": "right-1" }, correctFeedback: "Correct.", incorrectFeedback: "One or more matches are incorrect.", allowIncorrectComplete: false, retryEnabled: true };
  if (type === "image" || type === "video") return { body: "", mediaUrl: "", alt: "", description: "", allowIncorrectComplete: false, retryEnabled: true };
  return { body: "", text: "", correctFeedback: "Reviewed.", incorrectFeedback: "", allowIncorrectComplete: false, retryEnabled: true };
}

function visualMediaOptions(course, type) {
  const wanted = type === "video" ? "video" : "image";
  const items = (course.content || []).filter((item) => item.type === wanted && item.hasFile);
  return items.map((item) => `<option value="/api/courses/${encodeURIComponent(course.id)}/content/${encodeURIComponent(item.id)}/file">${escapeHtml(item.fileName || item.title)}</option>`).join("");
}

function visualEditorMediaMarkup(course, type, config) {
  if (!["image", "video", "hotspot", "scenario"].includes(type)) return "";
  const mediaType = type === "video" ? "video" : "image";
  const isScenario = type === "scenario";
  return `<fieldset class="visual-editor-section"><legend>${isScenario ? "Scenario media" : "Media"}</legend>
    <div class="form-grid">
      <div class="field"><label for="visual-media-select">Select course media</label><select id="visual-media-select"><option value="">Choose uploaded media</option>${visualMediaOptions(course, mediaType)}</select></div>
      <div class="field"><label for="visual-media-upload">Upload ${mediaType}</label><input id="visual-media-upload" type="file" accept="${mediaType === "video" ? "video/mp4,video/webm" : "image/png,image/jpeg,image/webp,image/gif,image/svg+xml"}"><progress id="visual-upload-progress" max="100" value="0" hidden></progress><small id="visual-upload-status" class="muted"></small></div>
      ${mediaType === "image" ? `<div class="field full"><label for="visual-media-alt">Alternative text</label><input id="visual-media-alt" value="${escapeHtml(config.alt || config.description || "")}"></div>` : `<div class="field full"><label for="visual-media-description">Video description</label><textarea id="visual-media-description" rows="2">${escapeHtml(config.description || "")}</textarea></div>`}
      <div class="field full visual-media-preview" id="visual-media-preview"></div>
    </div>
  </fieldset>`;
}

function visualChoiceListMarkup(type, config) {
  if (type === "multiple-choice") {
    const options = Array.isArray(config.options) ? config.options : [];
    return `<fieldset class="visual-editor-section"><legend>Answer choices</legend><div id="visual-choice-list" class="visual-choice-list">${options.map((option, index) => `<div class="visual-choice-row" data-choice-index="${index}" draggable="true"><span class="visual-choice-drag" aria-hidden="true">⋮⋮</span><input class="visual-choice-text" value="${escapeHtml(String(option))}" aria-label="Answer choice ${index + 1}"><label class="visual-choice-correct"><input type="radio" name="visual-correct-choice" value="${index}" ${Number(config.correctAnswer) === index ? "checked" : ""}> Correct</label><button type="button" class="btn danger small" data-visual-remove-choice="${index}" ${options.length <= 2 ? "disabled" : ""}>Remove</button></div>`).join("")}</div><button type="button" class="btn secondary small" id="visual-add-choice">Add answer choice</button></fieldset>`;
  }
  if (type === "multiple-selection") {
    const options = Array.isArray(config.options) ? config.options : [];
    const correct = Array.isArray(config.correctAnswers) ? config.correctAnswers : [];
    return `<fieldset class="visual-editor-section"><legend>Choices and correct responses</legend><div id="visual-choice-list" class="visual-choice-list">${options.map((option, index) => `<div class="visual-choice-row" data-choice-index="${index}" draggable="true"><span class="visual-choice-drag" aria-hidden="true">⋮⋮</span><input class="visual-choice-text" value="${escapeHtml(String(option))}" aria-label="Choice ${index + 1}"><label class="visual-choice-correct"><input type="checkbox" value="${index}" ${correct.includes(index) ? "checked" : ""}> Correct</label><button type="button" class="btn danger small" data-visual-remove-choice="${index}">Remove</button></div>`).join("")}</div><button type="button" class="btn secondary small" id="visual-add-choice">Add choice</button></fieldset>`;
  }
  if (type === "sorting") {
    const items = Array.isArray(config.items) ? config.items : [];
    return `<fieldset class="visual-editor-section"><legend>Correct sequence</legend><p class="muted">Arrange items in the required learning order. Learners receive the same items in a shuffled starting position.</p><ol id="visual-sort-list" class="visual-sort-editor">${items.map((item, index) => `<li draggable="true" data-sort-id="${escapeHtml(item.id)}"><span>${escapeHtml(item.label)}</span><input class="visual-sort-label" value="${escapeHtml(item.label)}" aria-label="Sortable item ${index + 1}"><button type="button" class="btn secondary small" data-sort-edit-direction="-1" ${index === 0 ? "disabled" : ""} aria-label="Move item up">↑</button><button type="button" class="btn secondary small" data-sort-edit-direction="1" ${index === items.length - 1 ? "disabled" : ""} aria-label="Move item down">↓</button><button type="button" class="btn danger small" data-sort-remove="${escapeHtml(item.id)}">Remove</button></li>`).join("")}</ol><button type="button" class="btn secondary small" id="visual-add-sort-item">Add sortable item</button></fieldset>`;
  }
  if (type === "matching") {
    const pairs = Array.isArray(config.pairs) ? config.pairs : [];
    return `<fieldset class="visual-editor-section"><legend>Matching pairs</legend><div id="visual-match-list" class="visual-match-list">${pairs.map((pair, index) => `<div class="visual-match-row" data-pair-id="${escapeHtml(pair.id)}"><input class="visual-match-left" value="${escapeHtml(pair.left)}" aria-label="Left item ${index + 1}"><span aria-hidden="true">→</span><input class="visual-match-right" value="${escapeHtml(pair.right)}" aria-label="Right item ${index + 1}"><button type="button" class="btn danger small" data-match-remove="${escapeHtml(pair.id)}">Remove</button></div>`).join("")}</div><button type="button" class="btn secondary small" id="visual-add-match">Add matching pair</button></fieldset>`;
  }
  return "";
}

function visualHotspotMarkup(config) {
  const hotspots = Array.isArray(config.hotspots) ? config.hotspots : [];
  return `<fieldset class="visual-editor-section"><legend>Hotspots</legend>
    <p class="muted">Click on the selected image to add a hotspot. Locations use normalized coordinates for responsive layouts.</p>
    <div id="visual-hotspot-canvas" class="visual-hotspot-canvas"><div class="visual-hotspot-placeholder">Select or upload an image first.</div></div>
    <div id="visual-hotspot-list" class="visual-hotspot-list">${hotspots.map((spot, index) => `<div class="visual-hotspot-row" data-hotspot-id="${escapeHtml(spot.id)}"><input class="visual-hotspot-label" value="${escapeHtml(spot.label || `Hotspot ${index + 1}`)}" aria-label="Hotspot label"><select class="visual-hotspot-correct" aria-label="Hotspot classification"><option value="true" ${spot.correct !== false ? "selected" : ""}>Correct area</option><option value="false" ${spot.correct === false ? "selected" : ""}>Incorrect area</option></select><input class="visual-hotspot-feedback" value="${escapeHtml(spot.feedback || "")}" aria-label="Hotspot feedback" placeholder="Individual feedback"><button type="button" class="btn danger small" data-hotspot-remove="${escapeHtml(spot.id)}">Remove</button></div>`).join("")}</div>
  </fieldset>`;
}

function visualScenarioMarkup(config) {
  const steps = Array.isArray(config.steps) ? config.steps : [];
  const startStepId = config.startStepId || steps[0]?.id || "";
  return `<fieldset class="visual-editor-section"><legend>Branching scenario</legend>
    <div class="form-grid"><div class="field"><label for="visual-scenario-start">Starting step</label><select id="visual-scenario-start"><option value="">Choose start</option>${steps.map((step) => `<option value="${escapeHtml(step.id)}" ${step.id === startStepId ? "selected" : ""}>${escapeHtml(step.title || step.id)}</option>`).join("")}</select></div><div class="field"><label for="visual-scenario-completion">Completion condition</label><select id="visual-scenario-completion"><option value="preferred">Preferred choice completes activity</option><option value="any">Any complete outcome completes activity</option><option value="end">Reach an ending step</option></select></div></div>
    <div id="visual-scenario-steps" class="visual-scenario-steps">${steps.map((step, stepIndex) => `<article class="visual-scenario-step" data-step-id="${escapeHtml(step.id)}"><div class="visual-scenario-step-head"><strong>Step ${stepIndex + 1}</strong><button type="button" class="btn danger small" data-scenario-remove-step="${escapeHtml(step.id)}" ${steps.length <= 1 ? "disabled" : ""}>Remove step</button></div><div class="form-grid"><div class="field"><label>Step title</label><input class="visual-step-title" value="${escapeHtml(step.title || "")}"></div><div class="field full"><label>Scenario text</label><textarea class="visual-step-body" rows="3">${escapeHtml(step.body || step.text || "")}</textarea></div><div class="field full"><label>Step options</label><div class="visual-scenario-choices">${(step.choices || []).map((choice, choiceIndex) => `<div class="visual-scenario-choice" data-choice-id="${escapeHtml(choice.id)}"><input class="visual-choice-label" value="${escapeHtml(choice.label || "")}" aria-label="Choice ${choiceIndex + 1}" placeholder="Decision label"><input class="visual-choice-consequence" value="${escapeHtml(choice.consequence || "")}" aria-label="Consequences" placeholder="Consequence"><input class="visual-choice-feedback" value="${escapeHtml(choice.feedback || "")}" aria-label="Feedback" placeholder="Feedback"><select class="visual-choice-outcome" aria-label="Outcome"><option value="correct" ${choice.outcome === "correct" ? "selected" : ""}>Correct</option><option value="incorrect" ${choice.outcome === "incorrect" ? "selected" : ""}>Incorrect</option><option value="alternative" ${choice.outcome === "alternative" || !choice.outcome ? "selected" : ""}>Alternative</option></select><select class="visual-choice-next" aria-label="Next step"><option value="">End scenario</option>${steps.map((next) => `<option value="${escapeHtml(next.id)}" ${choice.nextStepId === next.id ? "selected" : ""}>${escapeHtml(next.title || next.id)}</option>`).join("")}</select><button type="button" class="btn danger small" data-scenario-remove-choice="${escapeHtml(choice.id)}">Remove</button></div>`).join("")}</div><button type="button" class="btn secondary small" data-scenario-add-choice="${escapeHtml(step.id)}">Add choice</button></div></div></article>`).join("")}</div>
    <button type="button" class="btn secondary" id="visual-add-scenario-step">Add scenario step</button>
  </fieldset>`;
}

function visualEditorMarkup(course, component) {
  const type = component?.type;
  const config = component?.config || defaultVisualConfig(type);
  const catalog = visualComponentCatalog().find((item) => item.type === type);
  return `<div class="visual-editor-head"><div><span class="visual-component-icon">${catalog?.icon || "•"}</span><div><strong>Edit ${escapeHtml(catalog?.label || type)}</strong><small class="muted">Visual configuration</small></div></div><button type="button" class="btn secondary small" data-course-action="close-interactive-editor">Close</button></div>
    <div class="form-grid visual-editor-fields">
      <div class="field"><label for="visual-component-title">Component title</label><input id="visual-component-title" value="${escapeHtml(component?.title || catalog?.label || "")}"></div>
      <div class="field"><label for="visual-component-type">Component type</label><select id="visual-component-type">${visualComponentCatalog().map((item) => `<option value="${item.type}" ${item.type === type ? "selected" : ""}>${escapeHtml(item.label)}</option>`).join("")}</select></div>
      <div class="field full"><label for="visual-component-instructions">Instructions</label><textarea id="visual-component-instructions" rows="3">${escapeHtml(config.body || config.text || "")}</textarea></div>
      ${type === "text" ? `<div class="field full"><label for="visual-text-content">Lesson text</label><textarea id="visual-text-content" rows="8">${escapeHtml(config.text || config.body || "")}</textarea></div>` : ""}
      ${visualEditorMediaMarkup(course, type, config)}
      ${type === "true-false" ? `<div class="field full"><label for="visual-true-false-statement">Statement</label><textarea id="visual-true-false-statement" rows="3">${escapeHtml(config.statement || "")}</textarea></div><div class="field full"><label>Correct response</label><div class="visual-inline-options"><label><input type="radio" name="visual-true-false-answer" value="true" ${config.correctAnswer !== false ? "checked" : ""}> True</label><label><input type="radio" name="visual-true-false-answer" value="false" ${config.correctAnswer === false ? "checked" : ""}> False</label></div></div>` : ""}
      ${visualChoiceListMarkup(type, config)}
      ${type === "hotspot" ? visualHotspotMarkup(config) : ""}
      ${type === "scenario" ? visualScenarioMarkup(config) : ""}
      ${["multiple-choice", "true-false", "multiple-selection", "sorting", "hotspot", "scenario", "matching"].includes(type) ? `<div class="field full"><label for="visual-correct-feedback">Correct feedback</label><textarea id="visual-correct-feedback" rows="2">${escapeHtml(config.correctFeedback || "")}</textarea></div><div class="field full"><label for="visual-incorrect-feedback">Incorrect feedback</label><textarea id="visual-incorrect-feedback" rows="2">${escapeHtml(config.incorrectFeedback || "")}</textarea></div>` : ""}
      <div class="field full visual-builder-checks"><label class="checkbox"><input id="visual-component-required" type="checkbox" ${component?.required ? "checked" : ""}> Required for assessment access</label><label class="checkbox"><input id="visual-allow-incorrect" type="checkbox" ${config.allowIncorrectComplete ? "checked" : ""}> Allow completion after an incorrect response</label><label class="checkbox"><input id="visual-retry-enabled" type="checkbox" ${config.retryEnabled !== false ? "checked" : ""}> Allow learners to retry</label></div>
    </div>
    <div class="notice error" id="visual-editor-errors" role="alert" hidden></div>
    <div class="actions visual-editor-actions"><button type="button" class="btn secondary" data-course-action="preview-current-interactive">Preview component</button><button type="button" class="btn" data-course-action="save-visual-interactive" ${component?.id ? "" : ""}>${component?.id ? "Save changes" : "Add component"}</button></div>`;
}

function openVisualInteractiveEditor(course, component = null, type = component?.type || null) {
  if (!type) return;
  const draft = component ? { ...component, config: JSON.parse(JSON.stringify(component.config || defaultVisualConfig(type))) } : { id: null, title: visualComponentName(type), type, required: false, config: defaultVisualConfig(type) };
  visualInteractiveDraft = draft;
  visualInteractiveDirty = false;
  const panel = document.querySelector("#interactive-editor-panel");
  if (!panel) return;
  panel.hidden = false;
  panel.innerHTML = visualEditorMarkup(course, draft);
  visualInteractiveSnapshot = JSON.stringify(draft);
  refreshVisualMediaPreview(course, draft.type, draft.config);
  refreshVisualHotspotCanvas();
}

function refreshVisualMediaPreview(course, type, config) {
  const preview = document.querySelector("#visual-media-preview");
  if (!preview) return;
  const url = config.mediaUrl || config.imageUrl || config.videoUrl || "";
  if (!url) { preview.innerHTML = '<span class="muted">No media selected.</span>'; return; }
  if (type === "video") preview.innerHTML = `<video controls src="${escapeHtml(url)}" aria-label="Uploaded video preview"></video>`;
  else preview.innerHTML = `<img src="${escapeHtml(url)}" alt="${escapeHtml(config.alt || "Selected media preview")}">`;
}

function refreshVisualHotspotCanvas() {
  const canvas = document.querySelector("#visual-hotspot-canvas");
  if (!canvas) return;
  const config = visualInteractiveDraft?.config || {};
  const url = config.mediaUrl || config.imageUrl || "";
  if (!url) { canvas.innerHTML = '<div class="visual-hotspot-placeholder">Select or upload an image first.</div>'; return; }
  const hotspots = Array.isArray(config.hotspots) ? config.hotspots : [];
  canvas.innerHTML = `<img src="${escapeHtml(url)}" alt="${escapeHtml(config.alt || "Hotspot authoring image")}"><div class="visual-hotspot-overlay">${hotspots.map((spot) => `<button type="button" class="visual-hotspot-marker ${spot.correct === false ? "incorrect" : "correct"}" style="left:${Number(spot.x) * 100}%;top:${Number(spot.y) * 100}%;width:${Number(spot.width || .1) * 100}%;height:${Number(spot.height || .1) * 100}%" data-hotspot-id="${escapeHtml(spot.id)}" aria-label="${escapeHtml(spot.label || "Hotspot")}"></button>`).join("")}</div>`;
}

async function submitBackendCourseForm(form) {
  if (visualInteractiveDirty && visualInteractiveDraft && !window.confirm("Discard unsaved component changes and save course settings?")) return;
  const data = new FormData(form);
  const body = {
    title: data.get("title"),
    category: data.get("category"),
    audience: data.get("audience"),
    description: data.get("description"),
    lesson: data.get("lesson"),
    questionCount: data.get("questionCount"),
    passingScore: data.get("passingScore"),
    maxAttempts: data.get("maxAttempts"),
    timeLimitMinutes: data.get("timeLimitMinutes") || null,
    durationMinutes: data.get("durationMinutes"),
    expirationDays: data.get("expirationDays"),
    acknowledgmentRequired: form.elements.acknowledgmentRequired.checked,
    requireUploads: form.elements.requireUploads.checked,
    randomSelection: form.elements.randomSelection.checked,
    randomizeQuestions: form.elements.randomizeQuestions.checked,
    randomizeAnswers: form.elements.randomizeAnswers.checked
  };
  const courseId = form.dataset.courseId;
  const submitButton = form.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  try {
    const result = await apiRequest(courseId ? `/api/courses/${encodeURIComponent(courseId)}` : "/api/courses", { method: courseId ? "PATCH" : "POST", body });
    notify(result.warning || "Course saved.");
    if (view === "courses") await loadBackendCourses();
    dialog.close();
  } catch (error) {
    notify(error.message);
  } finally {
    submitButton.disabled = false;
  }
}

function showVisualEditorError(message) {
  const target = document.querySelector("#visual-editor-errors");
  if (!target) return;
  target.hidden = false;
  target.textContent = message;
}

function collectVisualInteractiveDraft() {
  if (!visualInteractiveDraft) throw new Error("Open a component before saving.");
  const draft = JSON.parse(JSON.stringify(visualInteractiveDraft));
  draft.title = document.querySelector("#visual-component-title")?.value.trim() || "";
  draft.type = document.querySelector("#visual-component-type")?.value || draft.type;
  draft.required = document.querySelector("#visual-component-required")?.checked === true;
  const config = draft.config && typeof draft.config === "object" ? draft.config : {};
  config.body = document.querySelector("#visual-component-instructions")?.value.trim() || "";
  config.allowIncorrectComplete = document.querySelector("#visual-allow-incorrect")?.checked === true;
  config.retryEnabled = document.querySelector("#visual-retry-enabled")?.checked !== false;
  config.correctFeedback = document.querySelector("#visual-correct-feedback")?.value.trim() || "";
  config.incorrectFeedback = document.querySelector("#visual-incorrect-feedback")?.value.trim() || "";

  if (draft.type === "text") config.text = document.querySelector("#visual-text-content")?.value.trim() || config.body;
  if (draft.type === "image" || draft.type === "video" || draft.type === "hotspot") {
    const selectedUrl = document.querySelector("#visual-media-select")?.value || "";
    if (selectedUrl) config.mediaUrl = selectedUrl;
    if (draft.type === "image") config.imageUrl = config.mediaUrl || config.imageUrl || "";
    if (draft.type === "video") config.videoUrl = config.mediaUrl || config.videoUrl || "";
    if (draft.type === "hotspot") config.imageUrl = config.mediaUrl || config.imageUrl || "";
  }
  if (draft.type === "image" || draft.type === "hotspot") config.alt = document.querySelector("#visual-media-alt")?.value.trim() || "";
  if (draft.type === "video") config.description = document.querySelector("#visual-media-description")?.value.trim() || "";

  if (draft.type === "true-false") {
    config.statement = document.querySelector("#visual-true-false-statement")?.value.trim() || "";
    config.correctAnswer = document.querySelector("input[name='visual-true-false-answer']:checked")?.value === "true";
  }
  if (draft.type === "multiple-choice") {
    config.options = [...document.querySelectorAll("#visual-choice-list .visual-choice-text")].map((input) => input.value.trim()).filter(Boolean);
    const checked = document.querySelector("input[name='visual-correct-choice']:checked")?.value;
    config.correctAnswer = checked === undefined ? -1 : Number(checked);
  }
  if (draft.type === "multiple-selection") {
    config.options = [...document.querySelectorAll("#visual-choice-list .visual-choice-text")].map((input) => input.value.trim()).filter(Boolean);
    config.correctAnswers = [...document.querySelectorAll("#visual-choice-list .visual-choice-correct input:checked")].map((input) => Number(input.value));
  }
  if (draft.type === "sorting") {
    config.items = [...document.querySelectorAll("#visual-sort-list li")].map((row, index) => ({ id: row.dataset.sortId || `item-${index + 1}`, label: row.querySelector(".visual-sort-label")?.value.trim() || "" })).filter((item) => item.label);
    config.correctOrder = config.items.map((item) => item.id);
  }
  if (draft.type === "hotspot") {
    const existing = Array.isArray(config.hotspots) ? config.hotspots : [];
    config.hotspots = [...document.querySelectorAll("#visual-hotspot-list .visual-hotspot-row")].map((row, index) => {
      const previous = existing.find((spot) => spot.id === row.dataset.hotspotId) || {};
      return { ...previous, id: row.dataset.hotspotId, label: row.querySelector(".visual-hotspot-label")?.value.trim() || `Hotspot ${index + 1}`, correct: row.querySelector(".visual-hotspot-correct")?.value === "true", feedback: row.querySelector(".visual-hotspot-feedback")?.value.trim() || "", x: Number(previous.x || .5), y: Number(previous.y || .5), width: Number(previous.width || .1), height: Number(previous.height || .1) };
    });
    config.correctHotspots = config.hotspots.filter((spot) => spot.correct).map((spot) => spot.id);
  }
  if (draft.type === "matching") {
    config.pairs = [...document.querySelectorAll("#visual-match-list .visual-match-row")].map((row, index) => ({ id: row.dataset.pairId, left: row.querySelector(".visual-match-left")?.value.trim() || "", right: row.querySelector(".visual-match-right")?.value.trim() || "" })).filter((pair) => pair.left && pair.right);
    config.rightOptions = config.pairs.map((pair, index) => ({ id: `right-${index + 1}-${pair.id}`, label: pair.right }));
    config.correctPairs = Object.fromEntries(config.pairs.map((pair, index) => [pair.id, config.rightOptions[index].id]));
  }
  if (draft.type === "scenario") {
    config.steps = [...document.querySelectorAll("#visual-scenario-steps .visual-scenario-step")].map((stepRow) => {
      const stepId = stepRow.dataset.stepId;
      return {
        id: stepId,
        title: stepRow.querySelector(".visual-step-title")?.value.trim() || "",
        body: stepRow.querySelector(".visual-step-body")?.value.trim() || "",
        mediaUrl: config.steps?.find((step) => step.id === stepId)?.mediaUrl || "",
        choices: [...stepRow.querySelectorAll(".visual-scenario-choice")].map((choiceRow) => ({
          id: choiceRow.dataset.choiceId,
          label: choiceRow.querySelector(".visual-choice-label")?.value.trim() || "",
          consequence: choiceRow.querySelector(".visual-choice-consequence")?.value.trim() || "",
          feedback: choiceRow.querySelector(".visual-choice-feedback")?.value.trim() || "",
          outcome: choiceRow.querySelector(".visual-choice-outcome")?.value || "alternative",
          nextStepId: choiceRow.querySelector(".visual-choice-next")?.value || ""
        }))
      };
    });
    config.startStepId = document.querySelector("#visual-scenario-start")?.value || (config.steps?.[0]?.id || "");
    config.completionCondition = document.querySelector("#visual-scenario-completion")?.value || "preferred";
    const firstStep = config.steps.find((step) => step.id === config.startStepId) || config.steps[0];
    const preferred = firstStep?.choices?.find((choice) => choice.outcome === "correct") || firstStep?.choices?.[0];
    config.correctChoice = preferred?.id || "";
  }
  draft.config = config;
  visualInteractiveDraft = draft;
  return draft;
}

function validateVisualInteractiveDraft(draft) {
  if (!draft.title) return "Enter a component title.";
  const config = draft.config || {};
  if (draft.type === "text" && !(config.text || config.body)) return "Enter lesson text.";
  if ((draft.type === "image" || draft.type === "hotspot") && !(config.mediaUrl || config.imageUrl)) return "Select or upload an image.";
  if (draft.type === "video" && !(config.mediaUrl || config.videoUrl)) return "Select or upload a video.";
  if (draft.type === "multiple-choice" && (config.options?.length < 2 || config.correctAnswer < 0)) return "Provide at least two answers and select one correct answer.";
  if (draft.type === "true-false" && !String(config.statement || "").trim()) return "Enter a true/false statement.";
  if (draft.type === "multiple-selection" && (config.options?.length < 2 || !config.correctAnswers?.length)) return "Provide at least two choices and select at least one correct choice.";
  if (draft.type === "sorting" && config.items?.length < 2) return "Add at least two sortable items.";
  if (draft.type === "hotspot" && (!config.hotspots?.length || !config.correctHotspots?.length)) return "Add at least one hotspot and identify at least one correct area.";
  if (draft.type === "matching" && config.pairs?.length < 2) return "Add at least two matching pairs.";
  if (draft.type === "scenario") {
    const steps = config.steps || [];
    if (!steps.length) return "Add at least one scenario step.";
    if (!config.startStepId || !steps.some((step) => step.id === config.startStepId)) return "Choose a valid starting scenario step.";
    const ids = new Set(steps.map((step) => step.id));
    for (const step of steps) {
      if (!String(step.title || "").trim() || !String(step.body || "").trim()) return "Enter a title and scenario text for every step.";
      for (const choice of step.choices || []) if (choice.nextStepId && !ids.has(choice.nextStepId)) return "Remove broken references from scenario choices.";
    }
  }
  return "";
}

async function uploadVisualMedia(courseId, file) {
  if (!file) return;
  const status = document.querySelector("#visual-upload-status");
  const progress = document.querySelector("#visual-upload-progress");
  const allowedImages = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml"];
  const allowedVideos = ["video/mp4", "video/webm"];
  if (!allowedImages.includes(file.type) && !allowedVideos.includes(file.type)) throw new Error("Choose an approved image or video file.");
  if (file.size > 300 * 1024 * 1024) throw new Error("Media exceeds the 300 MB upload limit.");
  if (status) status.textContent = "Uploading securely…";
  if (progress) { progress.hidden = false; progress.value = 0; }
  const metadata = await apiRequest(`/api/courses/${encodeURIComponent(courseId)}/content`, { method: "POST", body: { title: file.name, fileName: file.name, mimeType: file.type, size: file.size, required: false } });
  const url = `/api/courses/${encodeURIComponent(courseId)}/content/${encodeURIComponent(metadata.contentId)}/file`;
  await new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader("content-type", file.type || "application/octet-stream");
    xhr.setRequestHeader("x-file-name", encodeURIComponent(file.name));
    xhr.upload.addEventListener("progress", (event) => { if (progress && event.lengthComputable) progress.value = Math.round(event.loaded / event.total * 100); });
    xhr.addEventListener("load", () => xhr.status >= 200 && xhr.status < 300 ? resolve(xhr.responseText) : reject(new Error("The media upload failed.")));
    xhr.addEventListener("error", () => reject(new Error("The media upload could not reach the server.")));
    xhr.send(file);
  });
  if (progress) progress.value = 100;
  if (status) status.textContent = "Upload complete.";
  return url;
}

function visualPreviewMarkup(draft) {
  const config = draft.config || {};
  const body = escapeHtml(config.body || config.text || config.instruction || "");
  let controls = "";
  if (draft.type === "multiple-choice") controls = (config.options || []).map((option, index) => `<label class="interactive-option"><input type="radio" name="preview-answer" data-correct="${Number(config.correctAnswer) === index ? "true" : "false"}"> ${escapeHtml(option)}</label>`).join("");
  if (draft.type === "true-false") controls = ["True", "False"].map((label) => `<label class="interactive-option"><input type="radio" name="preview-answer" data-correct="${(label === "True") === config.correctAnswer ? "true" : "false"}"> ${label}</label>`).join("");
  if (draft.type === "multiple-selection") controls = (config.options || []).map((option, index) => `<label class="interactive-option"><input type="checkbox" data-correct="${config.correctAnswers?.includes(index) ? "true" : "false"}"> ${escapeHtml(option)}</label>`).join("");
  if (draft.type === "sorting") controls = `<ol class="interactive-sort-list" data-preview-sort>${(config.items || []).map((item, index) => `<li data-preview-sort-id="${escapeHtml(item.id)}"><span>${escapeHtml(item.label)}</span><button type="button" class="btn secondary small" data-preview-sort-direction="-1" ${index === 0 ? "disabled" : ""} aria-label="Move preview item up">↑</button><button type="button" class="btn secondary small" data-preview-sort-direction="1" ${index === (config.items || []).length - 1 ? "disabled" : ""} aria-label="Move preview item down">↓</button></li>`).join("")}</ol>`;
  if (draft.type === "hotspot") controls = `${config.imageUrl ? `<div class="visual-preview-hotspot"><img src="${escapeHtml(config.imageUrl)}" alt="${escapeHtml(config.alt || draft.title)}"><div class="visual-hotspot-overlay">${(config.hotspots || []).map((spot) => `<button type="button" class="visual-hotspot-marker ${spot.correct === false ? "incorrect" : "correct"}" style="left:${Number(spot.x) * 100}%;top:${Number(spot.y) * 100}%;width:${Number(spot.width || .1) * 100}%;height:${Number(spot.height || .1) * 100}%" data-preview-hotspot-id="${escapeHtml(spot.id)}" data-preview-hotspot-correct="${spot.correct === false ? "false" : "true"}" aria-label="${escapeHtml(spot.label)}" aria-pressed="false"></button>`).join("")}</div></div>` : '<p class="muted">No image configured.</p>'}`;
  if (draft.type === "scenario") {
    const start = config.steps?.find((step) => step.id === config.startStepId) || config.steps?.[0];
    controls = start ? `<section class="branching-scenario visual-preview-scenario" data-preview-start-step="${escapeHtml(start.id)}"><h3>${escapeHtml(start.title)}</h3><p>${escapeHtml(start.body).replaceAll("\n", "<br>")}</p><div class="branching-choices">${(start.choices || []).map((choice) => `<button type="button" class="btn secondary interactive-choice" data-preview-scenario-choice="${escapeHtml(choice.id)}" data-preview-scenario-next="${escapeHtml(choice.nextStepId || "")}" data-preview-scenario-outcome="${escapeHtml(choice.outcome || "alternative")}"><strong>${escapeHtml(choice.label)}</strong><span>${escapeHtml(choice.consequence || choice.feedback || "")}</span></button>`).join("")}</div><div class="branching-feedback" aria-live="polite"></div></section>` : (config.choices || []).map((choice) => `<button type="button" class="btn secondary interactive-choice" data-preview-scenario-choice="${escapeHtml(choice.id)}" data-preview-scenario-outcome="${escapeHtml(choice.outcome || "alternative")}"><strong>${escapeHtml(choice.label)}</strong><span>${escapeHtml(choice.consequence || choice.feedback || "")}</span></button>`).join("");
  }
  if (draft.type === "matching") controls = (config.pairs || []).map((pair, pairIndex) => `<label class="interactive-match"><span>${escapeHtml(pair.left)}</span><select data-preview-match-key="${escapeHtml(pair.id)}" data-preview-match-index="${pairIndex}"><option value="">Choose a match</option>${(config.rightOptions || []).map((right) => `<option value="${escapeHtml(right.id)}" data-preview-right="${escapeHtml(right.label)}">${escapeHtml(right.label)}</option>`).join("")}</select></label>`).join("");
  if (draft.type === "image") controls = config.imageUrl ? `<img class="interactive-image" src="${escapeHtml(config.imageUrl)}" alt="${escapeHtml(config.alt || draft.title)}">` : "";
  if (draft.type === "video") controls = config.videoUrl ? `<video class="interactive-video" controls src="${escapeHtml(config.videoUrl)}" aria-label="${escapeHtml(config.description || draft.title)}"></video>` : "";
  if (draft.type === "text") controls = `<div class="interactive-instruction">${escapeHtml(config.text || body)}</div>`;
  return `<div data-preview-mode="developer" data-preview-type="${escapeHtml(draft.type)}"><div class="notice warning">Developer preview · no learner record is modified</div><div class="viewer-title"><span class="tag">${escapeHtml(visualComponentName(draft.type))}</span><h2>${escapeHtml(draft.title)}</h2></div>${body ? `<p>${body}</p>` : ""}<div class="interactive-controls">${controls}</div><div class="actions"><button type="button" class="btn preview-check-answer">${["text", "image", "video"].includes(draft.type) ? "Mark reviewed" : "Check response"}</button></div><div class="notice preview-feedback" hidden></div></div>`;
}

async function handleCourseAction(target) {
  const action = target.dataset.courseAction;
  const courseId = target.dataset.courseId || dialog.querySelector("#visual-interactive-builder")?.dataset.courseId;
  let course = backendCourses.find((item) => item.id === courseId);
  try {
    if (action === "import-local") {
      if (!window.confirm("Import this browser's prototype courses, personnel, assignments, and completions to the server? Nothing is deleted and a JSON backup downloads first.")) return;
      target.disabled = true;
      await importLocalWorkspace();
    }
    if (action === "new-interactive") {
      const fresh = await apiRequest(`/api/courses/${encodeURIComponent(courseId)}`);
      openVisualInteractiveEditor(fresh.course, null, target.dataset.componentType);
    }
    if (action === "edit-interactive") {
      const component = course?.interactive?.find((item) => item.id === target.dataset.componentId);
      if (!component) {
        const fresh = await apiRequest(`/api/courses/${encodeURIComponent(courseId)}`);
        course = fresh.course;
        const found = course.interactive.find((item) => item.id === target.dataset.componentId);
        if (found) openVisualInteractiveEditor(course, found, found.type);
        return;
      }
      openVisualInteractiveEditor(course, component, component.type);
    }
    if (action === "close-interactive-editor") {
      const previewPanel = document.querySelector("[data-preview-panel]");
      if (!previewPanel && visualInteractiveDirty && !window.confirm("Discard unsaved component changes?")) return;
      document.querySelector("#interactive-editor-panel").hidden = true;
      visualInteractiveDraft = null;
      visualInteractiveDirty = false;
    }
    if (action === "save-visual-interactive") {
      let draft;
      try { draft = collectVisualInteractiveDraft(); } catch (error) { showVisualEditorError(error.message); return; }
      const validation = validateVisualInteractiveDraft(draft);
      if (validation) { showVisualEditorError(validation); return; }
      const result = draft.id
        ? await apiRequest(`/api/courses/${encodeURIComponent(courseId)}/interactive/${encodeURIComponent(draft.id)}`, { method: "PATCH", body: { title: draft.title, type: draft.type, config: draft.config, required: draft.required } })
        : await apiRequest(`/api/courses/${encodeURIComponent(courseId)}/interactive`, { method: "POST", body: { title: draft.title, type: draft.type, config: draft.config, required: draft.required } });
      notify(draft.id ? "Interactive component updated." : "Interactive component added.");
      visualInteractiveDraft = null;
      visualInteractiveDirty = false;
      backendCourses = backendCourses.map((item) => (item.id === result.course.id ? result.course : item));
      backendCourseForm(result.course, { preserveChanges: true });
    }
    if (action === "preview-current-interactive") {
      const draft = collectVisualInteractiveDraft();
      const validation = validateVisualInteractiveDraft(draft);
      if (validation) { showVisualEditorError(validation); return; }
      const panel = document.querySelector("#interactive-editor-panel");
      if (panel) panel.innerHTML = `<div id="visual-individual-preview" data-preview-panel="individual"><div class="actions"><button type="button" class="btn secondary small" data-course-action="close-interactive-editor">Back to editor</button></div>${visualPreviewMarkup(draft)}</div>`;
    }
    if (action === "preview-interactive") {
      const component = course?.interactive?.find((item) => item.id === target.dataset.componentId);
      if (component) {
        const panel = document.querySelector("#interactive-editor-panel");
        if (panel) { panel.hidden = false; panel.innerHTML = `<div id="visual-individual-preview" data-preview-panel="individual"><div class="actions"><button type="button" class="btn secondary small" data-course-action="close-interactive-editor">Back to editor</button></div>${visualPreviewMarkup({ title: component.title, type: component.type, config: component.config, required: component.required })}</div>`; }
      }
    }
    if (action === "preview-course-interactive") {
      const panel = document.querySelector("#interactive-editor-panel");
      if (panel) { panel.hidden = false; panel.innerHTML = '<div class="notice warning">Developer course preview · loading components.</div><div class="actions"><button type="button" class="btn secondary small" data-course-action="close-interactive-editor">Back to editor</button></div>'; }
      const fresh = await apiRequest(`/api/courses/${encodeURIComponent(courseId)}`);
      const components = fresh.course.interactive || [];
      const previewPanel = document.querySelector("#interactive-editor-panel");
      if (previewPanel) {
        previewPanel.hidden = false;
        previewPanel.innerHTML = `<div id="visual-course-preview" data-preview-panel="course"><div class="actions"><button type="button" class="btn secondary small" data-course-action="close-interactive-editor">Back to editor</button></div><div class="notice warning">Developer course preview · no learner record, progress, score, achievement, or notification is modified.</div>${components.map((item, index) => `<section class="visual-course-preview-step"><strong>${index + 1}. ${escapeHtml(item.title)}</strong>${visualPreviewMarkup({ title: item.title, type: item.type, config: item.config, required: item.required }).replace(/<div class="notice warning">Developer preview · no learner record is modified<\/div>/, '')}</section>`).join("") || '<p class="muted">No interactive components have been added.</p>'}</div>`;
      }
    }
    if (action === "duplicate-interactive") {
      const result = await apiRequest(`/api/courses/${encodeURIComponent(courseId)}/interactive/${encodeURIComponent(target.dataset.componentId)}/duplicate`, { method: "POST" });
      notify("Interactive component duplicated.");
      backendCourses = backendCourses.map((item) => (item.id === result.course.id ? result.course : item));
      backendCourseForm(result.course, { preserveChanges: true });
    }
    if (action === "remove-interactive") {
      if (!window.confirm("Remove this interactive component? Practice responses are removed with it.")) return;
      const result = await apiRequest(`/api/courses/${encodeURIComponent(courseId)}/interactive/${encodeURIComponent(target.dataset.componentId)}`, { method: "DELETE" });
      notify("Interactive component removed.");
      backendCourses = backendCourses.map((item) => (item.id === result.course.id ? result.course : item));
      backendCourseForm(result.course, { preserveChanges: true });
    }
    if (action === "move-interactive") {
      const ids = [...course.interactive.map((item) => item.id)];
      const from = ids.indexOf(target.dataset.componentId);
      const to = from + Number(target.dataset.direction);
      if (to < 0 || to >= ids.length) return;
      [ids[from], ids[to]] = [ids[to], ids[from]];
      const result = await apiRequest(`/api/courses/${encodeURIComponent(courseId)}/interactive-order`, { method: "PATCH", body: { componentIds: ids } });
      backendCourses = backendCourses.map((item) => (item.id === result.course.id ? result.course : item));
      backendCourseForm(result.course, { preserveChanges: true });
    }
    if (action === "remove-content") {
      if (!window.confirm("Remove this training content item from the course?")) return;
      const { course: updated } = await apiRequest(`/api/courses/${encodeURIComponent(courseId)}/content/${encodeURIComponent(target.dataset.contentId)}`, { method: "DELETE" });
      notify("Training content removed.");
      backendCourseForm(updated, { preserveChanges: true });
      backendCourses = backendCourses.map((item) => (item.id === updated.id ? updated : item));
    }
    if (action === "edit") {
      const { course: fresh } = await apiRequest(`/api/courses/${encodeURIComponent(courseId)}`);
      backendCourseForm(fresh);
    }
    if (action === "manage-bank") {
      if (!confirmLeavingCourseBuilder()) return;
      const { course: fresh } = course ? { course } : await apiRequest(`/api/courses/${encodeURIComponent(courseId)}`);
      if (dialog.open) dialog.close();
      focusQuestionBank(fresh.questionBankId);
      setView("question-bank");
    }
    if (action === "preview") {
      const { test, questions } = await apiRequest(`/api/courses/${encodeURIComponent(courseId)}/preview`, { method: "POST" });
      openDialog(`Preview: ${test.title}`, `<div class="notice">Admin-only preview of one generated assessment · Correct answers are never shown to participants.</div>
        ${questions.map((question, index) => `<fieldset class="quiz-question admin-preview-question"><legend>${index + 1}. ${escapeHtml(question.prompt)}</legend>
          ${question.options.map((option, optionIndex) => `<div class="option ${optionIndex === question.correctAnswer ? "correct-preview-answer" : ""}">${escapeHtml(option)}${optionIndex === question.correctAnswer ? " · Correct answer" : ""}</div>`).join("")}
        </fieldset>`).join("")}
        <div class="actions"><button class="btn secondary" type="button" data-close-dialog>Close preview</button></div>`, true);
    }
    if (action === "publish") {
      const { course: published } = await apiRequest(`/api/courses/${encodeURIComponent(courseId)}/publish`, { method: "POST" });
      notify(`"${published.title}" assessment is published.`);
      await loadBackendCourses();
    }
    if (action === "unpublish") {
      await apiRequest(`/api/courses/${encodeURIComponent(courseId)}/unpublish`, { method: "POST" });
      notify("Assessment unpublished.");
      await loadBackendCourses();
    }
    if (action === "archive" || action === "restore") {
      if (action === "archive" && !window.confirm("Archive this course? Its assessment is unpublished; training records and attempts are kept.")) return;
      await apiRequest(`/api/courses/${encodeURIComponent(courseId)}/archive`, { method: "POST", body: { archived: action === "archive" } });
      notify(action === "archive" ? "Course archived." : "Course restored.");
      await loadBackendCourses();
    }
  } catch (error) {
    notify(error.message);
  }
}

// Authenticated mode: personnel pages use the server records (the same source as the dashboard counts).
let backendDrivers = [];
let backendOfficeEmployees = [];

async function renderBackendDrivers() {
  main.innerHTML = `
    <div class="page-head">
      <div><h1>Drivers</h1><p class="lead">Driver records are managed on the server and shared with assignments, invitations, and dashboard statistics.</p></div>
      <button class="btn" data-open="driver-form">Add driver</button>
    </div>
    <div class="table-wrap drivers-table-wrap"><table class="drivers-table">
      <thead><tr><th>Employee ID</th><th>Name</th><th>Truck/Unit</th><th>Email</th><th>Phone</th><th>Status</th><th>Assignments</th><th>Completion</th><th>Actions</th></tr></thead>
      <tbody id="backend-driver-rows"><tr><td colspan="9" class="muted">Loading drivers…</td></tr></tbody>
    </table></div>`;
  try {
    const [driverResponse, assignmentResponse] = await Promise.all([apiRequest("/api/drivers"), apiRequest("/api/training-assignments")]);
    backendDrivers = driverResponse.drivers;
    const rows = document.querySelector("#backend-driver-rows");
    if (!rows) return;
    rows.innerHTML = backendDrivers.length ? backendDrivers.map((driver) => {
      const assignments = assignmentResponse.assignments.filter((item) => item.driver_id === driver.id && item.status !== "Canceled");
      const completed = assignments.filter((item) => item.status === "Completed").length;
      return `<tr data-driver-row="${escapeHtml(driver.employeeId)}"><td>${escapeHtml(driver.employeeId)}</td><td><strong>${escapeHtml(driver.name)}</strong></td><td>${escapeHtml(driver.truckNumber || "—")}</td><td>${emailLink(driver.email)}</td><td>${phoneText(driver.phone)}</td><td>${escapeHtml(driver.status)}</td><td>${assignments.length}</td><td>${assignments.length ? Math.round(completed / assignments.length * 100) : 0}%</td><td><div class="drivers-table-actions"><button class="btn small" data-edit-driver="${escapeHtml(driver.id)}" aria-label="Edit ${escapeHtml(driver.name)}">Edit</button>${isDeveloperWorkspace() ? `<button class="btn secondary small" data-invite-driver="${escapeHtml(driver.id)}" aria-label="Invite ${escapeHtml(driver.name)}" ${driver.email ? "" : "disabled title=\"Add an email address first\""}>Invite</button>` : ""}<button class="btn danger small" data-delete-driver="${escapeHtml(driver.id)}" aria-label="Delete ${escapeHtml(driver.name)}">Delete</button></div></td></tr>`;
    }).join("") : '<tr><td colspan="9" class="muted">No drivers on record. Add a driver to get started.</td></tr>';
  } catch (error) {
    const rows = document.querySelector("#backend-driver-rows");
    if (rows) rows.innerHTML = `<tr><td colspan="9"><div class="notice error">${escapeHtml(error.message)}</div></td></tr>`;
  }
}

async function renderBackendOfficeEmployees() {
  main.innerHTML = `
    <div class="page-head"><div><h1>Office Employees</h1><p class="lead">Office employee records are managed on the server and shared with assignments, invitations, and dashboard statistics.</p></div><button class="btn" data-open="office-employee-form">Add office employee</button></div>
    <div class="table-wrap office-employees-table-wrap"><table class="office-employees-table"><thead><tr><th>Employee ID</th><th>Name</th><th>Email</th><th>Phone</th><th>Job Title</th><th>Department</th><th>Hire Date</th><th>Status</th><th>Actions</th></tr></thead><tbody id="backend-office-rows"><tr><td colspan="9" class="muted">Loading office employees…</td></tr></tbody></table></div>`;
  try {
    ({ employees: backendOfficeEmployees } = await apiRequest("/api/office-employees"));
    const rows = document.querySelector("#backend-office-rows");
    if (!rows) return;
    rows.innerHTML = backendOfficeEmployees.length ? backendOfficeEmployees.map((employee) => `<tr data-office-row="${escapeHtml(employee.employeeId)}"><td>${escapeHtml(employee.employeeId)}</td><td><strong>${escapeHtml(employee.firstName)} ${escapeHtml(employee.lastName)}</strong></td><td>${emailLink(employee.email)}</td><td>${phoneText(employee.phone)}</td><td>${escapeHtml(employee.jobTitle || "—")}</td><td>${escapeHtml(employee.department || "—")}</td><td>${formatHireDate(employee.hireDate) || "—"}</td><td>${escapeHtml(employee.status)}</td><td><div class="office-table-actions"><button class="btn small" data-edit-office="${escapeHtml(employee.id)}">Edit</button>${isDeveloperWorkspace() ? `<button class="btn secondary small" data-invite-office="${escapeHtml(employee.id)}" ${employee.email ? "" : "disabled title=\"Add an email address first\""}>Invite</button>` : ""}<button class="btn secondary small" data-toggle-office="${escapeHtml(employee.id)}">${employee.status === "Active" ? "Deactivate" : "Activate"}</button><button class="btn danger small" data-delete-office="${escapeHtml(employee.id)}">Delete</button></div></td></tr>`).join("")
      : '<tr><td colspan="9" class="muted">No office employees on record.</td></tr>';
  } catch (error) {
    const rows = document.querySelector("#backend-office-rows");
    if (rows) rows.innerHTML = `<tr><td colspan="9"><div class="notice error">${escapeHtml(error.message)}</div></td></tr>`;
  }
}

function renderDrivers() {
  if (backendMode) return renderBackendDrivers();
  main.innerHTML = `
    <div class="page-head">
      <div><h1>Drivers</h1><p class="lead">Use fictional identities only. Records remain in this browser.</p></div>
      <button class="btn" data-open="driver-form">Add driver</button>
    </div>
    <div class="table-wrap drivers-table-wrap"><table class="drivers-table">
      <thead><tr><th>Employee ID</th><th>Name</th><th>Truck/Unit</th><th>Email</th><th>Phone</th><th>Status</th><th>Assignments</th><th>Completion</th><th>Actions</th></tr></thead>
      <tbody>${state.drivers.map((driver) => {
        const assignments = state.assignments.filter((item) => item.driverId === driver.id);
        const completed = assignments.filter((item) => item.status === "Completed").length;
        return `<tr><td>${escapeHtml(driver.id)}</td><td><strong>${escapeHtml(driver.name)}</strong></td><td>${escapeHtml(driver.truckNumber || "—")}</td><td>${emailLink(driver.email)}</td><td>${phoneText(driver.phone)}</td><td>${escapeHtml(driver.status)}</td><td>${assignments.length}</td><td>${assignments.length ? Math.round(completed / assignments.length * 100) : 0}%</td><td><div class="drivers-table-actions"><button class="btn small" data-edit-driver="${escapeHtml(driver.id)}" aria-label="Edit ${escapeHtml(driver.name)}">Edit</button>${backendMode ? `<button class="btn secondary small" data-invite-driver="${escapeHtml(driver.id)}" aria-label="Invite ${escapeHtml(driver.name)}" ${driver.email ? "" : "disabled title=\"Add an email address first\""}>Invite</button>` : ""}<button class="btn danger small" data-delete-driver="${escapeHtml(driver.id)}" aria-label="Delete ${escapeHtml(driver.name)}">Delete</button></div></td></tr>`;
      }).join("")}</tbody>
    </table></div>`;
}

function renderOfficeEmployees() {
  if (backendMode) return renderBackendOfficeEmployees();
  main.innerHTML = `
    <div class="page-head"><div><h1>Office Employees</h1><p class="lead">Manage office employee records and training eligibility.</p></div><button class="btn" data-open="office-employee-form">Add office employee</button></div>
    <div class="table-wrap office-employees-table-wrap"><table class="office-employees-table"><thead><tr><th>Employee ID</th><th>Name</th><th>Email</th><th>Phone</th><th>Job Title</th><th>Department</th><th>Hire Date</th><th>Status</th><th>Actions</th></tr></thead><tbody>${state.officeEmployees.map((employee) => {
      const assignments = state.assignments.filter((item) => item.officeEmployeeId === employee.id);
      const completed = assignments.filter((item) => item.status === "Completed").length;
      return `<tr><td>${escapeHtml(employee.employeeId || employee.id)}</td><td><strong>${escapeHtml(employee.firstName)} ${escapeHtml(employee.lastName)}</strong></td><td>${emailLink(employee.email)}</td><td>${phoneText(employee.phone)}</td><td>${escapeHtml(employee.jobTitle || "—")}</td><td>${escapeHtml(employee.department || "—")}</td><td>${formatHireDate(employee.hireDate) || "—"}</td><td>${escapeHtml(employee.status)}</td><td><div class="office-table-actions"><button class="btn small" data-edit-office="${escapeHtml(employee.id)}">Edit</button>${backendMode ? `<button class="btn secondary small" data-invite-office="${escapeHtml(employee.id)}" ${employee.email ? "" : "disabled title=\"Add an email address first\""}>Invite</button>` : ""}<button class="btn secondary small" data-toggle-office="${escapeHtml(employee.id)}">${employee.status === "Active" ? "Deactivate" : "Activate"}</button><button class="btn danger small" data-delete-office="${escapeHtml(employee.id)}">Delete</button></div></td></tr>`;
    }).join("")}</tbody></table></div>
    <section class="section"><h2>Office training summary</h2><div class="grid cards">${state.officeEmployees.map((employee) => {
      const dashboard = officeEmployeeDashboard(state, employee.id);
      return metric(`${employee.firstName} ${employee.lastName}`, `${dashboard.completionRate}%`, `${dashboard.pending} pending · ${dashboard.overdue} overdue`);
    }).join("")}</div></section>`;
}

function renderAssignments() {
  if (backendMode) return renderBackendAssignments();
  main.innerHTML = `
    <div class="page-head">
      <div><h1>Assignments</h1><p class="lead">Assign recurring training, expiration dates, and remedial follow-up.</p></div>
      <div class="actions"><button class="btn secondary" data-open-bulk-assignment>Bulk assign training</button><button class="btn" data-open="assignment-form">Assign training</button></div>
    </div>
    <div class="toolbar">
      <label class="sr-only" for="assignment-filter">Filter assignments</label>
      <select id="assignment-filter"><option value="all">All statuses</option><option value="Open">Open</option><option value="Overdue">Overdue</option><option value="Completed">Completed</option><option value="Failed">Failed</option><option value="Expired">Expired</option></select>
    </div>
    <div id="assignment-table">${assignmentTable("all")}</div>`;
}

function assignmentTable(filter, records = state.assignments) {
  const assignments = records.filter((item) => filter === "all" || assignmentStatus(item) === filter);
  return `<div class="table-wrap"><table>
    <thead><tr><th>Driver</th><th>Course</th><th>Due</th><th>Expires</th><th>Status</th><th>Attempts</th><th>Latest score</th><th>Actions</th></tr></thead>
    <tbody>${assignments.length ? assignments.map((assignment) => {
      const attempts = state.attempts.filter((item) => item.assignmentId === assignment.id);
      return `<tr><td>${escapeHtml(driverFor(assignment.driverId)?.name)}<br><span class="muted">${escapeHtml(assignment.driverId)}</span></td><td>${escapeHtml(courseFor(assignment.courseId)?.title)}${assignment.remedialReason ? '<br><span class="badge overdue">Remedial</span>' : ""}</td><td>${formatDate(assignment.dueDate)}</td><td>${formatDate(assignment.expirationDate)}</td><td>${statusBadge(assignment)}</td><td>${attempts.length}</td><td>${attempts.at(-1)?.score ?? "—"}${attempts.length ? "%" : ""}</td><td><button class="btn danger small" data-delete-assignment="${assignment.id}">Delete assignment</button></td></tr>`;
    }).join("") : '<tr><td colspan="8" class="muted">No training records match these filters.</td></tr>'}</tbody>
  </table></div>`;
}

function renderReports() {
  if (backendMode) return renderBackendReports();
  if (!state.drivers.some((driver) => driver.id === reportFilters.driverId)) reportFilters.driverId = "all";
  if (!state.courses.some((course) => course.id === reportFilters.courseId)) reportFilters.courseId = "all";
  const assignments = filterReportAssignments(state, reportFilters);
  const assignmentIds = new Set(assignments.map((assignment) => assignment.id));
  const attempts = state.attempts.filter((attempt) => assignmentIds.has(attempt.assignmentId));
  main.innerHTML = `
    <div class="page-head">
      <div><h1>Reports</h1><p class="lead">Export browser-local completion, attempt, expiration, and remedial history.</p></div>
      <button class="btn" id="export-csv">Export CSV</button>
    </div>
    <div class="notice warning">CSV output contains demo records only. It is not a production compliance record.</div>
    <div class="toolbar section">
      <label for="report-driver-filter">Driver</label>
      <select id="report-driver-filter"><option value="all">All drivers</option>${state.drivers.map((driver) => `<option value="${escapeHtml(driver.id)}" ${reportFilters.driverId === driver.id ? "selected" : ""}>${escapeHtml(driver.name)} (${escapeHtml(driver.id)})</option>`).join("")}</select>
      <label for="report-course-filter">Course</label>
      <select id="report-course-filter"><option value="all">All courses</option>${state.courses.map((course) => `<option value="${escapeHtml(course.id)}" ${reportFilters.courseId === course.id ? "selected" : ""}>${escapeHtml(course.title)}</option>`).join("")}</select>
      <label for="report-status-filter">Training status</label>
      <select id="report-status-filter"><option value="all">All statuses</option>${["Open", "Overdue", "Completed", "Failed", "Expired"].map((status) => `<option value="${status}" ${reportFilters.status === status ? "selected" : ""}>${status}</option>`).join("")}</select>
    </div>
    <section class="section"><h2>Training register</h2>${assignmentTable("all", assignments)}</section>
    <section class="section"><h2>Assessment history</h2><div class="table-wrap"><table><thead><tr><th>Date</th><th>Driver</th><th>Course</th><th>Score</th><th>Result</th></tr></thead><tbody>${attempts.length ? attempts.map((attempt) => {
      const assignment = assignmentFor(attempt.assignmentId);
      return `<tr><td>${formatDate(attempt.attemptedAt.slice(0, 10))}</td><td>${escapeHtml(driverFor(assignment?.driverId)?.name)}</td><td>${escapeHtml(courseFor(assignment?.courseId)?.title)}</td><td>${attempt.score}%</td><td>${attempt.passed ? "Passed" : "Failed"}</td></tr>`;
    }).join("") : '<tr><td colspan="5" class="muted">No assessment attempts match these filters.</td></tr>'}</tbody></table></div></section>`;
}

// ---------------------------------------------------------------------------------------------
// Authenticated mode: training records live on the server. Progress, scores, and completion dates are
// written by the participant portals and surface here automatically.
// ---------------------------------------------------------------------------------------------
let backendAssignments = [];
let backendReportFilters = { personId: "all", courseId: "all", status: "all" };

function backendAssignmentStatus(record) {
  if (record.status === "Completed") return "Completed";
  if (record.status === "Failed") return "Failed";
  if (record.status === "Expired") return "Expired";
  if (record.status === "Canceled") return "Canceled";
  if (record.due_date && String(record.due_date).slice(0, 10) < new Date().toISOString().slice(0, 10)) return "Overdue";
  if (Number(record.progress_percent) > 0 || Number(record.graded_attempts) > 0) return "In progress";
  return "Open";
}

function backendPersonLabel(record) {
  if (record.driver_id) return { name: record.driver_name || record.driver_id, id: record.employee_id || record.driver_id, type: "Driver" };
  return { name: `${record.first_name || ""} ${record.last_name || ""}`.trim() || record.office_employee_id, id: record.office_employee_id_label || record.office_employee_id, type: "Office employee" };
}

function backendAssignmentRows(records) {
  if (!records.length) return '<tr><td colspan="9" class="muted">No training records match these filters.</td></tr>';
  return records.map((record) => {
    const person = backendPersonLabel(record);
    const status = backendAssignmentStatus(record);
    const progress = Number(record.progress_percent || 0);
    return `<tr data-assignment-row="${escapeHtml(record.id)}">
      <td>${escapeHtml(person.name)}<br><span class="muted">${escapeHtml(person.id)} · ${person.type}</span></td>
      <td><strong>${escapeHtml(record.course_title || record.course_name)}</strong>${record.course_category ? `<br><span class="muted">${escapeHtml(record.course_category)}</span>` : ""}</td>
      <td>${formatDate(String(record.due_date).slice(0, 10))}</td>
      <td><span class="badge ${status.toLowerCase().replaceAll(" ", "-")}">${status}</span></td>
      <td><div class="progress" aria-label="${progress}% complete"><span style="width:${progress}%"></span></div><small>${progress}%${record.content_count ? ` · ${record.completed_content_count}/${record.content_count} items` : ""}</small></td>
      <td>${record.graded_attempts ?? record.attempt_count ?? 0}${record.max_attempts ? ` / ${record.max_attempts}` : ""}</td>
      <td>${record.score == null ? "—" : `${record.score}%`}${record.last_attempt_passed == null ? "" : `<br><span class="muted">${record.last_attempt_passed ? "Passed" : "Failed"}${record.passing_score ? ` · ${record.passing_score}% required` : ""}</span>`}</td>
      <td>${record.completed_at ? formatDate(String(record.completed_at).slice(0, 10)) : "—"}</td>
      <td>${record.status === "Open" ? `<button class="btn secondary small" data-assignment-due="${escapeHtml(record.id)}">Change due date</button>${!record.started_at && !progress && !Number(record.graded_attempts) ? `<button class="btn danger small" data-cancel-assignment="${escapeHtml(record.id)}">Cancel assignment</button>` : ""}` : "—"}</td>
    </tr>`;
  }).join("");
}

function backendAssignmentTable(records) {
  return `<div class="table-wrap"><table class="assignment-table">
    <thead><tr><th>Employee</th><th>Course</th><th>Due</th><th>Status</th><th>Progress</th><th>Attempts</th><th>Latest score</th><th>Completed</th><th>Actions</th></tr></thead>
    <tbody>${backendAssignmentRows(records)}</tbody></table></div>`;
}

function filterBackendAssignments(filter) {
  return backendAssignments.filter((record) => filter === "all" || backendAssignmentStatus(record) === filter);
}

async function renderBackendAssignments() {
  main.innerHTML = `
    <div class="page-head">
      <div><h1>Assignments</h1><p class="lead">Training assigned to drivers and office employees. Progress, scores, and completion dates update as employees work through their courses.</p></div>
      <div class="actions"><button class="btn secondary" data-open-bulk-assignment>Bulk assign training</button><button class="btn" data-open="assignment-form">Assign training</button></div>
    </div>
    <div class="toolbar">
      <label class="sr-only" for="assignment-filter">Filter assignments</label>
      <select id="assignment-filter"><option value="all">All statuses</option>${["Open", "In progress", "Overdue", "Completed", "Failed", "Expired", "Canceled"].map((status) => `<option value="${status}">${status}</option>`).join("")}</select>
    </div>
    <div id="assignment-table"><div class="card empty">Loading training records…</div></div>`;
  try {
    ({ assignments: backendAssignments } = await apiRequest("/api/training-assignments"));
    const target = document.querySelector("#assignment-table");
    if (target) target.innerHTML = backendAssignmentTable(backendAssignments);
  } catch (error) {
    const target = document.querySelector("#assignment-table");
    if (target) target.innerHTML = `<div class="notice error">${escapeHtml(error.message)}</div>`;
  }
}

function backendReportSummary(records) {
  records = records.filter(record => record.status !== "Canceled");
  const completed = records.filter((record) => record.status === "Completed").length;
  const failed = records.filter((record) => record.status === "Failed").length;
  const overdue = records.filter((record) => backendAssignmentStatus(record) === "Overdue").length;
  const inProgress = records.filter((record) => backendAssignmentStatus(record) === "In progress").length;
  const averageProgress = records.length ? Math.round(records.reduce((sum, record) => sum + Number(record.progress_percent || 0), 0) / records.length) : 0;
  return { total: records.length, completed, failed, overdue, inProgress, averageProgress, completionRate: records.length ? Math.round(completed / records.length * 100) : 0 };
}

function filteredBackendReport() {
  return backendAssignments.filter((record) => {
    const personId = record.driver_id || record.office_employee_id;
    if (backendReportFilters.personId !== "all" && personId !== backendReportFilters.personId) return false;
    if (backendReportFilters.courseId !== "all" && record.test_id !== backendReportFilters.courseId) return false;
    if (backendReportFilters.status !== "all" && backendAssignmentStatus(record) !== backendReportFilters.status) return false;
    return true;
  });
}

function backendReportCsv(records) {
  const rows = [["Employee", "Employee ID", "Type", "Course", "Category", "Assigned", "Due", "Status", "Progress %", "Attempts", "Latest score", "Best score", "Result", "Completed"]];
  for (const record of records) {
    const person = backendPersonLabel(record);
    rows.push([person.name, person.id, person.type, record.course_title || record.course_name, record.course_category || "", String(record.created_at).slice(0, 10), String(record.due_date).slice(0, 10),
      backendAssignmentStatus(record), record.progress_percent ?? 0, record.graded_attempts ?? record.attempt_count ?? 0, record.score ?? "", record.best_score ?? "",
      record.last_attempt_passed == null ? "" : record.last_attempt_passed ? "Passed" : "Failed", record.completed_at ? String(record.completed_at).slice(0, 10) : ""]);
  }
  return rows.map((row) => row.map((value) => `"${String(value ?? "").replaceAll('"', '""')}"`).join(",")).join("\n");
}

function renderBackendReportBody() {
  const records = filteredBackendReport();
  const summary = backendReportSummary(records);
  const people = new Map();
  const courses = new Map();
  for (const record of backendAssignments) {
    const person = backendPersonLabel(record);
    people.set(record.driver_id || record.office_employee_id, `${person.name} (${person.id})`);
    courses.set(record.test_id, record.course_title || record.course_name);
  }
  const target = document.querySelector("#backend-report");
  if (!target) return;
  target.innerHTML = `
    <div class="toolbar section">
      <label for="report-person-filter">Employee</label>
      <select id="report-person-filter"><option value="all">All employees</option>${[...people].map(([id, label]) => `<option value="${escapeHtml(id)}" ${backendReportFilters.personId === id ? "selected" : ""}>${escapeHtml(label)}</option>`).join("")}</select>
      <label for="report-course-filter">Course</label>
      <select id="report-course-filter"><option value="all">All courses</option>${[...courses].map(([id, label]) => `<option value="${escapeHtml(id)}" ${backendReportFilters.courseId === id ? "selected" : ""}>${escapeHtml(label)}</option>`).join("")}</select>
      <label for="report-status-filter">Training status</label>
      <select id="report-status-filter"><option value="all">All statuses</option>${["Open", "In progress", "Overdue", "Completed", "Failed", "Expired", "Canceled"].map((status) => `<option value="${status}" ${backendReportFilters.status === status ? "selected" : ""}>${status}</option>`).join("")}</select>
    </div>
    <div class="grid cards section">
      ${metric("Completion rate", `${summary.completionRate}%`, `${summary.completed} of ${summary.total} assignments completed`)}
      ${metric("Average progress", `${summary.averageProgress}%`, "Across the filtered records")}
      ${metric("In progress", summary.inProgress, `${summary.overdue} overdue`)}
      ${metric("Not passed", summary.failed, "Attempts exhausted")}
    </div>
    <section class="section"><h2>Training register</h2>${backendAssignmentTable(records)}</section>`;
}

async function renderBackendReports() {
  main.innerHTML = `
    <div class="page-head">
      <div><h1>Reports</h1><p class="lead">Completion, progress, and assessment results from the server training records.</p></div>
      <button class="btn" id="export-csv">Export CSV</button>
    </div>
    <div id="backend-report"><div class="card empty">Loading training records…</div></div>`;
  try {
    ({ assignments: backendAssignments } = await apiRequest("/api/training-assignments"));
    renderBackendReportBody();
  } catch (error) {
    const target = document.querySelector("#backend-report");
    if (target) target.innerHTML = `<div class="notice error">${escapeHtml(error.message)}</div>`;
  }
}

async function backendAssignmentForm() {
  let drivers = [];
  let employees = [];
  let tests = [];
  try {
    [{ drivers }, { employees }, { tests }] = await Promise.all([apiRequest("/api/drivers"), apiRequest("/api/office-employees"), apiRequest(isDeveloperWorkspace() ? "/api/tests" : "/api/assignable-tests")]);
  } catch (error) {
    notify(error.message);
    return;
  }
  // Publishing only makes an assessment assignable; nobody sees it until it is assigned here.
  const published = tests.filter((test) => test.published).map((test) => ({ testId: test.id, title: test.title, audience: test.audience || "Both" }));
  openDialog("Assign training", `
    <form id="backend-assignment-form" class="form-grid">
      <div class="field full"><label for="assignment-audience">Training audience</label><select id="assignment-audience" name="audience"><option value="driver">Driver</option><option value="office">Office Employee</option></select></div>
      <div class="field full" data-audience="driver"><label for="assignment-driver">Driver</label><select id="assignment-driver" name="driverId"><option value="">Select a driver</option>${drivers.filter((driver) => driver.status === "Active").map((driver) => `<option value="${escapeHtml(driver.id)}">${escapeHtml(driver.name)} (${escapeHtml(driver.employeeId || driver.id)})</option>`).join("")}</select></div>
      <div class="field full" data-audience="office" hidden><label for="assignment-office">Office employee</label><select id="assignment-office" name="officeEmployeeId"><option value="">Select an office employee</option>${employees.filter((employee) => employee.status === "Active").map((employee) => `<option value="${escapeHtml(employee.id)}">${escapeHtml(employee.firstName)} ${escapeHtml(employee.lastName)} (${escapeHtml(employee.employeeId || employee.id)})</option>`).join("")}</select></div>
      <div class="field full"><label for="assignment-course">Course</label><select id="assignment-course" name="testId" required><option value="">Select a published course</option>${published.map((course) => `<option value="${escapeHtml(course.testId)}" data-audience-scope="${escapeHtml(course.audience)}">${escapeHtml(course.title)} · ${escapeHtml(course.audience)}</option>`).join("")}</select>${published.length ? "" : '<small class="muted">Publish a course from the Course library before assigning it.</small>'}</div>
      <div class="field"><label for="assignment-due">Due date</label><input id="assignment-due" name="dueDate" type="date" required></div>
      <div class="actions field full"><button class="btn" type="submit">Assign training</button><button class="btn secondary" type="button" data-close-dialog>Cancel</button></div>
    </form>`);
}

async function submitBackendAssignmentForm(form) {
  const data = new FormData(form);
  const audience = data.get("audience");
  const body = { testId: data.get("testId"), dueDate: data.get("dueDate") };
  if (audience === "office") body.officeEmployeeId = data.get("officeEmployeeId");
  else body.driverId = data.get("driverId");
  if (!(body.driverId || body.officeEmployeeId)) throw new Error(audience === "office" ? "Select an office employee." : "Select a driver.");
  await apiRequest("/api/training-assignments", { method: "POST", body });
  notify("Training assigned.");
  dialog.close();
  render();
}

async function changeBackendAssignmentDueDate(assignmentId) {
  const record = backendAssignments.find((item) => item.id === assignmentId);
  if (!record) return;
  const next = window.prompt("New due date (YYYY-MM-DD)", String(record.due_date).slice(0, 10));
  if (!next) return;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(next)) {
    notify("Enter the due date as YYYY-MM-DD.");
    return;
  }
  try {
    await apiRequest(`/api/training-assignments/${encodeURIComponent(assignmentId)}`, { method: "PATCH", body: { dueDate: next } });
    notify("Due date updated.");
    render();
  } catch (error) {
    notify(error.message);
  }
}

async function openBulkAssignment() {
  let drivers = state.drivers.filter((driver) => driver.status === "Active");
  let courses = state.courses;
  if (backendMode) {
    try {
      const [driverResponse, testResponse] = await Promise.all([
        apiRequest("/api/drivers"),
        apiRequest(isDeveloperWorkspace() ? "/api/tests" : "/api/assignable-tests")
      ]);
      drivers = driverResponse.drivers.filter((driver) => driver.status === "Active");
      courses = testResponse.tests.map((test) => ({ id: test.id, title: test.title }));
    } catch (error) {
      notify(error.message);
      return;
    }
  }
  openDialog("Bulk assign training", `
    <form id="bulk-assignment-form" class="form-grid">
      <div class="field full"><label for="bulk-driver-search">Search drivers</label><input id="bulk-driver-search" type="search" placeholder="Name or employee ID"></div>
      <div class="field full"><label class="checkbox"><input id="bulk-select-all" type="checkbox"> Select All Active Drivers</label></div>
      <div class="field full">
        <label>Active drivers</label>
        <div id="bulk-driver-list" class="bulk-list">${drivers.map((driver) => `
          <label class="checkbox bulk-driver-option" data-driver-search="${escapeHtml(`${driver.name} ${driver.employeeId || driver.id}`.toLowerCase())}">
            <input type="checkbox" name="driverIds" value="${escapeHtml(driver.employeeId || driver.id)}">
            ${escapeHtml(driver.name)} (${escapeHtml(driver.employeeId || driver.id)})
          </label>`).join("")}</div>
      </div>
      <div class="field full"><label>Training courses</label>
        <div class="bulk-list">${courses.map((course) => `
          <label class="checkbox"><input type="checkbox" name="courseIds" value="${escapeHtml(course.id)}">${escapeHtml(course.title)}</label>`).join("")}</div>
      </div>
      <div class="field"><label for="bulk-due-date">Training deadline</label><input id="bulk-due-date" name="dueDate" type="date" required></div>
      <div class="actions field full"><button class="btn" type="submit">Review bulk assignments</button><button class="btn secondary" type="button" data-close-dialog>Cancel</button></div>
    </form>`, true);
}

function renderNotificationOutbox(notifications) {
  const target = document.querySelector("#notification-outbox");
  if (!target) return;
  target.innerHTML = notifications.length
    ? `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Type</th><th>Recipient</th><th>Subject</th><th>Status</th><th>Attempts</th><th>Action</th></tr></thead><tbody>${notifications.map((item) => `<tr><td>${escapeHtml(new Date(item.created_at).toLocaleString())}</td><td>${escapeHtml(item.notification_type)}</td><td>${escapeHtml(item.recipient)}</td><td>${escapeHtml(item.subject)}</td><td>${escapeHtml(item.delivery_status === "Sent" ? "Sent (SES accepted)" : item.delivery_status)}${item.last_error ? `<div class="meta">${escapeHtml(item.last_error)}</div>` : ""}</td><td>${item.attempts}</td><td>${item.retryable === true ? `<button class="btn secondary small" data-retry-notification="${escapeHtml(item.id)}">Retry</button>` : "—"}</td></tr>`).join("")}</tbody></table></div>`
    : '<div class="card empty">No notifications have been recorded.</div>';
}

function renderNotificationTemplates(templates) {
  const target = document.querySelector("#notification-template-list");
  if (!target) return;
  target.innerHTML = templates.length
    ? `<div class="grid two">${templates.map((template) => `
      <article class="card notification-template-card">
        <span class="badge ${template.enabled ? "completed" : "expired"}">${template.enabled ? "Enabled" : "Disabled"}</span>
        <h2>${escapeHtml(template.name)}</h2>
        <div class="meta">${escapeHtml(template.notification_type)} · ${Array.isArray(template.reminders) ? template.reminders.length : 0} reminder${Array.isArray(template.reminders) && template.reminders.length === 1 ? "" : "s"}</div>
        <p><strong>Subject:</strong> ${escapeHtml(template.subject)}</p>
        <p class="muted">${escapeHtml(template.body)}</p>
        <div class="actions"><button class="btn secondary small" data-notification-action="edit-template" data-template-id="${escapeHtml(template.id)}">Edit</button><button class="btn secondary small" data-notification-action="preview-template" data-template-id="${escapeHtml(template.id)}">Preview</button><button class="btn small" data-notification-action="toggle-template" data-template-id="${escapeHtml(template.id)}">${template.enabled ? "Disable" : "Enable"}</button></div>
      </article>`).join("")}</div>`
    : '<div class="card empty">No email templates exist.</div>';
  const testSelect = document.querySelector("#notification-test-template");
  if (testSelect) testSelect.innerHTML = `<option value="">Default test template</option>${templates.map((template) => `<option value="${escapeHtml(template.id)}">${escapeHtml(template.name)}</option>`).join("")}`;
}

function renderBrowserNotificationTemplates() {
  renderNotificationTemplates(state.notificationTemplates);
  renderNotificationOutbox(state.notificationOutbox);
}

function reminderText(reminders) {
  return (reminders || []).map((item) => `${item.amount} ${item.unit}${item.recurring ? " recurring" : ""}`).join("\n");
}

function parseReminderText(value) {
  return String(value || "").split("\n").map((line) => line.trim()).filter(Boolean).map((line) => {
    const [amountText, unitText, ...flags] = line.split(/\s+/);
    const amount = Math.max(1, Number(amountText || 1));
    const unit = unitText === "hours" ? "hours" : "days";
    return { amount, unit, recurring: flags.includes("recurring") };
  });
}

function notificationTemplateForm(template = null) {
  const notificationType = template?.notificationType || template?.notification_type;
  const reminders = template?.reminders;
  openDialog(template ? "Edit email template" : "Create email template", `
    <form id="notification-template-form" class="form-grid" ${template ? `data-template-id="${escapeHtml(template.id)}"` : ""}>
      <div class="field"><label for="notification-template-name">Template name</label><input id="notification-template-name" name="name" value="${escapeHtml(template?.name || "")}" required></div>
      <div class="field"><label for="notification-template-type">Notification type</label><select id="notification-template-type" name="notificationType"><option value="assignment" ${notificationType === "assignment" ? "selected" : ""}>New assignment</option><option value="upcoming" ${notificationType === "upcoming" ? "selected" : ""}>Upcoming due date</option><option value="overdue" ${notificationType === "overdue" ? "selected" : ""}>Overdue assignment</option><option value="completion" ${notificationType === "completion" ? "selected" : ""}>Course completion</option><option value="recurring" ${notificationType === "recurring" ? "selected" : ""}>Recurring overdue</option></select></div>
      <div class="field full"><label class="checkbox"><input name="enabled" type="checkbox" ${template?.enabled !== false ? "checked" : ""}> Enable this template</label></div>
      <div class="field full"><label for="notification-template-subject">Email subject</label><input id="notification-template-subject" name="subject" value="${escapeHtml(template?.subject || "")}" required></div>
      <div class="field full"><label for="notification-template-body">Message body</label><textarea id="notification-template-body" name="body" rows="7" required>${escapeHtml(template?.body || "")}</textarea></div>
      <div class="field full"><label>Dynamic placeholders</label><div class="meta">{{driverName}} · {{courseName}} · {{assignmentDate}} · {{dueDate}} · {{companyName}} · {{lmsLoginLink}}</div></div>
      <div class="field full"><label for="notification-template-reminders">Reminder schedule (one per line)</label><textarea id="notification-template-reminders" name="reminders" rows="4" placeholder="3 days&#10;24 hours&#10;1 days recurring">${escapeHtml(reminderText(template?.reminders))}</textarea><small class="muted">Use “amount unit”, for example “3 days” or “24 hours”. Upcoming reminders are before the deadline; overdue reminders are after it. Add “recurring” to overdue reminders to repeat up to six times.</small></div>
      <div class="actions field full"><button class="btn" type="submit">${template ? "Save template" : "Create template"}</button><button class="btn secondary" type="button" data-close-dialog>Cancel</button></div>
    </form>`, true);
}

const TEST_EMAIL_SUBJECT_PREFIX = "[TEST EMAIL]";
const TEST_EMAIL_DISCLAIMER = "This is a test notification generated by the Delgado Logistics LMS. No actual training assignment has been created.";

function interpolateBrowserTemplate(template) {
  const values = {
    "{{driverName}}": "Jason Taylor (Test)",
    "{{courseName}}": "Hours of Service Essentials",
    "{{assignmentDate}}": "01/15/2027",
    "{{dueDate}}": "01/31/2027",
    "{{companyName}}": "Delgado Logistics",
    "{{lmsLoginLink}}": "https://delgado-logistics.example/lms"
  };
  let subject = template.subject;
  let body = template.body;
  for (const [token, value] of Object.entries(values)) {
    subject = subject.split(token).join(value);
    body = body.split(token).join(value);
  }
  return { subject, body };
}

// Prototype-mode counterpart of the server's renderTestEmail(): clearly marks the simulated test message.
function renderBrowserTestEmail(template) {
  const preview = template ? interpolateBrowserTemplate(template) : { subject: "Delgado Logistics: Test email", body: "This is a simulated test email from Delgado Logistics LMS." };
  const subject = preview.subject.trim();
  return {
    subject: subject.startsWith(TEST_EMAIL_SUBJECT_PREFIX) ? subject : `${TEST_EMAIL_SUBJECT_PREFIX} ${subject}`,
    body: `${TEST_EMAIL_DISCLAIMER}\n\n${preview.body}`
  };
}

async function renderNotifications() {
  main.innerHTML = `<div class="page-head"><div><h1>Email notification settings</h1><p class="lead">Create templates, configure due-date reminders, and review email sending history.</p></div><div class="actions"><button class="btn" data-notification-action="create-template">Create template</button></div></div>
    <div id="notification-delivery-status" class="notice warning section">Actual email delivery is disabled. Amazon SES delivery must be enabled with secured credentials and AWS infrastructure.</div>
    <section class="section"><h2>Email templates</h2><div id="notification-template-list">Loading…</div></section>
    <section class="section"><h2>Delivery history</h2><div id="notification-outbox">Loading…</div></section>
    <section class="section"><h2>Test email</h2><form id="notification-test-form" class="form-grid"><div class="field"><label for="notification-test-email">Recipient email</label><input id="notification-test-email" name="recipient" type="email" required></div><div class="field"><label for="notification-test-template">Template</label><select id="notification-test-template" name="templateId"><option value="">Default test template</option></select></div><div class="actions field full"><button class="btn" type="submit">Send test email</button></div></form></section>`;
  if (!backendMode) {
    renderBrowserNotificationTemplates();
    return;
  }
  try {
    const [templateResponse, outboxResponse] = await Promise.all([
      apiRequest("/api/notification-templates"),
      apiRequest("/api/notifications/outbox")
    ]);
    const deliveryStatus = document.querySelector("#notification-delivery-status");
    if (deliveryStatus && outboxResponse.emailDeliveryEnabled) {
      deliveryStatus.classList.remove("warning");
      deliveryStatus.textContent = "Live Amazon SES sending is configured." +
        (outboxResponse.emailTestRestricted ? " Sandbox testing: only the configured test recipient is permitted." : "") +
        (outboxResponse.reminderDeliveryEnabled ? " Scheduled reminders enabled." : " Scheduled reminder worker is disabled.");
    }
    renderNotificationTemplates(templateResponse.templates);
    renderNotificationOutbox(outboxResponse.notifications);
  } catch (error) {
    document.querySelector("#notification-template-list").innerHTML = `<div class="notice error">${escapeHtml(error.message)}</div>`;
  }
}

// ---------------------------------------------------------------------------------------------
// Administrator account management (invitation-based provisioning)
// ---------------------------------------------------------------------------------------------
const ACCOUNT_STATUS_LABELS = {
  active: "Active",
  invited: "Invitation pending",
  invitation_expired: "Invitation expired",
  invitation_revoked: "Invitation revoked",
  password_change_required: "Password change required",
  suspended: "Suspended"
};
let accountDirectory = [];
let accountFeatures = { employeeLogins: false, temporaryPasswords: false, invitationsEnabled: false, cognitoProvisioningEnabled: false };

function invitationCheckbox(existingRecord) {
  if (!backendMode || !isDeveloperWorkspace() || existingRecord) return "";
  return `<div class="field full"><label class="checkbox"><input id="send-account-invitation" name="sendInvitation" type="checkbox"> Send account invitation (the person signs in with the email entered above)</label></div>`;
}

function driverInvitation(driver) {
  return {
    role: "driver",
    email: driver.email,
    driverId: driver.employeeId || driver.id,
    displayName: driver.name,
    personnel: { employeeId: driver.employeeId || driver.id, name: driver.name, truckNumber: driver.truckNumber || "", email: driver.email, phone: driver.phone || "" }
  };
}

function officeInvitation(employee) {
  return {
    role: "office_employee",
    email: employee.email,
    officeEmployeeId: employee.employeeId || employee.id,
    displayName: `${employee.firstName || ""} ${employee.lastName || ""}`.trim(),
    personnel: {
      employeeId: employee.employeeId || employee.id,
      firstName: employee.firstName,
      lastName: employee.lastName,
      email: employee.email,
      phone: employee.phone || "",
      jobTitle: employee.jobTitle || "",
      department: employee.department || "",
      hireDate: normalizeHireDate(employee.hireDate) || null
    }
  };
}

function accountRequest(path, body = {}, method = "POST") {
  return apiRequest(path, { method, body }).catch((error) => {
    notify(error.message);
    throw error;
  });
}

async function sendPersonnelInvitation(invitation) {
  if (!invitation.email) {
    notify("Add an email address before sending an account invitation.");
    return;
  }
  try {
    const result = await apiRequest("/api/admin/invitations", { method: "POST", body: invitation });
    showInvitationResult(result);
    if (view === "accounts") renderAccountManagement();
  } catch (error) {
    notify(error.message);
  }
}

function showInvitationResult(result) {
  const delivery = result.email?.simulated
    ? "Email delivery is simulated in this environment; the message is available in the development mailbox."
    : result.email?.deliveryStatus === "Failed"
      ? `Email delivery failed: ${result.email.lastError}`
      : "The invitation email has been sent.";
  openDialog(result.email?.deliveryStatus === "Failed" ? "Invitation delivery failed" : result.resent ? "Invitation re-sent" : "Invitation sent", `
    <div class="notice">${escapeHtml(result.account.email)} has been invited as ${escapeHtml(result.account.roleName)}. The activation link can be used once and expires in ${result.invitation.expiresInHours} hours.</div>
    <p class="section">${escapeHtml(delivery)}</p>
    ${result.activationUrl ? `<div class="field full section"><label for="invitation-link">Development activation link</label><input id="invitation-link" class="mailbox-link" readonly value="${escapeHtml(result.activationUrl)}"><div class="actions"><button class="btn secondary small" type="button" data-account-action="copy-link" data-link="${escapeHtml(result.activationUrl)}">Copy link</button></div></div>` : ""}
    <div class="actions section"><button class="btn" type="button" data-close-dialog>Done</button></div>`);
}

function formatDateTime(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

function accountStatusDetail(account) {
  if (account.status === "invited" && account.pendingInvitation) {
    const hours = Math.max(0, Math.round((new Date(account.pendingInvitation.expiresAt) - Date.now()) / 3_600_000));
    return `Link expires in ${hours} hour${hours === 1 ? "" : "s"}`;
  }
  if (account.status === "suspended") return account.suspendedReason ? `Reason: ${account.suspendedReason}` : "";
  if (account.status === "invitation_expired") return "Resend to issue a new link";
  return "";
}

function accountActionButtons(account) {
  const self = backendUser?.id === account.id;
  const buttons = [];
  if (account.staffAccess === "developer") return '<span class="muted">Developer · managed in Cognito / server configuration</span>';
  if (["driver", "office_employee"].includes(account.role)) buttons.push(["view-as-learner", "View as learner", "btn secondary small"]);
  if (account.role === "office_employee") {
    if (account.staffAccess === "admin") buttons.push(["revoke-admin", "Remove admin access", "btn secondary small"]);
    else if (account.status === "active" && (backendAuthMode !== "cognito" || (account.cognitoManaged && accountFeatures.cognitoProvisioningEnabled))) buttons.push(["grant-admin", "Grant admin access", "btn secondary small"]);
    if (accountFeatures.mfaInvitationsEnabled && account.staffAccess === "none" && account.status === "active" && account.cognitoManaged && account.cognitoLinked)
      buttons.push(["invite-mfa", account.mfaInvitedAt ? "Resend MFA enrollment invitation" : "Send MFA enrollment invitation", "btn secondary small"]);
  }
  if (account.status === "suspended") {
    buttons.push(["reactivate", "Reactivate account", "btn small"]);
  } else {
    if (accountFeatures.invitationsEnabled && account.status !== "active" && account.status !== "password_change_required") buttons.push(["resend", "Resend invitation", "btn small"]);
    if (account.status === "invited") buttons.push(["revoke", "Revoke invitation", "btn secondary small"]);
    if (backendAuthMode === "cognito" ? account.status === "active" && account.cognitoManaged && accountFeatures.cognitoProvisioningEnabled : account.hasPassword) buttons.push(["reset-password", "Reset password", "btn secondary small"]);
    if (accountFeatures.temporaryPasswords && account.hasPassword && !self) buttons.push(["temporary-password", "Issue temporary password", "btn secondary small"]);
    if (!self) buttons.push(["suspend", "Suspend account", "btn danger small"]);
  }
  return `<div class="account-actions">${buttons.map(([action, label, className]) =>
    `<button class="${className}" type="button" data-account-action="${action}" data-user-id="${escapeHtml(account.id)}" data-email="${escapeHtml(account.email)}">${label}</button>`).join("")}</div>`;
}

function renderAccountTable() {
  const target = document.querySelector("#account-table");
  if (!target) return;
  const search = (document.querySelector("#account-search")?.value || "").trim().toLowerCase();
  const statusFilter = document.querySelector("#account-status-filter")?.value || "all";
  const rows = accountDirectory.filter((account) => {
    if (statusFilter !== "all" && account.status !== statusFilter) return false;
    if (!search) return true;
    return [account.email, account.username, account.displayName, account.personnelId, account.roleName].some((value) => String(value || "").toLowerCase().includes(search));
  });
  target.innerHTML = rows.length ? `<div class="table-wrap"><table class="account-table">
    <thead><tr><th>Account</th><th>Username</th><th>Role</th><th>Status</th>${cognitoMfaEnrollmentEnabled ? "<th>MFA</th>" : ""}<th>Invited</th><th>Activated</th><th>Last login</th><th>Actions</th></tr></thead>
    <tbody>${rows.map((account) => `<tr data-account-row="${escapeHtml(account.email)}">
      <td><strong>${escapeHtml(account.displayName)}</strong><br><span class="muted">${escapeHtml(account.email)}${account.personnelId ? ` · ${escapeHtml(account.personnelId)}` : ""}</span></td>
      <td>${account.username ? `<code class="account-username">${escapeHtml(account.username)}</code>` : '<span class="muted">—</span>'}</td>
      <td>${escapeHtml(account.roleName)}</td>
      <td><span class="badge ${escapeHtml(account.status)}">${escapeHtml(ACCOUNT_STATUS_LABELS[account.status] || account.status)}</span>${accountStatusDetail(account) ? `<br><small class="muted">${escapeHtml(accountStatusDetail(account))}</small>` : ""}</td>
      ${cognitoMfaEnrollmentEnabled ? `<td><span data-mfa-status="${escapeHtml(account.id)}">${account.status === "active" && account.cognitoLinked && account.cognitoManaged && accountFeatures.cognitoProvisioningEnabled ? "Checking…" : "Not available"}</span>${account.mfaInvitedAt ? `<br><small>Invited ${escapeHtml(formatDateTime(account.mfaInvitedAt))}</small>` : ""}</td>` : ""}
      <td>${escapeHtml(formatDateTime(account.invitedAt))}</td>
      <td>${escapeHtml(formatDateTime(account.activatedAt))}</td>
      <td>${escapeHtml(formatDateTime(account.lastLoginAt))}</td>
      <td>${accountActionButtons(account)}</td>
    </tr>`).join("")}</tbody></table></div>` : '<div class="card empty">No accounts match these filters.</div>';
  const cells = [...target.querySelectorAll("[data-mfa-status]")].filter(cell => cell.textContent === "Checking…");
  let next = 0;
  async function loadStatus() {
    while (next < cells.length) {
      const cell = cells[next++];
      if (!cell.isConnected) continue;
      try {
        const status = await apiRequest(`/api/admin/accounts/${encodeURIComponent(cell.dataset.mfaStatus)}/mfa-status`);
        cell.textContent = status.enrolled ? (status.preferred ? "Enrolled" : "Enrolled; not preferred") : "Not enrolled";
      } catch {
        cell.textContent = "Status unavailable";
      }
    }
  }
  for (let i = 0; i < Math.min(cells.length, 4); i++) void loadStatus();
}

function renderAccountSummary() {
  const target = document.querySelector("#account-summary");
  if (!target) return;
  const count = (status) => accountDirectory.filter((account) => account.status === status).length;
  target.innerHTML = [
    metric("Active accounts", count("active") + count("password_change_required"), "Can sign in"),
    metric("Pending invitations", count("invited"), "Awaiting activation"),
    metric("Expired or revoked", count("invitation_expired") + count("invitation_revoked"), "Need a new invitation"),
    metric("Suspended", count("suspended"), "Sign-in blocked")
  ].join("");
}

function renderInvitablePersonnel(personnel) {
  const target = document.querySelector("#invitable-list");
  if (!target) return;
  target.innerHTML = personnel.length ? `<div class="table-wrap"><table>
    <thead><tr><th>Name</th><th>Type</th><th>ID</th><th>Email</th><th>Status</th><th></th></tr></thead>
    <tbody>${personnel.map((person) => `<tr>
      <td><strong>${escapeHtml(person.name)}</strong></td>
      <td>${person.type === "driver" ? "Driver" : "Office Employee"}</td>
      <td>${escapeHtml(person.employeeId || person.id)}</td>
      <td>${person.email ? escapeHtml(person.email) : '<span class="muted">No email on record</span>'}</td>
      <td>${escapeHtml(person.status)}</td>
      <td><button class="btn small" type="button" data-account-action="invite-person" data-role="${escapeHtml(person.role)}" data-person-id="${escapeHtml(person.id)}" data-email="${escapeHtml(person.email)}" data-name="${escapeHtml(person.name)}" ${accountFeatures.invitationsEnabled && person.email && !person.emailInUse && (backendAuthMode !== "cognito" || person.status === "Active") ? "" : "disabled"} title="${person.emailInUse ? "This email already belongs to an account" : ""}">Send invitation</button></td>
    </tr>`).join("")}</tbody></table></div>` : '<div class="card empty">Every personnel record with an email address already has an account.</div>';
}

function renderAccountMailbox(messages) {
  const target = document.querySelector("#account-mailbox");
  if (!target) return;
  target.innerHTML = messages.length ? `<div class="grid two">${messages.map((message) => `
    <article class="mailbox-message">
      <span class="badge ${message.deliveryStatus === "Failed" ? "failed" : message.deliveryStatus === "Sent" ? "completed" : "open"}">${escapeHtml(message.deliveryStatus)}</span>
      <h3>${escapeHtml(message.subject)}</h3>
      <div class="muted">To ${escapeHtml(message.recipient)} · ${escapeHtml(message.type === "account_invitation" ? "Account invitation" : "Password reset")} · ${escapeHtml(formatDateTime(message.createdAt))}</div>
      <pre>${escapeHtml(message.body)}</pre>
      ${message.link ? `<div class="actions"><a class="btn small" href="${escapeHtml(message.link)}" target="_blank" rel="noopener">Open link</a><button class="btn secondary small" type="button" data-account-action="copy-link" data-link="${escapeHtml(message.link)}">Copy link</button></div>` : ""}
    </article>`).join("")}</div>` : '<div class="card empty">No account emails have been generated yet.</div>';
}

async function loadAccountTemplates() {
  const target = document.querySelector("#account-templates");
  if (!target) return;
  try {
    const { templates } = await apiRequest("/api/admin/account-email-templates");
    target.innerHTML = `${backendAuthMode === "cognito" ? '<p class="muted">Cognito manages password recovery and MFA. The invitation template below is sent through SES.</p>' : ""}<div class="grid two">${templates.filter(template => backendAuthMode !== "cognito" || template.templateKey === "invitation").map((template) => `
      <form class="card account-template-form form-grid" data-template-key="${escapeHtml(template.templateKey)}">
        <h3 class="field full">${escapeHtml(template.name)}</h3>
        <div class="field full"><label for="account-template-subject-${escapeHtml(template.templateKey)}">Email subject</label><input id="account-template-subject-${escapeHtml(template.templateKey)}" name="subject" value="${escapeHtml(template.subject)}" required></div>
        <div class="field full"><label for="account-template-body-${escapeHtml(template.templateKey)}">Message body</label><textarea id="account-template-body-${escapeHtml(template.templateKey)}" name="body" rows="9" required>${escapeHtml(template.body)}</textarea></div>
        <div class="field full"><label>Dynamic placeholders</label><div class="meta">${template.placeholders.map(escapeHtml).join(" · ")}</div></div>
        <div class="actions field full"><button class="btn" type="submit">Save ${escapeHtml(template.name.toLowerCase())} template</button><button class="btn secondary" type="button" data-account-action="preview-template" data-template-key="${escapeHtml(template.templateKey)}">Preview</button></div>
      </form>`).join("")}</div>`;
  } catch (error) {
    target.innerHTML = `<div class="notice error">${escapeHtml(error.message)}</div>`;
  }
}

async function renderAccountManagement() {
  main.innerHTML = `
    <div class="page-head">
      <div><h1>Account management</h1><p class="lead">Invite drivers and office employees by email, track activation, and manage authentication accounts. ${backendAuthMode === "cognito" ? "Production accounts sign in using their email address through Cognito." : "Accounts sign in with their email address or their employee ID."}</p></div>
      <div class="actions"><button class="btn secondary" type="button" id="provision-employee-logins" hidden>Generate employee logins</button><button class="btn" type="button" data-account-action="open-bulk-invite" disabled>Invite personnel</button></div>
    </div>
    <div id="employee-logins-notice" class="notice" hidden>Development &amp; testing only: <strong>Generate employee logins</strong> creates an individual login for every existing driver and office employee record (username = employee ID) with a unique temporary password that must be changed at first sign-in. Records that already have an account are linked, never duplicated.</div>
    <div id="account-provisioning-notice" class="notice" hidden>Enable Cognito provisioning and live email delivery before inviting personnel.</div>
    <div id="account-summary" class="grid cards"></div>
    <section class="section" id="learner-preview-section">
      <h2>View as learner</h2>
      <p class="muted">Developer only. Opens the selected driver's or office employee's actual training portal — their assigned courses, progress, assessment history, scores, and certificates — in a read-only, time-limited preview. You stay signed in as yourself: no password is used or reset and no learner session is created. The preview cannot change progress, submit assessments, generate certificates, alter accounts, or send notifications, and every preview is recorded in the audit log.</p>
      <div id="learner-preview-picker">Loading accounts…</div>
    </section>
    <section class="section">
      <h2>Authentication accounts</h2>
      <div class="toolbar section">
        <input id="account-search" type="search" placeholder="Search by name, email, or ID" aria-label="Search accounts">
        <select id="account-status-filter" aria-label="Filter by account status"><option value="all">All statuses</option>${Object.entries(ACCOUNT_STATUS_LABELS).map(([value, label]) => `<option value="${value}">${label}</option>`).join("")}</select>
      </div>
      <div id="account-table">Loading accounts…</div>
    </section>
    <section class="section"><h2>Personnel without accounts</h2><p class="muted">Driver and office employee records that have not been invited yet. Add an email address to a record to enable its invitation.</p><div id="invitable-list">Loading…</div></section>
    <section class="section" id="account-mailbox-section" hidden><h2>Development mailbox</h2><p class="muted">Email delivery is simulated until production email delivery is configured. Messages below show exactly what recipients would receive, including their secure links.</p><div id="account-mailbox"></div></section>
    <section class="section"><h2>Account email templates</h2><div id="account-templates">Loading…</div></section>`;
  if (!backendMode) return;
  try {
    const [accounts, invitable, mailbox] = await Promise.all([
      apiRequest("/api/admin/accounts"),
      apiRequest("/api/admin/accounts/invitable"),
      apiRequest("/api/admin/accounts/mailbox")
    ]);
    accountDirectory = accounts.accounts;
    accountFeatures = { employeeLogins: Boolean(accounts.employeeLogins), temporaryPasswords: Boolean(accounts.temporaryPasswords),
      invitationsEnabled: Boolean(accounts.invitationsEnabled), cognitoProvisioningEnabled: Boolean(accounts.cognitoProvisioningEnabled), mfaInvitationsEnabled: Boolean(accounts.mfaInvitationsEnabled) };
    const inviteButton = document.querySelector('[data-account-action="open-bulk-invite"]');
    if (inviteButton) inviteButton.disabled = !accountFeatures.invitationsEnabled;
    const inviteNotice = document.querySelector("#account-provisioning-notice");
    if (inviteNotice) inviteNotice.hidden = accountFeatures.invitationsEnabled;
    const provisionButton = document.querySelector("#provision-employee-logins");
    const provisionNotice = document.querySelector("#employee-logins-notice");
    if (provisionButton) provisionButton.hidden = !accountFeatures.employeeLogins;
    if (provisionNotice) provisionNotice.hidden = !accountFeatures.employeeLogins;
    renderAccountSummary();
    renderAccountTable();
    renderLearnerPreviewPicker();
    renderInvitablePersonnel(invitable.personnel);
    const mailboxSection = document.querySelector("#account-mailbox-section");
    if (mailboxSection) {
      mailboxSection.hidden = !mailbox.developmentMailbox;
      if (mailbox.developmentMailbox) renderAccountMailbox(mailbox.messages);
    }
    await loadAccountTemplates();
  } catch (error) {
    const target = document.querySelector("#account-table");
    if (target) target.innerHTML = `<div class="notice error">${escapeHtml(error.message)}</div>`;
  }
}

function credentialRow(item) {
  return `<tr><td><strong>${escapeHtml(item.name || item.employeeId)}</strong><br><span class="muted">${escapeHtml(item.employeeId)} · ${escapeHtml(item.role === "driver" ? "Driver" : "Office employee")}</span></td>
    <td><code class="account-username">${escapeHtml(item.username)}</code></td>
    <td>${item.temporaryPassword ? `<code class="temporary-password">${escapeHtml(item.temporaryPassword)}</code>` : '<span class="muted">unchanged</span>'}</td>
    <td>${escapeHtml(item.status === "suspended" ? "Suspended (inactive record)" : item.temporaryPassword ? "Must change at first sign-in" : "Existing account linked")}</td></tr>`;
}

async function provisionEmployeeLogins(button) {
  if (!window.confirm("Create individual logins for every driver and office employee record that does not have one yet? Temporary passwords are shown once.")) return;
  button.disabled = true;
  try {
    const { summary } = await apiRequest("/api/admin/employee-accounts/provision", { method: "POST" });
    const rows = [...summary.created, ...summary.linked];
    openDialog("Employee logins", `
      <div class="notice warning">Temporary passwords are displayed <strong>once</strong> and are stored only as secure hashes. Share them privately; each employee must choose a new password at first sign-in.</div>
      <div class="grid cards section">${metric("Created", summary.created.length, "New logins with temporary passwords")}${metric("Linked", summary.linked.length, "Existing accounts now accept the employee ID")}${metric("Unchanged", summary.unchanged.length, "Already had a login")}</div>
      ${rows.length ? `<div class="table-wrap"><table class="credentials-table"><thead><tr><th>Employee</th><th>Username</th><th>Temporary password</th><th>Status</th></tr></thead><tbody>${rows.map(credentialRow).join("")}</tbody></table></div>` : '<p class="muted">Every personnel record already has a login.</p>'}
      <div class="actions section"><button class="btn" type="button" data-close-dialog>Done</button></div>`, true);
    await renderAccountManagement();
  } catch (error) {
    notify(error.message);
  } finally {
    button.disabled = false;
  }
}

async function issueTemporaryPassword(userId, email) {
  if (!window.confirm(`Issue a new temporary password for ${email}? The current password stops working immediately and the account must choose a new password at next sign-in.`)) return;
  try {
    const { credentials } = await apiRequest(`/api/admin/accounts/${encodeURIComponent(userId)}/temporary-password`, { method: "POST" });
    openDialog("Temporary password issued", `
      <div class="notice warning">Shown once. Share it privately — it is stored only as a secure hash.</div>
      <dl class="credential-list">
        <dt>Username</dt><dd><code class="account-username">${escapeHtml(credentials.username || credentials.email)}</code></dd>
        <dt>Email</dt><dd>${escapeHtml(credentials.email)}</dd>
        <dt>Temporary password</dt><dd><code class="temporary-password" id="issued-temporary-password">${escapeHtml(credentials.temporaryPassword)}</code></dd>
      </dl>
      <div class="actions section"><button class="btn" type="button" data-close-dialog>Done</button></div>`);
    await renderAccountManagement();
  } catch (error) {
    notify(error.message);
  }
}

async function openBulkInvite() {
  let personnel = [];
  try {
    ({ personnel } = await apiRequest("/api/admin/accounts/invitable"));
  } catch (error) {
    notify(error.message);
    return;
  }
  const invitable = personnel.filter((person) => person.email && !person.emailInUse && (backendAuthMode !== "cognito" || person.status === "Active"));
  openDialog("Invite personnel", `
    <form id="bulk-invite-form" class="form-grid">
      <div class="field full"><label for="bulk-invite-search">Search personnel</label><input id="bulk-invite-search" type="search" placeholder="Name, ID, or email"></div>
      <div class="field full"><label class="checkbox"><input id="bulk-invite-select-all" type="checkbox"> Select all</label></div>
      <div class="field full"><label>Personnel without accounts</label>
        <div id="bulk-invite-list" class="bulk-list">${invitable.length ? invitable.map((person) => `
          <label class="checkbox bulk-invite-option" data-invite-search="${escapeHtml(`${person.name} ${person.employeeId || person.id} ${person.email}`.toLowerCase())}">
            <input type="checkbox" name="people" value="${escapeHtml(`${person.role}:${person.id}:${person.email}`)}">
            ${escapeHtml(person.name)} · ${person.type === "driver" ? "Driver" : "Office Employee"} · ${escapeHtml(person.email)}
          </label>`).join("") : '<p class="muted">Everyone with an email address already has an account.</p>'}</div>
      </div>
      <p class="muted field full">Each person receives a single-use activation link that expires after 24 hours and is asked to create their own password.</p>
      <div class="actions field full"><button class="btn" type="submit" ${invitable.length ? "" : "disabled"}>Send invitations</button><button class="btn secondary" type="button" data-close-dialog>Cancel</button></div>
    </form>`, true);
}

async function submitBulkInvitations(form) {
  const selected = new FormData(form).getAll("people").map(String);
  if (!selected.length) {
    notify("Select at least one person to invite.");
    return;
  }
  const invitations = selected.map((value) => {
    const [role, id, ...emailParts] = value.split(":");
    const email = emailParts.join(":");
    return role === "driver" ? { role, email, driverId: id } : { role, email, officeEmployeeId: id };
  });
  if (!window.confirm(`Send account invitations to ${invitations.length} people?`)) return;
  try {
    const result = await apiRequest("/api/admin/invitations/bulk", { method: "POST", body: { invitations } });
    dialog.close();
    openDialog("Invitation summary", `
      <div class="grid cards">
        ${metric("Sent", result.summary.successful, "Invitations emailed")}
        ${metric("Skipped", result.summary.skipped, "Already have accounts")}
        ${metric("Failed", result.summary.failed, "Could not be processed")}
      </div>
      ${result.skipped.length ? `<section class="section"><h2>Skipped</h2><ul>${result.skipped.map((item) => `<li>${escapeHtml(item.recipient)}: ${escapeHtml(item.reason)}</li>`).join("")}</ul></section>` : ""}
      ${result.failed.length ? `<section class="section"><h2>Failed</h2><ul>${result.failed.map((item) => `<li>${escapeHtml(item.recipient)}: ${escapeHtml(item.reason)}</li>`).join("")}</ul></section>` : ""}
      <div class="actions section"><button class="btn" type="button" data-close-dialog>Done</button></div>`, true);
    renderAccountManagement();
  } catch (error) {
    notify(error.message);
  }
}

function handleAccountAction(target) {
  const action = target.dataset.accountAction;
  const userId = target.dataset.userId;
  const refresh = (message) => () => { notify(message); renderAccountManagement(); };
  if (action === "view-as-learner") {
    void startLearnerPreview(userId);
    return;
  }
  if (action === "invite-mfa") {
    if (!window.confirm(`Send MFA enrollment instructions to ${target.dataset.email}? This does not grant Administrator access.`)) return;
    accountRequest(`/api/admin/accounts/${encodeURIComponent(userId)}/mfa-invitation`)
      .then(refresh("MFA enrollment invitation sent.")).catch(() => {});
    return;
  }
  if (action === "grant-admin" || action === "revoke-admin") {
    const grant = action === "grant-admin";
    if (!window.confirm(`${grant ? "Grant Administrator access to" : "Remove Administrator access from"} ${target.dataset.email}? Their employee training account remains unchanged.`)) return;
    accountRequest(`/api/admin/accounts/${encodeURIComponent(userId)}/staff-access`, { access: grant ? "admin" : "none" }, "PATCH")
      .then(refresh(grant ? "Administrator access granted." : "Administrator access removed.")).catch(() => {});
    return;
  }
  if (action === "open-bulk-invite") openBulkInvite();
  if (action === "invite-person") {
    const role = target.dataset.role;
    sendPersonnelInvitation(role === "driver"
      ? { role, email: target.dataset.email, driverId: target.dataset.personId, displayName: target.dataset.name }
      : { role, email: target.dataset.email, officeEmployeeId: target.dataset.personId, displayName: target.dataset.name });
  }
  if (action === "resend") {
    accountRequest(`/api/admin/accounts/${encodeURIComponent(userId)}/resend-invitation`).then((result) => { showInvitationResult({ ...result, resent: true }); renderAccountManagement(); });
  }
  if (action === "revoke") {
    if (!window.confirm(`Revoke the pending invitation for ${target.dataset.email}? The activation link will stop working.`)) return;
    accountRequest(`/api/admin/accounts/${encodeURIComponent(userId)}/revoke-invitation`).then(refresh("Invitation revoked."));
  }
  if (action === "temporary-password") {
    issueTemporaryPassword(userId, target.dataset.email);
    return;
  }
  if (action === "reset-password") {
    if (!window.confirm(backendAuthMode === "cognito" ? `Request a Cognito password reset for ${target.dataset.email}? They will need to use the company sign-in page to reset their password.` : `Email a password reset link to ${target.dataset.email}?`)) return;
    accountRequest(`/api/admin/accounts/${encodeURIComponent(userId)}/reset-password`).then((result) => {
      if (result.provider === "cognito") {
        openDialog("Cognito password reset requested", `<div class="notice">Cognito accepted the reset request for ${escapeHtml(result.account.email)}. The employee must complete account recovery on the company sign-in page. Delivery of the recovery code depends on the user pool configuration.</div><div class="actions section"><button class="btn" type="button" data-close-dialog>Done</button></div>`);
        renderAccountManagement();
        return;
      }
      openDialog("Password reset issued", `
        <div class="notice">A single-use password reset link was ${result.email.simulated ? "generated for" : "emailed to"} ${escapeHtml(result.email.recipient)}. It expires at ${escapeHtml(formatDateTime(result.expiresAt))}.</div>
        ${result.resetUrl ? `<div class="field full section"><label for="reset-link">Development reset link</label><input id="reset-link" class="mailbox-link" readonly value="${escapeHtml(result.resetUrl)}"><div class="actions"><button class="btn secondary small" type="button" data-account-action="copy-link" data-link="${escapeHtml(result.resetUrl)}">Copy link</button></div></div>` : ""}
        <div class="actions section"><button class="btn" type="button" data-close-dialog>Done</button></div>`);
      renderAccountManagement();
    });
  }
  if (action === "suspend") {
    openDialog("Suspend account", `
      <form id="account-suspend-form" class="form-grid" data-user-id="${escapeHtml(userId)}">
        <p class="field full">Suspending <strong>${escapeHtml(target.dataset.email)}</strong> blocks sign-in immediately and ends any active session. Training records are preserved.</p>
        <div class="field full"><label for="account-suspend-reason">Reason</label><input id="account-suspend-reason" name="reason" required placeholder="For example: Left the company"></div>
        <div class="actions field full"><button class="btn danger" type="submit">Suspend account</button><button class="btn secondary" type="button" data-close-dialog>Cancel</button></div>
      </form>`);
  }
  if (action === "reactivate") {
    accountRequest(`/api/admin/accounts/${encodeURIComponent(userId)}/reactivate`).then(refresh("Account reactivated."));
  }
  if (action === "preview-template") {
    const form = target.closest("form");
    const data = form ? new FormData(form) : null;
    accountRequest(`/api/admin/account-email-templates/${encodeURIComponent(target.dataset.templateKey)}/preview`, data ? { subject: data.get("subject"), body: data.get("body") } : {})
      .then(({ preview }) => openDialog("Email preview", `<div class="notice"><strong>Subject:</strong> ${escapeHtml(preview.subject)}</div><div class="card section"><pre class="mailbox-message">${escapeHtml(preview.body)}</pre></div><div class="actions"><button class="btn" type="button" data-close-dialog>Close</button></div>`));
  }
  if (action === "copy-link") {
    navigator.clipboard?.writeText(target.dataset.link).then(() => notify("Link copied to clipboard.")).catch(() => notify("Copy the link from the field manually."));
  }
}

async function renderAuditLog() {
  main.innerHTML = `
    <div class="page-head"><div><h1>Administrative audit log</h1><p class="lead">Search append-only administrative events and export the audit trail.</p></div><button class="btn" id="export-audit-csv">Export CSV</button></div>
    <div class="toolbar section">
      <input id="audit-search" type="search" placeholder="Search users, actions, or records">
      <input id="audit-from" type="date" aria-label="Audit start date">
      <input id="audit-to" type="date" aria-label="Audit end date">
      <input id="audit-action" type="search" placeholder="Action filter">
      <input id="audit-driver" type="search" placeholder="Driver record filter">
    </div>
    <div id="audit-event-table">${backendMode ? "Loading audit events…" : '<div class="card empty">Audit events are stored server-side in authenticated LMS mode.</div>'}</div>`;
  if (backendMode) await loadAuditEvents();
}

async function loadAuditEvents() {
  if (!backendMode) return;
  const params = new URLSearchParams();
  const search = document.querySelector("#audit-search")?.value.trim();
  const action = document.querySelector("#audit-action")?.value.trim();
  const driverId = document.querySelector("#audit-driver")?.value.trim();
  const from = document.querySelector("#audit-from")?.value;
  const to = document.querySelector("#audit-to")?.value;
  if (search) params.set("search", search);
  if (action) params.set("action", action);
  if (driverId) params.set("driverId", driverId);
  if (from) params.set("from", from);
  if (to) params.set("to", to);
  try {
    const response = await apiRequest(`/api/audit-events${params.size ? `?${params}` : ""}`);
    const target = document.querySelector("#audit-event-table");
    target.innerHTML = response.events.length
      ? `<div class="table-wrap"><table><thead><tr><th>Event ID</th><th>Date / time</th><th>Responsible user</th><th>Action</th><th>Affected record</th><th>Previous</th><th>Updated</th></tr></thead><tbody>${response.events.map((event) => `<tr><td><code>${escapeHtml(event.id)}</code></td><td>${escapeHtml(new Date(event.occurred_at).toLocaleString())}</td><td>${escapeHtml(event.actor_name)}</td><td>${escapeHtml(event.action)}</td><td>${escapeHtml(event.affected_record)}</td><td><code>${escapeHtml(event.previous_values ? JSON.stringify(event.previous_values) : "—")}</code></td><td><code>${escapeHtml(event.updated_values ? JSON.stringify(event.updated_values) : "—")}</code></td></tr>`).join("")}</tbody></table></div>`
      : '<div class="card empty">No audit events match these filters.</div>';
  } catch (error) {
    document.querySelector("#audit-event-table").innerHTML = `<div class="notice error">${escapeHtml(error.message)}</div>`;
  }
}

async function renderDeveloperDiagnostics(settings = false) {
  if (!isDeveloperWorkspace()) return;
  const expectedView = settings ? "system-settings" : "developer-tools";
  main.innerHTML = `<div class="page-head"><div><h1>${settings ? "System settings" : "Developer tools"}</h1><p class="lead">${settings ? "Current configuration status. Hosting and identity settings are managed securely outside the LMS." : "Check backend availability and integration health."}</p></div><button class="btn secondary" data-view="${expectedView}">Refresh</button></div><div id="developer-status" class="card empty">Checking the server…</div>${settings ? "" : `<section class="section" id="operations-center"><h2>Developer Operations Center</h2><p class="muted">Read-only telemetry. No message contents, recipients, request data, or credentials are displayed.</p><div id="operations-summary" class="card empty">Loading summary…</div>
    <section class="section"><h2>Application Error Console</h2><div class="toolbar"><label for="operations-component">Component</label><select id="operations-component"><option value="">All components</option><option>API</option><option>Reminder worker</option><option>Telemetry retention</option></select></div><div id="operations-errors" aria-live="polite">Loading errors…</div></section>
    <section class="section"><h2>Email Delivery Monitor</h2><p class="muted">SES submission is not confirmed delivery. Delivery, bounce and complaint events are unavailable; event ingestion is not implemented.</p><div class="toolbar"><label for="operations-email-status">Status</label><select id="operations-email-status"><option value="">All statuses</option><option value="Sent">Submitted to SES</option><option>Failed</option><option>Sending</option><option>Simulated</option></select></div><div id="operations-emails" aria-live="polite">Loading email activity…</div></section>
    <section class="section"><h2>Background Job Monitor</h2><div id="operations-jobs" aria-live="polite">Loading jobs…</div></section></section>`}`;
  if (!settings) {
    loadOperationsSummary();
    for (const section of ["errors", "emails", "jobs"]) loadOperationsSection(section);
    document.querySelector("#operations-component").addEventListener("change", () => loadOperationsSection("errors"));
    document.querySelector("#operations-email-status").addEventListener("change", () => loadOperationsSection("emails"));
    document.querySelector("#operations-center").addEventListener("click", event => {
      const button = event.target.closest("[data-operations-page]");
      if (button) loadOperationsSection(button.dataset.section, Number(button.dataset.operationsPage));
    });
  }
  try {
    const data = await apiRequest("/api/developer/diagnostics");
    if (view !== expectedView || !isDeveloperWorkspace()) return;
    const rows = settings
      ? [["Authentication", data.authMode], ["Object storage", data.objectStorage], ["Live email delivery", data.emailDeliveryEnabled ? "Enabled" : "Disabled"], ["Scheduled reminders", data.reminderDeliveryEnabled ? "Enabled" : "Disabled"], ["Test-recipient restriction", data.emailTestRestricted ? "Enabled" : "Disabled"], ["Cognito employee provisioning", data.cognitoProvisioningEnabled ? "Enabled" : "Disabled"]]
      : [["Database check", data.database], ["API version", data.apiVersion], ["Backend started", formatDateTime(data.startedAt)], ["Authentication", data.authMode], ["Object storage", data.objectStorage]];
    document.querySelector("#developer-status").outerHTML = `<div class="grid two">${rows.map(([label, value]) => `<article class="card"><h2>${escapeHtml(label)}</h2><p>${escapeHtml(value)}</p></article>`).join("")}</div>`;
  } catch (error) {
    const target = document.querySelector("#developer-status");
    if (target && view === expectedView) target.textContent = error.message;
  }
}

function operationJobHealth(job) {
  if (!job.enabled) return "Disabled";
  if (!job.lastJob || Date.now() - new Date(job.lastJob.started_at).getTime() > 180_000) return "Unknown (no recent execution)";
  return job.lastJob.status === "success" ? "Last execution succeeded" : "Last execution failed";
}

async function loadOperationsSummary() {
  const target = document.querySelector("#operations-summary");
  try {
    const data = await apiRequest("/api/developer/operations?section=summary");
    if (!target.isConnected) return;
    const counts = Object.fromEntries(data.email.map(row => [row.delivery_status, row.count]));
    target.outerHTML = `<div class="grid cards"><article class="card"><h3>Recorded errors (24 hours)</h3><p>${data.errors}</p></article><article class="card"><h3>Recorded SES submissions (24 hours)</h3><p>${counts.Sent || 0}</p><small>Confirmed delivery unavailable</small></article><article class="card"><h3>Recorded failed emails (24 hours)</h3><p>${counts.Failed || 0}</p></article><article class="card"><h3>Reminder worker</h3><p>${escapeHtml(operationJobHealth(data.job))}</p></article></div>`;
  } catch (error) {
    if (target.isConnected) target.textContent = `Summary unavailable: ${error.message}`;
  }
}

async function loadOperationsSection(section, page = 1) {
  const target = document.querySelector(`#operations-${section}`);
  if (!target) return;
  const requestId = String(Number(target.dataset.requestId || 0) + 1);
  target.dataset.requestId = requestId;
  const params = new URLSearchParams({ section, page: String(page) });
  if (section === "errors") params.set("component", document.querySelector("#operations-component").value);
  if (section === "emails") params.set("status", document.querySelector("#operations-email-status").value);
  target.textContent = "Loading…";
  try {
    const data = await apiRequest(`/api/developer/operations?${params}`);
    if (!target.isConnected || target.dataset.requestId !== requestId) return;
    let columns, rows, prefix = "";
    if (section === "errors") {
      columns = ["Timestamp", "Severity", "Component", "Classification", "Frequency (30 days)", "Correlation ID"];
      rows = data.rows.map(row => [formatDateTime(row.occurred_at), row.severity, row.component, row.error_code, row.frequency, row.id]);
    } else if (section === "emails") {
      columns = ["Timestamp", "Type", "Status", "Attempts"];
      rows = data.rows.map(row => [formatDateTime(row.created_at), `${row.type.replaceAll("_", " ")}${row.reminder ? " reminder" : ""}`, row.delivery_status === "Sent" ? "Submitted to SES" : row.delivery_status, row.attempts]);
    } else {
      columns = ["Job", "Execution", "Status", "Duration", "Next scheduled (estimated)"];
      rows = data.rows.map(row => [row.job_name, formatDateTime(row.started_at), row.status, `${row.duration_ms} ms`, formatDateTime(row.next_at)]);
      const health = operationJobHealth({ enabled: data.enabled, lastJob: data.latest });
      const retention = data.retention ? `Last execution ${data.retention.status} at ${formatDateTime(data.retention.started_at)}` : "No recorded execution";
      prefix = `<div class="grid two"><div class="card"><h3>Training reminders</h3><p>${escapeHtml(health)} · ${escapeHtml(data.schedule)}</p></div><div class="card"><h3>Telemetry retention</h3><p>${escapeHtml(retention)} · Every 24 hours while the server is running</p></div></div><p class="muted">Next execution is an estimate from the last run, not a guarantee. Retry attempts: ${escapeHtml(data.retries)}.</p>`;
    }
    const table = rows.length ? `<div class="table-wrap"><table><thead><tr>${columns.map(column => `<th>${escapeHtml(column)}</th>`).join("")}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${escapeHtml(String(cell ?? "—"))}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : '<div class="card empty">No records in the last 30 days.</div>';
    target.innerHTML = `${prefix}${table}<div class="toolbar section"><button class="btn secondary small" data-section="${section}" data-operations-page="${page - 1}" ${page <= 1 ? "disabled" : ""}>Previous</button><span>Page ${page} · ${data.total} records</span><button class="btn secondary small" data-section="${section}" data-operations-page="${page + 1}" ${page * data.limit >= data.total ? "disabled" : ""}>Next</button></div>`;
  } catch (error) {
    if (target.isConnected && target.dataset.requestId === requestId) target.innerHTML = `<div class="notice error">${escapeHtml(error.message)}</div>`;
  }
}

function renderIntegrations() {
  main.innerHTML = `
    <div class="page-head"><div><h1>Integration readiness</h1><p class="lead">The static prototype has deliberate backend boundaries.</p></div></div>
    <div class="grid two">
      <article class="card"><h2>Browser-local implementation</h2><ul><li>PDF and PPTX viewing</li><li>MP4 playback</li><li>IndexedDB file storage</li><li>Progress and attempt history</li></ul><span class="badge completed">Available</span></article>
      <article class="card"><h2>Server required</h2><ul><li>Legacy .ppt conversion</li><li>Cross-device or shared records</li><li>Permanent retention and backup</li><li>Authentication and tamper-resistant audit logs</li></ul><span class="badge overdue">Not implemented</span></article>
      <article class="card"><h2>McLeod</h2><p class="muted">Driver and dispatch record matching is not configured.</p><span class="badge overdue">Disconnected</span></article>
      <article class="card"><h2>Samsara</h2><p class="muted">Telematics and event ingestion are not configured.</p><span class="badge overdue">Disconnected</span></article>
    </div>
    <section class="section notice">PowerPoint .ppt files require a server-side converter. A production LMS also requires authenticated API endpoints, database-backed records, durable object storage, retention policies, and server-side assessment enforcement.</section>`;
}

function renderCertificate() {
  if (backendMode) return renderBackendCertificates();
  const driver = driverFor(selectedRole);
  const completed = state.assignments.filter((item) => item.driverId === selectedRole && item.status === "Completed");
  if (!completed.length) {
    main.innerHTML = `<div class="page-head"><div><h1>Certificate</h1><p class="lead">Complete a course to generate a demonstration certificate.</p></div></div><div class="card empty">No completed courses yet.</div>`;
    return;
  }
  const assignment = completed[0];
  const course = courseFor(assignment.courseId);
  main.innerHTML = `
    <div class="page-head no-print"><div><h1>Demo certificate</h1><p class="lead">Print or download a browser-generated completion certificate (US Letter, landscape).</p></div><div class="actions"><button class="btn secondary" data-download-certificate="${assignment.id}">Download HTML</button></div></div>
    ${certificateListMarkup([{ id: assignment.id, recipient: driver?.name, employeeId: driver?.id, course: course?.title, completedAt: assignment.completedAt, score: assignment.score, footnote: "Demonstration certificate — not an official compliance record" }])}`;
}

// Authenticated mode: certificates come from the participant's completed server training records.
async function renderBackendCertificates() {
  const user = portalUser();
  const preview = learnerPreview;
  main.innerHTML = `<div class="page-head"><div><h1>My certificates</h1><p class="lead">Completion certificates for the courses you have passed.</p></div></div>${preview ? '<div class="notice warning preview-readonly-notice">Learner preview is read-only: certificates are shown as the learner sees them, but cannot be printed or downloaded on their behalf.</div>' : ""}<div id="certificate-list" class="card empty">Loading your completions…</div>`;
  let completed = [];
  try {
    completed = (await loadMyCourses()).filter((course) => course.status === "Completed");
  } catch (error) {
    const target = document.querySelector("#certificate-list");
    if (target) target.outerHTML = `<div class="notice error">${escapeHtml(error.message)}</div>`;
    return;
  }
  if (learnerPreview !== preview || (!preview && backendUser !== user) || view !== "certificate") return;
  const target = document.querySelector("#certificate-list");
  if (!target) return;
  if (!completed.length) {
    target.textContent = "No completed courses yet. Pass a course assessment to earn a certificate.";
    return;
  }
  const name = user.displayName || user.email;
  const employeeId = user.employeeId || user.driverId || user.officeEmployeeId || "";
  target.outerHTML = `<p class="muted no-print certificate-help">Each certificate prints on one US Letter page in landscape; Download PDF saves the same layout.</p>
    ${certificateListMarkup(completed.map((course) => ({
      id: course.assignmentId, recipient: name, employeeId, course: course.title, completedAt: course.completedAt, score: course.score
    })))}`;
  if (preview) {
    for (const button of main.querySelectorAll("[data-certificate-action]")) {
      button.disabled = true;
      button.title = "Certificates cannot be generated in learner preview";
    }
  }
}

async function renderSecuritySettings() {
  const owner = backendUser;
  main.innerHTML = `<div class="page-head"><div><h1>Security Settings</h1><p class="lead">Protect your account using an authenticator app.</p></div></div>
    <section class="card" id="self-mfa-panel" aria-live="polite">Checking MFA status…</section>`;
  const panel = document.querySelector("#self-mfa-panel");
  if (!cognitoMfaEnrollmentEnabled) {
    panel.innerHTML = '<p>Sign in again using your password and authenticator to access staff tools. If the problem continues, contact the LMS Developer.</p><a class="btn" href="/api/auth/cognito/login">Sign in again</a>';
    return;
  }
  const stillHere = () => panel.isConnected && backendUser === owner && view === "security-settings";
  function showError(error) {
    if (!stillHere()) return;
    const box = panel.querySelector("#self-mfa-error");
    if (box) box.textContent = error.message;
    else {
      panel.innerHTML = `<p class="notice error">${escapeHtml(error.message)}</p><button class="btn" id="mfa-retry" type="button">Retry</button> <a class="btn secondary" href="/api/auth/cognito/login">Sign in again</a>`;
      panel.querySelector("#mfa-retry")?.addEventListener("click", renderSecuritySettings);
    }
  }
  try {
    const status = await apiRequest("/api/security/mfa");
    if (!stillHere()) return;
    if (status.enrolled) {
      panel.innerHTML = `<h2>Authenticator app</h2><p>${status.preferred ? "MFA is enabled." : "An authenticator is enrolled, but it is not your preferred MFA method. Contact the LMS Developer."}</p>${owner.mfaSignInRequired ? '<p>Sign in again with your password and authenticator to use staff tools.</p><a class="btn" href="/api/auth/cognito/login">Sign in again</a>' : ""}`;
      return;
    }
    if (status.needsSignIn || !status.fresh) {
      panel.innerHTML = '<h2>Confirm your identity</h2><p>For security, sign in again before setting up MFA. Then return to Security Settings.</p><a class="btn" href="/api/auth/cognito/login">Sign in again</a>';
      return;
    }
    panel.innerHTML = `<h2>Set up an authenticator app</h2><p>Use Microsoft Authenticator, Google Authenticator, or another time-based code app. ${owner.mfaSetupRequired ? "MFA is required before accessing privileged tools." : "MFA protects your account and is required before receiving Administrator access."}</p><button class="btn" id="self-mfa-begin" type="button">Set Up MFA</button><p id="self-mfa-error" role="alert"></p>`;
    panel.querySelector("#self-mfa-begin").addEventListener("click", async event => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const { secret, qrCode } = await apiRequest("/api/security/mfa/begin", { method: "POST" });
        if (!stillHere()) return;
        panel.innerHTML = `<h2>Connect your authenticator</h2>
          <ol>
            <li>Open Microsoft Authenticator, Google Authenticator, or another time-based authenticator app.</li>
            <li>Add an account, select the QR scanning option (Other account in Microsoft Authenticator), and scan this image.</li>
            <li>Enter the current six-digit code below to verify setup.</li>
          </ol>
          <p>Keep the QR code and setup key private. Anyone who has either could generate your authentication codes.</p>
          <div id="self-mfa-qr-container" class="section" hidden>
            <img id="self-mfa-qr" alt="Delgado LMS authenticator enrollment QR code" width="300" height="300" style="display:block;width:300px;max-width:100%;height:auto;background:#fff">
          </div>
          <p id="self-mfa-qr-fallback" class="notice" hidden>QR code unavailable. Use the manual setup key below.</p>
          <details id="self-mfa-manual" class="section">
            <summary>Can't scan the QR code? Enter a setup key manually.</summary>
            <p>Choose time-based setup and name the account Delgado LMS in your authenticator.</p>
            <div class="field"><label for="self-mfa-key">Setup key</label><input id="self-mfa-key" readonly value="${escapeHtml(secret)}" autocomplete="off" spellcheck="false"></div>
            <button class="btn secondary section" id="self-mfa-copy" type="button">Copy setup key</button>
          </details>
          <form id="self-mfa-form" class="form-grid section">
            <div class="field full"><label for="self-mfa-code">Authentication code</label><input id="self-mfa-code" name="code" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" required></div>
            <div class="actions field full"><button class="btn" type="submit">Verify and enable MFA</button><button id="self-mfa-cancel" class="btn secondary" type="button">Cancel setup</button></div>
          </form><p id="self-mfa-error" role="alert"></p>`;
        const qrContainer = panel.querySelector("#self-mfa-qr-container");
        const qrImage = panel.querySelector("#self-mfa-qr");
        const showManualSetup = () => {
          qrContainer.hidden = true;
          panel.querySelector("#self-mfa-qr-fallback").hidden = false;
          panel.querySelector("#self-mfa-manual").open = true;
        };
        // Accept only the in-process PNG data URI, never a remote image URL.
        if (typeof qrCode === "string" && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(qrCode)) {
          qrImage.addEventListener("error", showManualSetup, { once: true });
          qrContainer.hidden = false;
          qrImage.src = qrCode;
        } else showManualSetup();
        panel.querySelector("#self-mfa-copy").addEventListener("click", async () => {
          try { await navigator.clipboard.writeText(panel.querySelector("#self-mfa-key").value); notify("Setup key copied. Keep it private."); }
          catch { panel.querySelector("#self-mfa-key").select(); notify("Select and copy the key manually."); }
        });
        panel.querySelector("#self-mfa-cancel").addEventListener("click", renderSecuritySettings);
        panel.querySelector("#self-mfa-form").addEventListener("submit", async e => {
          e.preventDefault();
          e.stopPropagation();
          const form = e.currentTarget;
          const submit = form.querySelector('[type="submit"]');
          submit.disabled = true;
          try {
            const result = await apiRequest("/api/security/mfa/confirm", { method: "POST", body: { code: form.elements.code.value } });
            // Clear pairing data even if the browser is slow to follow the logout redirect.
            panel.textContent = "MFA enrolled successfully. Sign in again using your authenticator.";
            const link = document.createElement("a");
            link.className = "btn section";
            link.href = result.logoutUrl;
            link.textContent = "Sign in again";
            panel.append(" ", link);
          } catch (error) {
            if (form.isConnected) { form.elements.code.value = ""; submit.disabled = false; showError(error); }
          }
        });
      } catch (error) { if (button.isConnected) button.disabled = false; showError(error); }
    });
  } catch (error) { showError(error); }
}

// ---------------------------------------------------------------------------------------------
// Developer "View as learner" preview
// ---------------------------------------------------------------------------------------------
const previewBanner = document.querySelector("#learner-preview-banner");

function previewLearnerLabel(learner) {
  const role = learner.role === "office_employee" ? "Office employee" : "Driver";
  return `${learner.displayName || learner.email}${learner.employeeId ? ` · ${learner.employeeId}` : ""} · ${role}`;
}

function previewRemainingText() {
  const remaining = Math.max(0, Math.ceil((new Date(learnerPreview.expiresAt).getTime() - Date.now()) / 1000));
  const minutes = Math.floor(remaining / 60);
  const seconds = remaining % 60;
  return { remaining, text: `${minutes}:${String(seconds).padStart(2, "0")} remaining` };
}

function renderPreviewBanner() {
  clearInterval(previewTimer);
  if (!previewBanner) return;
  if (!learnerPreview || !backendUser) {
    previewBanner.hidden = true;
    previewBanner.innerHTML = "";
    document.body.classList.remove("learner-preview-active");
    return;
  }
  const learner = learnerPreview.learner;
  previewBanner.hidden = false;
  document.body.classList.add("learner-preview-active");
  previewBanner.innerHTML = `
    <div class="preview-banner-copy">
      <span class="preview-banner-tag">Developer preview</span>
      <span>Viewing as <span class="preview-banner-learner" data-preview-learner="${escapeHtml(learner.id)}">${escapeHtml(previewLearnerLabel(learner))}</span></span>
      <span class="preview-banner-meta">Read-only · signed in as ${escapeHtml(backendUser.email)}${learner.accountStatus && learner.accountStatus !== "active" ? ` · learner account ${escapeHtml(learner.accountStatus.replaceAll("_", " "))}` : ""}</span>
    </div>
    <div class="preview-banner-actions">
      <span class="preview-banner-timer" id="preview-banner-timer" aria-label="Preview time remaining"></span>
      <button class="btn small exit-preview" type="button" id="exit-learner-preview">Exit Preview</button>
    </div>`;
  const tick = () => {
    if (!learnerPreview) return;
    const timer = document.querySelector("#preview-banner-timer");
    const { remaining, text } = previewRemainingText();
    if (timer) {
      timer.textContent = text;
      timer.classList.toggle("ending", remaining <= 60);
    }
    if (!remaining) {
      clearInterval(previewTimer);
      void exitLearnerPreview("expired");
    }
  };
  tick();
  previewTimer = setInterval(tick, 1000);
}

async function startLearnerPreview(userId) {
  try {
    const { preview } = await apiRequest("/api/developer/learner-preview", { method: "POST", body: { userId } });
    learnerPreview = preview;
    if (dialog.open) dialog.close();
    dialog.innerHTML = "";
    view = "dashboard";
    render();
    notify(`Previewing the learner portal as ${preview.learner.displayName || preview.learner.email}. This view is read-only.`);
  } catch (error) {
    notify(error.message);
  }
}

// Ends the preview on the server (also when it has already expired there) and returns to Account management.
async function exitLearnerPreview(reason = "exit") {
  const wasActive = Boolean(learnerPreview);
  clearInterval(previewTimer);
  learnerPreview = null;
  try {
    await apiRequest("/api/developer/learner-preview/exit", { method: "POST" });
  } catch (error) {
    if (!/sign in|session/i.test(error.message)) notify(error.message);
  }
  if (!backendUser) return;
  if (dialog.open) dialog.close();
  dialog.innerHTML = "";
  view = "accounts";
  render();
  if (wasActive) notify(reason === "expired" ? "The learner preview expired and was closed." : "Learner preview ended.");
}

function learnerAccounts() {
  return accountDirectory.filter((account) => ["driver", "office_employee"].includes(account.role) && account.staffAccess !== "developer");
}

function renderLearnerPreviewPicker() {
  const target = document.querySelector("#learner-preview-picker");
  if (!target) return;
  const learners = learnerAccounts();
  target.innerHTML = learners.length ? `<form class="account-preview-form" id="learner-preview-form">
      <div class="field"><label for="learner-preview-select">Driver or office employee account</label>
        <select id="learner-preview-select" name="userId" required><option value="">Choose a learner…</option>${learners.map((account) =>
          `<option value="${escapeHtml(account.id)}">${escapeHtml(account.displayName)} · ${escapeHtml(account.personnelId || account.email)} · ${account.role === "office_employee" ? "Office employee" : "Driver"}</option>`).join("")}</select></div>
      <button class="btn" type="submit">View as learner</button>
    </form>` : '<p class="muted">No driver or office employee accounts exist yet.</p>';
}

function render() {
  if (backendUser?.mfaSetupRequired) { view = "security-settings"; personalWorkspace = false; }
  if (!canSwitchWorkspace()) personalWorkspace = false;
  renderRoleOptions();
  if (backendMode && !backendUser) {
    nav.innerHTML = "";
    if (dropdownNav) dropdownNav.innerHTML = "";
    renderMobileNav([]);
    breadcrumb.textContent = "Sign in";
    learnerPreview = null;
    renderPreviewBanner();
    // Drop any dialog content (e.g. an administrator's assessment preview) once the session ends.
    if (dialog.open) dialog.close();
    dialog.innerHTML = "";
    destroySessionManager();
    if (onAuthenticationRequired) {
      onAuthenticationRequired();
      return;
    }
    const authError = new URLSearchParams(location.search).get("authError");
    const sessionTimeout = new URLSearchParams(location.search).get("sessionTimeout");
    main.innerHTML = `
      <div class="auth-panel card">
        <div class="eyebrow">DELGADO LOGISTICS · SECURE WORKSPACE</div>
        <h1>Sign in to the Training Center</h1>
        <p class="lead">${backendAuthMode === "cognito"
          ? "Use your company account to access training and assessments."
          : "Use a local development account. No AWS account is required for local development."}</p>
        ${sessionTimeout ? `<div class="notice section">Your session expired due to inactivity. Please sign in again.</div>` : ""}
        ${authError ? `<div class="notice error section">${escapeHtml(authError)}</div>` : ""}
        ${backendAuthMode === "local" ? `<form id="backend-login-form" class="form-grid section">
          <div class="field full"><label for="login-email">Email</label><input id="login-email" name="email" type="email" autocomplete="username" required></div>
          <div class="field full"><label for="login-password">Password</label><input id="login-password" name="password" type="password" autocomplete="current-password" required></div>
          <div id="login-error" class="field full" aria-live="polite"></div>
          <div class="actions field full"><button class="btn" type="submit">Sign in</button></div>
        </form>` : `<a class="btn section" href="/api/auth/cognito/login">Sign in with company account</a>`}
      </div>`;
    return;
  }
  if (backendMode && backendUser) {
    setParticipantRole(portalUser().role);
    setParticipantPreview(Boolean(learnerPreview));
    selectedRole = isStaffWorkspace() ? "admin" : (portalUser().officeEmployeeId || portalUser().driverId);
    // Initialize session manager for authenticated users
    if (!getSessionManager()) {
      initializeSessionManager();
    }
  }
  renderPreviewBanner();
  if (!availableViews().some(([id]) => id === view) && !(backendMode && !isStaffWorkspace() && view === "my-course")) view = "dashboard";
  renderNav();
  const renderers = {
    dashboard: renderDashboard,
    courses: renderCourses,
    drivers: renderDrivers,
    "office-employees": renderOfficeEmployees,
    assignments: renderAssignments,
    reports: renderReports,
    integrations: renderIntegrations,
    "developer-tools": () => renderDeveloperDiagnostics(false),
    "system-settings": () => renderDeveloperDiagnostics(true),
    notifications: renderNotifications,
    "audit-log": renderAuditLog,
    certificate: renderCertificate,
    "question-bank": renderQuestionBank,
    "test-builder": renderTestBuilder,
    "my-tests": renderDriverTests,
    achievements: () => renderAchievementsPage(portalUser()),
    challenges: renderChallengeAdmin,
    "my-course": () => (activeCourse() ? openCourse(activeCourse().assignmentId) : renderDashboard()),
    accounts: renderAccountManagement,
    "security-settings": renderSecuritySettings
  };
  (renderers[view] || renderDashboard)();
}

// Resolves to true when the page is being served by the LMS backend (or a backend error was shown),
// false when no backend exists and the browser-local prototype should render instead.
async function initializeBackendMode() {
  try {
    const health = await fetch("/api/health", { cache: "no-store" });
    if (health.status === 404) return false;
    if (!health.ok) throw new Error(`LMS service is unavailable (${health.status}).`);
    const configuration = await health.json();
    backendMode = true;
    backendAuthMode = configuration.authMode;
    cognitoMfaEnrollmentEnabled = configuration.cognitoMfaEnrollmentEnabled === true;
    setBackendApiVersion(configuration.apiVersion);
    try {
      const session = await apiRequest("/api/session");
      backendUser = session.user;
      learnerPreview = session.preview || null;
    } catch (error) {
      if (!/sign in|session is invalid|expired/i.test(error.message)) throw error;
      backendUser = null;
      learnerPreview = null;
    }
    render();
    return true;
  } catch (error) {
    if (backendMode) {
      main.innerHTML = `<div class="notice error">Unable to reach the authenticated LMS service: ${escapeHtml(error.message)}</div>`;
      return true;
    }
    if (!(error instanceof TypeError)) {
      main.innerHTML = `<div class="notice error">Unable to initialize the LMS service: ${escapeHtml(error.message)}</div>`;
      return true;
    }
    return false;
  }
}

// One-time credentials must not linger in the DOM once their dialog is dismissed.
dialog.addEventListener("close", () => {
  visualInteractiveDirty = false;
  visualInteractiveDraft = null;
  if (dialog.querySelector(".temporary-password")) dialog.innerHTML = "";
});

dialog.addEventListener("cancel", (event) => {
  if (!confirmLeavingCourseBuilder()) event.preventDefault();
  else {
    visualInteractiveDirty = false;
    visualInteractiveDraft = null;
  }
});

window.addEventListener("beforeunload", (event) => {
  const form = dialog.open && dialog.querySelector("#backend-course-form");
  if ((form && JSON.stringify(backendCourseValues(form)) !== form.dataset.savedValues) || (visualInteractiveDirty && visualInteractiveDraft)) {
    event.preventDefault();
    event.returnValue = "";
  }
});

function openDialog(title, body, wide = false, dialogClass = "") {
  dialog.classList.toggle("wide", wide);
  dialog.classList.toggle("office-employee-dialog", dialogClass === "office-employee");
  dialog.innerHTML = `<div class="dialog-head"><h2 id="dialog-title">${escapeHtml(title)}</h2><button class="dialog-close" aria-label="Close dialog" data-close-dialog>×</button></div><div class="dialog-body">${body}</div>`;
  dialog.showModal();
}

function questionTemplate(index, question = {}) {
  const optionCount = question.options?.length || 4;
  return `<fieldset class="question-builder" data-question="${index}">
    <legend>Assessment question ${index + 1}</legend>
    <div class="form-grid">
      <div class="field full"><label for="question-${index}">Question</label><input id="question-${index}" name="question-${index}" value="${escapeHtml(question.prompt || "")}" required></div>
      ${[0, 1, 2, 3].map((optionIndex) => `<div class="field"><label for="option-${index}-${optionIndex}">Option ${optionIndex + 1}</label><input id="option-${index}-${optionIndex}" name="option-${index}-${optionIndex}" value="${escapeHtml(question.options?.[optionIndex] || "")}" ${optionIndex < optionCount ? "required" : ""}></div>`).join("")}
      <div class="field"><label for="answer-${index}">Correct option</label><select id="answer-${index}" name="answer-${index}">${[1, 2, 3, 4].map((number) => `<option value="${number - 1}" ${Number(question.answer || 0) === number - 1 ? "selected" : ""}>Option ${number}</option>`).join("")}</select></div>
    </div>
  </fieldset>`;
}

function renderCourseDraftContent() {
  const list = document.querySelector("#course-content-list");
  if (!list) return;
  list.innerHTML = courseDraftContent.length ? courseDraftContent.map((item, index) => {
    const fileName = item.fileName || item.title;
    const file = Boolean(item.fileId);
    return `<li class="course-content-row">
      <span class="course-content-order">${index + 1}</span>
      <div class="course-content-name"><strong>${escapeHtml(fileName)}</strong><small>${contentLabel(item.type)}${file && item.size ? ` · ${Math.round(item.size / 1024)} KB` : ""}</small></div>
      ${file ? `<label class="content-required"><input type="checkbox" data-content-required="${escapeHtml(item.id)}" ${item.required ? "checked" : ""}> Required</label>` : '<span class="muted">Required</span>'}
      <div class="course-content-actions">
        <button class="btn secondary small" type="button" data-content-move="${index}" data-direction="-1" aria-label="Move ${escapeHtml(fileName)} up" ${index === 0 ? "disabled" : ""}>↑</button>
        <button class="btn secondary small" type="button" data-content-move="${index}" data-direction="1" aria-label="Move ${escapeHtml(fileName)} down" ${index === courseDraftContent.length - 1 ? "disabled" : ""}>↓</button>
        ${file ? `<button class="btn danger small" type="button" data-content-remove="${escapeHtml(item.id)}" aria-label="Remove ${escapeHtml(fileName)}">Remove</button>` : ""}
      </div>
    </li>`;
  }).join("") : '<li class="muted">No training content added yet.</li>';
}

function courseForm(course = null) {
  courseDraftContent = course ? course.content.map((item) => ({ ...item })) : [];
  courseDraftFiles = new Map();
  const editing = Boolean(course);
  openDialog(editing ? "Edit managed course" : "Create a managed course", `
    <form id="course-form" class="form-grid">
      <div class="field full"><label for="course-title">Course title</label><input id="course-title" name="title" value="${escapeHtml(course?.title || "")}" required></div>
      <div class="field"><label for="course-category">Category</label><input id="course-category" name="category" value="${escapeHtml(course?.category || "General")}"></div>
      <div class="field"><label for="course-audience">Training audience</label><select id="course-audience" name="audience"><option value="Drivers" ${course?.audience === "Drivers" ? "selected" : ""}>Drivers</option><option value="Office Employees" ${course?.audience === "Office Employees" ? "selected" : ""}>Office Employees</option><option value="Both" ${(course?.audience || "Both") === "Both" ? "selected" : ""}>Both</option></select></div>
      <div class="field"><label for="course-duration">Duration (minutes)</label><input id="course-duration" name="duration" type="number" min="1" value="${course?.duration || 10}" required></div>
      <div class="field full"><label for="course-description">Description</label><textarea id="course-description" name="description" required>${escapeHtml(course?.description || "")}</textarea></div>
      <div class="field full"><label for="course-lesson">Optional introductory text</label><textarea id="course-lesson" name="lesson">${escapeHtml(course?.lesson || "")}</textarea></div>
      <div class="field"><label for="course-pass">Minimum passing score</label><input id="course-pass" name="passThreshold" type="number" min="1" max="100" value="${course?.passThreshold || 80}" required></div>
      <div class="field"><label for="course-attempts">Maximum assessment attempts</label><input id="course-attempts" name="maxAttempts" type="number" min="1" max="10" value="${course?.maxAttempts || 3}" required></div>
      <div class="field"><label for="course-expiration">Default expiration (days)</label><input id="course-expiration" name="expirationDays" type="number" min="1" max="3650" value="${course?.expirationDays || 365}" required></div>
      <div class="field checkbox"><input id="course-ack" name="acknowledgment" type="checkbox" ${course?.acknowledgment ? "checked" : ""}><label for="course-ack">Require acknowledgment</label></div>
      <div class="field full"><label for="course-files">Training files</label><input id="course-files" name="files" type="file" accept=".ppt,.pptx,.pdf,.mp4" multiple><button id="add-training-files" class="btn secondary" type="button">Add More Training Files</button><small class="muted">Select multiple files or add them individually. PPTX, PDF, and MP4 are viewable in-browser. Legacy PPT requires server conversion.</small></div>
      <div class="field full checkbox"><input id="course-require-files" name="requireUploads" type="checkbox" checked><label for="course-require-files">Require uploaded content before assessment</label></div>
      <div class="field full"><strong>Training content (use arrows to set the required viewing order)</strong><ol id="course-content-list" class="course-edit-list"></ol></div>
      <div class="field full" id="course-questions">${(course?.questions?.length ? course.questions : [{}]).map((question, index) => questionTemplate(index, question)).join("")}</div>
      <div class="actions field full"><button class="btn secondary" type="button" id="add-question">Add question</button></div>
      <div class="actions field full"><button class="btn" type="submit">${editing ? "Save course" : "Create course"}</button><button class="btn secondary" type="button" data-close-dialog>Cancel</button></div>
    </form>`, true);
  document.querySelector("#course-form").dataset.courseId = course?.id || "";
  renderCourseDraftContent();
}

function setupEmployeeInputFormatters() {
  dialog.querySelectorAll('input[type="tel"]').forEach((input) => {
    input.addEventListener("input", () => {
      input.value = formatPhone(input.value);
    });
  });

  const hireText = dialog.querySelector("#office-hire-date");
  const hirePicker = dialog.querySelector("#office-hire-date-picker");
  if (hireText) {
    hireText.addEventListener("input", () => {
      const digits = hireText.value.replace(/\D/g, "").slice(0, 8);
      let formatted = digits;
      if (digits.length > 2 && digits.length <= 4) formatted = `${digits.slice(0, 2)}/${digits.slice(2)}`;
      if (digits.length > 4) formatted = `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
      hireText.value = formatted;
      hireText.setCustomValidity(normalizeHireDate(formatted) ? "" : "Enter a valid MM/DD/YYYY date.");
      if (normalizeHireDate(formatted) && hirePicker) hirePicker.value = normalizeHireDate(formatted);
    });
    hireText.addEventListener("blur", () => {
      const normalized = normalizeHireDate(hireText.value);
      hireText.setCustomValidity(normalized ? "" : "Enter a valid MM/DD/YYYY date.");
      hireText.value = normalized ? formatHireDate(normalized) : hireText.value;
    });
  }
  if (hirePicker) {
    hirePicker.addEventListener("change", () => {
      const normalized = normalizeHireDate(hirePicker.value);
      if (normalized && hireText) {
        hireText.value = formatHireDate(normalized);
        hireText.setCustomValidity("");
      }
    });
  }
}

function officeEmployeeForm(employee = null) {
  openDialog(employee ? "Edit Office Employee" : "Add Office Employee", `
    <form id="office-employee-form" class="form-grid office-employee-form-grid" novalidate>
      <div class="field"><label for="office-employee-id">Employee ID</label><input id="office-employee-id" name="employeeId" required value="${escapeHtml(employee?.employeeId || employee?.id || "")}" ${employee ? "readonly" : ""}></div>
      <div class="field"><label for="office-first-name">First name</label><input id="office-first-name" name="firstName" required value="${escapeHtml(employee?.firstName || "")}"></div>
      <div class="field"><label for="office-last-name">Last name</label><input id="office-last-name" name="lastName" required value="${escapeHtml(employee?.lastName || "")}"></div>
      <div class="field"><label for="office-email">Email</label><input id="office-email" name="email" type="email" value="${escapeHtml(employee?.email || "")}"></div>
      <div class="field"><label for="office-phone">Phone number</label><input id="office-phone" name="phone" type="tel" inputmode="numeric" placeholder="(XXX) XXX-XXXX" value="${escapeHtml(formatPhone(employee?.phone))}"></div>
      <div class="field"><label for="office-job-title">Job title</label><input id="office-job-title" name="jobTitle" value="${escapeHtml(employee?.jobTitle || "")}"></div>
      <div class="field"><label for="office-department">Department</label><input id="office-department" name="department" value="${escapeHtml(employee?.department || "")}"></div>
      <div class="field"><label for="office-hire-date">Hire date</label><div class="office-hire-date-control"><input id="office-hire-date" name="hireDate" type="text" inputmode="numeric" maxlength="10" placeholder="MM/DD/YYYY" value="${escapeHtml(formatHireDate(employee?.hireDate))}" pattern="(?:0[1-9]|1[0-2])/(?:0[1-9]|[12][0-9]|3[01])/\\d{4}" required><input id="office-hire-date-picker" type="date" aria-label="Choose hire date" value="${escapeHtml(normalizeHireDate(employee?.hireDate) || "")}"></div></div>
      ${employee ? `<div class="field"><label for="office-status">Employment status</label><select id="office-status" name="status"><option value="Active" ${employee.status === "Active" ? "selected" : ""}>Active</option><option value="Inactive" ${employee.status === "Inactive" ? "selected" : ""}>Inactive</option></select></div>` : ""}
      ${invitationCheckbox(employee)}
      <div class="office-employee-form-actions actions field full"><button class="btn" type="submit">${employee ? "Save changes" : "Add office employee"}</button><button class="btn secondary" type="button" data-close-dialog>Cancel</button></div>
    </form>`, false, "office-employee");
  if (employee) dialog.querySelector("#office-employee-form").dataset.employeeId = employee.id;
  setupEmployeeInputFormatters();
}

function driverForm(driver = null) {
  openDialog(driver ? "Edit Driver" : "Add driver", `
    <form id="driver-form" class="form-grid" novalidate autocomplete="off">
      <div class="field"><label for="driver-id">Employee ID</label><input id="driver-id" name="id" required placeholder="DRV-1001" value="${escapeHtml(driver?.employeeId || driver?.id || "")}" ${driver ? "readonly" : ""}></div>
      <div class="field"><label for="driver-name">Full name</label><input id="driver-name" name="name" required value="${escapeHtml(driver?.name || "")}"></div>
      <div class="field"><label for="driver-truck-number">Truck/Unit number</label><input id="driver-truck-number" name="truckNumber" type="text" inputmode="text" value="${escapeHtml(driver?.truckNumber || "")}"></div>
      <div class="field"><label for="driver-email">Email address</label><input id="driver-email" name="email" type="email" value="${escapeHtml(driver?.email || "")}"></div>
      <div class="field"><label for="driver-phone">Phone number</label><input id="driver-phone" name="phone" type="tel" inputmode="numeric" placeholder="(XXX) XXX-XXXX" value="${escapeHtml(formatPhone(driver?.phone))}"></div>
      ${driver ? '<div class="field"><label for="driver-status">Status</label><select id="driver-status" name="status"><option value="Active" ' + (driver.status === "Active" ? "selected" : "") + '>Active</option><option value="Inactive" ' + (driver.status === "Inactive" ? "selected" : "") + '>Inactive</option></select></div>' : ""}
      ${driver ? `<div class="field full"><label>Driver contact details</label><div class="toolbar"><span>Email: ${emailLink(driver.email)}</span><span>Phone: ${phoneText(driver.phone)}</span></div></div>` : ""}
      ${invitationCheckbox(driver)}
      <div class="actions field full"><button class="btn" type="submit">${driver ? "Save Changes" : "Add driver"}</button><button class="btn secondary" type="button" data-close-dialog>Cancel</button></div>
    </form>`, true);
  if (driver) dialog.querySelector("#driver-form").dataset.driverId = driver.id;
  setupEmployeeInputFormatters();
}

function assignmentForm() {
  openDialog("Assign training", `
    <form id="assignment-form" class="form-grid">
      <div class="field full"><label for="assignment-audience">Training audience</label><select id="assignment-audience" name="audience"><option value="driver">Driver</option><option value="office">Office Employee</option></select></div>
      <div class="field full"><label for="assignment-driver">Demo driver</label><select id="assignment-driver" name="driverId" required><option value="">Select a driver</option>${state.drivers.map((driver) => `<option value="${escapeHtml(driver.id)}">${escapeHtml(driver.name)} (${escapeHtml(driver.id)})</option>`).join("")}</select></div>
      <div class="field full"><label for="assignment-office">Office employee</label><select id="assignment-office" name="officeEmployeeId"><option value="">Select an office employee</option>${state.officeEmployees.map((employee) => `<option value="${escapeHtml(employee.id)}">${escapeHtml(employee.firstName)} ${escapeHtml(employee.lastName)} (${escapeHtml(employee.id)})</option>`).join("")}</select></div>
      <div class="field full"><label for="assignment-course">Course</label><select id="assignment-course" name="courseId" required><option value="">Select a course</option>${state.courses.map((course) => `<option value="${course.id}">${escapeHtml(course.title)}</option>`).join("")}</select></div>
      <div class="field"><label for="assignment-due">Due date</label><input id="assignment-due" name="dueDate" type="date" required></div>
      <div class="field"><label for="assignment-expiration">Expiration date</label><input id="assignment-expiration" name="expirationDate" type="date" required></div>
      <div class="field"><label for="assignment-recurrence">Recurring schedule</label><select id="assignment-recurrence" name="recurrence"><option value="none">No recurrence</option><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option><option value="annually">Annually</option></select></div>
      <div class="field"><label for="assignment-remedial">Remedial reason (optional)</label><input id="assignment-remedial" name="remedialReason"></div>
      <div class="actions field full"><button class="btn" type="submit">Assign training</button><button class="btn secondary" type="button" data-close-dialog>Cancel</button></div>
    </form>`);
}

function contentType(fileName) {
  const extension = fileName.toLowerCase().split(".").pop();
  if (extension === "pdf") return "pdf";
  if (extension === "mp4") return "video";
  if (extension === "pptx") return "pptx";
  if (extension === "ppt") return "ppt";
  return "unsupported";
}

function contentLabel(type) {
  return { text: "Lesson text", pdf: "PDF document", video: "MP4 video", pptx: "PowerPoint presentation", ppt: "Legacy PowerPoint", image: "Image", document: "Document" }[type] || "Content";
}

function addTrainingFiles(input) {
  const form = input.closest("form");
  const files = [...input.files];
  input.value = "";
  try {
    for (const file of files) {
      const type = contentType(file.name);
      if (type === "unsupported") throw new Error(`${file.name} is not a supported training file.`);
      if (file.size > 250 * 1024 * 1024) throw new Error(`${file.name} exceeds the 250 MB browser-storage limit.`);
    }
    form.querySelector(".form-error")?.remove();
    for (const file of files) {
      const type = contentType(file.name);
      const fileId = `FILE-${crypto.randomUUID()}`;
      const contentId = `CONTENT-${crypto.randomUUID()}`;
      courseDraftFiles.set(fileId, file);
      courseDraftContent.push({
        id: contentId,
        title: file.name,
        type,
        required: Boolean(form.elements.requireUploads.checked),
        fileId,
        fileName: file.name,
        mimeType: file.type,
        size: file.size,
        source: "upload"
      });
    }
    renderCourseDraftContent();
  } catch (error) {
    form.insertAdjacentHTML("afterbegin", `<div class="notice error form-error">${escapeHtml(error.message)}</div>`);
  }
}

function contentList(course) {
  return `<ol class="content-list">${course.content.map((item, index) => `<li><button data-content-id="${item.id}" ${item.id === activeContentId ? 'aria-current="step"' : ""}><span>${index + 1}</span><div><strong>${escapeHtml(item.title)}</strong><small>${contentLabel(item.type)}${item.required ? " · Required" : " · Optional"}</small></div></button></li>`).join("")}</ol>`;
}

function progressFor(course, assignmentId, contentId) {
  if (assignmentId) return assignmentFor(assignmentId)?.progress?.content?.[contentId]?.percent || 0;
  return previewProgress[contentId]?.percent || 0;
}

function refreshTrainingChrome() {
  const { assignment, course } = currentTrainingContext();
  if (!course) return;
  const progress = assignment ? courseProgress(state, assignment) : Math.round(Object.values(previewProgress).reduce((sum, item) => sum + item.percent, 0) / Math.max(1, course.content.length));
  const aside = document.querySelector(".training-layout > aside");
  if (aside) aside.innerHTML = contentList(course);
  const progressLabel = document.querySelector(".training-progress > span");
  const progressBar = document.querySelector(".training-progress .progress span");
  if (progressLabel) progressLabel.textContent = `${progress}% complete`;
  if (progressBar) progressBar.style.width = `${progress}%`;
  const badge = document.querySelector(".viewer-title .badge");
  if (badge) {
    const contentProgress = progressFor(course, assignment?.id, activeContentId);
    badge.textContent = `${contentProgress}%`;
    badge.className = `badge ${contentProgress >= 100 ? "completed" : "open"}`;
  }
  const completeButton = document.querySelector("[data-complete-content]");
  if (completeButton && progressFor(course, assignment?.id, activeContentId) >= 100) {
    completeButton.disabled = true;
    completeButton.textContent = "Lesson completed";
  }
  renderAssessmentArea();
}

function currentTrainingContext() {
  const assignment = activeAssignmentId ? assignmentFor(activeAssignmentId) : null;
  const course = assignment ? courseFor(assignment.courseId) : courseFor(previewCourseId);
  return { assignment, course };
}

function trainingShell(course, assignment, isPreview) {
  const progress = assignment ? courseProgress(state, assignment) : Object.values(previewProgress).reduce((sum, item) => sum + item.percent, 0) / Math.max(1, course.content.length);
  return `
    <div class="training-head">
      <div><span class="eyebrow">${isPreview ? "ADMIN PREVIEW" : "DRIVER TRAINING"}</span><h2>${escapeHtml(course.title)}</h2></div>
      <div class="training-progress"><span>${Math.round(progress)}% complete</span><div class="progress"><span style="width:${progress}%"></span></div></div>
    </div>
    <div class="training-layout">
      <aside>${contentList(course)}</aside>
      <section id="training-content" class="training-content"><div class="empty">Select training content.</div></section>
    </div>
    ${isPreview ? '<div class="notice warning">Preview mode does not write progress or completion records.</div>' : ""}
    <div id="assessment-area"></div>`;
}

function openTraining(assignmentId) {
  const assignment = assignmentFor(assignmentId);
  const course = assignment && courseFor(assignment.courseId);
  if (!assignment || !course) return;
  activeAssignmentId = assignmentId;
  previewCourseId = "";
  openDialog(course.title, trainingShell(course, assignment, false), true);
  renderTrainingContent(course.content[0]?.id);
}

function previewCourse(courseId) {
  const course = courseFor(courseId);
  if (!course) return;
  activeAssignmentId = "";
  previewCourseId = courseId;
  previewProgress = {};
  openDialog(course.title, trainingShell(course, null, true), true);
  renderTrainingContent(course.content[0]?.id);
}

function markContentComplete(contentId, percent = 100) {
  const { assignment, course } = currentTrainingContext();
  if (!course) return;
  if (assignment) {
    updateContentProgress(state, assignment.id, contentId, percent);
    persist();
  } else {
    const previous = previewProgress[contentId]?.percent || 0;
    previewProgress[contentId] = { percent: Math.max(previous, percent), completed: Math.max(previous, percent) >= 100 };
  }
  refreshTrainingChrome();
  notify(percent >= 100 ? "Training content completed." : "Progress saved.");
}

async function renderTrainingContent(contentId) {
  const { assignment, course } = currentTrainingContext();
  const content = course?.content.find((item) => item.id === contentId);
  const target = document.querySelector("#training-content");
  if (!target || !content) return;
  activeContentId = contentId;
  activePdf = null;
  activePptx = null;
  target.innerHTML = `<div class="viewer-title" data-active-content="${content.id}"><div><span class="tag">${contentLabel(content.type)}</span><h3>${escapeHtml(content.title)}</h3></div><span class="badge ${progressFor(course, assignment?.id, content.id) >= 100 ? "completed" : "open"}">${progressFor(course, assignment?.id, content.id)}%</span></div>`;
  if (content.type === "text") {
    target.insertAdjacentHTML("beforeend", `<p class="lesson">${escapeHtml(course.lesson || "Review the course lesson.")}</p><div class="actions"><button class="btn" data-complete-content="${content.id}">Mark lesson complete</button></div>`);
  } else if (content.type === "pdf") {
    await renderPdf(content, target);
  } else if (content.type === "video") {
    await renderVideo(content, target);
  } else if (content.type === "pptx") {
    await renderPptx(content, target);
  } else if (content.type === "ppt") {
    const file = await getFile(content.fileId);
    const url = file ? URL.createObjectURL(file) : "";
    target.insertAdjacentHTML("beforeend", `<div class="notice warning">Legacy .ppt files cannot be rendered by web browsers. A server-side converter must create a PPTX or PDF copy before this content can be completed.</div>${url ? `<div class="actions"><a class="btn secondary" href="${url}" download="${escapeHtml(content.fileName)}">Download original PPT</a></div>` : ""}`);
  }
  renderAssessmentArea();
}

async function renderPdf(content, target) {
  const file = await getFile(content.fileId);
  if (!file) {
    target.insertAdjacentHTML("beforeend", '<div class="notice error">The uploaded PDF is unavailable in browser storage.</div>');
    return;
  }
  target.insertAdjacentHTML("beforeend", `<div class="document-viewer"><canvas id="pdf-canvas"></canvas></div><div class="viewer-controls"><button class="btn secondary" id="pdf-prev">Previous page</button><span id="pdf-page">Page 1</span><button class="btn" id="pdf-next">Next page</button></div>`);
  activePdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  activePdfPage = 1;
  await drawPdfPage(content);
}

async function drawPdfPage(content) {
  if (!activePdf) return;
  const page = await activePdf.getPage(activePdfPage);
  const viewport = page.getViewport({ scale: 1.25 });
  const canvas = document.querySelector("#pdf-canvas");
  const context = canvas.getContext("2d");
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  await page.render({ canvasContext: context, viewport }).promise;
  document.querySelector("#pdf-page").textContent = `Page ${activePdfPage} of ${activePdf.numPages}`;
  document.querySelector("#pdf-prev").disabled = activePdfPage === 1;
  document.querySelector("#pdf-next").disabled = activePdfPage === activePdf.numPages;
  const percent = Math.round(activePdfPage / activePdf.numPages * 100);
  if (percent >= 100) markContentComplete(content.id, 100);
  else {
    const { assignment } = currentTrainingContext();
    if (assignment) updateContentProgress(state, assignment.id, content.id, percent);
    else previewProgress[content.id] = { percent, completed: false };
    persist();
  }
}

async function renderVideo(content, target) {
  const file = await getFile(content.fileId);
  if (!file) {
    target.insertAdjacentHTML("beforeend", '<div class="notice error">The uploaded video is unavailable in browser storage.</div>');
    return;
  }
  const url = URL.createObjectURL(file);
  target.insertAdjacentHTML("beforeend", `<video id="training-video" controls preload="metadata" src="${url}"></video><p class="muted">Seeking ahead is disabled so required video content cannot be skipped.</p><div class="viewer-controls"><span id="video-progress">0% watched</span></div>`);
  const video = document.querySelector("#training-video");
  let maxWatched = progressFor(courseFor(currentTrainingContext().course.id), currentTrainingContext().assignment?.id, content.id);
  video.addEventListener("timeupdate", () => {
    if (!video.duration) return;
    const percent = Math.min(100, video.currentTime / video.duration * 100);
    if (percent > maxWatched) {
      maxWatched = percent;
      const rounded = Math.round(percent);
      document.querySelector("#video-progress").textContent = `${rounded}% watched`;
      if (rounded >= 95) markContentComplete(content.id, 100);
      else {
        const { assignment } = currentTrainingContext();
        if (assignment) updateContentProgress(state, assignment.id, content.id, rounded);
        else previewProgress[content.id] = { percent: rounded, completed: false };
        persist();
      }
    }
  });
  video.addEventListener("seeking", () => {
    if (video.duration && video.currentTime / video.duration * 100 > maxWatched + 1) {
      video.currentTime = video.duration * maxWatched / 100;
      notify("You cannot skip ahead in required video content.");
    }
  });
  video.currentTime = video.duration ? video.duration * maxWatched / 100 : 0;
}

async function renderPptx(content, target) {
  const file = await getFile(content.fileId);
  if (!file) {
    target.insertAdjacentHTML("beforeend", '<div class="notice error">The uploaded presentation is unavailable in browser storage.</div>');
    return;
  }
  target.insertAdjacentHTML("beforeend", `<div class="pptx-viewer" id="pptx-slide"></div><div class="viewer-controls"><button class="btn secondary" id="pptx-prev">Previous slide</button><span id="pptx-page">Slide 1</span><button class="btn" id="pptx-next">Next slide</button></div>`);
  target.insertAdjacentHTML("beforeend", '<p class="muted">This browser viewer preserves slide text and embedded images. Complex layouts, animations, fonts, and embedded media may render differently from PowerPoint.</p>');
  const archive = await window.JSZip.loadAsync(await file.arrayBuffer());
  const slideNames = Object.keys(archive.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name)).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
  activePptx = [];
  for (const name of slideNames) {
    const xml = await archive.file(name).async("text");
    const parser = new DOMParser();
    const documentXml = parser.parseFromString(xml, "application/xml");
    const texts = [...documentXml.getElementsByTagName("a:t")].map((node) => node.textContent).filter(Boolean);
    const relName = name.replace("ppt/slides/", "ppt/slides/_rels/") + ".rels";
    const relXml = archive.file(relName) ? await archive.file(relName).async("text") : "";
    const relDocument = parser.parseFromString(relXml, "application/xml");
    const images = [];
    for (const relation of [...relDocument.getElementsByTagName("Relationship")]) {
      if (relation.getAttribute("Type")?.endsWith("/image")) {
        const targetName = relation.getAttribute("Target")?.replace("../", "ppt/");
        const imageFile = archive.file(targetName);
        if (imageFile) images.push(URL.createObjectURL(new Blob([await imageFile.async("arraybuffer")])));
      }
    }
    activePptx.push({ texts, images });
  }
  activePptxSlide = 0;
  drawPptxSlide(content);
}

function drawPptxSlide(content) {
  if (!activePptx.length) {
    document.querySelector("#pptx-slide").innerHTML = '<div class="notice error">No slides were found in this PPTX file.</div>';
    return;
  }
  const slide = activePptx[activePptxSlide];
  document.querySelector("#pptx-slide").innerHTML = `${slide.images.map((url) => `<img src="${url}" alt="">`).join("")}<div>${slide.texts.map((text) => `<p>${escapeHtml(text)}</p>`).join("")}</div>`;
  document.querySelector("#pptx-page").textContent = `Slide ${activePptxSlide + 1} of ${activePptx.length}`;
  document.querySelector("#pptx-prev").disabled = activePptxSlide === 0;
  document.querySelector("#pptx-next").disabled = activePptxSlide === activePptx.length - 1;
  const percent = Math.round((activePptxSlide + 1) / activePptx.length * 100);
  if (percent >= 100) markContentComplete(content.id, 100);
  else {
    const { assignment } = currentTrainingContext();
    if (assignment) updateContentProgress(state, assignment.id, content.id, percent);
    else previewProgress[content.id] = { percent, completed: false };
    persist();
  }
}

function renderAssessmentArea() {
  const { assignment, course } = currentTrainingContext();
  const target = document.querySelector("#assessment-area");
  if (!target || !course) return;
  const attempts = assignment ? state.attempts.filter((item) => item.assignmentId === assignment.id).length : 0;
  const complete = assignment ? requiredContentComplete(state, assignment) : Object.values(previewProgress).every((item) => item.completed);
  if (!assignment) {
    target.innerHTML = `<section class="section"><h3>Assessment preview</h3>${course.questions.map((question, index) => `<div class="quiz-question"><strong>${index + 1}. ${escapeHtml(question.prompt)}</strong><ol>${question.options.map((option) => `<li>${escapeHtml(option)}</li>`).join("")}</ol></div>`).join("")}<p class="muted">Answers and scoring are disabled in preview mode.</p></section>`;
    return;
  }
  target.innerHTML = complete
    ? `<section class="section"><h3>Assessment</h3><p class="muted">${attempts} of ${course.maxAttempts} attempts used. Minimum passing score: ${course.passThreshold}%.</p><form id="quiz-form" class="quiz-list">${course.questions.map((question, index) => `<fieldset class="quiz-question"><legend>${index + 1}. ${escapeHtml(question.prompt)}</legend>${question.options.map((option, optionIndex) => `<label class="option"><input type="radio" name="answer-${index}" value="${optionIndex}" required><span>${escapeHtml(option)}</span></label>`).join("")}</fieldset>`).join("")}${course.acknowledgment ? '<label class="option"><input type="checkbox" name="acknowledged"><span>I acknowledge that I reviewed the required training.</span></label>' : ""}<div class="actions"><button class="btn" type="submit" ${attempts >= course.maxAttempts ? "disabled" : ""}>Submit assessment</button></div></form></section>`
    : `<section class="section notice warning">Complete all required training content before the assessment becomes available.</section>`;
}

async function handleCourseForm(form) {
  const data = new FormData(form);
  const lesson = String(data.get("lesson") || "").trim();
  const content = courseDraftContent
    .filter((item) => item.type !== "text" || lesson)
    .map((item) => item.type === "text"
      ? { ...item, required: true }
      : { ...item });
  if (lesson && !content.some((item) => item.type === "text")) {
    content.unshift({ id: `CONTENT-${crypto.randomUUID()}`, title: "Course introduction", type: "text", required: true, source: "inline" });
  }
  const questions = [...form.querySelectorAll(".question-builder")].map((block) => {
    const index = block.dataset.question;
    return {
      prompt: data.get(`question-${index}`),
      options: [0, 1, 2, 3].map((optionIndex) => data.get(`option-${index}-${optionIndex}`)).filter((option) => option?.trim()),
      answer: Number(data.get(`answer-${index}`))
    };
  });
  const input = {
    title: data.get("title"),
    category: data.get("category"),
    duration: data.get("duration"),
    description: data.get("description"),
    lesson,
    acknowledgment: Boolean(data.get("acknowledgment")),
    passThreshold: data.get("passThreshold"),
    maxAttempts: data.get("maxAttempts"),
    expirationDays: data.get("expirationDays"),
    content,
    questions
  };
  const storedFileIds = [];
  try {
    for (const item of content) {
      const file = courseDraftFiles.get(item.fileId);
      if (!file) continue;
      await storeFile(item.fileId, file);
      storedFileIds.push(item.fileId);
    }
    if (form.dataset.courseId) {
      const result = updateCourse(state, form.dataset.courseId, input);
      return result.removedFileIds;
    }
    createCourse(state, input);
    return [];
  } catch (error) {
    await Promise.all(storedFileIds.map((fileId) => deleteFile(fileId)));
    throw error;
  }
}

async function handleForm(form) {
  const data = Object.fromEntries(new FormData(form));
  const formId = form.getAttribute("id");
  try {
    if (formId === "course-form") {
      const removedFileIds = await handleCourseForm(form);
      notify(form.dataset.courseId ? "Managed course updated." : "Managed course created.");
      persist();
      dialog.close();
      render();
      if (removedFileIds.length) {
        Promise.all(removedFileIds.map((fileId) => deleteFile(fileId))).catch((error) => {
          notify(`Course saved, but removed file cleanup failed: ${error.message}`);
        });
      }
      return;
    } else if (formId === "driver-form" && backendMode) {
      // Employee IDs are fixed once a record exists; edits never send one so the server keeps the original.
      const payload = { name: data.name, truckNumber: data.truckNumber, email: data.email, phone: data.phone, ...(data.status ? { status: data.status } : {}) };
      if (!form.dataset.driverId) {
        const employeeId = String(data.id || "").trim().toUpperCase();
        if (backendDrivers.some((driver) => String(driver.employeeId || "").toUpperCase() === employeeId)) {
          throw new Error(`A driver with employee ID ${employeeId} already exists.`);
        }
        payload.employeeId = data.id;
      }
      const saved = form.dataset.driverId
        ? await apiRequest(`/api/drivers/${encodeURIComponent(form.dataset.driverId)}`, { method: "PATCH", body: payload })
        : await apiRequest("/api/drivers", { method: "POST", body: payload });
      notify(form.dataset.driverId ? "Driver changes saved." : "Driver added.");
      if (!form.dataset.driverId && data.sendInvitation) sendPersonnelInvitation(driverInvitation(saved.driver));
      dialog.close();
      render();
      notifyPersonnelChanged();
      return;
    } else if (formId === "office-employee-form" && backendMode) {
      const payload = { employeeId: data.employeeId, firstName: data.firstName, lastName: data.lastName, email: data.email, phone: data.phone, jobTitle: data.jobTitle, department: data.department, hireDate: data.hireDate, ...(data.status ? { status: data.status } : {}) };
      const saved = form.dataset.employeeId
        ? await apiRequest(`/api/office-employees/${encodeURIComponent(form.dataset.employeeId)}`, { method: "PATCH", body: payload })
        : await apiRequest("/api/office-employees", { method: "POST", body: payload });
      notify(form.dataset.employeeId ? "Office employee changes saved." : "Office employee added.");
      if (!form.dataset.employeeId && data.sendInvitation) sendPersonnelInvitation(officeInvitation(saved.employee));
      dialog.close();
      render();
      notifyPersonnelChanged();
      return;
    } else if (formId === "driver-form") {
      notifyPersonnelChanged();
      if (form.dataset.driverId) {
        updateDriver(state, form.dataset.driverId, data);
        notify("Driver changes saved.");
      } else {
        createDriver(state, data);
        notify("Driver added.");
        if (backendMode && data.sendInvitation) {
          const created = state.drivers.find((driver) => driver.id === String(data.id || "").trim().toUpperCase()) || state.drivers.at(-1);
          sendPersonnelInvitation(driverInvitation(created || data));
        }
      }
    } else if (formId === "office-employee-form") {
      notifyPersonnelChanged();
      if (form.dataset.employeeId) {
        updateOfficeEmployee(state, form.dataset.employeeId, data);
        notify("Office employee changes saved.");
      } else {
        createOfficeEmployee(state, data);
        notify("Office employee added.");
        if (backendMode && data.sendInvitation) {
          const created = state.officeEmployees.find((employee) => (employee.employeeId || employee.id) === String(data.employeeId || "").trim().toUpperCase()) || state.officeEmployees.at(-1);
          sendPersonnelInvitation(officeInvitation(created || data));
        }
      }
    } else if (formId === "assignment-form") {
      if (data.audience === "office") {
        createOfficeEmployeeAssignment(state, { ...data, officeEmployeeId: data.officeEmployeeId });
        notify("Office employee training assigned.");
      } else {
        createAssignment(state, data);
        notify("Training assigned.");
      }
    } else if (formId === "bulk-assignment-form") {
      const formData = new FormData(form);
      const driverIds = formData.getAll("driverIds").map(String);
      const courseIds = formData.getAll("courseIds").map(String);
      const dueDate = formData.get("dueDate");
      if (!driverIds.length) throw new Error("Select at least one active driver.");
      if (!courseIds.length) throw new Error("Select at least one training course.");
      if (!dueDate) throw new Error("Choose a training deadline.");
      if (!window.confirm(`Confirm assigning ${courseIds.length} course(s) to ${driverIds.length} active driver(s) due ${formatDate(dueDate)}?`)) return;
      let result;
      if (backendMode) {
        result = await apiRequest("/api/training-assignments/bulk", {
          method: "POST",
          body: { driverIds, testIds: courseIds, dueDate }
        });
      } else {
        result = createBulkAssignments(state, { driverIds, courseIds, dueDate });
      }
      persist();
      dialog.close();
      openDialog("Bulk assignment summary", `
        <div class="grid cards">
          ${metric("Successful", result.summary.successful, "Assignments created")}
          ${metric("Skipped", result.summary.skipped, "Duplicates or inactive drivers")}
          ${metric("Failed", result.summary.failed, "Could not be processed")}
        </div>
        ${result.skipped.length ? `<section class="section"><h2>Skipped</h2><ul>${result.skipped.map((item) => `<li>${escapeHtml(item.driverId)}${item.courseId ? ` · ${escapeHtml(item.courseId)}` : ""}: ${escapeHtml(item.reason)}</li>`).join("")}</ul></section>` : ""}
        ${result.failed.length ? `<section class="section"><h2>Failed</h2><ul>${result.failed.map((item) => `<li>${escapeHtml(item.driverId)}: ${escapeHtml(item.reason)}</li>`).join("")}</ul></section>` : ""}
        <div class="actions section"><button class="btn" type="button" data-close-dialog>Done</button></div>`, true);
      render();
      return;
    } else if (formId === "quiz-form") {
      const assignment = assignmentFor(activeAssignmentId);
      const course = assignment && courseFor(assignment.courseId);
      const answers = course.questions.map((_, index) => Number(data[`answer-${index}`]));
      const result = submitAttempt(state, assignment.id, answers, Boolean(data.acknowledged));
      persist();
      dialog.close();
      render();
      notify(result.attempt.passed ? `Passed with ${result.attempt.score}%.` : `Score ${result.attempt.score}%. ${result.assignment.status === "Failed" ? "Remedial training was assigned." : "Retry is available."}`);
      return;
    }
    persist();
    dialog.close();
    render();
  } catch (error) {
    const existing = form.querySelector(".form-error");
    if (existing) existing.remove();
    form.insertAdjacentHTML("afterbegin", `<div class="notice error form-error">${escapeHtml(error.message)}</div>`);
  }
}

function certificateHtml(assignment) {
  const driver = driverFor(assignment.driverId);
  const course = courseFor(assignment.courseId);
  return `<!doctype html><html><head><meta charset="utf-8"><title>Delgado LMS Certificate</title><style>body{font-family:Aptos,"Segoe UI",-apple-system,BlinkMacSystemFont,Arial,sans-serif;text-align:center;padding:10vh 8vw;color:#17324a;background:#f7fafc}.certificate{border:10px double #c6922c;padding:4rem;background:#fff}.name{font-size:2rem;font-weight:bold;margin:1.5rem;color:#174d78}small{color:#5e7182}</style></head><body><article class="certificate"><p>DELGADO LOGISTICS • TRAINING CENTER</p><h1 style="color:#174d78">Certificate of Completion</h1><p>This certifies that</p><div class="name">${escapeHtml(driver?.name)}</div><p>completed <strong>${escapeHtml(course?.title)}</strong></p><p>Employee ID ${escapeHtml(driver?.id)} · Completed ${formatDate(assignment.completedAt)} · Score ${assignment.score}%</p><small>Demonstration certificate — not an official compliance record</small></article></body></html>`;
}

// Certificates are never generated (printed or exported) on a learner's behalf during a preview. The capture
// phase runs before certificate.js's document-level handler, so the action is stopped before it starts.
document.addEventListener("click", (event) => {
  if (!learnerPreview || !event.target.closest("[data-certificate-action]")) return;
  event.preventDefault();
  event.stopPropagation();
  notify("Learner preview is read-only. Certificates cannot be generated for this learner.");
}, true);

document.addEventListener("click", (event) => {
  if (event.target.closest("#exit-learner-preview")) {
    void exitLearnerPreview("exit");
    return;
  }
  if (event.target.closest("#nav-toggle")) {
    // Compact widths: the brand button in the top bar toggles the white dropdown.
    setDropdownOpen(!dropdownNav?.classList.contains("is-open"));
    return;
  }
  if (event.target.closest("#sidebar-brand-toggle")) {
    // Desktop: a mouse click keeps the hovered sidebar open; keyboard activation toggles it.
    if (isCompactNavigation()) return;
    setNavigationOpen(event.detail === 0 ? sidebarBrandToggle.getAttribute("aria-expanded") !== "true" : true);
    return;
  }
  const target = event.target.closest("[data-view], [data-open], [data-open-bulk-assignment], [data-notification-action], [data-preview], [data-edit-course], [data-edit-driver], [data-edit-office], [data-toggle-office], [data-delete-office], [data-start], [data-certificate], [data-close-dialog], [data-complete-content], [data-download-certificate], [data-content-id], [data-content-remove], [data-content-move], [data-delete-driver], [data-delete-course], [data-delete-assignment], [data-cancel-assignment], [data-assignment-due], [data-retry-notification], [data-account-action], [data-invite-driver], [data-invite-office], [data-course-action], #provision-employee-logins, #backend-logout, #export-csv, #export-audit-csv, #add-training-files, #add-question, #pdf-prev, #pdf-next, #pptx-prev, #pptx-next");
  if (target?.hasAttribute("data-view")) {
    setView(target.dataset.view);
    // Selecting a destination always closes whichever menu is open
    closeAllNavigation();
  }
  if (target?.id === "backend-logout") {
    void signOut(false);
  }
  if (target?.hasAttribute("data-open")) {
    if (target.dataset.open === "course-form") (backendMode ? startBackendCourseBuilder() : courseForm());
    if (target.dataset.open === "driver-form") driverForm();
    if (target.dataset.open === "office-employee-form") officeEmployeeForm();
    if (target.dataset.open === "assignment-form") (backendMode ? backendAssignmentForm() : assignmentForm());
  }
  if (target?.hasAttribute("data-open-bulk-assignment")) openBulkAssignment();
  if (target?.hasAttribute("data-invite-driver")) {
    const driver = backendDrivers.find((item) => item.id === target.dataset.inviteDriver) || driverFor(target.dataset.inviteDriver);
    if (driver) sendPersonnelInvitation(driverInvitation(driver));
  }
  if (target?.hasAttribute("data-invite-office")) {
    const employee = backendOfficeEmployees.find((item) => item.id === target.dataset.inviteOffice) || state.officeEmployees.find((item) => item.id === target.dataset.inviteOffice);
    if (employee) sendPersonnelInvitation(officeInvitation(employee));
  }
  if (target?.hasAttribute("data-account-action")) handleAccountAction(target);
  if (target?.id === "provision-employee-logins") provisionEmployeeLogins(target);
  if (target?.hasAttribute("data-course-action")) handleCourseAction(target);
  if (target?.hasAttribute("data-notification-action")) {
    const action = target.dataset.notificationAction;
    const templateId = target.dataset.templateId;
    if (action === "create-template") notificationTemplateForm();
    if (action === "edit-template") {
      if (backendMode) {
        apiRequest("/api/notification-templates").then(({ templates }) => {
          const template = templates.find((item) => item.id === templateId);
          if (template) notificationTemplateForm(template);
        }).catch((error) => notify(error.message));
      } else {
        const template = state.notificationTemplates.find((item) => item.id === templateId);
        if (template) notificationTemplateForm(template);
      }
    }
    if (action === "preview-template") {
      if (backendMode) {
        apiRequest(`/api/notification-templates/${templateId}/preview`, { method: "POST", body: {} })
          .then(({ preview }) => openDialog("Email preview", `<div class="notice"><strong>Subject:</strong> ${escapeHtml(preview.subject)}</div><div class="card section"><p>${escapeHtml(preview.body).replaceAll("\\n", "<br>")}</p></div><div class="actions"><button class="btn" type="button" data-close-dialog>Close</button></div>`))
          .catch((error) => notify(error.message));
      } else {
        const template = state.notificationTemplates.find((item) => item.id === templateId);
        if (template) {
          const preview = interpolateBrowserTemplate(template);
          openDialog("Email preview", `<div class="notice"><strong>Subject:</strong> ${escapeHtml(preview.subject)}</div><div class="card section"><p>${escapeHtml(preview.body).replaceAll("\\n", "<br>")}</p></div><div class="actions"><button class="btn" type="button" data-close-dialog>Close</button></div>`);
        }
      }
    }
    if (action === "toggle-template") {
      if (backendMode) {
        apiRequest("/api/notification-templates").then(({ templates }) => {
          const template = templates.find((item) => item.id === templateId);
          if (!template) return;
          apiRequest(`/api/notification-templates/${templateId}`, {
            method: "PATCH",
            body: { enabled: !template.enabled }
          }).then(() => { notify(template.enabled ? "Email template disabled." : "Email template enabled."); renderNotifications(); }).catch((error) => notify(error.message));
        }).catch((error) => notify(error.message));
      } else {
        const template = state.notificationTemplates.find((item) => item.id === templateId);
        if (template) {
          template.enabled = !template.enabled;
          persist();
          notify(template.enabled ? "Email template enabled." : "Email template disabled.");
          renderNotifications();
        }
      }
    }
  }
  if (target?.hasAttribute("data-retry-notification")) {
    apiRequest(`/api/notifications/${target.dataset.retryNotification}/retry`, { method: "POST" })
      .then(({ notification }) => {
        notify(notification.delivery_status === "Sent" ? "Email accepted by Amazon SES." :
          notification.delivery_status === "Failed" ? "Email failed: " + (notification.last_error || "See delivery history.") :
          "Notification status: " + notification.delivery_status);
        renderNotifications();
      })
      .catch((error) => notify(error.message));
  }
  if (target?.hasAttribute("data-preview")) previewCourse(target.dataset.preview);
  if (target?.hasAttribute("data-edit-course")) courseForm(courseFor(target.dataset.editCourse));
  if (target?.hasAttribute("data-edit-driver")) {
    const driver = (backendMode ? backendDrivers : state.drivers).find((item) => item.id === target.dataset.editDriver);
    if (driver) driverForm(driver);
  }
  if (target?.hasAttribute("data-edit-office")) {
    const employee = (backendMode ? backendOfficeEmployees : state.officeEmployees).find((item) => item.id === target.dataset.editOffice);
    if (employee) officeEmployeeForm(employee);
  }
  if (target?.hasAttribute("data-toggle-office") && backendMode) {
    const employee = backendOfficeEmployees.find((item) => item.id === target.dataset.toggleOffice);
    if (employee) {
      const status = employee.status === "Active" ? "Inactive" : "Active";
      apiRequest(`/api/office-employees/${encodeURIComponent(employee.id)}`, { method: "PATCH", body: { status } })
        .then(() => { notify(status === "Active" ? "Office employee activated." : "Office employee deactivated."); renderBackendOfficeEmployees(); notifyPersonnelChanged(); })
        .catch((error) => notify(error.message));
    }
  } else if (target?.hasAttribute("data-toggle-office")) {
    const employee = state.officeEmployees.find((item) => item.id === target.dataset.toggleOffice);
    if (employee) {
      if (employee.status === "Active") deactivateOfficeEmployee(state, employee.id);
      else reactivateOfficeEmployee(state, employee.id);
      persist();
      notify(employee.status === "Active" ? "Office employee activated." : "Office employee deactivated.");
      render();
      notifyPersonnelChanged();
    }
  }
  if (target?.hasAttribute("data-delete-office") && backendMode) {
    const employee = backendOfficeEmployees.find((item) => item.id === target.dataset.deleteOffice);
    if (employee && window.confirm(`Remove ${employee.firstName} ${employee.lastName} from the directory? Linked accounts will be suspended and their history retained.`)) {
      apiRequest(`/api/office-employees/${encodeURIComponent(employee.id)}`, { method: "DELETE" })
        .then((result) => notify(result?.archived ? result.message : "Office employee deleted."))
        .catch((error) => notify(error.message))
        .finally(() => { renderBackendOfficeEmployees(); notifyPersonnelChanged(); });
    }
  } else if (target?.hasAttribute("data-delete-office")) {
    const employee = state.officeEmployees.find((item) => item.id === target.dataset.deleteOffice);
    if (employee && window.confirm(`Delete ${employee.firstName} ${employee.lastName}? Training history will be preserved and the employee will be deactivated if required.`)) {
      try {
        deleteOfficeEmployee(state, employee.id);
        notify("Office employee deleted.");
      } catch (error) {
        notify(error.message);
      }
      persist();
      render();
      notifyPersonnelChanged();
    }
  }
  if (target?.hasAttribute("data-start")) openTraining(target.dataset.start);
  if (target?.id === "add-training-files") document.querySelector("#course-files")?.click();
  if (target?.hasAttribute("data-content-remove")) {
    const index = courseDraftContent.findIndex((item) => item.id === target.dataset.contentRemove);
    if (index >= 0) {
      courseDraftFiles.delete(courseDraftContent[index].fileId);
      courseDraftContent.splice(index, 1);
      renderCourseDraftContent();
    }
  }
  if (target?.hasAttribute("data-content-move")) {
    const index = Number(target.dataset.contentMove);
    const nextIndex = index + Number(target.dataset.direction);
    if (nextIndex >= 0 && nextIndex < courseDraftContent.length) {
      [courseDraftContent[index], courseDraftContent[nextIndex]] = [courseDraftContent[nextIndex], courseDraftContent[index]];
      renderCourseDraftContent();
    }
  }
  if (target?.hasAttribute("data-certificate")) {
    view = "certificate";
    render();
  }
  if (target?.hasAttribute("data-complete-content")) markContentComplete(target.dataset.completeContent);
  if (target?.hasAttribute("data-delete-driver") && backendMode) {
    const driver = backendDrivers.find((item) => item.id === target.dataset.deleteDriver);
    if (driver && window.confirm(`Delete ${driver.name} (${driver.employeeId})? Training history and accounts are preserved; the record is deactivated instead when they exist.`)) {
      apiRequest(`/api/drivers/${encodeURIComponent(driver.id)}`, { method: "DELETE" })
        .then(() => notify("Driver deleted."))
        .catch((error) => notify(error.message))
        .finally(() => { renderBackendDrivers(); notifyPersonnelChanged(); });
    }
  } else if (target?.hasAttribute("data-delete-driver")) {
    const driver = state.drivers.find((item) => item.id === target.dataset.deleteDriver);
    if (driver && window.confirm(`Delete ${driver.name} (${driver.id}) and all of their assigned training history?`)) {
      deleteDriver(state, driver.id);
      persist();
      render();
      notify("Driver deleted.");
      notifyPersonnelChanged();
    }
  }
  if (target?.hasAttribute("data-delete-course")) {
    const course = courseFor(target.dataset.deleteCourse);
    if (course && window.confirm(`Delete "${course.title}" and all assigned training and attempt history for this course?`)) {
      const deleted = deleteCourse(state, course.id);
      persist();
      render();
      notify("Course deleted.");
      Promise.all(deleted.fileIds.map((fileId) => deleteFile(fileId))).catch((error) => {
        notify(`Course record deleted, but file cleanup failed: ${error.message}`);
      });
    }
  }
  if (target?.hasAttribute("data-delete-assignment")) {
    const assignment = assignmentFor(target.dataset.deleteAssignment);
    if (assignment && window.confirm(`Delete assigned training ${assignment.id} and its attempt history?`)) {
      deleteAssignment(state, assignment.id);
      persist();
      render();
      notify("Assigned training deleted.");
    }
  }
  if (target?.hasAttribute("data-cancel-assignment") && backendMode) {
    if (window.confirm("Cancel this unstarted assignment? It will be removed from the employee's training portal, but the historical record will remain.")) {
      apiRequest(`/api/training-assignments/${encodeURIComponent(target.dataset.cancelAssignment)}/cancel`, { method: "POST" })
        .then(() => { notify("Training assignment canceled."); render(); }).catch(error => notify(error.message));
    }
    return;
  }
  if (target?.hasAttribute("data-assignment-due") && backendMode) changeBackendAssignmentDueDate(target.dataset.assignmentDue);
  if (target?.hasAttribute("data-close-dialog")) {
    if (!confirmLeavingCourseBuilder()) return;
    visualInteractiveDirty = false;
    visualInteractiveDraft = null;
    dialog.close();
  }
  if (target?.hasAttribute("data-download-certificate")) {
    const assignment = assignmentFor(target.dataset.downloadCertificate);
    const url = URL.createObjectURL(new Blob([certificateHtml(assignment)], { type: "text/html" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `delgado-certificate-${assignment.id}.html`;
    link.click();
    URL.revokeObjectURL(url);
  }
  if (target?.id === "add-question") {
    const container = document.querySelector("#course-questions");
    const index = container.querySelectorAll(".question-builder").length;
    container.insertAdjacentHTML("beforeend", questionTemplate(index));
  }
  if (target?.id === "pdf-prev" && activePdfPage > 1) {
    activePdfPage -= 1;
    drawPdfPage(currentTrainingContext().course.content.find((item) => item.id === activeContentId));
  }
  if (target?.id === "pdf-next" && activePdfPage < activePdf.numPages) {
    activePdfPage += 1;
    drawPdfPage(currentTrainingContext().course.content.find((item) => item.id === activeContentId));
  }
  if (target?.id === "pptx-prev" && activePptxSlide > 0) {
    activePptxSlide -= 1;
    drawPptxSlide(currentTrainingContext().course.content.find((item) => item.id === activeContentId));
  }
  if (target?.id === "pptx-next" && activePptxSlide < activePptx.length - 1) {
    activePptxSlide += 1;
    drawPptxSlide(currentTrainingContext().course.content.find((item) => item.id === activeContentId));
  }
  if (target?.matches("[data-content-id]")) renderTrainingContent(target.dataset.contentId);
  if (target?.id === "export-csv" && backendMode) {
    const records = filteredBackendReport();
    if (!records.length) {
      notify("No training records are available to export.");
      return;
    }
    const url = URL.createObjectURL(new Blob([backendReportCsv(records)], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `delgado-lms-training-register-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  } else if (target?.id === "export-csv") {
    if (!filterReportAssignments(state, reportFilters).length) {
      notify("No training records are available to export.");
      return;
    }
    const url = URL.createObjectURL(new Blob([exportCsv(state, reportFilters)], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "delgado-lms-demo-register.csv";
    link.click();
    URL.revokeObjectURL(url);
  }
  if (target?.id === "export-audit-csv" && backendMode) {
    const params = new URLSearchParams();
    const search = document.querySelector("#audit-search")?.value.trim();
    const action = document.querySelector("#audit-action")?.value.trim();
    const driverId = document.querySelector("#audit-driver")?.value.trim();
    const from = document.querySelector("#audit-from")?.value;
    const to = document.querySelector("#audit-to")?.value;
    if (search) params.set("search", search);
    if (action) params.set("action", action);
    if (driverId) params.set("driverId", driverId);
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    params.set("format", "csv");
    fetch(`/api/audit-events?${params}`, { credentials: "same-origin" })
      .then(async (response) => {
        if (!response.ok) throw new Error((await response.json()).error || "Audit export failed.");
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement("a");
        link.href = url;
        link.download = "delgado-lms-audit.csv";
        link.click();
        URL.revokeObjectURL(url);
      })
      .catch((error) => notify(error.message));
    notify("Training records exported.");
  }
});

document.addEventListener("submit", (event) => {
  if (event.target.id === "learner-preview-form") {
    event.preventDefault();
    const userId = new FormData(event.target).get("userId");
    if (userId) void startLearnerPreview(String(userId));
    return;
  }
  if (event.target.id === "backend-course-form") {
    event.preventDefault();
    submitBackendCourseForm(event.target);
    return;
  }
  if (event.target.id === "backend-assignment-form") {
    event.preventDefault();
    const form = event.target;
    submitBackendAssignmentForm(form).catch((error) => {
      form.querySelector(".form-error")?.remove();
      form.insertAdjacentHTML("afterbegin", `<div class="notice error form-error">${escapeHtml(error.message)}</div>`);
    });
    return;
  }
  if (event.target.id === "account-suspend-form") {
    event.preventDefault();
    const form = event.target;
    accountRequest(`/api/admin/accounts/${encodeURIComponent(form.dataset.userId)}/suspend`, { reason: new FormData(form).get("reason") })
      .then(() => { dialog.close(); notify("Account suspended."); renderAccountManagement(); });
    return;
  }
  if (event.target.id === "bulk-invite-form") {
    event.preventDefault();
    submitBulkInvitations(event.target);
    return;
  }
  if (event.target.matches(".account-template-form")) {
    event.preventDefault();
    const form = event.target;
    const data = new FormData(form);
    accountRequest(`/api/admin/account-email-templates/${encodeURIComponent(form.dataset.templateKey)}`, { subject: data.get("subject"), body: data.get("body") }, "PUT")
      .then(() => { notify("Email template saved."); loadAccountTemplates(); });
    return;
  }
  if (event.target.id === "notification-template-form") {
    event.preventDefault();
    const form = event.target;
    const data = new FormData(form);
    const input = {
      name: data.get("name"),
      notificationType: data.get("notificationType"),
      enabled: data.get("enabled") === "on",
      subject: data.get("subject"),
      body: data.get("body"),
      reminders: parseReminderText(data.get("reminders"))
    };
    if (backendMode) {
      apiRequest(form.dataset.templateId ? `/api/notification-templates/${form.dataset.templateId}` : "/api/notification-templates", {
        method: form.dataset.templateId ? "PATCH" : "POST",
        body: input
      }).then(() => { dialog.close(); notify(form.dataset.templateId ? "Email template updated." : "Email template created."); renderNotifications(); })
        .catch((error) => notify(error.message));
    } else {
      if (form.dataset.templateId) {
        const template = state.notificationTemplates.find((item) => item.id === form.dataset.templateId);
        if (template) Object.assign(template, input);
      } else {
        state.notificationTemplates.push({ id: `template-${Date.now()}`, ...input });
      }
      persist();
      dialog.close();
      notify(form.dataset.templateId ? "Email template updated." : "Email template created.");
      renderNotifications();
    }
    return;
  }
  if (event.target.id === "notification-test-form") {
    event.preventDefault();
    const form = event.target;
    const data = new FormData(form);
    const recipient = data.get("recipient");
    const templateId = data.get("templateId");
    if (backendMode) {
      apiRequest("/api/notifications/test", { method: "POST", body: { recipient, templateId } })
        .then(({ notification }) => {
          notify(notification.deliveryStatus === "Sent" ? "Test email accepted by Amazon SES. Check your inbox." :
            notification.deliveryStatus === "Failed" ? "Test email failed: " + (notification.lastError || "See delivery history.") :
            "Test email queued in the simulated outbox.");
          renderNotifications();
        })
        .catch((error) => notify(error.message));
    } else {
      const template = state.notificationTemplates.find((item) => item.id === templateId);
      const preview = renderBrowserTestEmail(template);
      state.notificationOutbox.unshift({
        id: `test-${Date.now()}`,
        created_at: new Date().toISOString(),
        notification_type: "test",
        recipient,
        subject: preview.subject,
        body: preview.body,
        delivery_status: "Simulated",
        attempts: 1
      });
      persist();
      notify("Test email queued in the simulated outbox.");
      renderNotifications();
    }
    return;
  }
  if (event.target.matches(".notification-setting")) {
    event.preventDefault();
    const form = event.target;
    const data = new FormData(form);
    apiRequest(`/api/notification-settings/${encodeURIComponent(form.dataset.notificationType)}`, {
      method: "PUT",
      body: {
        enabled: data.get("enabled") === "on",
        reminderIntervalDays: data.get("reminderIntervalDays"),
        templateSubject: data.get("templateSubject"),
        templateBody: data.get("templateBody")
      }
    }).then(() => { notify("Notification settings saved."); renderNotifications(); })
      .catch((error) => notify(error.message));
    return;
  }
  if (event.target.matches("#backend-login-form")) {
    event.preventDefault();
    const form = event.target;
    const button = form.querySelector('[type="submit"]');
    button.disabled = true;
    apiRequest("/api/auth/local", {
      method: "POST",
      body: Object.fromEntries(new FormData(form))
    }).then(({ user }) => {
      backendUser = user;
      personalWorkspace = false;
      AuditLogger.logLogin(user.id, user.role);
      view = "dashboard";
      render();
    }).catch((error) => {
      document.querySelector("#login-error").innerHTML = `<div class="notice error">${escapeHtml(error.message)}</div>`;
      button.disabled = false;
    });
    return;
  }
  if (event.target.matches("#course-form, #driver-form, #office-employee-form, #assignment-form, #bulk-assignment-form, #quiz-form")) {
    event.preventDefault();
    handleForm(event.target);
  }
});

async function uploadBackendCourseFiles(input) {
  const courseId = input.dataset.courseId;
  const files = [...input.files];
  input.value = "";
  let course = null;
  for (const file of files) {
    try {
      const { contentId } = await apiRequest(`/api/courses/${encodeURIComponent(courseId)}/content`, { method: "POST", body: { title: file.name, fileName: file.name, mimeType: file.type, size: file.size } });
      const response = await fetch(`/api/courses/${encodeURIComponent(courseId)}/content/${encodeURIComponent(contentId)}/file`, {
        method: "PUT", credentials: "same-origin", headers: { "content-type": file.type || "application/octet-stream", "x-file-name": encodeURIComponent(file.name) }, body: file
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `Upload failed (${response.status}).`);
      ({ course } = await response.json());
    } catch (error) {
      notify(`${file.name}: ${error.message}`);
    }
  }
  if (course) {
    notify(`${files.length} file${files.length === 1 ? "" : "s"} uploaded.`);
    backendCourses = backendCourses.map((item) => (item.id === course.id ? course : item));
    backendCourseForm(course, { preserveChanges: true });
  }
}

let visualDragId = "";

document.addEventListener("dragstart", (event) => {
  const component = event.target.closest(".visual-component-card");
  if (component) { visualDragId = component.dataset.visualComponentId; component.classList.add("dragging"); event.dataTransfer?.setData("text/plain", visualDragId); }
  const reorderRow = event.target.closest(".visual-choice-row, .visual-sort-editor li, .visual-match-row");
  if (reorderRow) reorderRow.classList.add("dragging");
});

document.addEventListener("dragover", (event) => {
  if (event.target.closest(".visual-component-list, #visual-choice-list, #visual-sort-list, #visual-match-list")) event.preventDefault();
});

document.addEventListener("drop", (event) => {
  event.preventDefault();
  const component = event.target.closest(".visual-component-card");
  if (component && visualDragId) {
    const list = component.parentElement;
    const dragged = [...list.querySelectorAll(".visual-component-card")].find((row) => row.dataset.visualComponentId === visualDragId);
    if (dragged) {
      list.insertBefore(dragged, component);
      const courseId = dialog.querySelector("#visual-interactive-builder")?.dataset.courseId;
      const ids = [...list.querySelectorAll(".visual-component-card")].map((row) => row.dataset.visualComponentId);
      if (courseId) apiRequest(`/api/courses/${encodeURIComponent(courseId)}/interactive-order`, { method: "PATCH", body: { componentIds: ids } }).then(({ course }) => {
        backendCourses = backendCourses.map((item) => (item.id === course.id ? course : item));
        notify("Component order saved.");
      }).catch((error) => notify(error.message));
    }
  }
  const reorderRow = event.target.closest(".visual-choice-row, .visual-sort-editor li, .visual-match-row");
  const draggedRow = document.querySelector(".dragging");
  if (reorderRow && draggedRow && draggedRow !== reorderRow && draggedRow.parentElement === reorderRow.parentElement) reorderRow.parentElement.insertBefore(draggedRow, reorderRow);
  document.querySelectorAll(".dragging").forEach((row) => row.classList.remove("dragging"));
  visualDragId = "";
});

document.addEventListener("dragend", () => {
  document.querySelectorAll(".dragging").forEach((row) => row.classList.remove("dragging"));
  visualDragId = "";
});

document.addEventListener("input", (event) => {
  if (event.target.closest("#interactive-editor-panel")) visualInteractiveDirty = true;
});

document.addEventListener("click", (event) => {
  const target = event.target;
  const previewSortDirection = target.closest?.("[data-preview-sort-direction]");
  if (previewSortDirection) {
    const row = previewSortDirection.closest("li");
    const direction = Number(previewSortDirection.dataset.previewSortDirection);
    if (direction < 0 && row?.previousElementSibling) row.parentElement.insertBefore(row, row.previousElementSibling);
    if (direction > 0 && row?.nextElementSibling) row.parentElement.insertBefore(row.nextElementSibling, row);
  }
  const previewHotspot = target.closest?.("[data-preview-hotspot-id]");
  if (previewHotspot) {
    previewHotspot.setAttribute("aria-pressed", previewHotspot.getAttribute("aria-pressed") === "true" ? "false" : "true");
  }
  const previewScenario = target.closest?.("[data-preview-scenario-choice]");
  if (previewScenario) {
    const section = previewScenario.closest(".visual-preview-scenario");
    if (section) {
      const outcome = previewScenario.dataset.previewScenarioOutcome;
      const feedback = section.querySelector(".branching-feedback");
      if (feedback) feedback.textContent = outcome === "correct" ? "Correct path selected." : outcome === "incorrect" ? "Incorrect consequence: review the scenario and try another choice." : "Alternative outcome: this path remains valid.";
      const nextId = previewScenario.dataset.previewScenarioNext;
      if (nextId && visualInteractiveDraft?.config?.steps) {
        const next = visualInteractiveDraft.config.steps.find((step) => step.id === nextId);
        if (next) {
          section.querySelector("h3").textContent = next.title;
          const body = section.querySelector(":scope > p");
          if (body) body.textContent = next.body;
          section.querySelector(".branching-choices").innerHTML = (next.choices || []).map((choice) => `<button type="button" class="btn secondary interactive-choice" data-preview-scenario-choice="${escapeHtml(choice.id)}" data-preview-scenario-next="${escapeHtml(choice.nextStepId || "")}" data-preview-scenario-outcome="${escapeHtml(choice.outcome || "alternative")}"><strong>${escapeHtml(choice.label)}</strong><span>${escapeHtml(choice.consequence || choice.feedback || "")}</span></button>`).join("");
        }
      }
    }
  }
  if (target?.dataset?.courseAction === "preview-course-interactive") {
    const panel = document.querySelector("#interactive-editor-panel");
    if (panel) { panel.hidden = false; panel.innerHTML = '<div class="notice warning">Developer course preview · loading components.</div><div class="actions"><button type="button" class="btn secondary small" data-course-action="close-interactive-editor">Back to editor</button></div>'; }
  }
  if (target.id === "visual-add-choice") {
    const list = document.querySelector("#visual-choice-list");
    if (!visualInteractiveDraft || !list) return;
    const index = list.querySelectorAll(".visual-choice-row").length;
    if (visualInteractiveDraft.type === "multiple-choice") {
      list.insertAdjacentHTML("beforeend", `<div class="visual-choice-row" data-choice-index="${index}" draggable="true"><span class="visual-choice-drag" aria-hidden="true">⋮⋮</span><input class="visual-choice-text" value="Answer choice ${index + 1}" aria-label="Answer choice ${index + 1}"><label class="visual-choice-correct"><input type="radio" name="visual-correct-choice" value="${index}"> Correct</label><button type="button" class="btn danger small" data-visual-remove-choice="${index}">Remove</button></div>`);
    } else {
      list.insertAdjacentHTML("beforeend", `<div class="visual-choice-row" data-choice-index="${index}" draggable="true"><span class="visual-choice-drag" aria-hidden="true">⋮⋮</span><input class="visual-choice-text" value="Choice ${index + 1}" aria-label="Choice ${index + 1}"><label class="visual-choice-correct"><input type="checkbox" value="${index}"> Correct</label><button type="button" class="btn danger small" data-visual-remove-choice="${index}">Remove</button></div>`);
    }
  }
  const removeChoice = target.closest("[data-visual-remove-choice]");
  if (removeChoice) { removeChoice.closest(".visual-choice-row")?.remove(); }
  if (target.id === "visual-add-sort-item") {
    const list = document.querySelector("#visual-sort-list");
    const index = list?.querySelectorAll("li").length || 0;
    const id = `item-${index + 1}-${Date.now()}`;
    list?.insertAdjacentHTML("beforeend", `<li draggable="true" data-sort-id="${id}"><span>Sortable item ${index + 1}</span><input class="visual-sort-label" value="Sortable item ${index + 1}" aria-label="Sortable item ${index + 1}"><button type="button" class="btn secondary small" data-sort-edit-direction="-1" aria-label="Move item up">↑</button><button type="button" class="btn secondary small" data-sort-edit-direction="1" aria-label="Move item down">↓</button><button type="button" class="btn danger small" data-sort-remove="${id}">Remove</button></li>`);
  }
  const removeSort = target.closest("[data-sort-remove]");
  if (removeSort) removeSort.closest("li")?.remove();
  const sortDirection = target.closest("[data-sort-edit-direction]");
  if (sortDirection) {
    const row = sortDirection.closest("li");
    const direction = Number(sortDirection.dataset.sortEditDirection);
    if (direction < 0 && row?.previousElementSibling) row.parentElement.insertBefore(row, row.previousElementSibling);
    if (direction > 0 && row?.nextElementSibling) row.parentElement.insertBefore(row.nextElementSibling, row);
  }
  if (target.id === "visual-add-match") {
    const list = document.querySelector("#visual-match-list");
    const id = `pair-${Date.now()}`;
    list?.insertAdjacentHTML("beforeend", `<div class="visual-match-row" data-pair-id="${id}"><input class="visual-match-left" value="New left item" aria-label="Left item"><span aria-hidden="true">→</span><input class="visual-match-right" value="New matching item" aria-label="Right item"><button type="button" class="btn danger small" data-match-remove="${id}">Remove</button></div>`);
  }
  const removeMatch = target.closest("[data-match-remove]");
  if (removeMatch) removeMatch.closest(".visual-match-row")?.remove();
  const removeHotspot = target.closest("[data-hotspot-remove]");
  if (removeHotspot) {
    const row = removeHotspot.closest(".visual-hotspot-row");
    const id = row?.dataset.hotspotId;
    row?.remove();
    if (visualInteractiveDraft && Array.isArray(visualInteractiveDraft.config.hotspots)) {
      visualInteractiveDraft.config.hotspots = visualInteractiveDraft.config.hotspots.filter((spot) => spot.id !== id);
      refreshVisualHotspotCanvas();
    }
  }
  if (target.id === "visual-add-scenario-step") {
    const list = document.querySelector("#visual-scenario-steps");
    const id = `step-${Date.now()}`;
    list?.insertAdjacentHTML("beforeend", `<article class="visual-scenario-step" data-step-id="${id}"><div class="visual-scenario-step-head"><strong>New step</strong><button type="button" class="btn danger small" data-scenario-remove-step="${id}">Remove step</button></div><div class="form-grid"><div class="field"><label>Step title</label><input class="visual-step-title" value="New step"></div><div class="field full"><label>Scenario text</label><textarea class="visual-step-body" rows="3">Describe the decision situation.</textarea></div><div class="field full"><label>Step options</label><div class="visual-scenario-choices"><div class="visual-scenario-choice" data-choice-id="choice-${Date.now()}"><input class="visual-choice-label" value="Choice" placeholder="Decision label"><input class="visual-choice-consequence" value="" placeholder="Consequence"><input class="visual-choice-feedback" value="" placeholder="Feedback"><select class="visual-choice-outcome"><option value="alternative">Alternative</option><option value="correct">Correct</option><option value="incorrect">Incorrect</option></select><select class="visual-choice-next"><option value="">End scenario</option></select><button type="button" class="btn danger small" data-scenario-remove-choice="${id}">Remove</button></div></div><button type="button" class="btn secondary small" data-scenario-add-choice="${id}">Add choice</button></div></div></article>`);
  }
  const removeStep = target.closest("[data-scenario-remove-step]");
  if (removeStep) removeStep.closest(".visual-scenario-step")?.remove();
  const addChoice = target.closest("[data-scenario-add-choice]");
  if (addChoice) {
    const choices = addChoice.parentElement.querySelector(".visual-scenario-choices");
    choices?.insertAdjacentHTML("beforeend", `<div class="visual-scenario-choice" data-choice-id="choice-${Date.now()}"><input class="visual-choice-label" value="Choice" placeholder="Decision label"><input class="visual-choice-consequence" value="" placeholder="Consequence"><input class="visual-choice-feedback" value="" placeholder="Feedback"><select class="visual-choice-outcome"><option value="alternative">Alternative</option><option value="correct">Correct</option><option value="incorrect">Incorrect</option></select><select class="visual-choice-next"><option value="">End scenario</option></select><button type="button" class="btn danger small" data-scenario-remove-choice="choice">Remove</button></div>`);
  }
  const removeScenarioChoice = target.closest("[data-scenario-remove-choice]");
  if (removeScenarioChoice) removeScenarioChoice.closest(".visual-scenario-choice")?.remove();
  const hotspotCanvas = target.closest("#visual-hotspot-canvas");
  if (hotspotCanvas && !target.closest(".visual-hotspot-marker") && visualInteractiveDraft) {
    const image = hotspotCanvas.querySelector("img");
    if (image) {
      const rect = image.getBoundingClientRect();
      const x = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
      const y = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
      const hotspots = Array.isArray(visualInteractiveDraft.config.hotspots) ? visualInteractiveDraft.config.hotspots : [];
      hotspots.push({ id: `hotspot-${Date.now()}`, label: `Hotspot ${hotspots.length + 1}`, correct: true, feedback: "", x, y, width: .12, height: .12 });
      visualInteractiveDraft.config.hotspots = hotspots;
      refreshVisualHotspotCanvas();
      visualInteractiveDirty = true;
    }
  }
  if (target.closest(".preview-check-answer")) {
    const feedback = document.querySelector(".preview-feedback");
    const preview = target.closest("[data-preview-mode='developer']");
    const previewType = preview?.dataset.previewType;
    const selectedCorrect = [...document.querySelectorAll(".interactive-controls [data-correct='true']")].some((input) => input.checked);
    const selectedIncorrect = [...document.querySelectorAll(".interactive-controls [data-correct='false']")].some((input) => input.checked);
    let correct = selectedCorrect && !selectedIncorrect;
    if (previewType === "sorting") {
      const sortRows = [...document.querySelectorAll("[data-preview-sort] [data-preview-sort-id]")];
      const actual = sortRows.map((row) => row.dataset.previewSortId);
      const expected = visualInteractiveDraft?.config?.correctOrder || [];
      correct = expected.length === actual.length && expected.every((id, index) => String(id) === String(actual[index]));
    }
    if (previewType === "hotspot") {
      const selected = [...document.querySelectorAll("[data-preview-hotspot-id][aria-pressed='true']")];
      const selectedCorrect = selected.filter((spot) => spot.dataset.previewHotspotCorrect === "true").length;
      const selectedIncorrect = selected.filter((spot) => spot.dataset.previewHotspotCorrect === "false").length;
      const required = Number(visualInteractiveDraft?.config?.correctHotspots?.length || 0);
      correct = selectedCorrect > 0 && selectedIncorrect === 0 && (!required || selectedCorrect === required);
    }
    if (previewType === "matching") {
      const pairs = [...document.querySelectorAll("[data-preview-match-key]")];
      const config = visualInteractiveDraft?.config || {};
      correct = pairs.length > 0 && pairs.every((select) => String(config.correctPairs?.[select.dataset.previewMatchKey] || "") === String(select.value));
    }
    if (["text", "image", "video"].includes(previewType)) correct = true;
    if (feedback) { feedback.hidden = false; feedback.className = `notice preview-feedback ${correct ? "success" : "warning"}`; feedback.textContent = correct ? "✓ Correct or completed preview. No learner record was changed." : "× Incorrect preview response. Try again; no learner record was changed."; }
  }
});

document.addEventListener("change", (event) => {
  if (event.target.closest("#interactive-editor-panel")) visualInteractiveDirty = true;
  if (event.target.id === "visual-component-type") {
    const nextType = event.target.value;
    if (!visualInteractiveDraft || nextType === visualInteractiveDraft.type) return;
    if (!window.confirm(`Change this component to ${visualComponentName(nextType)}? Appropriate fields will replace the previous editor fields.`)) {
      event.target.value = visualInteractiveDraft.type;
      return;
    }
    const current = collectVisualInteractiveDraft();
    const courseId = dialog.querySelector("#visual-interactive-builder")?.dataset.courseId;
    const course = backendCourses.find((item) => item.id === courseId);
    if (course) openVisualInteractiveEditor(course, { ...current, id: visualInteractiveDraft.id, type: nextType, config: defaultVisualConfig(nextType) }, nextType);
  }
  if (event.target.id === "visual-media-select") {
    const url = event.target.value;
    if (!url || !visualInteractiveDraft) return;
    if (visualInteractiveDraft.type === "video") visualInteractiveDraft.config.videoUrl = url;
    else visualInteractiveDraft.config.imageUrl = url;
    visualInteractiveDraft.config.mediaUrl = url;
    refreshVisualMediaPreview(backendCourses.find((item) => item.id === dialog.querySelector("#visual-interactive-builder")?.dataset.courseId), visualInteractiveDraft.type, visualInteractiveDraft.config);
    refreshVisualHotspotCanvas();
  }
  if (event.target.id === "visual-media-upload" && event.target.files?.[0]) {
    const courseId = dialog.querySelector("#visual-interactive-builder")?.dataset.courseId;
    uploadVisualMedia(courseId, event.target.files[0]).then((url) => {
      if (visualInteractiveDraft.type === "video") visualInteractiveDraft.config.videoUrl = url;
      else visualInteractiveDraft.config.imageUrl = url;
      visualInteractiveDraft.config.mediaUrl = url;
      refreshVisualMediaPreview(backendCourses.find((item) => item.id === courseId), visualInteractiveDraft.type, visualInteractiveDraft.config);
      refreshVisualHotspotCanvas();
      visualInteractiveDirty = true;
    }).catch((error) => {
      const status = document.querySelector("#visual-upload-status");
      if (status) status.textContent = error.message;
      showVisualEditorError(error.message);
    });
  }
  if (event.target.id === "backend-course-files" && event.target.files?.length) uploadBackendCourseFiles(event.target);
  if (event.target.id === "account-status-filter") renderAccountTable();
  if (event.target.id === "course-show-archived") loadBackendCourses();
  if (event.target.id === "bulk-invite-select-all") {
    document.querySelectorAll("#bulk-invite-list .bulk-invite-option:not([hidden]) input[name='people']").forEach((checkbox) => {
      checkbox.checked = event.target.checked;
    });
  }
  if (event.target.id === "bulk-select-all") {
    document.querySelectorAll("#bulk-driver-list input[name='driverIds']").forEach((checkbox) => {
      checkbox.checked = event.target.checked;
    });
  }
  if (event.target.id === "assignment-filter" && backendMode) {
    document.querySelector("#assignment-table").innerHTML = backendAssignmentTable(filterBackendAssignments(event.target.value));
  } else if (event.target.id === "assignment-filter") document.querySelector("#assignment-table").innerHTML = assignmentTable(event.target.value);
  if (event.target.id === "assignment-audience") {
    const audience = event.target.value;
    for (const field of event.target.closest("form")?.querySelectorAll("[data-audience]") || []) field.hidden = field.dataset.audience !== audience;
  }
  if (backendMode && event.target.matches("#report-person-filter, #report-course-filter, #report-status-filter")) {
    backendReportFilters = {
      personId: document.querySelector("#report-person-filter").value,
      courseId: document.querySelector("#report-course-filter").value,
      status: document.querySelector("#report-status-filter").value
    };
    renderBackendReportBody();
  } else if (event.target.matches("#report-driver-filter, #report-course-filter, #report-status-filter")) {
    reportFilters = {
      driverId: document.querySelector("#report-driver-filter").value,
      courseId: document.querySelector("#report-course-filter").value,
      status: document.querySelector("#report-status-filter").value
    };
    renderReports();
  }
  if (event.target.id === "course-files") addTrainingFiles(event.target);
  if (event.target.matches("[data-content-required]")) {
    const item = courseDraftContent.find((content) => content.id === event.target.dataset.contentRequired);
    if (item) item.required = event.target.checked;
  }
});

document.addEventListener("input", (event) => {
  if (event.target.id === "account-search") renderAccountTable();
  if (event.target.id === "bulk-invite-search") {
    const search = event.target.value.trim().toLowerCase();
    document.querySelectorAll(".bulk-invite-option").forEach((option) => {
      option.hidden = Boolean(search) && !option.dataset.inviteSearch.includes(search);
    });
  }
  if (event.target.id === "bulk-driver-search") {
    const search = event.target.value.trim().toLowerCase();
    document.querySelectorAll(".bulk-driver-option").forEach((option) => {
      option.hidden = Boolean(search) && !option.dataset.driverSearch.includes(search);
    });
  }
  if (event.target.matches("#audit-search, #audit-from, #audit-to, #audit-action, #audit-driver")) {
    clearTimeout(window.__auditFilterTimer);
    window.__auditFilterTimer = setTimeout(loadAuditEvents, 250);
  }
});

roleSelect.addEventListener("change", () => {
  if (backendMode) return;
  selectedRole = roleSelect.value;
  view = "dashboard";
  closeAllNavigation();
  render();
});

sidebarBrandToggle.addEventListener("pointerenter", () => {
  if (!isCompactNavigation()) setNavigationOpen(true);
});
sidebar.addEventListener("pointerleave", closeDesktopNavigationWhenOutside);
sidebar.addEventListener("focusout", (event) => {
  if (!isCompactNavigation() && !sidebar.contains(event.relatedTarget) && !sidebar.matches(":hover")) {
    closeDesktopNavigationWhenOutside();
  }
});

// Pointer input outside an open menu closes it: the expanded desktop sidebar (hover-leave covers the mouse
// case) and the compact dropdown (a tap anywhere outside the brand button / menu).
document.addEventListener("pointerdown", (event) => {
  if (sidebar.classList.contains("is-open") && !sidebar.contains(event.target)) setNavigationOpen(false);
  if (dropdownNav?.classList.contains("is-open") && !event.target.closest(".brand-toggle-wrapper")) setDropdownOpen(false);
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (dropdownNav?.classList.contains("is-open")) {
    setDropdownOpen(false);
    navToggle.focus();
  } else if (sidebar.classList.contains("is-open")) {
    setNavigationOpen(false);
    sidebarBrandToggle.focus();
  }
});

// Crossing the breakpoint in either direction resets both menus so the other surface starts closed.
window.matchMedia("(min-width: 1101px)").addEventListener("change", closeAllNavigation);

// Wheel input over the open navigation overlay scrolls the menu list, never the page behind it. The list
// handles its own scrolling natively; only input it cannot consume (at its ends, or when nothing overflows)
// is stopped here so the background stays exactly where it was.
sidebar.addEventListener("wheel", (event) => {
  if (!sidebar.classList.contains("is-open")) return;
  const scroller = [event.target.closest("#nav"), sidebar]
    .find((element) => element && getComputedStyle(element).overflowY !== "hidden" && element.scrollHeight > element.clientHeight + 1);
  if (scroller) {
    const atTop = scroller.scrollTop <= 0 && event.deltaY < 0;
    const atBottom = Math.ceil(scroller.scrollTop + scroller.clientHeight) >= scroller.scrollHeight && event.deltaY > 0;
    if (!atTop && !atBottom) return;
  }
  event.preventDefault();
}, { passive: false });

document.querySelector("#reset").addEventListener("click", async () => {
  if (!window.confirm("Reset all local demo data and uploaded files?")) return;
  state = createInitialState();
  localStorage.removeItem(STORAGE_KEY);
  persist();
  await clearFiles();
  selectedRole = "admin";
  view = "dashboard";
  render();
  notify("Demo data reset.");
});

// The dropdown overlays the page (absolute, never part of the layout flow) and is sized to the space left
// under its toggle and to the viewport width, so it scrolls independently and never causes sideways overflow.
function fitDropdownToViewport() {
  if (!dropdownNav || !navToggle) return;
  const toggle = navToggle.getBoundingClientRect();
  const available = Math.floor(window.innerHeight - toggle.bottom - 12);
  dropdownNav.style.maxHeight = available > 0 ? `${Math.max(available, 120)}px` : "";
  dropdownNav.style.maxWidth = `${Math.max(160, Math.floor(window.innerWidth - toggle.left - 12))}px`;
}

window.addEventListener("resize", () => {
  if (dropdownNav?.classList.contains("is-open")) fitDropdownToViewport();
});

// Wheel input over the open dropdown scrolls the menu itself; input it cannot consume never reaches the page.
if (dropdownNav) {
  dropdownNav.addEventListener("wheel", (event) => {
    if (!dropdownNav.classList.contains("is-open")) return;
    const scrollable = dropdownNav.scrollHeight > dropdownNav.clientHeight + 1;
    const atTop = dropdownNav.scrollTop <= 0 && event.deltaY < 0;
    const atBottom = Math.ceil(dropdownNav.scrollTop + dropdownNav.clientHeight) >= dropdownNav.scrollHeight && event.deltaY > 0;
    if (scrollable && !atTop && !atBottom) return;
    event.preventDefault();
  }, { passive: false });
}

// Both explicit sign-out and timeout end the server session and Cognito browser session.
async function signOut(inactivity) {
  if (signOutInProgress) return;
  signOutInProgress = true;
  const user = backendUser;
  try {
    if (user) {
      // A failed or slow best-effort audit must not prevent logout.
      const audit = inactivity ? AuditLogger.logInactivityLogout(user.id, user.role) : AuditLogger.logLogout(user.id, user.role);
      await Promise.race([audit, new Promise(resolve => setTimeout(resolve, 1500))]);
    }
    const result = await apiRequest("/api/auth/logout", { method: "POST" });
    if (!inactivity) getSessionManager()?.notifyOtherTabs("logout", {});
    destroySessionManager();
    backendUser = null;
    personalWorkspace = false;
    learnerPreview = null;
    clearInterval(previewTimer);
    view = "dashboard";
    if (result?.logoutUrl) { window.location.assign(result.logoutUrl); return; }
    if (inactivity) { window.location.assign("/?sessionTimeout=true"); return; }
    render();
  } catch (error) {
    notify(`Could not complete sign-out: ${error.message}. Try again before leaving this device.`);
    if (inactivity) {
      // Hide sensitive data even if the network is unavailable. Do not falsely claim sign-out.
      nav.innerHTML = "";
      if (dropdownNav) dropdownNav.innerHTML = "";
      renderMobileNav([]);
      if (dialog.open) dialog.close();
      dialog.innerHTML = "";
      main.innerHTML = '<div class="card notice error">Sign-out could not be completed. Reconnect to the network and use Sign Out before leaving this device.</div>';
    }
  } finally { signOutInProgress = false; }
}
window.sessionTimeoutHandler = () => signOut(true);

export async function initializeApp({ onAuthenticationRequired: callback = null } = {}) {
  onAuthenticationRequired = callback;
  const usingBackend = await initializeBackendMode();
  if (!usingBackend) render();
  return backendMode;
}
