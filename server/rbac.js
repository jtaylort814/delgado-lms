/**
 * Role-Based Access Control (RBAC) Middleware
 * Provides Express middleware and utilities for enforcing permissions
 */

import { logAuditEvent } from "./account-management.js";
import { checkPermission } from "./permissions.js";
import { roleAllowed, staffAccess } from "./staff-access.js";

/**
 * Middleware factory for requiring a specific permission
 * @param {string} action - Action to check
 * @param {function} getResourceFn - Optional function to extract resource from request
 * @returns {function} Express middleware
 */
export function requirePermission(action, getResourceFn) {
  return async (req, res, next) => {
    if (!req.user) {
      return sendError(res, new Error("Sign in to continue."), 401);
    }

    const resource = getResourceFn ? await getResourceFn(req) : {};
    const permission = checkPermission(req.user, action, resource);

    if (!permission.allowed) {
      // Log denied access
      await logAuditEvent(req.app.locals.db, {
        action: `${action}_denied`,
        actorId: req.user.id,
        affectedRecord: resource.id || req.path,
        affectedRecordType: resource.type || "unknown",
        status: "denied",
        denial_reason: permission.reason,
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      }).catch(err => console.error("Failed to log denied access:", err));

      return sendError(
        res,
        new Error("You are not authorized to perform this action."),
        403
      );
    }

    next();
  };
}

/**
 * Middleware factory for requiring a specific role
 * @param {...string} roles - Allowed roles
 * @returns {function} Express middleware
 */
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      return sendError(res, new Error("Sign in to continue."), 401);
    }

    if (!roleAllowed(req.user, ...roles)) {
      return sendError(
        res,
        new Error("You are not authorized to perform this action."),
        403
      );
    }

    next();
  };
}

/**
 * Middleware to check if user is admin
 */
export function requireAdmin(req, res, next) {
  if (!req.user) {
    return sendError(res, new Error("Sign in to continue."), 401);
  }

  if (!roleAllowed(req.user, "admin")) {
    return sendError(
      res,
      new Error("You are not authorized to perform this action."),
      403
    );
  }

  next();
}

/**
 * Middleware to check if user account is active
 */
export function requireActiveAccount(req, res, next) {
  if (!req.user) {
    return sendError(res, new Error("Sign in to continue."), 401);
  }

  if (req.user.account_status === "disabled") {
    return sendError(
      res,
      new Error("Your account has been disabled."),
      403
    );
  }

  if (req.user.account_status === "requires_password_change") {
    return sendError(
      res,
      new Error("You must change your password before continuing."),
      401
    );
  }

  next();
}

/**
 * Middleware to enforce data isolation for non-admin users
 * Ensures users can only access their own data
 */
export function enforceDataIsolation(paramName = "userId") {
  return (req, res, next) => {
    if (!req.user) {
      return sendError(res, new Error("Sign in to continue."), 401);
    }

    // Admin users can access any data
    if (roleAllowed(req.user, "admin")) {
      return next();
    }

    // For non-admin users, check if accessing own data
    const requestedId = req.params[paramName];

    // Check if accessing own user record
    if (requestedId === req.user.id) {
      return next();
    }

    // Check if accessing own driver assignments
    if (req.user.role === "driver" && req.user.driver_id === requestedId) {
      return next();
    }

    // Check if accessing own office employee assignments
    if (
      req.user.role === "office_employee" &&
      req.user.office_employee_id === requestedId
    ) {
      return next();
    }

    return sendError(
      res,
      new Error("You are not authorized to access this resource."),
      403
    );
  };
}

/**
 * Send a standardized error response
 * @param {object} res - Express response object
 * @param {Error} error - Error object
 * @param {number} status - HTTP status code
 */
export function sendError(res, error, status = 400) {
  res.status(status).json({
    error: error.message || "Request could not be completed.",
  });
}

/**
 * Validation helper for checking if user has required role and/or permission
 * @param {object} user - User object
 * @param {string} role - Required role
 * @param {string} action - Required action
 * @param {object} resource - Resource being accessed
 * @returns {boolean} true if user has permission
 */
export function hasRequiredPermission(user, role, action, resource = {}) {
  if (!user) return false;

  if (role && !roleAllowed(user, role)) {
    return false;
  }

  if (action) {
    const permission = checkPermission(user, action, resource);
    return permission.allowed;
  }

  return true;
}

/**
 * Extract user data safely for responses
 * Remove sensitive fields from user objects before sending to client
 * @param {object} user - User object
 * @returns {object} Safe user object for client
 */
export function safeUserData(user) {
  if (!user) return null;

  return {
    id: user.id,
    email: user.email,
    role: user.role,
    staffAccess: staffAccess(user),
    driver_id: user.driver_id,
    office_employee_id: user.office_employee_id,
    mfa_enabled: user.mfa_enabled,
    account_status: user.account_status,
    last_login_at: user.last_login_at,
    password_changed_at: user.password_changed_at,
  };
}

/**
 * Build resource context for permission checking
 * @param {object} resource - Resource to check
 * @param {object} user - Current user
 * @returns {object} Context object for permission check
 */
export function buildResourceContext(resource, user) {
  return {
    resourceId: resource.id,
    resourceType: resource.type,
    userId: user?.id,
    userRole: user?.role,
    targetUserId: resource.user_id || resource.userId,
    isOwnAssignment:
      (resource.driver_id === user?.driver_id && user?.role === "driver") ||
      (resource.office_employee_id === user?.office_employee_id &&
        user?.role === "office_employee"),
    ...resource,
  };
}
