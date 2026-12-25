/**
 * Authentication Manager
 * Handles user authentication, session management, and role-based routing
 */

export class AuthManager {
  constructor() {
    this.user = null;
    this.sessionToken = null;
    this.mfaPending = false;
    this.mfaUserId = null;
    this.sessionCheckInterval = null;
  }

  /**
   * Check if user is currently authenticated
   */
  isAuthenticated() {
    return Boolean(this.user);
  }

  /**
   * Check if user has a specific role
   */
  hasRole(role) {
    if (!this.user) return false;
    if (Array.isArray(role)) {
      return role.includes(this.user.role);
    }
    return this.user.role === role;
  }

  /**
   * Login with email and password
   */
  async login(email, password) {
    try {
      const response = await fetch("/api/auth/local", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
        credentials: "same-origin"
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Login failed");
      }

      // Check if MFA is required
      if (data.requiresMFA) {
        this.mfaPending = true;
        this.mfaUserId = data.userId;
        return { success: true, requiresMFA: true };
      }

      // Backend sets session cookie, so restore user data from it
      await this.checkSession();
      this.startSessionCheck();
      return { success: true };
    } catch (error) {
      console.error("Login error:", error);
      throw error;
    }
  }

  /**
   * Verify MFA code during login
   */
  async verifyMFALogin(code) {
    if (!this.mfaPending || !this.mfaUserId) {
      throw new Error("No MFA verification pending");
    }

    try {
      const response = await fetch(`/api/users/${this.mfaUserId}/mfa/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
        credentials: "same-origin"
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "MFA verification failed");
      }

      this.user = data.user;
      this.sessionToken = data.sessionToken;
      this.mfaPending = false;
      this.mfaUserId = null;
      this.startSessionCheck();
      return { success: true };
    } catch (error) {
      console.error("MFA verification error:", error);
      throw error;
    }
  }

  /**
   * Request a password reset
   */
  async requestPasswordReset(email) {
    try {
      const response = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
        credentials: "same-origin"
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Password reset request failed");
      }

      return { success: true, message: data.message, developmentResetUrl: data.developmentResetUrl || null };
    } catch (error) {
      console.error("Password reset request error:", error);
      throw error;
    }
  }

  /**
   * Reset password with token
   */
  async resetPassword(token, password, confirmPassword = password) {
    try {
      const response = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password, confirmPassword }),
        credentials: "same-origin"
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Password reset failed");
      }

      return { success: true };
    } catch (error) {
      console.error("Password reset error:", error);
      throw error;
    }
  }

  /**
   * Describe an account invitation from its activation link token
   */
  async inspectInvitation(token) {
    const response = await fetch(`/api/account/activation?token=${encodeURIComponent(token)}`, { credentials: "same-origin" });
    const data = await response.json().catch(() => ({}));
    return data.invitation || { valid: false, reason: data.error || "This activation link is not valid." };
  }

  /**
   * Activate an invited account by creating its password. The server assigns the role fixed by the
   * administrator and, in local auth mode, signs the user in.
   */
  async activateAccount(token, password, confirmPassword) {
    const response = await fetch("/api/account/activate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, password, confirmPassword }),
      credentials: "same-origin"
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Account activation failed");
    if (data.signedIn) {
      await this.checkSession();
      this.startSessionCheck();
    }
    return data;
  }

  /**
   * Change password while logged in
   */
  async changePassword(currentPassword, newPassword) {
    if (!this.isAuthenticated()) {
      throw new Error("Must be logged in to change password");
    }

    try {
      const response = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
        credentials: "same-origin"
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Password change failed");
      }

      return { success: true };
    } catch (error) {
      console.error("Password change error:", error);
      throw error;
    }
  }

  /**
   * Setup MFA for current user
   */
  async setupMFA() {
    if (!this.isAuthenticated()) {
      throw new Error("Must be logged in to setup MFA");
    }

    try {
      const response = await fetch(`/api/users/${this.user.id}/mfa/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin"
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "MFA setup failed");
      }

      return {
        success: true,
        secret: data.secret,
        qrCode: data.qrCode
      };
    } catch (error) {
      console.error("MFA setup error:", error);
      throw error;
    }
  }

  /**
   * Verify MFA code during setup
   */
  async verifyMFASetup(code) {
    if (!this.isAuthenticated()) {
      throw new Error("Must be logged in to verify MFA");
    }

    try {
      const response = await fetch(`/api/users/${this.user.id}/mfa/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
        credentials: "same-origin"
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "MFA verification failed");
      }

      return { success: true };
    } catch (error) {
      console.error("MFA verification error:", error);
      throw error;
    }
  }

  /**
   * Logout and clear session
   */
  async logout() {
    try {
      const response = await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "same-origin"
      });
      if (!response.ok) throw new Error("Sign-out failed.");
      const result = response.status === 204 ? null : await response.json();
      if (result?.logoutUrl) window.location.assign(result.logoutUrl);
    } catch (error) {
      console.error("Logout error:", error);
    } finally {
      this.user = null;
      this.sessionToken = null;
      this.mfaPending = false;
      this.mfaUserId = null;
      this.stopSessionCheck();
    }
  }

  /**
   * Check current session status
   */
  async checkSession() {
    try {
      const response = await fetch("/api/session", {
        credentials: "same-origin"
      });

      if (response.status === 401) {
        this.user = null;
        return false;
      }

      const data = await response.json();
      this.user = data.user;
      return true;
    } catch (error) {
      console.error("Session check error:", error);
      return false;
    }
  }

  /**
   * Start periodic session validation
   */
  startSessionCheck() {
    this.stopSessionCheck();
    this.sessionCheckInterval = setInterval(() => {
      this.checkSession();
    }, 5 * 60 * 1000); // Check every 5 minutes
  }

  /**
   * Stop session validation
   */
  stopSessionCheck() {
    if (this.sessionCheckInterval) {
      clearInterval(this.sessionCheckInterval);
      this.sessionCheckInterval = null;
    }
  }

  /**
   * Get dashboard route based on user role
   */
  getDashboardRoute() {
    if (!this.isAuthenticated()) {
      return "/login";
    }

    switch (this.user.role) {
      case "admin":
        return "/admin/dashboard";
      case "driver":
        return "/driver/dashboard";
      case "office_employee":
        return "/office/dashboard";
      default:
        return "/login";
    }
  }

  /**
   * Check if user can access a route
   */
  canAccess(requiredRoles) {
    if (!this.isAuthenticated()) {
      return false;
    }

    if (Array.isArray(requiredRoles)) {
      return requiredRoles.includes(this.user.role);
    }

    return this.user.role === requiredRoles;
  }
}

export class SessionManager {
  constructor(authManager) {
    this.auth = authManager;
    this.listeners = new Set();
  }

  /**
   * Subscribe to authentication state changes
   */
  onAuthStateChange(callback) {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  /**
   * Notify all listeners of state change
   */
  notifyAuthStateChange(state) {
    this.listeners.forEach(callback => callback(state));
  }

  /**
   * Redirect to appropriate dashboard after login
   */
  redirectToDashboard() {
    const route = this.auth.getDashboardRoute();
    window.location.href = route;
  }

  /**
   * Redirect to login page
   */
  redirectToLogin() {
    window.location.href = "/login";
  }

  /**
   * Check if development mode is enabled
   */
  isDevelopmentMode() {
    return localStorage.getItem("__DELGADO_DEV_MODE__") === "true";
  }

  /**
   * Enable development mode (dev only)
   */
  enableDevMode() {
    if (this.isDevelopmentMode()) {
      localStorage.setItem("__DELGADO_DEV_MODE__", "true");
    }
  }

  /**
   * Disable development mode
   */
  disableDevMode() {
    localStorage.removeItem("__DELGADO_DEV_MODE__");
  }
}
