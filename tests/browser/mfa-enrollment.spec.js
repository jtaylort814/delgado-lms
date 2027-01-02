import { expect, test } from "@playwright/test";
import { clickNavigation } from "./helpers.js";
import { authenticatorQr } from "../../server/mfa-qr.js";

const employee = { id: "employee", email: "employee@example.invalid", role: "office_employee", officeEmployeeId: "person", staffAccess: "none", displayName: "Employee" };
const developer = { id: "developer", email: "developer@example.invalid", role: "admin", staffAccess: "developer", displayName: "Developer" };

async function mockSession(page, user) {
  await page.route("**/api/health", route => route.fulfill({ json: { ok: true, authMode: "cognito", cognitoMfaEnrollmentEnabled: true } }));
  await page.route("**/api/session", route => route.fulfill({ json: { user, preview: null } }));
}

for (const viewport of [{ width: 1366, height: 900 }, { width: 390, height: 844 }]) {
  test(`employee enrollment handles rejected and accepted codes at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await mockSession(page, employee);
    const qrCode = viewport.width > 1000 ? await authenticatorQr("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", employee.email) : null;
    await page.route("**/api/security/mfa", route => route.fulfill({ json: { enrolled: false, preferred: false, fresh: true } }));
    await page.route("**/api/security/mfa/begin", route => route.fulfill({ json: { secret: "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", qrCode } }));
    await page.route("**/api/security/mfa/confirm", route => {
      const { code } = route.request().postDataJSON();
      return code === "012345"
        ? route.fulfill({ json: { enrolled: true, logoutUrl: "/api/auth/cognito/logout" } })
        : route.fulfill({ status: 400, json: { error: "The authenticator code was not accepted." } });
    });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Office Employee Training Portal" })).toBeVisible();
    await expect(page.locator('#nav [data-view="security-settings"]')).toHaveCount(1);
    await clickNavigation(page, "Security Settings");
    await page.getByRole("button", { name: "Set Up MFA" }).click();
    if (qrCode) await expect(page.locator("#self-mfa-qr")).toBeVisible();
    else await expect(page.locator("#self-mfa-manual")).toHaveAttribute("open", "");
    await page.locator("#self-mfa-code").fill("111111");
    await page.getByRole("button", { name: "Verify and enable MFA" }).click();
    await expect(page.locator("#self-mfa-error")).toContainText("not accepted");
    await expect(page.locator("#self-mfa-code")).toHaveValue("");
    await page.locator("#self-mfa-code").fill("012345");
    await page.getByRole("button", { name: "Verify and enable MFA" }).click();
    await expect(page.locator("#self-mfa-panel")).toContainText("MFA enrolled successfully");
    await expect(page.locator("#self-mfa-key")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Sign in again" })).toHaveAttribute("href", "/api/auth/cognito/logout");
  });
}

test("Developer can see status and send or resend an enrollment invitation", async ({ page }) => {
  let sent = false;
  await mockSession(page, developer);
  const account = { ...employee, displayName: "Employee", roleName: "Office Employee", status: "active", cognitoLinked: true, cognitoManaged: true };
  await page.route("**/api/admin/accounts", route => route.fulfill({ json: { accounts: [{ ...account, mfaInvitedAt: sent ? new Date().toISOString() : null }], cognitoProvisioningEnabled: true, mfaInvitationsEnabled: true } }));
  await page.route("**/api/admin/accounts/invitable", route => route.fulfill({ json: { personnel: [] } }));
  await page.route("**/api/admin/accounts/mailbox", route => route.fulfill({ json: { messages: [], developmentMailbox: false } }));
  await page.route("**/api/admin/account-email-templates", route => route.fulfill({ json: { templates: [] } }));
  await page.route("**/api/admin/accounts/employee/mfa-status", route => route.fulfill({ json: { enrolled: false, preferred: false } }));
  await page.route("**/api/admin/accounts/employee/mfa-invitation", route => { sent = true; return route.fulfill({ json: { sent: true } }); });
  page.on("dialog", dialog => dialog.accept());
  await page.goto("/");
  await expect(page.locator('#nav [data-view="accounts"]')).toHaveCount(1);
  await clickNavigation(page, "Account management");
  const row = page.locator('[data-account-row="employee@example.invalid"]');
  await expect(row.locator("[data-mfa-status]")).toHaveText("Not enrolled");
  await row.getByRole("button", { name: "Send MFA enrollment invitation" }).click();
  await expect(row.getByRole("button", { name: "Resend MFA enrollment invitation" })).toBeVisible();
});
