// Staff privileges are additive. A promoted office employee keeps their personnel role,
// Cognito subject, assignments, certificates, and the ability to complete their own training.
// The only Developer is an explicitly bootstrapped, existing standalone admin.
import { randomUUID } from "node:crypto";

export function staffAccess(user) {
  if (!user) return "none";
  if (user.role === "admin") return user.staff_access === "developer" ? "developer" : "admin";
  if (user.role === "office_employee" && user.staff_access === "admin" && user.office_active === true) return "admin";
  return "none";
}

export function roleAllowed(user, ...roles) {
  if (!user || ["disabled", "suspended", "invited", "requires_password_change"].includes(user.account_status)) return false;
  const access = staffAccess(user);
  return roles.some(role => role === "developer" ? access === "developer"
    : role === "admin" ? access === "admin" || access === "developer"
    : ["driver", "office_employee"].includes(role) && role === user.role);
}

// Called only at database initialization with a server-controlled email. Never grants
// developer via a request body, Cognito token claim, email invitation, or UI.
export async function bootstrapDeveloper(db, email) {
  if (!email) return false;
  const result = await db.query(
    "SELECT id, role, staff_access, cognito_sub, account_status FROM users WHERE lower(email)=lower($1)", [email]
  );
  const user = result.rows[0];
  if (!user || user.role !== "admin" || !user.cognito_sub || user.account_status !== "active") {
    throw new Error("LMS_DEVELOPER_EMAIL must identify an existing active, Cognito-linked administrator. No developer access was granted.");
  }
  if (user.staff_access === "developer") return false;
  const existing = await db.query("SELECT id FROM users WHERE staff_access='developer'");
  if (existing.rows.length) throw new Error("A Developer already exists. Developer transfer requires a separate reviewed migration.");
  // Unique partial index also prevents concurrent startup from granting two Developers.
  // Use a single statement so the role change and audit event commit together.
  await db.query(
    `WITH promoted AS (
       UPDATE users SET staff_access='developer', updated_at=now()
       WHERE id=$1 AND role='admin' AND account_status='active' AND cognito_sub IS NOT NULL AND staff_access='none'
       RETURNING id
     )
     INSERT INTO audit_events (id, actor_name, action, affected_record, updated_values)
     SELECT $2, 'System', 'Developer access bootstrapped', id, '{"staffAccess":"developer"}'::jsonb FROM promoted`,
    [user.id, randomUUID()]
  );
  return true;
}
