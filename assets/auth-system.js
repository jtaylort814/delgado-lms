/**
 * Authentication Initialization Module
 * Integrates authentication with the existing LMS
 */

import { AuthManager, SessionManager } from "./auth-manager.js";
import {
  renderLoginPage,
  renderForgotPasswordPage,
  renderActivationPage,
  renderResetPasswordPage,
  renderPasswordChangePage,
  renderMFASetupPage,
  renderMFAVerifyPage,
  setupAuthEventHandlers,
  showForgotPasswordStep,
  showMFASetupStep,
  displayMFAQRCode
} from "./auth-ui.js";
import {
  renderAdminDashboard,
  renderDriverDashboard,
  renderOfficeDashboard,
  renderUserManagementPage,
  renderMFAManagementPage,
  setupDashboardHandlers
} from "./dashboard-ui.js";

export class AuthenticationSystem {
  constructor(mainElement) {
    this.main = mainElement;
    this.auth = new AuthManager();
    this.session = new SessionManager(this.auth);
    this.currentView = null;
    this.stats = {};
    this.users = [];
  }

  /**
   * Initialize the authentication system
   */
  async initialize() {
    this.prepareShell();
    // Secure links from invitation / password reset emails take precedence over any existing session.
    const params = new URLSearchParams(window.location.search);
    const activationToken = params.get("activate");
    const resetToken = params.get("resetToken");
    if (activationToken) {
      await this.renderActivationPage(activationToken);
      return;
    }
    if (resetToken) {
      await this.renderResetPasswordPage(resetToken);
      return;
    }
    // Check if user has an existing session
    const hasSession = await this.auth.checkSession();
    
    if (hasSession) {
      await this.renderUserDashboard();
    } else {
      this.renderLoginPage();
    }
  }

  /**
   * Remove one-time tokens from the address bar so they are not kept in history or re-submitted.
   */
  clearSecureLinkFromUrl() {
    const url = new URL(window.location.href);
    url.searchParams.delete("activate");
    url.searchParams.delete("resetToken");
    window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
  }

  /**
   * Account activation page reached from an invitation email
   */
  async renderActivationPage(token) {
    this.currentView = "activation";
    const invitation = await this.auth.inspectInvitation(token);
    this.main.innerHTML = await renderActivationPage(invitation);
    setupAuthEventHandlers({
      onActivateAccount: (password, confirmPassword) => this.handleActivateAccount(token, password, confirmPassword),
      onBackToLogin: () => { this.clearSecureLinkFromUrl(); this.renderLoginPage(); }
    });
  }

  async handleActivateAccount(token, password, confirmPassword) {
    const error = document.getElementById("activation-error");
    try {
      const result = await this.auth.activateAccount(token, password, confirmPassword);
      this.clearSecureLinkFromUrl();
      if (result.signedIn && this.auth.isAuthenticated()) {
        this.showToast("Your account is active. Opening your portal...", false);
        await this.openWorkspace();
      } else {
        this.showToast("Your account is active. Sign in to continue.", false);
        this.renderLoginPage();
      }
    } catch (err) {
      if (error) error.textContent = err.message;
      this.showToast(err.message, true);
    }
  }

  /**
   * Password reset page reached from a reset email link
   */
  async renderResetPasswordPage(token) {
    this.currentView = "reset-password";
    this.main.innerHTML = await renderResetPasswordPage();
    setupAuthEventHandlers({
      onResetPassword: (password, confirmPassword) => this.handleResetPassword(token, password, confirmPassword),
      onBackToLogin: () => { this.clearSecureLinkFromUrl(); this.renderLoginPage(); }
    });
  }

  /**
   * Hide prototype-only controls while the sign-in screens are shown
   */
  prepareShell() {
    const roleSelect = document.querySelector("#role");
    const resetButton = document.querySelector("#reset");
    const logoutButton = document.querySelector("#backend-logout");
    const avatar = document.querySelector("#profile-avatar");
    const navigation = document.querySelector("#nav");
    const dropdownNavigation = document.querySelector("#dropdown-nav");
    const breadcrumb = document.querySelector("#breadcrumb");
    const workspace = document.querySelector(".workspace");
    const footerNote = document.querySelector(".footer-note") || document.querySelector("footer");
    if (roleSelect) roleSelect.hidden = true;
    if (resetButton) resetButton.hidden = true;
    if (logoutButton) logoutButton.hidden = true;
    if (avatar) avatar.hidden = true;
    if (navigation) navigation.innerHTML = "";
    if (dropdownNavigation) dropdownNavigation.innerHTML = "";
    if (breadcrumb) breadcrumb.textContent = "Sign in";
    if (workspace) workspace.innerHTML = '<span class="status-dot"></span> Sign-in required';
    if (footerNote) footerNote.textContent = "Delgado Logistics LMS · Sign in required";
  }

