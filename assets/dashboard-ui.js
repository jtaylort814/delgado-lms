/**
 * Dashboard UI Module
 * Handles rendering of dashboards for different user roles
 */
import {
  actionLabel,
  completionRing,
  courseListMarkup,
  courseStats,
  dueState,
  formatDate,
  groupCourses,
  historyMarkup,
  resumeCandidate,
  resumeCardMarkup
} from "./learning.js?v=20261229";

export async function renderAdminDashboard(user, stats) {
  return `
    <div class="dashboard-header">
      <div class="dashboard-title">
        <h1>Administrator Dashboard</h1>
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
          <div class="stat-value">${stats?.activeUsers || 0}</div>
          <p class="stat-detail">${stats?.drivers || 0} drivers, ${stats?.officeEmployees || 0} office staff</p>
        </div>
      </div>

      <div class="stat-card">
        <div class="stat-icon">📚</div>
        <div class="stat-content">
          <h3>Courses</h3>
          <div class="stat-value">${stats?.totalCourses || 0}</div>
          <p class="stat-detail">${stats?.activeCourses || 0} active, ${stats?.archivedCourses || 0} archived</p>
        </div>
      </div>

      <div class="stat-card">
        <div class="stat-icon">📋</div>
        <div class="stat-content">
          <h3>Pending Assignments</h3>
          <div class="stat-value">${stats?.pendingAssignments || 0}</div>
          <p class="stat-detail">${stats?.overdueAssignments || 0} overdue</p>
        </div>
      </div>

      <div class="stat-card">
        <div class="stat-icon">✅</div>
        <div class="stat-content">
          <h3>Completion Rate</h3>
          <div class="stat-value">${stats?.completionRate || 0}%</div>
          <p class="stat-detail">Last 30 days</p>
        </div>
      </div>
    </div>

    <div class="dashboard-sections">
      <div class="section">
        <h2>Quick Actions</h2>
        <div class="actions-grid">
          <button class="action-card" id="admin-action-create-course">
            <span class="action-icon">📖</span>
            <span class="action-label">Create Course</span>
          </button>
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
          <button class="action-card" id="admin-action-audit-log">
            <span class="action-icon">🔍</span>
            <span class="action-label">Audit Log</span>
          </button>
          <button class="action-card" id="admin-action-question-bank">
            <span class="action-icon">❓</span>
            <span class="action-label">Question Bank</span>
          </button>
        </div>
      </div>

      <div class="section">
        <h2>Recent Activity</h2>
        <div id="admin-recent-activity" class="activity-list">
          <p class="text-muted">Loading activity...</p>
        </div>
      </div>
    </div>
  `;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#039;");
}

