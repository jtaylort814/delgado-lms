/**
 * Dashboard UI Module
 * Handles rendering of dashboards for different user roles
 */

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

export async function renderDriverDashboard(user, stats) {
  return `
    <div class="dashboard-header">
      <div class="dashboard-title">
        <h1>Driver Training Portal</h1>
        <p class="lead">Complete your required safety and compliance training</p>
      </div>
      <div class="user-info">
        <div class="info-block">
          <label>Driver ID:</label>
          <span>${user.employeeId || user.driverId || "—"}</span>
        </div>
      </div>
    </div>

    <div class="dashboard-grid">
      <div class="stat-card">
        <div class="stat-icon">📚</div>
        <div class="stat-content">
          <h3>Assigned Courses</h3>
          <div class="stat-value">${stats?.assignedCourses || 0}</div>
          <p class="stat-detail">${stats?.completedCourses || 0} completed</p>
        </div>
      </div>

      <div class="stat-card">
        <div class="stat-icon">⏳</div>
        <div class="stat-content">
          <h3>Due This Week</h3>
          <div class="stat-value">${stats?.dueThisWeek || 0}</div>
          <p class="stat-detail">${stats?.overdue || 0} overdue</p>
        </div>
      </div>

      <div class="stat-card">
        <div class="stat-icon">🎯</div>
        <div class="stat-content">
          <h3>Progress</h3>
          <div class="stat-value">${stats?.completionPercentage || 0}%</div>
          <p class="stat-detail">Overall completion</p>
        </div>
      </div>

      <div class="stat-card">
        <div class="stat-icon">🏆</div>
        <div class="stat-content">
          <h3>Certificates</h3>
          <div class="stat-value">${stats?.certificates || 0}</div>
          <p class="stat-detail">Earned</p>
        </div>
      </div>
    </div>

    <div class="dashboard-sections">
      <div class="section">
        <h2>Your Assigned Courses</h2>
        <div id="driver-courses-list" class="courses-list">
          <p class="text-muted">Loading your courses...</p>
        </div>
      </div>

      <div class="section">
        <h2>Recent Notifications</h2>
        <div id="driver-notifications" class="notifications-list">
          <p class="text-muted">No new notifications</p>
        </div>
      </div>
    </div>
  `;
}

export async function renderOfficeDashboard(user, stats) {
  return `
    <div class="dashboard-header">
      <div class="dashboard-title">
        <h1>Office Employee Training Portal</h1>
        <p class="lead">Complete your assigned training and development courses</p>
      </div>
      <div class="user-info">
        <div class="info-block">
          <label>Employee ID:</label>
          <span>${user.employeeId || user.officeEmployeeId || "—"}</span>
        </div>
        <div class="info-block">
          <label>Department:</label>
          <span>${stats?.department || "—"}</span>
        </div>
      </div>
    </div>

    <div class="dashboard-grid">
      <div class="stat-card">
        <div class="stat-icon">📚</div>
        <div class="stat-content">
          <h3>Assigned Courses</h3>
          <div class="stat-value">${stats?.assignedCourses || 0}</div>
          <p class="stat-detail">${stats?.completedCourses || 0} completed</p>
        </div>
      </div>

      <div class="stat-card">
        <div class="stat-icon">⏳</div>
        <div class="stat-content">
          <h3>Due This Week</h3>
          <div class="stat-value">${stats?.dueThisWeek || 0}</div>
          <p class="stat-detail">${stats?.overdue || 0} overdue</p>
        </div>
      </div>

      <div class="stat-card">
        <div class="stat-icon">🎯</div>
        <div class="stat-content">
          <h3>Progress</h3>
          <div class="stat-value">${stats?.completionPercentage || 0}%</div>
          <p class="stat-detail">Overall completion</p>
        </div>
      </div>

      <div class="stat-card">
        <div class="stat-icon">🏆</div>
        <div class="stat-content">
          <h3>Certificates</h3>
          <div class="stat-value">${stats?.certificates || 0}</div>
          <p class="stat-detail">Earned</p>
        </div>
      </div>
    </div>

    <div class="dashboard-sections">
      <div class="section">
        <h2>Your Assigned Courses</h2>
        <div id="office-courses-list" class="courses-list">
          <p class="text-muted">Loading your courses...</p>
        </div>
      </div>

      <div class="section">
        <h2>Development Opportunities</h2>
        <div id="office-dev-opportunities" class="opportunities-list">
          <p class="text-muted">Loading opportunities...</p>
        </div>
      </div>
    </div>
  `;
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

  // Driver dashboard
  document.querySelectorAll(".course-card").forEach((card) => {
    card.addEventListener("click", (e) => {
      const courseId = card.dataset.courseId;
      handlers.onEnrollCourse?.(courseId);
    });
  });

  // Office dashboard
  document.querySelectorAll(".opportunity-card").forEach((card) => {
    card.addEventListener("click", (e) => {
      const opportunityId = card.dataset.opportunityId;
      handlers.onViewOpportunity?.(opportunityId);
    });
  });

  // MFA management
  document.getElementById("setup-google-auth")?.addEventListener("click", () => handlers.onSetupMFA?.("google"));
  document.getElementById("setup-microsoft-auth")?.addEventListener("click", () => handlers.onSetupMFA?.("microsoft"));
  document.getElementById("setup-authy")?.addEventListener("click", () => handlers.onSetupMFA?.("authy"));
  document.getElementById("generate-backup-codes")?.addEventListener("click", () => handlers.onGenerateBackupCodes?.());
}
