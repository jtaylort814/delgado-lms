// Individual employee logins for development and testing.
//
// Every existing driver and office employee record can receive its own login: the employee ID is the
// username, the password is a unique random temporary password (returned to the administrator exactly
// once, stored only as a scrypt hash) and the account must change it at first sign-in. Records that are
// already linked to a login (for example the demo driver) are reused, never duplicated.
import { randomInt, randomUUID } from "node:crypto";
import { config } from "./config.js";
import { hashPassword } from "./database.js";
import { ClientError, NotFoundError } from "./errors.js";

const UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const LOWER = "abcdefghijkmnopqrstuvwxyz";
const DIGITS = "23456789";
const SYMBOLS = "!@#$%&*?";

/** Cryptographically random temporary password that satisfies the LMS password policy. */
export function temporaryPassword(length = 16) {
  const pick = (alphabet) => alphabet[randomInt(alphabet.length)];
  const all = UPPER + LOWER + DIGITS + SYMBOLS;
  const required = [pick(UPPER), pick(LOWER), pick(DIGITS), pick(SYMBOLS)];
  const rest = Array.from({ length: Math.max(0, length - required.length) }, () => pick(all));
  const characters = [...required, ...rest];
  for (let index = characters.length - 1; index > 0; index -= 1) {
    const swap = randomInt(index + 1);
    [characters[index], characters[swap]] = [characters[swap], characters[index]];
  }
  return characters.join("");
}

export function employeeLoginsEnabled() {
  return Boolean(config.demoAccountsEnabled);
}

function assertEnabled() {
  if (!employeeLoginsEnabled()) throw new ClientError("Employee demo logins are only available in development and testing environments.", 404);
}

async function personnelRecords(db) {
  const drivers = await db.query(
    `SELECT d.id, d.employee_id, d.name AS display_name, d.email, d.status, u.id AS user_id, u.username, u.email AS user_email
     FROM drivers d LEFT JOIN users u ON u.driver_id = d.id AND u.role = 'driver'
     WHERE d.deleted_at IS NULL ORDER BY d.employee_id`
  );
  const office = await db.query(
    `SELECT o.id, o.employee_id, (o.first_name || ' ' || o.last_name) AS display_name, o.email, o.employment_status AS status,
            u.id AS user_id, u.username, u.email AS user_email
     FROM office_employees o LEFT JOIN users u ON u.office_employee_id = o.id AND u.role = 'office_employee'
     WHERE o.deleted_at IS NULL ORDER BY o.employee_id`
  );
  return [
    ...drivers.rows.map((row) => ({ ...row, role: "driver" })),
    ...office.rows.map((row) => ({ ...row, role: "office_employee" }))
  ];
}

async function emailAvailable(db, email) {
  if (!email) return false;
  const taken = await db.query("SELECT 1 FROM users WHERE lower(email)=lower($1)", [email]);
  return taken.rows.length === 0;
}

async function usernameAvailable(db, username) {
  const taken = await db.query("SELECT 1 FROM users WHERE lower(username)=lower($1)", [username]);
  return taken.rows.length === 0;
}

async function audit(db, actor, action, affectedRecord, affectedUserId, values) {
  await db.query(
    `INSERT INTO audit_events (id, actor_id, actor_name, action, affected_record, affected_record_type, affected_user_id, updated_values)
     VALUES ($1, $2, $3, $4, $5, 'user', $6, $7)`,
    [randomUUID(), actor?.id || null, actor?.email || "System", action, affectedRecord, affectedUserId, JSON.stringify(values)]
  );
}

/**
 * Creates logins for every personnel record that lacks one and enables employee-ID sign-in for records that
 * already have an account. Temporary passwords appear only in the returned summary.
 */
export async function provisionEmployeeAccounts(db, actor) {
  assertEnabled();
  const summary = { created: [], linked: [], unchanged: [] };
  for (const record of await personnelRecords(db)) {
    const username = String(record.employee_id || record.id).trim().toUpperCase();
    if (record.user_id) {
      if (!record.username && await usernameAvailable(db, username)) {
        await db.query("UPDATE users SET username=$2, updated_at=now() WHERE id=$1", [record.user_id, username]);
        await audit(db, actor, "Employee login username enabled", record.user_id, record.user_id, { username, employeeId: record.employee_id, role: record.role });
        summary.linked.push({ employeeId: record.employee_id, name: record.display_name, role: record.role, username, email: record.user_email });
      } else {
        summary.unchanged.push({ employeeId: record.employee_id, name: record.display_name, role: record.role, username: record.username, email: record.user_email });
      }
      continue;
    }
    if (!await usernameAvailable(db, username)) {
      summary.unchanged.push({ employeeId: record.employee_id, name: record.display_name, role: record.role, username, reason: "Username already in use by another account." });
      continue;
    }
    const email = (await emailAvailable(db, record.email)) ? record.email : `${username.toLowerCase()}@employees.delgado.local`;
    const password = temporaryPassword();
    const inactive = record.status === "Inactive";
    const userId = randomUUID();
    await db.query(
      `INSERT INTO users (id, email, username, role, driver_id, office_employee_id, password_hash, account_status, display_name,
         disabled_at, disabled_reason, disabled_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [userId, email, username, record.role, record.role === "driver" ? record.id : null, record.role === "office_employee" ? record.id : null,
        await hashPassword(password), inactive ? "suspended" : "requires_password_change", record.display_name || "",
        inactive ? new Date().toISOString() : null, inactive ? "Personnel record is inactive" : null, inactive ? actor?.id || null : null]
    );
    await audit(db, actor, "Employee login created", userId, userId, { username, employeeId: record.employee_id, role: record.role, status: inactive ? "suspended" : "requires_password_change" });
    summary.created.push({ employeeId: record.employee_id, name: record.display_name, role: record.role, username, email, temporaryPassword: password, status: inactive ? "suspended" : "password_change_required" });
  }
  return summary;
}

/** Administrator-only: issues a fresh temporary password (shown once) and forces a change at next sign-in. */
export async function issueTemporaryPassword(db, userId, actor) {
  if (config.authMode !== "local") throw new ClientError("Temporary passwords are only used with local password sign-in.", 404);
  const user = (await db.query("SELECT id, email, username, role, account_status FROM users WHERE id=$1", [userId])).rows[0];
  if (!user) throw new NotFoundError("Account not found.");
  if (user.account_status === "suspended" || user.account_status === "disabled") throw new ClientError("Reactivate the account before issuing a temporary password.", 409);
  if (actor?.id === user.id) throw new ClientError("Use Change password for your own account.", 409);
  const password = temporaryPassword();
  await db.query(
    `UPDATE users SET password_hash=$2, account_status='requires_password_change', password_changed_at=NULL, updated_at=now() WHERE id=$1`,
    [userId, await hashPassword(password)]
  );
  await db.query("UPDATE user_sessions SET revoked_at=now(), revoked_reason='Temporary password issued' WHERE user_id=$1 AND revoked_at IS NULL", [userId]);
  await audit(db, actor, "Temporary password issued", userId, userId, { username: user.username, role: user.role });
  return { userId, username: user.username, email: user.email, temporaryPassword: password };
}