function plural(count, singular, pluralForm = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

// One sentence built only from the participant's own records; nothing is shown when there are none.
function portalSummary(stats) {
  if (!stats.assignedCourses) return "No training has been assigned to you yet. Assigned courses appear here automatically.";
  if (stats.overdue) return `${plural(stats.overdue, "course is", "courses are")} overdue and need${stats.overdue === 1 ? "s" : ""} your attention.`;
  if (stats.dueThisWeek) return `${plural(stats.dueThisWeek, "course is", "courses are")} due in the next 7 days.`;
  if (stats.openCourses) return `${plural(stats.openCourses, "open course")} remaining · ${plural(stats.completedCourses, "course")} completed.`;
  return "All of your assigned training is complete.";
}

function statCard(icon, title, value, detail) {
  return `<div class="stat-card">
    <div class="stat-icon" aria-hidden="true">${icon}</div>
    <div class="stat-content">
      <h3>${title}</h3>
      <div class="stat-value">${value}</div>
      <p class="stat-detail">${detail}</p>
    </div>
  </div>`;
}

function filterChip(filter, label, count, active = false) {
  return `<button class="filter-chip ${active ? "active" : ""}" type="button" data-course-filter="${filter}" aria-pressed="${active}">${label} <span class="filter-count">${count}</span></button>`;
}

// Reminders are derived from due dates on the participant's own open assignments.
function remindersMarkup(groups) {
  const items = [
    ...groups.overdue.map((course) => `<li class="notice error"><strong>${escapeHtml(course.title)}</strong> was due ${escapeHtml(formatDate(course.dueDate))}. <button class="link-button" type="button" data-learning-action="open" data-assignment-id="${escapeHtml(course.assignmentId)}">${actionLabel(course)}</button></li>`),
    ...groups.dueSoon.map((course) => `<li class="notice warning"><strong>${escapeHtml(course.title)}</strong> is ${escapeHtml(dueState(course)?.label.toLowerCase() || "due soon")}. <button class="link-button" type="button" data-learning-action="open" data-assignment-id="${escapeHtml(course.assignmentId)}">${actionLabel(course)}</button></li>`)
  ];
  return items.length ? `<ul class="portal-notifications">${items.join("")}</ul>` : '<p class="text-muted">No reminders. Nothing is overdue or due in the next 7 days.</p>';
}

/**
 * Driver / office employee portal. Everything on the page is derived from the participant's own training
 * assignments as returned by the server (/api/my/courses): no placeholder counts or sample records.
 */
export function renderLearnerPortal(user, { courses = [], loadError = null, achievementsMarkup = "" } = {}) {
  const isOffice = user.role === "office_employee";
  const stats = courseStats(courses);
  const groups = groupCourses(courses);
  const resume = resumeCandidate(courses);
  const name = user.displayName || "";
  const employeeId = user.employeeId || (isOffice ? user.officeEmployeeId : user.driverId) || "—";
  const chips = [
    filterChip("all", "All", courses.length, true),
    groups.overdue.length ? filterChip("overdue", "Overdue", groups.overdue.length) : "",
    groups.dueSoon.length ? filterChip("due-soon", "Due soon", groups.dueSoon.length) : "",
    groups.inProgress.length ? filterChip("in-progress", "In progress", groups.inProgress.length) : "",
    groups.notStarted.length ? filterChip("not-started", "Not started", groups.notStarted.length) : "",
    groups.completed.length ? filterChip("completed", "Completed", groups.completed.length) : ""
  ].filter(Boolean).join("");
  return `
    <div class="dashboard-header learner-header">
      <div class="dashboard-title">
        <h1>${isOffice ? "Office Employee Training Portal" : "Driver Training Portal"}</h1>
        <p class="lead learner-greeting">${name ? `Welcome back, <strong>${escapeHtml(name)}</strong>. ` : ""}${loadError ? "" : escapeHtml(portalSummary(stats))}</p>
      </div>
      <div class="user-info">
        <div class="info-block">
          <label>${isOffice ? "Employee ID:" : "Driver ID:"}</label>
          <span>${escapeHtml(employeeId)}</span>
        </div>
        ${isOffice ? `<div class="info-block">
          <label>Department:</label>
          <span>${escapeHtml(user.department || "—")}</span>
        </div>` : ""}
      </div>
    </div>

    ${loadError ? `<div class="notice error section">${escapeHtml(loadError.message)}</div>` : ""}

    <section class="card learner-overview" aria-label="Training overview">
      <div class="overview-ring">
        ${completionRing(stats.completionPercentage, { size: 136, stroke: 12, label: "Overall training completion", caption: "complete" })}
        <p class="overview-ring-caption">${plural(stats.completedCourses, "course")} completed of ${stats.assignedCourses} assigned</p>
      </div>
      <div class="dashboard-grid learner-stats">
        ${statCard("📚", "Assigned Courses", stats.assignedCourses, `${stats.completedCourses} completed`)}
        ${statCard("⏳", "Due This Week", stats.dueThisWeek, `${stats.overdue} overdue`)}
        ${statCard("▶", "In Progress", stats.inProgress, stats.openCourses ? `${stats.averageProgress}% average progress` : "No open courses")}
        ${statCard("🏆", "Certificates", stats.certificates, "Earned")}
      </div>
    </section>

    ${resumeCardMarkup(resume)}

    ${achievementsMarkup}

    <div class="dashboard-sections">
      <section class="section learner-courses" aria-labelledby="learner-courses-title">
        <div class="section-head">
          <h2 id="learner-courses-title">Your Assigned Courses</h2>
          <div class="course-filters" role="group" aria-label="Show courses">${chips}</div>
        </div>
        <div id="learner-courses-list" class="courses-list">
          ${loadError ? "" : courseListMarkup(groups.all, { emptyMessage: "No courses have been assigned to you yet. Assigned training appears here automatically." })}
          <p class="card empty filter-empty" id="course-filter-empty" hidden>No courses match this filter.</p>
        </div>
      </section>

      <section class="section learner-history" aria-labelledby="learner-history-title">
        <h2 id="learner-history-title">Training History</h2>
        <div id="learner-history">${loadError ? "" : historyMarkup(groups.history)}</div>
      </section>

      <section class="section learner-reminders" aria-labelledby="learner-reminders-title">
        <h2 id="learner-reminders-title">Reminders</h2>
        <div id="learner-reminders">${loadError ? "" : remindersMarkup(groups)}</div>
      </section>
    </div>
  `;
}

// Course filter chips show/hide the rendered cards; the data never changes, only visibility.
const courseFilters = {
  all: () => true,
  overdue: (card) => card.dataset.courseGroup === "overdue",
  "due-soon": (card) => card.dataset.courseGroup === "due-soon",
  "in-progress": (card) => card.dataset.courseStatus === "Open" && card.dataset.courseAction === "continue",
  "not-started": (card) => card.dataset.courseStatus === "Open" && card.dataset.courseAction === "start",
  completed: (card) => card.dataset.courseStatus === "Completed"
};

export function applyCourseFilter(filter) {
  const predicate = courseFilters[filter] || courseFilters.all;
  let visible = 0;
  document.querySelectorAll("#learner-courses-list .course-assignment").forEach((card) => {
    const show = predicate(card);
    card.hidden = !show;
    if (show) visible += 1;
  });
  document.querySelectorAll(".course-filters .filter-chip").forEach((chip) => {
    const active = chip.dataset.courseFilter === filter;
    chip.classList.toggle("active", active);
    chip.setAttribute("aria-pressed", String(active));
  });
  const empty = document.querySelector("#course-filter-empty");
  if (empty) empty.hidden = visible > 0 || !document.querySelector("#learner-courses-list .course-assignment");
}

export async function renderUserManagementPage() {
  return `
    <div class="page-head">
      <div>
        <h1>User Management</h1>
        <p class="lead">Create, manage, and configure user accounts and permissions</p>
      </div>
      <div class="actions page-actions">
        <button class="btn secondary" id="admin-filter-users">Filter Users</button>
        <button class="btn" id="admin-create-user">Create New User</button>
      </div>
    </div>

    <div class="toolbar section user-management-filters">
      <label class="sr-only" for="user-search">Search users</label>
      <input id="user-search" type="search" placeholder="Search by name, email, or ID">
      <label class="sr-only" for="user-role-filter">Role</label>
      <select id="user-role-filter">
        <option value="">All Roles</option>
        <option value="admin">Administrator</option>
        <option value="driver">Driver</option>
        <option value="office_employee">Office Employee</option>
      </select>
      <label class="sr-only" for="user-status-filter">Status</label>
      <select id="user-status-filter">
        <option value="">All Statuses</option>
        <option value="active">Active</option>
        <option value="inactive">Inactive</option>
        <option value="pending_mfa">Pending MFA Setup</option>
      </select>
    </div>

    <div id="users-list" class="users-table-container">
      <table class="data-table">
        <thead>
          <tr>
            <th>Email</th>
            <th>Name / ID</th>
            <th>Role</th>
            <th>Status</th>
            <th>MFA</th>
            <th>Last Active</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody id="users-table-body">
          <tr>
            <td colspan="7" class="text-muted">Loading users...</td>
          </tr>
        </tbody>
      </table>
    </div>
  `;
}

export async function renderMFAManagementPage() {
  return `
    <div class="page-head">
      <div>
        <h1>Multi-Factor Authentication</h1>
        <p class="lead">Configure and manage two-factor authentication settings</p>
      </div>
    </div>

    <div class="card section">
      <h2>MFA Status</h2>
      <div id="mfa-current-status" class="mfa-status-block">
        <p class="text-muted">Loading MFA status...</p>
      </div>
    </div>

    <div class="card section">
      <h2>Setup Options</h2>
      <div class="mfa-setup-options">
        <div class="option-card">
          <h3>Google Authenticator</h3>
          <p>Use Google Authenticator app on your mobile device</p>
          <button class="btn secondary" id="setup-google-auth">Set Up</button>
        </div>
        <div class="option-card">
          <h3>Microsoft Authenticator</h3>
          <p>Use Microsoft Authenticator app on your mobile device</p>
          <button class="btn secondary" id="setup-microsoft-auth">Set Up</button>
        </div>
        <div class="option-card">
          <h3>Authy</h3>
          <p>Use Authy app on your mobile device</p>
          <button class="btn secondary" id="setup-authy">Set Up</button>
        </div>
      </div>
    </div>

    <div class="card section">
      <h2>Backup Codes</h2>
      <div id="backup-codes-section">
        <p class="text-muted">Generate backup codes to access your account if you lose access to your authenticator.</p>
        <button class="btn secondary" id="generate-backup-codes">Generate Backup Codes</button>
      </div>
    </div>
  `;
}

export function setupDashboardHandlers(handlers) {
  // Admin dashboard handlers
  document.getElementById("admin-action-users")?.addEventListener("click", () => handlers.onAdminUsers?.());
  document.getElementById("admin-action-reports")?.addEventListener("click", () => handlers.onAdminReports?.());
  document.getElementById("admin-action-create-course")?.addEventListener("click", () => handlers.onCreateCourse?.());
  document.getElementById("admin-action-assign-training")?.addEventListener("click", () => handlers.onAssignTraining?.());
  document.getElementById("admin-action-view-reports")?.addEventListener("click", () => handlers.onViewReports?.());
  document.getElementById("admin-action-manage-users")?.addEventListener("click", () => handlers.onManageUsers?.());
  document.getElementById("admin-action-audit-log")?.addEventListener("click", () => handlers.onAuditLog?.());
  document.getElementById("admin-action-question-bank")?.addEventListener("click", () => handlers.onQuestionBank?.());

  // User management handlers
  document.getElementById("admin-filter-users")?.addEventListener("click", () => handlers.onFilterUsers?.());
  document.getElementById("admin-create-user")?.addEventListener("click", () => handlers.onCreateUser?.());

  // Search and filters
  document.getElementById("user-search")?.addEventListener("input", (e) => handlers.onUserSearch?.(e.target.value));
  document.getElementById("user-role-filter")?.addEventListener("change", (e) => handlers.onUserRoleFilter?.(e.target.value));
  document.getElementById("user-status-filter")?.addEventListener("change", (e) => handlers.onUserStatusFilter?.(e.target.value));

  // Learner portal: course filter chips
  document.querySelectorAll(".course-filters .filter-chip").forEach((chip) => {
    chip.addEventListener("click", () => applyCourseFilter(chip.dataset.courseFilter));
  });

  // MFA management
  document.getElementById("setup-google-auth")?.addEventListener("click", () => handlers.onSetupMFA?.("google"));
  document.getElementById("setup-microsoft-auth")?.addEventListener("click", () => handlers.onSetupMFA?.("microsoft"));
  document.getElementById("setup-authy")?.addEventListener("click", () => handlers.onSetupMFA?.("authy"));
  document.getElementById("generate-backup-codes")?.addEventListener("click", () => handlers.onGenerateBackupCodes?.());
}
