import { randomUUID } from "node:crypto";
import { createPool } from "../server/database.js";
import { config } from "../server/config.js";

const [emailInput, role, cognitoSub, driverId = ""] = process.argv.slice(2);
const email = String(emailInput || "").trim();

if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    !["admin", "driver"].includes(role) || !cognitoSub ||
    (role === "driver" && !driverId.trim())) {
  console.error("Usage: npm run provision:cognito-user -- <email> <admin|driver> <cognito-sub> [driver-id]");
  process.exitCode = 2;
} else {
  const db = createPool(config.databaseUrl);
  try {
    const existing = await db.query("SELECT id, cognito_sub, role, driver_id, office_employee_id FROM users WHERE lower(email)=lower($1)", [email]);
    if (existing.rows.length) {
      const user = existing.rows[0];
      if (user.cognito_sub !== cognitoSub || user.role !== role || user.office_employee_id || (user.driver_id || null) !== (role === "driver" ? driverId.trim() : null))
        throw new Error("Existing account differs. Use Account Management; this legacy script will not change or link existing accounts.");
      console.log("Existing matching Cognito account preserved.");
    } else {
      await db.query(
        `INSERT INTO users (id, email, role, driver_id, cognito_sub)
         VALUES ($1,$2,$3,$4,$5)`,
        [randomUUID(), email, role, role === "driver" ? driverId.trim() : null, cognitoSub]
      );
    }
    console.log(`Granted ${role} LMS access to ${email}.`);
  } catch (error) {
    console.error(`Could not provision Cognito user: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}
