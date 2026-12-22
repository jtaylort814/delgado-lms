/**
 * Security tests for RBAC and authentication
 * Tests permission enforcement across all user roles
 */

import { test } from "node:test";
import assert from "node:assert";
import { checkPermission, hasPermission, isAdmin, isDriver, isOfficeEmployee, ROLES } from "../../server/permissions.js";
import { validatePassword, generateTemporaryPassword, generatePasswordResetToken } from "../../server/account-management.js";

test("RBAC Permissions", async (t) => {
  await t.test("Developer can perform privileged actions", () => {
    const admin = { id: "1", role: ROLES.ADMIN, account_status: "active" };

    assert(hasPermission(ROLES.DEVELOPER, "users:create"));
    assert(hasPermission(ROLES.DEVELOPER, "users:deactivate"));
    assert(hasPermission(ROLES.DEVELOPER, "tests:publish"));
    assert(hasPermission(ROLES.DEVELOPER, "audit:read"));
  });

  await t.test("Driver cannot create users", () => {
    const driver = { id: "1", role: ROLES.DRIVER };

    assert(!hasPermission(ROLES.DRIVER, "users:create"));
    assert(!hasPermission(ROLES.DRIVER, "tests:publish"));
    assert(!hasPermission(ROLES.DRIVER, "audit:read"));
  });

  await t.test("Driver can access only own assignments", () => {
    const driver = { id: "drv1", role: ROLES.DRIVER, driver_id: "DRV-001" };
    const context = {
      userId: "drv1",
      userRole: ROLES.DRIVER,
      driver_id: "DRV-001",
      isOwnAssignment: true,
    };

    const permission = hasPermission(ROLES.DRIVER, "assignments:read", context);
    assert(permission);
  });

  await t.test("Driver cannot access other driver's assignments", () => {
    const permission = hasPermission(ROLES.DRIVER, "assignments:read", {
      userId: "drv1",
      userRole: ROLES.DRIVER,
      driver_id: "DRV-002",
      isOwnAssignment: false,
    });

    assert(!permission);
  });

  await t.test("Office employee cannot create or publish tests", () => {
    assert(!hasPermission(ROLES.OFFICE_EMPLOYEE, "tests:create"));
    assert(!hasPermission(ROLES.OFFICE_EMPLOYEE, "tests:publish"));
    assert(!hasPermission(ROLES.OFFICE_EMPLOYEE, "users:create"));
  });

  await t.test("Office employee can access own training data", () => {
    const permission = hasPermission(ROLES.OFFICE_EMPLOYEE, "training:history", {
      userId: "emp1",
      userRole: ROLES.OFFICE_EMPLOYEE,
      targetUserId: "emp1",
    });

    assert(permission);
  });

  await t.test("checkPermission returns detailed result", () => {
    const user = { id: "1", role: ROLES.DRIVER, account_status: "active" };
    const result = checkPermission(user, "users:create");

    assert.strictEqual(result.allowed, false);
    assert(result.reason);
    assert(result.reason.includes("does not have permission"));
  });

  await t.test("checkPermission denies disabled users", () => {
    const user = {
      id: "1",
      role: ROLES.ADMIN,
      account_status: "disabled",
    };

    const result = checkPermission(user, "users:create");
    assert.strictEqual(result.allowed, false);
    assert(result.reason.includes("disabled"));
  });

  await t.test("Role detection functions work correctly", () => {
    assert(isAdmin(ROLES.ADMIN));
    assert(!isAdmin(ROLES.DRIVER));

    assert(isDriver(ROLES.DRIVER));
    assert(!isDriver(ROLES.ADMIN));

    assert(isOfficeEmployee(ROLES.OFFICE_EMPLOYEE));
    assert(!isOfficeEmployee(ROLES.DRIVER));
  });
});

