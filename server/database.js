import { readFile } from "node:fs/promises";
import { randomUUID, scrypt as callbackScrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import pg from "pg";
import { config } from "./config.js";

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
  if (authMode !== "local") return;
  const users = [
    { email: config.localAdminEmail, role: "admin", driverId: null, password: config.localAdminPassword },
    { email: config.localDriverEmail, role: "driver", driverId: config.localDriverId, password: config.localDriverPassword }
  ];
  for (const user of users) {
    const found = await db.query("SELECT id FROM users WHERE lower(email) = lower($1)", [user.email]);
    if (!found.rows.length) {
      await db.query(
        `INSERT INTO users (id, email, role, driver_id, password_hash)
         VALUES ($1, $2, $3, $4, $5)`,
        [randomUUID(), user.email, user.role, user.driverId, await hashPassword(user.password)]
      );
    }
    if (user.role === "driver" && user.driverId) {
      await db.query(
        `INSERT INTO drivers (id, employee_id, name, email, status)
         VALUES ($1, $2, $3, $4, 'Active')
         ON CONFLICT (id) DO NOTHING`,
        [user.driverId, user.driverId, "Demo Driver", user.email]
      );
    }
  }
}