  /**
   * Load the full LMS workspace (navigation, portals, question bank, test builder, session timeout)
   * for the authenticated user. The workspace calls back here when the user signs out.
   */
  async openWorkspace() {
    this.currentView = "workspace";
    const { initializeApp } = await import("./app.js?v=20261222-cognito-provisioning");
    await initializeApp({
      onAuthenticationRequired: () => {
        this.auth.stopSessionCheck();
        this.auth.user = null;
        this.prepareShell();
        this.renderLoginPage();
      }
    });
  }

  /**
   * Render the login page
   */
  async renderLoginPage() {
    this.currentView = "login";
    this.main.innerHTML = await renderLoginPage(this.authMode);
 if (this.authMode !== "local") return;
    
    setupAuthEventHandlers({
      onLogin: (email, password) => this.handleLogin(email, password),
      onForgotPassword: () => this.renderForgotPasswordPage(),
      onBackToLogin: () => this.renderLoginPage()
    });
  }

  /**
   * Handle login form submission
   */
  async handleLogin(email, password) {
    try {
      const result = await this.auth.login(email, password);
      
      if (result.requiresMFA) {
        this.renderMFAVerifyPage();
        return;
      }

      // Show success message and redirect
      this.showToast("Login successful. Redirecting...", false);
      setTimeout(() => this.renderUserDashboard(), 1000);
    } catch (error) {
      this.showToast(error.message, true);
    }
  }

  /**
   * Render forgot password page
   */
  async renderForgotPasswordPage() {
    this.currentView = "forgot-password";
    this.main.innerHTML = await renderForgotPasswordPage();
    
    showForgotPasswordStep(1);
    
    setupAuthEventHandlers({
      onRequestPasswordReset: (email) => this.handleRequestPasswordReset(email),
      onBackToLogin: () => this.renderLoginPage()
    });
  }

  /**
   * Handle password reset request
   */
  async handleRequestPasswordReset(email) {
    try {
      const result = await this.auth.requestPasswordReset(email);
      this.showToast(result.message || "Reset link sent to your email", false);
      showForgotPasswordStep(2);
      // Development email testing: the backend returns the link only when real delivery is not configured.
      const devLink = document.getElementById("forgot-dev-link");
      if (devLink && result.developmentResetUrl) {
        devLink.innerHTML = `<div class="notice dev-mail-notice"><strong>Development mode:</strong> email delivery is simulated. <a id="forgot-dev-reset-link" href="${this.escapeHtml(result.developmentResetUrl)}">Open the password reset link</a></div>`;
      }
    } catch (error) {
      this.showToast(error.message, true);
    }
  }

  /**
   * Handle password reset with the emailed link token
   */
  async handleResetPassword(token, password, confirmPassword) {
    const error = document.getElementById("reset-error");
    try {
      await this.auth.resetPassword(token, password, confirmPassword);
      this.clearSecureLinkFromUrl();
      this.showToast("Password reset successfully. Sign in with your new password.", false);
      this.renderLoginPage();
    } catch (err) {
      if (error) error.textContent = err.message;
      this.showToast(err.message, true);
    }
  }

  /**
   * Render MFA verification page
   */
  async renderMFAVerifyPage() {
    this.currentView = "mfa-verify";
    this.main.innerHTML = await renderMFAVerifyPage();
    
    setupAuthEventHandlers({
      onMFAVerifyLogin: (code) => this.handleMFAVerifyLogin(code)
    });
  }

  /**
   * Handle MFA verification during login
   */
  async handleMFAVerifyLogin(code) {
    try {
      const result = await this.auth.verifyMFALogin(code);
      this.showToast("Login successful. Redirecting...", false);
      setTimeout(() => this.renderUserDashboard(), 1000);
    } catch (error) {
      this.showToast(error.message, true);
    }
  }

  /**
   * Enter the LMS workspace for the authenticated user (role-based portal and navigation)
   */
  async renderUserDashboard() {
    if (!this.auth.isAuthenticated()) {
      this.renderLoginPage();
      return;
    }
    if (this.auth.user.mustChangePassword) {
      await this.renderPasswordChangePage();
      return;
    }
    await this.openWorkspace();
  }