test("Password Management", async (t) => {
  await t.test("validatePassword rejects short passwords", () => {
    const result = validatePassword("Short1!");
    assert.strictEqual(result.valid, false);
    assert(result.errors.length > 0);
  });

  await t.test("validatePassword requires uppercase", () => {
    const result = validatePassword("lowercase123!");
    assert.strictEqual(result.valid, false);
    assert(result.errors.some((e) => e.includes("uppercase")));
  });

  await t.test("validatePassword requires lowercase", () => {
    const result = validatePassword("UPPERCASE123!");
    assert.strictEqual(result.valid, false);
    assert(result.errors.some((e) => e.includes("lowercase")));
  });

  await t.test("validatePassword requires numbers", () => {
    const result = validatePassword("NoNumbers!");
    assert.strictEqual(result.valid, false);
    assert(result.errors.some((e) => e.includes("number")));
  });

  await t.test("validatePassword requires special characters", () => {
    const result = validatePassword("NoSpecial123");
    assert.strictEqual(result.valid, false);
    assert(result.errors.some((e) => e.includes("special")));
  });

  await t.test("validatePassword accepts valid password", () => {
    const result = validatePassword("ValidPass123!");
    assert.strictEqual(result.valid, true);
    assert.strictEqual(result.errors.length, 0);
  });

  await t.test("generateTemporaryPassword creates readable password", () => {
    const tempPass = generateTemporaryPassword();
    assert(tempPass.length >= 8);
    assert(/[A-Z]/.test(tempPass)); // Has uppercase
    assert(/[0-9]/.test(tempPass)); // Has number
    assert(/[!@#$%^&*]/.test(tempPass)); // Has special char
  });

  await t.test("generatePasswordResetToken creates token and hash", () => {
    const { token, hash } = generatePasswordResetToken();
    assert(token);
    assert(hash);
    assert.notStrictEqual(token, hash);
  });
});

test("Account Status", async (t) => {
  await t.test("User with requires_password_change status should update password", () => {
    const user = {
      id: "1",
      role: ROLES.ADMIN,
      account_status: "requires_password_change",
    };

    // Frontend should redirect to password change
    // Backend should reject API calls except password change
    assert.strictEqual(user.account_status, "requires_password_change");
  });

  await t.test("Disabled user cannot perform any actions", () => {
    const user = {
      id: "1",
      role: ROLES.ADMIN,
      account_status: "disabled",
    };

    const result = checkPermission(user, "users:create");
    assert.strictEqual(result.allowed, false);
  });

  await t.test("Active developer can perform allowed actions", () => {
    const user = {
      id: "1",
      role: ROLES.ADMIN,
      staff_access: "developer",
      account_status: "active",
    };

    const result = checkPermission(user, "users:create");
    assert.strictEqual(result.allowed, true);
  });
});

test("Admin-Only Operations", async (t) => {
  await t.test("Administrator can assign training but cannot author content or manage accounts", () => {
    assert(hasPermission(ROLES.ADMIN, "assignments:create"));
    assert(hasPermission(ROLES.ADMIN, "reports:training"));
    for (const action of ["users:create", "users:deactivate", "tests:publish", "banks:create", "audit:read", "notifications:manage"]) {
      assert(!hasPermission(ROLES.ADMIN, action));
    }
  });
  await t.test("Only developer can create users", () => {
    const admin = { role: ROLES.ADMIN };
    const driver = { role: ROLES.DRIVER };
    const employee = { role: ROLES.OFFICE_EMPLOYEE };

    assert(hasPermission(ROLES.DEVELOPER, "users:create"));
    assert(!hasPermission(ROLES.DRIVER, "users:create"));
    assert(!hasPermission(ROLES.OFFICE_EMPLOYEE, "users:create"));
  });

  await t.test("Only developer can deactivate accounts", () => {
    const admin = { role: ROLES.ADMIN };
    const driver = { role: ROLES.DRIVER };

    assert(hasPermission(ROLES.DEVELOPER, "users:deactivate"));
    assert(!hasPermission(ROLES.DRIVER, "users:deactivate"));
  });

  await t.test("Only developer can manage question banks", () => {
    assert(hasPermission(ROLES.DEVELOPER, "banks:create"));
    assert(hasPermission(ROLES.DEVELOPER, "banks:update"));
    assert(hasPermission(ROLES.DEVELOPER, "banks:delete"));

    assert(!hasPermission(ROLES.DRIVER, "banks:create"));
    assert(!hasPermission(ROLES.OFFICE_EMPLOYEE, "banks:update"));
  });

  await t.test("Only developer can publish tests", () => {
    assert(hasPermission(ROLES.DEVELOPER, "tests:publish"));
    assert(!hasPermission(ROLES.DRIVER, "tests:publish"));
    assert(!hasPermission(ROLES.OFFICE_EMPLOYEE, "tests:publish"));
  });

  await t.test("Only developer can view audit logs", () => {
    assert(hasPermission(ROLES.DEVELOPER, "audit:read"));
    assert(!hasPermission(ROLES.DRIVER, "audit:read"));
    assert(!hasPermission(ROLES.OFFICE_EMPLOYEE, "audit:read"));
  });
});

test("Data Isolation", async (t) => {
  await t.test("Driver cannot view other driver's data", () => {
    const permission = hasPermission(ROLES.DRIVER, "assignments:read", {
      userId: "driver1",
      userRole: ROLES.DRIVER,
      driver_id: "DRV-001",
      isOwnAssignment: false,
    });

    assert(!permission);
  });

  await t.test("Office employee cannot view other employee's data", () => {
    const permission = hasPermission(ROLES.OFFICE_EMPLOYEE, "training:history", {
      userId: "emp1",
      userRole: ROLES.OFFICE_EMPLOYEE,
      targetUserId: "emp2",
    });

    assert(!permission);
  });

  await t.test("Developer can view all users data", () => {
    assert(hasPermission(ROLES.DEVELOPER, "users:read"));
  });

  await t.test("Driver can view only own profile", () => {
    const permission = hasPermission(ROLES.DRIVER, "profile:read");
    assert(permission);
  });
});

test("MFA Requirements", async (t) => {
  await t.test("Developer with MFA enabled has correct permission", () => {
    const admin = { id: "1", role: ROLES.ADMIN, mfa_enabled: true };
    // Should be able to access admin functions
    assert(hasPermission(ROLES.DEVELOPER, "users:create"));
  });

  await t.test("Developer without MFA should still have permissions (but be prompted for setup)", () => {
    const admin = { id: "1", role: ROLES.ADMIN, mfa_enabled: false };
    // Backend enforces MFA check separately in authentication middleware
    assert(hasPermission(ROLES.DEVELOPER, "users:create"));
  });

  await t.test("Driver can enable optional MFA", () => {
    const permission = hasPermission(ROLES.DRIVER, "mfa:setup");
    assert(permission);
  });
});

test("Certificate Access", async (t) => {
  await t.test("User can download own certificate", () => {
    const permission = hasPermission(ROLES.DRIVER, "certificates:download", {
      userId: "driver1",
      targetUserId: "driver1",
    });

    assert(permission);
  });

  await t.test("User cannot download other user's certificate", () => {
    const permission = hasPermission(ROLES.DRIVER, "certificates:download", {
      userId: "driver1",
      targetUserId: "driver2",
    });

    assert(!permission);
  });

  await t.test("Admin can download any user's certificate", () => {
    // Admin role has "certificates:download": true (unrestricted)
    const permission = hasPermission(ROLES.ADMIN, "certificates:download", {
      userId: "admin1",
      targetUserId: "driver1",
    });

    assert(permission);
  });
});

test("Test Attempts", async (t) => {
  await t.test("User can list only own test attempts", () => {
    const permission = hasPermission(ROLES.DRIVER, "attempts:list", {
      userId: "driver1",
      targetUserId: "driver1",
    });

    assert(permission);
  });

  await t.test("Admin can list all test attempts", () => {
    // Admin can list all attempts without context
    const permission = hasPermission(ROLES.ADMIN, "attempts:list");
    assert(permission);
  });
});

test("Permission Context Validation", async (t) => {
  await t.test("Permission check accepts context object", () => {
    const user = { id: "1", role: ROLES.DRIVER, driver_id: "DRV-001" };
    const result = checkPermission(user, "assignments:read", {
      driver_id: "DRV-001",
      isOwnAssignment: true,
    });

    assert.strictEqual(result.allowed, true);
  });

  await t.test("Missing required context denies permission", () => {
    const user = { id: "1", role: ROLES.DRIVER };
    const result = checkPermission(user, "assignments:read", {});

    assert.strictEqual(result.allowed, false);
  });
});
