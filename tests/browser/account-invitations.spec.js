import { expect, test } from "@playwright/test";
import { accounts, clickNavigation, expectLoginPage, signIn } from "./helpers.js";

// The local test database persists between runs, so every invited address is unique per run.
const stamp = Date.now().toString(36);
const strongPassword = `Activated-Driver-${stamp}-2027!`;

async function openAccountManagement(page) {
  await clickNavigation(page, "Account management");
  await expect(page.getByRole("heading", { name: "Account management" })).toBeVisible();
  await expect(page.locator("#account-table table")).toBeVisible();
}

function accountRow(page, email) {
  return page.locator(`tr[data-account-row="${email}"]`);
}

test.describe.serial("email invitation account provisioning", () => {
  const driverEmail = `casey.${stamp}@example.com`;
  const driverId = `DRV-${stamp.toUpperCase()}`;
  const officeEmail = `pat.${stamp}@example.com`;
  const officeId = `OFF-${stamp.toUpperCase()}`;
  let activationLink;

  test("Add Driver form sends an invitation; recipient activates with own password and lands in the driver portal", async ({ page, browser }) => {
    await page.goto("/");
    await signIn(page, accounts.admin);
    await clickNavigation(page, "Drivers");
    await page.locator("#main").getByRole("button", { name: "Add driver" }).click();
    await page.getByLabel("Full name").fill("Casey Invited");
    await page.getByLabel("Employee ID").fill(driverId);
    await page.getByLabel("Email address").fill(driverEmail);
    await page.getByLabel("Phone number").fill("5555550123");
    await page.getByLabel("Send account invitation").check();
    await page.locator("#driver-form").getByRole("button", { name: "Add driver" }).click();

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Invitation sent" })).toBeVisible();
    await expect(dialog).toContainText(`${driverEmail} has been invited as Driver`);
    await expect(dialog).toContainText("expires in 24 hours");
    activationLink = await dialog.locator("#invitation-link").inputValue();
    expect(activationLink).toContain("?activate=");
    await dialog.getByRole("button", { name: "Done" }).click();

    // Account management shows the pending invitation with its invitation date.
    await openAccountManagement(page);
    const row = accountRow(page, driverEmail);
    await expect(row).toContainText("Invitation pending");
    await expect(row).toContainText("Casey Invited");
    await expect(row.locator("td").nth(3)).not.toHaveText("—");
    await expect(row.getByRole("button", { name: "Resend invitation" })).toBeVisible();
    await expect(row.getByRole("button", { name: "Revoke invitation" })).toBeVisible();
    // The development mailbox shows the simulated email with the same link.
    await expect(page.locator("#account-mailbox")).toContainText(driverEmail);

    // The recipient opens the link in their own browser.
    const recipientContext = await browser.newContext();
    const recipient = await recipientContext.newPage();
    await recipient.goto(activationLink);
    await expect(recipient.getByRole("heading", { name: "Activate your account" })).toBeVisible();
    await expect(recipient.locator("#activation-email")).toHaveValue(driverEmail);
    await recipient.locator("#activation-password").fill("weak");
    await recipient.locator("#activation-confirm").fill("weak");
    await recipient.getByRole("button", { name: "Activate Account" }).click();
    await expect(recipient.locator("#activation-error")).toContainText("Password does not meet requirements");
    await recipient.locator("#activation-password").fill(strongPassword);
    await recipient.locator("#activation-confirm").fill(strongPassword);
    await recipient.getByRole("button", { name: "Activate Account" }).click();
    await expect(recipient.getByRole("heading", { name: "Driver Training Portal" })).toBeVisible();
    expect(recipient.url()).not.toContain("activate=");
    await expect(recipient.locator("#nav .nav-label", { hasText: "Question bank" })).toHaveCount(0);

    // The link is single-use, and the email address is the username.
    await recipient.locator("#backend-logout").click();
    await expectLoginPage(recipient);
    await recipient.goto(activationLink);
    await expect(recipient.getByRole("alert")).toContainText("already been used");
    await recipient.getByRole("link", { name: "Back to sign in" }).click();
    await signIn(recipient, { email: driverEmail, password: strongPassword, heading: "Driver Training Portal" });
    await recipientContext.close();

    // The administrator now sees activation and last-login dates.
    await openAccountManagement(page);
    await expect(accountRow(page, driverEmail)).toContainText("Active");
    await expect(accountRow(page, driverEmail).locator("td").nth(4)).not.toHaveText("—");
    await expect(accountRow(page, driverEmail).locator("td").nth(5)).not.toHaveText("—");
    await clickNavigation(page, "Audit log");
    await expect(page.locator("#audit-event-table")).toContainText("Account invitation sent");
    await expect(page.locator("#audit-event-table")).toContainText("Account activated");
  });

  test("administrators invite existing personnel in bulk and manage invitations and account status", async ({ page }) => {
    await page.goto("/");
    await signIn(page, accounts.admin);
    // Existing personnel records on the server (no accounts yet).
    const created = await page.evaluate(async ({ officeId, officeEmail, stamp }) => {
      const office = await fetch("/api/office-employees", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ employeeId: officeId, firstName: "Pat", lastName: "Invited", email: officeEmail })
      });
      const driver = await fetch("/api/drivers", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Bulk Driver", employeeId: `DRV-B${stamp.toUpperCase()}`, email: `bulk.${stamp}@example.com` })
      });
      return [office.status, driver.status];
    }, { officeId, officeEmail, stamp });
    expect(created).toEqual([201, 201]);

    await openAccountManagement(page);
    await expect(page.locator("#invitable-list")).toContainText(officeEmail);
    await page.getByRole("button", { name: "Invite personnel" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("#bulk-invite-search").fill(stamp);
    await dialog.locator("#bulk-invite-select-all").check();
    page.once("dialog", (confirm) => confirm.accept());
    await dialog.getByRole("button", { name: "Send invitations" }).click();
    await expect(dialog.getByRole("heading", { name: "Invitation summary" })).toBeVisible();
    await expect(dialog.locator(".metric").first()).toContainText("2");
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(accountRow(page, officeEmail)).toContainText("Invitation pending");
    await expect(accountRow(page, `bulk.${stamp}@example.com`)).toContainText("Invitation pending");
    await expect(page.locator("#invitable-list")).not.toContainText(officeEmail);

    // Revoke, resend, suspend, reactivate.
    page.once("dialog", (confirm) => confirm.accept());
    await accountRow(page, officeEmail).getByRole("button", { name: "Revoke invitation" }).click();
    await expect(accountRow(page, officeEmail)).toContainText("Invitation revoked");
    await accountRow(page, officeEmail).getByRole("button", { name: "Resend invitation" }).click();
    await expect(page.getByRole("dialog").getByRole("heading", { name: "Invitation re-sent" })).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
    await expect(accountRow(page, officeEmail)).toContainText("Invitation pending");

    await accountRow(page, driverEmail).getByRole("button", { name: "Suspend account" }).click();
    await page.getByLabel("Reason").fill("Left the company");
    await page.getByRole("dialog").getByRole("button", { name: "Suspend account" }).click();
    await expect(accountRow(page, driverEmail)).toContainText("Suspended");
    await expect(accountRow(page, driverEmail)).toContainText("Left the company");
    const suspendedLogin = await page.evaluate(async ({ email, password }) => {
      const response = await fetch("/api/auth/local", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) });
      return response.status;
    }, { email: driverEmail, password: strongPassword });
    expect(suspendedLogin).toBe(403);
    await accountRow(page, driverEmail).getByRole("button", { name: "Reactivate account" }).click();
    await expect(accountRow(page, driverEmail)).toContainText("Active");
    // Administrators cannot suspend themselves.
    await expect(accountRow(page, accounts.admin.email).getByRole("button", { name: "Suspend account" })).toHaveCount(0);
    await page.locator("#account-status-filter").selectOption("invited");
    await expect(accountRow(page, driverEmail)).toHaveCount(0);
    await expect(accountRow(page, officeEmail)).toHaveCount(1);
  });

  test("password resets: administrator-issued and self-service Forgot Password links", async ({ page, browser }) => {
    await page.goto("/");
    await signIn(page, accounts.admin);
    await openAccountManagement(page);
    page.once("dialog", (confirm) => confirm.accept());
    await accountRow(page, driverEmail).getByRole("button", { name: "Reset password" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Password reset issued" })).toBeVisible();
    const adminResetLink = await dialog.locator("#reset-link").inputValue();
    expect(adminResetLink).toContain("?resetToken=");
    await dialog.getByRole("button", { name: "Done" }).click();

    const adminIssued = `Admin-Reset-${stamp}-2027!`;
    const recipientContext = await browser.newContext();
    const recipient = await recipientContext.newPage();
    await recipient.goto(adminResetLink);
    await expect(recipient.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
    await recipient.locator("#new-password").fill(adminIssued);
    await recipient.locator("#confirm-password").fill(adminIssued);
    await recipient.getByRole("button", { name: "Reset Password" }).click();
    await expectLoginPage(recipient);
    await signIn(recipient, { email: driverEmail, password: adminIssued, heading: "Driver Training Portal" });
    await recipient.locator("#backend-logout").click();
    await expectLoginPage(recipient);

    // Self-service: Forgot Password link on the login page.
    await recipient.getByRole("link", { name: "Forgot your password?" }).click();
    await expect(recipient.getByRole("heading", { name: "Reset Your Password" })).toBeVisible();
    await recipient.locator("#forgot-email").fill(driverEmail);
    await recipient.getByRole("button", { name: "Send Reset Link" }).click();
    await expect(recipient.locator("#forgot-step-2")).toBeVisible();
    const selfLink = await recipient.locator("#forgot-dev-reset-link").getAttribute("href");
    const selfService = `Self-Reset-${stamp}-2027!`;
    await recipient.goto(selfLink);
    await recipient.locator("#new-password").fill(selfService);
    await recipient.locator("#confirm-password").fill(selfService);
    await recipient.getByRole("button", { name: "Reset Password" }).click();
    await expectLoginPage(recipient);
    await recipient.goto(selfLink);
    await recipient.locator("#new-password").fill(selfService);
    await recipient.locator("#confirm-password").fill(selfService);
    await recipient.getByRole("button", { name: "Reset Password" }).click();
    await expect(recipient.locator("#reset-error")).toContainText("not valid or has already been used");
    await recipient.getByRole("link", { name: "Back to sign in" }).click();
    await signIn(recipient, { email: driverEmail, password: selfService, heading: "Driver Training Portal" });
    await recipientContext.close();
  });

  test("administrators customize the invitation email template", async ({ page }) => {
    await page.goto("/");
    await signIn(page, accounts.admin);
    await openAccountManagement(page);
    const form = page.locator('.account-template-form[data-template-key="invitation"]');
    await expect(form).toBeVisible();
    await form.locator('input[name="subject"]').fill(`Welcome to {{companyName}} (${stamp})`);
    await form.getByRole("button", { name: "Preview" }).click();
    await expect(page.getByRole("dialog")).toContainText(`Welcome to Delgado Logistics (${stamp})`);
    await expect(page.getByRole("dialog")).toContainText("?activate=");
    await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
    await form.getByRole("button", { name: /Save account invitation template/ }).click();
    await expect(page.locator("#toast")).toContainText("Email template saved.");
    await openAccountManagement(page);
    await expect(page.locator('.account-template-form[data-template-key="invitation"] input[name="subject"]')).toHaveValue(`Welcome to {{companyName}} (${stamp})`);
    // Audit trail records account-management activity.
    await clickNavigation(page, "Audit log");
    await expect(page.locator("#audit-event-table")).toContainText("Account email template modified");
    await expect(page.locator("#audit-event-table")).toContainText("Account suspended");
  });
});