  /**
   * Temporary-password accounts must set their own password before the portal opens.
   */
  async renderPasswordChangePage() {
    this.currentView = "password-change";
    this.prepareShell();
    this.main.innerHTML = await renderPasswordChangePage(this.auth.user);
    const form = document.getElementById("password-change-form");
    const errorBox = document.getElementById("password-change-error");
    form?.addEventListener("submit", async (event) => {
      event.preventDefault();
      errorBox.textContent = "";
      const current = form.elements.currentPassword.value;
      const next = form.elements.newPassword.value;
      const confirm = form.elements.confirmPassword.value;
      if (next !== confirm) {
        errorBox.textContent = "The new passwords do not match.";
        return;
      }
      const button = form.querySelector("button[type='submit']");
      button.disabled = true;
      try {
        await this.auth.changePassword(current, next);
        await this.auth.checkSession();
        this.showToast("Password updated. Opening your portal…", false);
        await this.renderUserDashboard();
      } catch (error) {
        errorBox.textContent = error.message;
        button.disabled = false;
      }
    });
    document.getElementById("password-change-sign-out")?.addEventListener("click", async (event) => {
      event.preventDefault();
      await this.auth.logout();
      this.renderLoginPage();
    });
  }

  /**
   * Render admin dashboard
   */
  async renderAdminDashboard() {
    this.currentView = "admin-dashboard";
    
    // Load stats
    try {
      const stats = await this.loadAdminStats();
      this.main.innerHTML = await renderAdminDashboard(this.auth.user, stats);
      
      setupDashboardHandlers({
        onAdminUsers: () => this.renderUserManagement(),
        onAdminReports: () => this.showToast("Reports view coming soon", false),
        onCreateCourse: () => this.showToast("Course creation coming soon", false),
        onAssignTraining: () => this.showToast("Training assignment coming soon", false),
        onViewReports: () => this.showToast("Reports view coming soon", false),
        onManageUsers: () => this.renderUserManagement(),
        onAuditLog: () => this.showToast("Audit log coming soon", false),
        onQuestionBank: () => this.showToast("Question bank coming soon", false)
      });
    } catch (error) {
      this.showToast("Error loading dashboard: " + error.message, true);
    }
  }

  /**
   * Render driver dashboard
   */
  async renderDriverDashboard() {
    this.currentView = "driver-dashboard";
    
    try {
      const stats = await this.loadDriverStats();
      this.main.innerHTML = await renderDriverDashboard(this.auth.user, stats);
      
      setupDashboardHandlers({
        onEnrollCourse: (courseId) => this.showToast("Course enrollment coming soon", false)
      });
    } catch (error) {
      this.showToast("Error loading dashboard: " + error.message, true);
    }
  }

  /**
   * Render office employee dashboard
   */
  async renderOfficeDashboard() {
    this.currentView = "office-dashboard";
    
    try {
      const stats = await this.loadOfficeStats();
      this.main.innerHTML = await renderOfficeDashboard(this.auth.user, stats);
      
      setupDashboardHandlers({
        onViewOpportunity: (opportunityId) => this.showToast("Opportunity details coming soon", false)
      });
    } catch (error) {
      this.showToast("Error loading dashboard: " + error.message, true);
    }
  }

  /**
   * Render user management page
   */
  async renderUserManagement() {
    this.currentView = "user-management";
    this.main.innerHTML = await renderUserManagementPage();
    
    try {
      await this.loadUsers();
      this.renderUsersTable();
      
      setupDashboardHandlers({
        onUserSearch: (query) => this.filterUsers(query),
        onUserRoleFilter: (role) => this.filterUsersByRole(role),
        onUserStatusFilter: (status) => this.filterUsersByStatus(status),
        onCreateUser: () => this.showToast("User creation coming soon", false)
      });
    } catch (error) {
      this.showToast("Error loading users: " + error.message, true);
    }
  }

  /**
   * Load admin dashboard statistics
   */
  async loadAdminStats() {
    try {
      const response = await fetch("/api/admin/users", {
        credentials: "same-origin"
      });
      
      if (!response.ok) {
        throw new Error("Failed to load stats");
      }

      const data = await response.json();
      return {
        activeUsers: data.users?.length || 0,
        drivers: data.users?.filter(u => u.role === "driver").length || 0,
        officeEmployees: data.users?.filter(u => u.role === "office_employee").length || 0,
        totalCourses: 0,
        activeCourses: 0,
        archivedCourses: 0,
        pendingAssignments: 0,
        overdueAssignments: 0,
        completionRate: 0
      };
    } catch (error) {
      console.error("Error loading admin stats:", error);
      return {};
    }
  }

