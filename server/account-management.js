/**
 * Account management helper functions
 * Provides utilities for user account lifecycle management
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { hashPassword, verifyPassword } from "./database.js";

/**
 * Generate a temporary password for new account creation
 * @returns {string} Temporary password
 */
export function generateTemporaryPassword() {
  // Generate a readable temporary password
  // Format: Dxxxx1234! (Department code + random + number + symbol)
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const prefix = chars[Math.floor(Math.random() * chars.length)];
  const random = randomBytes(3).toString("hex").substring(0, 4);
  const number = Math.floor(Math.random() * 10000)
    .toString()
    .padStart(4, "0");
  return `${prefix}${random}${number}!`;
}

/**
 * Generate a password reset token
 * @returns {object} { token, hash } where token is for email and hash is for DB
 */
export function generatePasswordResetToken() {
  const token = randomBytes(32).toString("hex");
  // Only the SHA-256 digest is stored; the raw token travels in the email link alone.
  const hash = createHash("sha256").update(token).digest("hex");
  return { token, hash };
}

/**
 * Validate password strength
 * Requirements:
 * - At least 12 characters
 * - At least one uppercase letter
 * - At least one lowercase letter
 * - At least one number
 * - At least one special character
 *
 * @param {string} password - Password to validate
 * @returns {object} { valid: boolean, errors: string[] }
 */
