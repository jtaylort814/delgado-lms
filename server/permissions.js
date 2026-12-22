/**
 * Role-Based Access Control (RBAC) permission definitions
 * These rules define which actions each role can perform
 * Backend MUST enforce these rules - frontend is advisory only
 */

/**
 * Checks if a user has permission to perform an action on a resource
 * @param {string} userRole - The user's role (admin, driver, office_employee)
 * @param {string} action - The action being attempted
 * @param {object} context - Additional context (resource owner, etc.)
 * @returns {boolean} true if action is allowed
 */
import { staffAccess } from "./staff-access.js";

export function hasPermission(userRole, action, context = {}) {
  if (!userRole) return false;

  const permissions = rolePermissions[userRole] || {};
  const allowedActions = permissions[action] || [];

  if (allowedActions === true) {
    return true;
  }

  if (Array.isArray(allowedActions)) {
    return allowedActions.some(checker =>
      typeof checker === 'function' ? checker(context) : false
    );
  }

  return false;
}

/**
 * Definition of permissions for each role
 * Format: {
 *   "action": true | [checkerFunctions],
 *   ...
 * }
 * - true: anyone with this role can perform this action
 * - [checkerFunctions]: array of functions that return boolean
 *   Functions receive context object with resource and user data
 */
const rolePermissions = {
  /**
   * Admin permissions
   * Admins can manage users, content, assignments, and view audit logs
   */
  developer: {
    // User management
    "personnel:list": true, "personnel:create": true, "personnel:update": true, "personnel:delete": true,
    "users:create": true,
    "users:list": true,
    "users:read": true,
    "users:update": true,
    "users:delete": true,
    "users:deactivate": true,
    "users:reactivate": true,
    "users:reset-password": true,
    "users:enable-mfa": true,
    "users:disable-mfa": true,

    // Question Bank management
    "banks:create": true,
    "banks:list": true,
    "banks:read": true,
    "banks:update": true,
    "banks:delete": true,
    "banks:export": true,

    // Question management
    "questions:create": true,
    "questions:list": true,
    "questions:read": true,
    "questions:update": true,
    "questions:delete": true,
    "questions:archive": true,
    "questions:restore": true,
    "questions:import": true,
    "questions:export": true,

    // Test management
    "tests:create": true,
    "tests:list": true,
    "tests:read": true,
    "tests:update": true,
    "tests:delete": true,
    "tests:duplicate": true,
    "tests:publish": true,
    "tests:archive": true,
    "tests:restore": true,
    "tests:preview": true,

    // Test assignment management
    "assignments:create": true,
    "assignments:list": true,
    "assignments:read": true,
    "assignments:update": true,
    "assignments:delete": true,
    "assignments:bulk-create": true,

    // Test attempt review
    "attempts:list": true,
    "attempts:read": true,

    // Reports and analytics
    "reports:training": true,
    "reports:completion": true,
    "reports:certificates": true,
    "reports:export": true,

    // Certificates
    "certificates:list": true,
    "certificates:read": true,
    "certificates:download": true,

    // Audit and logging
    "audit:read": true,
    "audit:export": true,

    // Notifications
    "notifications:manage": true,
    "notifications:templates": true,
    "notifications:send": true,

    // Profile
    "profile:read": true,
    "profile:update": true,
    "password:change": true,
  },

  // Restricted administrators manage personnel and assigned training, not authoring or accounts.
  admin: {
    "personnel:list": true, "personnel:create": true, "personnel:update": true, "personnel:delete": true,
    "assignments:create": true, "assignments:list": true, "assignments:read": true,
    "assignments:update": true, "assignments:delete": true, "assignments:bulk-create": true,
    "reports:training": true, "reports:completion": true, "reports:certificates": true, "reports:export": true,
    "attempts:list": true, "attempts:read": true,
    "certificates:list": true, "certificates:read": true, "certificates:download": true,
    "profile:read": true, "profile:update": true, "password:change": true
  },

  /**
   * Driver permissions
   * Drivers can only access their own assignments and training records
   */
  driver: {
    // User profile
    "profile:read": true,
    "password:change": true,
    "mfa:setup": true,

    // Own assignments only
    "assignments:list": [
      (ctx) => ctx.userId === ctx.targetUserId || ctx.isOwnAssignment,
    ],
    "assignments:read": [
      (ctx) => ctx.userId === ctx.targetUserId || ctx.isOwnAssignment,
    ],

    // Own test attempts only
    "attempts:list": [
      (ctx) => ctx.userId === ctx.targetUserId,
    ],
    "attempts:read": [
      (ctx) => ctx.userId === ctx.targetUserId,
    ],

    // Own certificates
    "certificates:list": [
      (ctx) => ctx.userId === ctx.targetUserId,
    ],
    "certificates:read": [
      (ctx) => ctx.userId === ctx.targetUserId,
    ],
    "certificates:download": [
      (ctx) => ctx.userId === ctx.targetUserId,
    ],

    // Own training history
    "training:history": [
      (ctx) => ctx.userId === ctx.targetUserId,
    ],
    "training:transcript": [
      (ctx) => ctx.userId === ctx.targetUserId,
    ],
  },

  /**
   * Office Employee permissions
   * Office employees can only access their own assignments and training records
   */
  office_employee: {
    // User profile
    "profile:read": true,
    "password:change": true,
    "mfa:setup": true,

    // Own assignments only
    "assignments:list": [
      (ctx) => ctx.userId === ctx.targetUserId || ctx.isOwnAssignment,
    ],
    "assignments:read": [
      (ctx) => ctx.userId === ctx.targetUserId || ctx.isOwnAssignment,
    ],

    // Own test attempts only
    "attempts:list": [
      (ctx) => ctx.userId === ctx.targetUserId,
    ],
    "attempts:read": [
      (ctx) => ctx.userId === ctx.targetUserId,
    ],

    // Own certificates
    "certificates:list": [
      (ctx) => ctx.userId === ctx.targetUserId,
    ],
    "certificates:read": [
      (ctx) => ctx.userId === ctx.targetUserId,
    ],
    "certificates:download": [
      (ctx) => ctx.userId === ctx.targetUserId,
    ],

    // Own training history
    "training:history": [
      (ctx) => ctx.userId === ctx.targetUserId,
    ],
    "training:transcript": [
      (ctx) => ctx.userId === ctx.targetUserId,
    ],
  },
};