  /**
   * Load driver dashboard statistics
   */
  async loadDriverStats() {
    return {
      assignedCourses: 0,
      completedCourses: 0,
      dueThisWeek: 0,
      overdue: 0,
      completionPercentage: 0,
      certificates: 0
    };
  }

  /**
   * Load office employee dashboard statistics
   */
  async loadOfficeStats() {
    return {
      assignedCourses: 0,
      completedCourses: 0,
      dueThisWeek: 0,
      overdue: 0,
      completionPercentage: 0,
      certificates: 0,
      department: "Sales"
    };
  }

  /**
   * Load users list
   */
  async loadUsers() {
    try {
      const response = await fetch("/api/admin/users", {
        credentials: "same-origin"
      });

      if (!response.ok) {
        throw new Error("Failed to load users");
      }

      const data = await response.json();
      this.users = data.users || [];
      return this.users;
    } catch (error) {
      console.error("Error loading users:", error);
      this.users = [];
      return [];
    }
  }

  /**
   * Render users in a table
   */
  renderUsersTable() {
    const tbody = document.getElementById("users-table-body");
    if (!tbody) return;

    if (this.users.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="text-muted">No users found</td></tr>';
      return;
    }

    tbody.innerHTML = this.users.map(user => `
      <tr>
        <td>${this.escapeHtml(user.email)}</td>
        <td>${this.escapeHtml(user.name || user.firstName || user.email)}</td>
        <td>${this.escapeHtml(user.role)}</td>
        <td>${user.accountStatus || "active"}</td>
        <td>${user.mfaEnabled ? "✓" : "—"}</td>
        <td>${user.lastActive ? new Date(user.lastActive).toLocaleDateString() : "—"}</td>
        <td>
          <button class="btn secondary small" onclick="alert('Edit coming soon')">Edit</button>
        </td>
      </tr>
    `).join("");
  }

  /**
   * Filter users by search query
   */
  filterUsers(query) {
    const filtered = this.users.filter(user => 
      user.email.toLowerCase().includes(query.toLowerCase()) ||
      (user.name && user.name.toLowerCase().includes(query.toLowerCase())) ||
      (user.firstName && user.firstName.toLowerCase().includes(query.toLowerCase()))
    );
    
    this.users = filtered;
    this.renderUsersTable();
  }

  /**
   * Filter users by role
   */
  filterUsersByRole(role) {
    // Reset and reload users first
    this.loadUsers().then(() => {
      if (role) {
        this.users = this.users.filter(u => u.role === role);
      }
      this.renderUsersTable();
    });
  }

  /**
   * Filter users by status
   */
  filterUsersByStatus(status) {
    // Reset and reload users first
    this.loadUsers().then(() => {
      if (status) {
        this.users = this.users.filter(u => u.accountStatus === status);
      }
      this.renderUsersTable();
    });
  }

  /**
   * Handle logout
   */
  async handleLogout() {
    await this.auth.logout();
    this.showToast("Logged out successfully", false);
    setTimeout(() => this.renderLoginPage(), 1000);
  }

  /**
   * Show toast notification
   */
  showToast(message, isError = false) {
    const toast = document.querySelector("#toast");
    if (!toast) return;
    
    toast.textContent = message;
    toast.classList.add("show");
    if (isError) {
      toast.classList.add("error-toast");
    }

    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      toast.classList.remove("show", "error-toast");
    }, 4000);
  }

  /**
   * Escape HTML for safe rendering
   */
  escapeHtml(text) {
    const div = document.createElement("div");
    div.textContent = text;
    return div.innerHTML;
  }
}

/**
 * Initialize authentication system when DOM is ready
 */
export async function initializeAuth(authMode) {
  const main = document.querySelector("#main");
  if (!main) {
    console.error("Main element not found");
    return;
  }

  const authSystem = new AuthenticationSystem(main);
 authSystem.authMode = authMode;
  await authSystem.initialize();

  // The Sign Out button is owned by the LMS workspace (app.js), which shows it only for
  // authenticated users, records the audit event, ends the server session, and returns here.

  // Store for global access
  window.__authSystem = authSystem;
}