export function validatePassword(password) {
  const errors = [];

  if (!password || password.length < 12) {
    errors.push("Password must be at least 12 characters long");
  }

  if (!/[A-Z]/.test(password)) {
    errors.push("Password must contain at least one uppercase letter");
  }

  if (!/[a-z]/.test(password)) {
    errors.push("Password must contain at least one lowercase letter");
  }

  if (!/[0-9]/.test(password)) {
    errors.push("Password must contain at least one number");
  }

  if (!/[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]/.test(password)) {
    errors.push("Password must contain at least one special character");
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Create a new user account
 * @param {object} db - Database connection pool
 * @param {object} options - Account creation options
 * @param {string} options.email - User email address
 * @param {string} options.role - User role (admin, driver, office_employee)
 * @param {string} options.driverId - Driver ID (required if role='driver')
 * @param {string} options.officeEmployeeId - Office employee ID (required if role='office_employee')
 * @param {string} options.createdBy - Admin user ID creating the account
 * @returns {object} { userId, temporaryPassword, email }
 */
export async function createUserAccount(db, options) {
  const {
    email,
    role,
    driverId,
    officeEmployeeId,
    createdBy,
  } = options;

  if (!email || !role || !createdBy) {
    throw new Error("Email, role, and createdBy are required");
  }

  if (role === "driver" && !driverId) {
    throw new Error("Driver ID is required for driver accounts");
  }

  if (role === "office_employee" && !officeEmployeeId) {
    throw new Error("Office employee ID is required for office employee accounts");
  }

  // Check if email already exists
  const existing = await db.query(
    "SELECT id FROM users WHERE lower(email) = lower($1)",
    [email]
  );

  if (existing.rows.length > 0) {
    throw new Error(`User with email ${email} already exists`);
  }

  const userId = randomUUID();
  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = await hashPassword(temporaryPassword);

  const result = await db.query(
    `INSERT INTO users (
      id, email, role, driver_id, office_employee_id, password_hash,
      account_status, created_at, updated_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now())
    RETURNING id, email, role`,
    [
      userId,
      email,
      role,
      role === "driver" ? driverId : null,
      role === "office_employee" ? officeEmployeeId : null,
      passwordHash,
      "requires_password_change",
    ]
  );

  // Log audit event
  await logAuditEvent(db, {
    action: "user_created",
    actorId: createdBy,
    affectedRecord: userId,
    affectedRecordType: "user",
    affectedUserId: userId,
    updatedValues: {
      email,
      role,
      account_status: "requires_password_change",
    },
  });

  return {
    userId: result.rows[0].id,
    temporaryPassword,
    email: result.rows[0].email,
  };
}

/**
 * Update user account status
 * @param {object} db - Database connection
 * @param {string} userId - User to update
 * @param {string} status - New status
 * @param {object} options - Additional options
 * @param {string} options.reason - Reason for status change
 * @param {string} options.updatedBy - Admin making the change
 */
export async function updateAccountStatus(db, userId, status, options = {}) {
  const { reason = "", updatedBy } = options;

  const updateQuery = status === "disabled"
    ? `UPDATE users SET account_status = $1, disabled_at = now(), disabled_reason = $2, disabled_by = $3, updated_at = now() WHERE id = $4`
    : `UPDATE users SET account_status = $1, disabled_at = NULL, disabled_reason = NULL, disabled_by = NULL, updated_at = now() WHERE id = $2`;

  const params = status === "disabled"
    ? [status, reason, updatedBy, userId]
    : [status, userId];

  await db.query(updateQuery, params);

  // If disabling, revoke all sessions
  if (status === "disabled") {
    await db.query(
      `UPDATE user_sessions SET revoked_at = now(), revoked_reason = 'Account disabled' WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId]
    );
  }

  // Log audit event
  await logAuditEvent(db, {
    action: status === "disabled" ? "user_deactivated" : "user_reactivated",
    actorId: updatedBy,
    affectedRecord: userId,
    affectedRecordType: "user",
    affectedUserId: userId,
    updatedValues: {
      account_status: status,
      disabled_reason: reason,
    },
  });
}

/**
 * Request password reset
 * @param {object} db - Database connection
 * @param {string} email - User email
 * @returns {object} { token, userId, email, expiresAt }
 */
export async function requestPasswordReset(db, email) {
  const user = await db.query(
    "SELECT id, email FROM users WHERE lower(email) = lower($1)",
    [email]
  );

  if (!user.rows.length) {
    // Don't reveal if email exists
    return { found: false };
  }

  const userId = user.rows[0].id;
  const { token, hash } = generatePasswordResetToken();

  // Password reset tokens expire in 1 hour
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000);

  // Clear any existing tokens for this user
  await db.query("DELETE FROM password_reset_tokens WHERE user_id = $1", [
    userId,
  ]);

  // Create new token
  await db.query(
    `INSERT INTO password_reset_tokens (id, user_id, token_hash, created_at, expires_at)
     VALUES ($1, $2, $3, now(), $4)`,
    [randomUUID(), userId, hash, expiresAt]
  );

  // Log audit event
  await logAuditEvent(db, {
    action: "password_reset_requested",
    actorId: userId,
    affectedRecord: userId,
    affectedRecordType: "user",
    affectedUserId: userId,
  });

  return {
    found: true,
    token,
    userId,
    email: user.rows[0].email,
    expiresAt,
  };
}

/**
 * Complete password reset
 * @param {object} db - Database connection
 * @param {string} token - Reset token
 * @param {string} newPassword - New password
 * @returns {object} { success: boolean, userId?: string, error?: string }
 */
export async function resetPassword(db, token, newPassword) {
  const passwordValidation = validatePassword(newPassword);
  if (!passwordValidation.valid) {
    return {
      success: false,
      error: passwordValidation.errors.join("; "),
    };
  }

  const tokenHash = createHash("sha256").update(String(token)).digest("hex");

  // Find token
  const tokenRecord = await db.query(
    `SELECT id, user_id FROM password_reset_tokens
     WHERE token_hash = $1 AND expires_at > now() AND used_at IS NULL`,
    [tokenHash]
  );

  if (!tokenRecord.rows.length) {
    return {
      success: false,
      error: "Password reset token is invalid or expired",
    };
  }

  const userId = tokenRecord.rows[0].user_id;
  const passwordHash = await hashPassword(newPassword);

  // Update password and clear token
  await db.query(
    `UPDATE users SET password_hash = $1, account_status = $2, password_changed_at = now(), updated_at = now() WHERE id = $3`,
    [passwordHash, "active", userId]
  );

  await db.query(
    "UPDATE password_reset_tokens SET used_at = now() WHERE id = $1",
    [tokenRecord.rows[0].id]
  );

  // Log audit event
  await logAuditEvent(db, {
    action: "password_reset_completed",
    actorId: userId,
    affectedRecord: userId,
    affectedRecordType: "user",
    affectedUserId: userId,
  });

  return { success: true, userId };
}

/**
 * Change user password (authenticated user)
 * @param {object} db - Database connection
 * @param {string} userId - User ID
 * @param {string} currentPassword - Current password
 * @param {string} newPassword - New password
 * @returns {object} { success: boolean, error?: string }
 */
export async function changePassword(db, userId, currentPassword, newPassword) {
  if (currentPassword === newPassword) {
    return {
      success: false,
      error: "New password must be different from current password",
    };
  }

  const passwordValidation = validatePassword(newPassword);
  if (!passwordValidation.valid) {
    return {
      success: false,
      error: passwordValidation.errors.join("; "),
    };
  }

  // Get current password hash
  const user = await db.query(
    "SELECT password_hash FROM users WHERE id = $1",
    [userId]
  );

  if (!user.rows.length) {
    return { success: false, error: "User not found" };
  }

  // Verify current password
  const passwordMatch = await verifyPassword(
    currentPassword,
    user.rows[0].password_hash
  );

  if (!passwordMatch) {
    // Log failed attempt
    await logAuditEvent(db, {
      action: "password_change_failed",
      actorId: userId,
      affectedRecord: userId,
      affectedRecordType: "user",
      affectedUserId: userId,
      status: "failure",
      denial_reason: "Invalid current password",
    });
    return { success: false, error: "Current password is incorrect" };
  }

  // Update password
  const newPasswordHash = await hashPassword(newPassword);
  await db.query(
    "UPDATE users SET password_hash = $1, password_changed_at = now(), updated_at = now() WHERE id = $2",
    [newPasswordHash, userId]
  );

  // Log successful change
  await logAuditEvent(db, {
    action: "password_changed",
    actorId: userId,
    affectedRecord: userId,
    affectedRecordType: "user",
    affectedUserId: userId,
  });

  return { success: true };
}

/**
 * Log an audit event
 * @param {object} db - Database connection
 * @param {object} event - Audit event details
 */
export async function logAuditEvent(db, event) {
  const {
    action,
    actorId,
    affectedRecord,
    affectedRecordType,
    affectedUserId,
    status = "success",
    denial_reason = null,
    previousValues = null,
    updatedValues = null,
    ipAddress = null,
    userAgent = null,
  } = event;

  try {
    await db.query(
      `INSERT INTO audit_events (
        id, action, actor_id, affected_record, affected_record_type,
        affected_user_id, status, denial_reason, previous_values,
        updated_values, ip_address, user_agent, occurred_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now())`,
      [
        randomUUID(),
        action,
        actorId || null,
        affectedRecord,
        affectedRecordType,
        affectedUserId || null,
        status,
        denial_reason,
        previousValues ? JSON.stringify(previousValues) : null,
        updatedValues ? JSON.stringify(updatedValues) : null,
        ipAddress,
        userAgent,
      ]
    );
  } catch (err) {
    console.error("Failed to log audit event:", err);
  }
}

/**
 * Enable MFA for a user
 * @param {object} db - Database connection
 * @param {string} userId - User ID
 * @param {string} method - MFA method (totp, sms)
 * @returns {object} { secret, backupCodes }
 */
export async function setupMFA(db, userId, method = "totp") {
  const secret = randomBytes(20).toString("hex");
  const backupCodes = Array.from({ length: 10 }, () =>
    randomBytes(4).toString("hex")
  );

  const mfaId = randomUUID();

  await db.query(
    `INSERT INTO mfa_configurations (
      id, user_id, secret, backup_codes, created_at, updated_at
    ) VALUES ($1, $2, $3, $4, now(), now())
    ON CONFLICT (user_id) DO UPDATE SET
      secret = $3, backup_codes = $4, updated_at = now()`,
    [mfaId, userId, secret, backupCodes]
  );

  // Log audit event
  await logAuditEvent(db, {
    action: "mfa_setup_initiated",
    actorId: userId,
    affectedRecord: userId,
    affectedRecordType: "user",
    affectedUserId: userId,
    updatedValues: { mfa_method: method },
  });

  return { secret, backupCodes };
}

/**
 * Confirm MFA setup and enable it
 * @param {object} db - Database connection
 * @param {string} userId - User ID
 * @param {boolean} verified - Whether MFA was verified
 */
export async function verifyMFASetup(db, userId, verified = true) {
  if (verified) {
    await db.query(
      `UPDATE users SET mfa_enabled = true, updated_at = now() WHERE id = $1`,
      [userId]
    );

    await db.query(
      `UPDATE mfa_configurations SET verified_at = now(), updated_at = now() WHERE user_id = $1`,
      [userId]
    );

    await logAuditEvent(db, {
      action: "mfa_enabled",
      actorId: userId,
      affectedRecord: userId,
      affectedRecordType: "user",
      affectedUserId: userId,
      updatedValues: { mfa_enabled: true },
    });
  }
}