/**
 * Check if a user has permission, with detailed context
 * @param {object} user - User object with { id, role }
 * @param {string} action - Action to check
 * @param {object} resource - Resource being accessed
 * @returns {object} { allowed: boolean, reason?: string }
 */
export function checkPermission(user, action, resource = {}) {
  if (!user) {
    return { allowed: false, reason: "User not authenticated" };
  }

  if (["disabled", "suspended", "invited", "requires_password_change"].includes(user.account_status)) {
    return { allowed: false, reason: `User account is ${user.account_status}` };
  }

  const context = {
    ...resource,
    userId: user.id,
    userRole: user.role,
    targetUserId: resource.userId || resource.user_id,
    targetRole: resource.role,
    isOwnAssignment:
      (user.driver_id && resource.driver_id && resource.driver_id === user.driver_id && user.role === "driver") ||
      (user.office_employee_id && resource.office_employee_id && resource.office_employee_id === user.office_employee_id && user.role === "office_employee"),
    resourceId: resource.id,
    resourceType: resource.type,
  };

  const access = staffAccess(user);
  const allowed = (access !== "none" && hasPermission(access, action, context))
    || (["driver", "office_employee"].includes(user.role) && hasPermission(user.role, action, context));

  if (!allowed) {
    return {
      allowed: false,
      reason: `User role '${user.role}' does not have permission for action '${action}'`,
    };
  }

  return { allowed: true };
}

/**
 * Get all actions allowed for a role
 * @param {string} role - User role
 * @returns {string[]} Array of allowed actions
 */
export function getAllowedActions(role) {
  return Object.keys(rolePermissions[role] || {});
}

/**
 * User role definitions
 */
export const ROLES = {
  DEVELOPER: "developer",
  ADMIN: "admin",
  DRIVER: "driver",
  OFFICE_EMPLOYEE: "office_employee",
};

/**
 * Account status definitions
 */
export const ACCOUNT_STATUS = {
  ACTIVE: "active",
  REQUIRES_PASSWORD_CHANGE: "requires_password_change",
  DISABLED: "disabled",
};

/**
 * Check if a user role is an administrator
 */
export function isAdmin(role) {
  return role === ROLES.ADMIN || role === ROLES.DEVELOPER;
}

/**
 * Check if a user role is a driver
 */
export function isDriver(role) {
  return role === ROLES.DRIVER;
}

/**
 * Check if a user role is an office employee
 */
export function isOfficeEmployee(role) {
  return role === ROLES.OFFICE_EMPLOYEE;
}
