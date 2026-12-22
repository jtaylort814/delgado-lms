import assert from "node:assert/strict";
import { test } from "node:test";
import { roleAllowed, staffAccess, bootstrapDeveloper } from "../../server/staff-access.js";
import { checkPermission } from "../../server/permissions.js";

const developer = { role: "admin", staff_access: "developer", account_status: "active" };
const admin = { role: "admin", staff_access: "none", account_status: "active" };
const office = { role: "office_employee", staff_access: "admin", office_active: true, account_status: "active", office_employee_id: "office-1" };

test("Developer includes shared management access; legacy Administrator cannot access developer routes", () => {
  assert.equal(staffAccess(developer), "developer");
  assert.equal(roleAllowed(developer, "admin"), true);
  assert.equal(roleAllowed(developer, "developer"), true);
  assert.equal(roleAllowed(admin, "admin"), true);
  assert.equal(roleAllowed(admin, "developer"), false);
  assert.equal(checkPermission(developer, "banks:create").allowed, true);
  assert.equal(checkPermission(admin, "banks:create").allowed, false);
});

test("promoted office employee retains participant access but cannot manage accounts or author tests", () => {
  assert.equal(roleAllowed(office, "admin"), true);
  assert.equal(roleAllowed(office, "office_employee"), true);
  assert.equal(roleAllowed(office, "driver"), false);
  assert.equal(roleAllowed(office, "developer"), false);
  assert.equal(checkPermission(office, "assignments:create").allowed, true);
  assert.equal(checkPermission(office, "users:create").allowed, false);
  assert.equal(checkPermission(office, "tests:create").allowed, false);
  assert.equal(roleAllowed({ ...office, staff_access: "none" }, "admin"), false);
  assert.equal(roleAllowed({ ...office, office_active: false }, "admin"), false);
});

test("client-facing staffAccess and unexpected stored roles do not grant privilege", () => {
  assert.equal(roleAllowed({ role: "driver", staff_access: "developer", staffAccess: "developer" }, "developer", "admin"), false);
  assert.equal(roleAllowed({ ...admin, staffAccess: "developer" }, "developer"), false);
  assert.equal(roleAllowed({ ...office, staff_access: "developer" }, "admin", "developer"), false);
  assert.equal(roleAllowed({ ...office, office_active: undefined }, "admin"), false);
  for (const status of ["disabled", "suspended", "invited", "requires_password_change"]) {
    assert.equal(roleAllowed({ ...developer, account_status: status }, "developer", "admin"), false);
    assert.equal(roleAllowed({ ...office, account_status: status }, "admin", "office_employee"), false);
  }
});

test("bootstrap ignores unset configuration, requires an existing active Cognito admin, and is idempotent", async () => {
  const adminRow = { id: "existing-admin", role: "admin", staff_access: "none", cognito_sub: "linked-subject", account_status: "active" };
  const calls = [];
  const db = { query: async (sql, args) => {
    calls.push({ sql, args });
    if (sql.startsWith("SELECT id, role")) return { rows: [adminRow] };
    if (sql.startsWith("SELECT id FROM")) return { rows: [] };
    adminRow.staff_access = "developer";
    return { rows: [] };
  }};
  assert.equal(await bootstrapDeveloper(db, ""), false);
  assert.equal(calls.length, 0);
  assert.equal(await bootstrapDeveloper(db, "owner@example.com"), true);
  assert.equal(calls.length, 3);
  assert.match(calls[2].sql, /INSERT INTO audit_events/);
  assert.equal(await bootstrapDeveloper(db, "owner@example.com"), false);
  assert.equal(calls.length, 4);
  for (const invalid of [{ ...adminRow, role: "office_employee" }, { ...adminRow, cognito_sub: null }, { ...adminRow, account_status: "suspended" }, null]) {
    await assert.rejects(bootstrapDeveloper({ query: async () => ({ rows: invalid ? [invalid] : [] }) }, "owner@example.com"), /existing active, Cognito-linked/);
  }
});
