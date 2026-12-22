import { readFile } from "node:fs/promises";
import { randomUUID, scrypt as callbackScrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import pg from "pg";
import { config } from "./config.js";
import { bootstrapDeveloper } from "./staff-access.js";
import { migrateLegacyCourses } from "./courses.js";

const { Pool } = pg;
const scrypt = promisify(callbackScrypt);

export function createPool(connectionString = config.databaseUrl) {
  return new Pool({
    connectionString,
    max: Number(process.env.PG_POOL_SIZE || 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    ssl: process.env.PG_SSL === "true" ? { rejectUnauthorized: true } : undefined
  });
}

export async function hashPassword(password) {
  const salt = randomUUID();
  const derived = await scrypt(password, salt, 64);
  return `${salt}:${Buffer.from(derived).toString("hex")}`;
}

export async function verifyPassword(password, hash) {
  const [salt, expectedHex] = String(hash || "").split(":");
  if (!salt || !expectedHex) return false;
  const actual = Buffer.from(await scrypt(password, salt, 64));
  const expected = Buffer.from(expectedHex, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function initializeDatabase(db, { authMode = config.authMode } = {}) {
  const schema = await readFile(new URL("./schema.sql", import.meta.url), "utf8");
  if (typeof db.exec === "function") await db.exec(schema);
  else await db.query(schema);
  await migrateLegacyCourses(db);
  if (authMode !== "local") {
    if (authMode === "cognito") await bootstrapDeveloper(db, config.bootstrapDeveloperEmail);
    return;
  }
  await seedDemoAccounts(db);
}

// Resolves which existing personnel records the demo logins point at. Existing records are reused, never
// duplicated; a sample record is created only when the database has none to link to.
async function resolveDemoDriverRecord(db) {
  const id = String(config.localDriverId || "").trim().toUpperCase();
  const existing = await db.query("SELECT id FROM drivers WHERE id=$1 OR upper(employee_id)=$1 LIMIT 1", [id]);
  if (existing.rows[0]) return existing.rows[0].id;
  await db.query(
    `INSERT INTO drivers (id, employee_id, name, email, status) VALUES ($1, $1, $2, $3, 'Active') ON CONFLICT (id) DO NOTHING`,
    [id, config.localDriverName, config.localDriverEmail]
  );
  return id;
}

async function resolveDemoOfficeRecord(db) {
  const configured = String(config.localOfficeEmployeeId || "").trim().toUpperCase();
  if (configured) {
    const existing = await db.query("SELECT id FROM office_employees WHERE id=$1 OR upper(employee_id)=$1 LIMIT 1", [configured]);
    if (existing.rows[0]) return existing.rows[0].id;
  } else {
    const first = await db.query("SELECT id FROM office_employees WHERE deleted_at IS NULL ORDER BY created_at, id LIMIT 1");
    if (first.rows[0]) return first.rows[0].id;
  }
  const id = configured || "OFFICE-LOCAL";
  await db.query(
    `INSERT INTO office_employees (id, employee_id, first_name, last_name, email, employment_status)
     VALUES ($1, $1, 'Demo', 'Office Employee', $2, 'Active') ON CONFLICT (id) DO NOTHING`,
    [id, config.localOfficeEmail]
  );
  return id;
}

/**
 * Development/test-only demo logins (admin, driver, office employee). Existing accounts are kept and
 * re-linked to the configured personnel records; their employee IDs double as usernames.
 */
export async function seedDemoAccounts(db) {
  const driverRecordId = await resolveDemoDriverRecord(db);
  const officeRecordId = await resolveDemoOfficeRecord(db);
  const users = [
    { email: config.localAdminEmail, role: "admin", password: config.localAdminPassword },
    { email: config.localDriverEmail, role: "driver", driverId: driverRecordId, password: config.localDriverPassword },
    { email: config.localOfficeEmail, role: "office_employee", officeEmployeeId: officeRecordId, password: config.localOfficePassword }
  ];
  for (const user of users) {
    const found = await db.query("SELECT id, driver_id, office_employee_id FROM users WHERE lower(email) = lower($1)", [user.email]);
    if (!found.rows.length) {
      await db.query(
        `INSERT INTO users (id, email, role, driver_id, office_employee_id, password_hash)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [randomUUID(), user.email, user.role, user.driverId || null, user.officeEmployeeId || null, await hashPassword(user.password)]
      );
    } else if (user.role === "driver" && found.rows[0].driver_id !== user.driverId) {
      await db.query("UPDATE users SET driver_id=$2, updated_at=now() WHERE id=$1 AND role='driver'", [found.rows[0].id, user.driverId]);
    } else if (user.role === "office_employee" && found.rows[0].office_employee_id !== user.officeEmployeeId) {
      await db.query("UPDATE users SET office_employee_id=$2, updated_at=now() WHERE id=$1 AND role='office_employee'", [found.rows[0].id, user.officeEmployeeId]);
    }
    // The demo account's username is always the employee ID of the record it is linked to.
    const personnelId = user.driverId || user.officeEmployeeId;
    if (personnelId) {
      await db.query(
        `UPDATE users SET username=$2, updated_at=now()
         WHERE lower(email)=lower($1) AND username IS DISTINCT FROM $2
           AND NOT EXISTS (SELECT 1 FROM users other WHERE lower(other.username)=lower($2) AND lower(other.email)<>lower($1))`,
        [user.email, personnelId]
      );
    }
  }
  // The existing development admin fixture is the developer fixture; never run this in Cognito mode.
  if (config.demoAccountsEnabled) {
    await db.query(
      `UPDATE users SET staff_access='developer' WHERE lower(email)=lower($1) AND role='admin'
       AND NOT EXISTS (SELECT 1 FROM users WHERE staff_access='developer')`,
      [config.localAdminEmail]
    );
  }
  return { driverRecordId, officeRecordId };
}
