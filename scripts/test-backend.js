// Starts the real Node.js backend against an isolated PostgreSQL *test* database for browser tests.
//
// 1. Waits until PostgreSQL accepts connections.
// 2. Creates the test database if it does not exist (never touches the development/production LMS database).
// 3. Launches server/index.js, which applies schema.sql and seeds the local development accounts.
//
// Usage: node scripts/test-backend.js
// Environment: TEST_DATABASE_URL (database name must end with "_test"), PORT (default 8100),
//              PG_WAIT_SECONDS (default 60).
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";

const DEFAULT_TEST_DATABASE_URL = "postgres://delgado:local-development-only@127.0.0.1:5432/delgado_lms_test";

function resolveTestDatabaseUrl(value = process.env.TEST_DATABASE_URL || DEFAULT_TEST_DATABASE_URL) {
  const url = new URL(value);
  const database = url.pathname.replace(/^\//, "");
  if (!/^[a-z0-9_]+$/i.test(database)) {
    throw new Error(`TEST_DATABASE_URL has an unsupported database name "${database}".`);
  }
  if (!database.endsWith("_test")) {
    throw new Error(`Refusing to run browser tests against "${database}". The test database name must end with "_test" so the existing LMS database is never touched.`);
  }
  const maintenanceUrl = new URL(url);
  maintenanceUrl.pathname = "/postgres";
  return { url: url.toString(), database, maintenanceUrl: maintenanceUrl.toString() };
}

async function waitForPostgres(connectionString, timeoutSeconds) {
  const deadline = Date.now() + timeoutSeconds * 1000;
  let lastError;
  while (Date.now() < deadline) {
    const client = new pg.Client({ connectionString, connectionTimeoutMillis: 3_000 });
    try {
      await client.connect();
      return client;
    } catch (error) {
      lastError = error;
      await client.end().catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
  throw new Error(`PostgreSQL did not become ready within ${timeoutSeconds}s: ${lastError?.message}`);
}

async function ensureTestDatabase({ url, database, maintenanceUrl }, { timeoutSeconds = Number(process.env.PG_WAIT_SECONDS || 60) } = {}) {
  const client = await waitForPostgres(maintenanceUrl, timeoutSeconds);
  try {
    const existing = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [database]);
    if (!existing.rows.length) {
      await client.query(`CREATE DATABASE "${database}"`);
      console.log(`[test-backend] Created isolated test database "${database}".`);
    } else {
      console.log(`[test-backend] Using isolated test database "${database}".`);
    }
  } finally {
    await client.end();
  }
  return url;
}

const target = resolveTestDatabaseUrl();
await ensureTestDatabase(target);

// Pin the configuration the browser tests rely on. These are set before server/config.js loads .env,
// and dotenv never overrides variables that are already defined.
process.env.DATABASE_URL = target.url;
process.env.AUTH_MODE = "local";
process.env.NODE_ENV = "test";
process.env.PORT = process.env.PORT || "8100";
process.env.HOST = process.env.HOST || "127.0.0.1";
process.env.LOCAL_ADMIN_EMAIL = "admin@delgado.local";
process.env.LOCAL_ADMIN_PASSWORD = "local-only-change-me";
process.env.LOCAL_DRIVER_EMAIL = "driver@delgado.local";
process.env.LOCAL_DRIVER_PASSWORD = "local-only-change-me";
process.env.LOCAL_DRIVER_ID = "DRV-LOCAL";
process.env.LOCAL_DRIVER_NAME = "Demo Driver";
process.env.LOCAL_OFFICE_EMAIL = "office@delgado.local";
process.env.LOCAL_OFFICE_PASSWORD = "local-only-change-me";
process.env.LOCAL_OFFICE_EMPLOYEE_ID = "OFFICE-LOCAL";
process.env.LOCAL_STORAGE_PATH = process.env.LOCAL_STORAGE_PATH || join(tmpdir(), "delgado-lms-test-uploads");
// Many specs sign in from the same address; keep the limiter from interfering with the suite.
process.env.LOGIN_RATE_LIMIT = process.env.LOGIN_RATE_LIMIT || "500";
process.env.ACCOUNT_LINK_RATE_LIMIT = process.env.ACCOUNT_LINK_RATE_LIMIT || "500";
delete process.env.S3_BUCKET;

await import("../server/index.js");
