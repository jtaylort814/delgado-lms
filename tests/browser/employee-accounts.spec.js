import { expect, test } from "@playwright/test";
import { accounts, clickNavigation, expectLoginPage, signIn } from "./helpers.js";

// Development/testing: every personnel record gets an individual login (employee ID + temporary password).
const stamp = Date.now().toString(36).toUpperCase();
const driverId = `DRV-E2E-${stamp}`;
const officeId = `EMP-E2E-${stamp}`;
const courseTitle = `Employee Login Course ${stamp}`;
const otherCourseTitle = `Not Mine ${stamp}`;
const credentials = {};

async function signInWithUsername(page, username, password, expectedHeading) {
  await page.goto("/");
  await expectLoginPage(page);
  await page.fill("#email", username);
  await page.fill("#password", password);
  await page.getByRole("button", { name: "Sign In" }).click();
  if (expectedHeading) await expect(page.getByRole("heading", { name: expectedHeading })).toBeVisible();
}

async function changeTemporaryPassword(page, temporary, next) {
  await expect(page.getByRole("heading", { name: "Set a new password" })).toBeVisible();
  await page.fill("#current-password", temporary);
  await page.fill("#new-password", next);
  await page.fill("#confirm-password", next);
  await page.getByRole("button", { name: "Save new password" }).click();
}

test.describe.serial("individual employee logins", () => {
  test("administrator generates employee logins for existing personnel records and assigns training", async ({ page }) => {
    await page.goto("/");
    await signIn(page, accounts.admin);
    // Existing demo personnel records (created through the normal personnel API, as an administrator would).
    await page.evaluate(async ({ driverId, officeId, courseTitle, otherCourseTitle }) => {
      const headers = { "Content-Type": "application/json" };
      const post = async (url, body) => { const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) }); if (!response.ok) throw new Error(`${url}: ${response.status}`); return response.json(); };
      const { driver } = await post("/api/drivers", { name: "Pat Rivera", employeeId: driverId, truckNumber: "T-42" });
      const { employee } = await post("/api/office-employees", { employeeId: officeId, firstName: "Robin", lastName: "Chen", department: "Safety", email: `robin.chen.${officeId.toLowerCase()}@example.com` });
      for (const [title, assignees] of [[courseTitle, [{ driverId: driver.id }, { officeEmployeeId: employee.id }]], [otherCourseTitle, [{ driverId: "DRV-LOCAL" }]]]) {
        const { course } = await post("/api/courses", { title, category: "Safety", questionCount: 1, passingScore: 50, maxAttempts: 2 });
        await post(`/api/question-banks/${course.questionBankId}/questions`, { prompt: `${title}: chocks first?`, type: "true-false", correctAnswer: 0 });
        await post(`/api/courses/${course.id}/publish`, {});
        for (const assignee of assignees) await post("/api/training-assignments", { ...assignee, testId: course.testId, dueDate: "2030-03-01" });
      }
    }, { driverId, officeId, courseTitle, otherCourseTitle });

    await clickNavigation(page, "Account management");
    await expect(page.locator("#employee-logins-notice")).toBeVisible();
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#provision-employee-logins").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Employee logins" })).toBeVisible();
    await expect(dialog).toContainText("Temporary passwords are displayed once");
    for (const [id, name] of [[driverId, "Pat Rivera"], [officeId, "Robin Chen"]]) {
      const row = dialog.locator(".credentials-table tbody tr").filter({ hasText: id });
      await expect(row).toContainText(name);
      await expect(row.locator(".account-username")).toHaveText(id);
      const password = (await row.locator(".temporary-password").textContent()).trim();
      expect(password.length).toBeGreaterThanOrEqual(12);
      credentials[id] = password;
    }
    expect(credentials[driverId]).not.toBe(credentials[officeId]);
    // The existing demo driver login was reused, not duplicated.
    await expect(dialog.locator(".credentials-table tbody tr").filter({ hasText: "DRV-LOCAL" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(page.locator(".temporary-password")).toHaveCount(0);
    const accountRows = page.locator(".account-table tbody tr");
    await expect(accountRows.filter({ hasText: driverId })).toHaveCount(1);
    await expect(accountRows.filter({ hasText: driverId }).locator(".account-username")).toHaveText(driverId);
    await expect(accountRows.filter({ hasText: driverId })).toContainText("Password change required");
    await expect(accountRows.filter({ hasText: "driver@delgado.local" }).locator(".account-username")).toHaveText("DRV-LOCAL");
    // Credentials never remain in the page after the dialog closes.
    const remainingText = await page.locator("body").textContent();
    expect(Object.values(credentials).some((password) => remainingText.includes(password))).toBe(false);
    await page.locator("#backend-logout").click();
    await expectLoginPage(page);
  });

  test("driver signs in with the employee ID, must replace the temporary password, and sees only their own assigned training", async ({ page }) => {
    await signInWithUsername(page, driverId.toLowerCase(), "wrong-password");
    await expect(page.locator("#toast")).toContainText("incorrect");
    await signInWithUsername(page, driverId.toLowerCase(), credentials[driverId]);
    await expect(page.getByRole("heading", { name: "Set a new password" })).toBeVisible();
    await expect(page.locator("#main")).toContainText(driverId);
    // The portal API is locked until the temporary password is replaced.
    expect(await page.evaluate(async () => (await fetch("/api/my/courses")).status)).toBe(403);
    await changeTemporaryPassword(page, credentials[driverId], "short");
    await expect(page.locator("#password-change-error")).toContainText("12 characters");
    const newPassword = `Pat-Rivera-${stamp}-Secure1!`;
    await changeTemporaryPassword(page, credentials[driverId], newPassword);
    await expect(page.getByRole("heading", { name: "Driver Training Portal" })).toBeVisible();
    await expect(page.locator(".user-info")).toContainText(driverId);

    // Synchronized with the administrator's assignment; other employees' training is invisible.
    const card = page.locator(".course-assignment").filter({ hasText: courseTitle });
    await expect(card).toBeVisible();
    await expect(card.getByRole("button", { name: "Start Course" })).toBeVisible();
    await expect(page.locator(".course-assignment").filter({ hasText: otherCourseTitle })).toHaveCount(0);
    await expect(page.locator(".stat-card").filter({ hasText: "Assigned Courses" }).locator(".stat-value")).toHaveText("1");
    const isolation = await page.evaluate(async () => {
      const [mine, drivers, assignments, accounts] = await Promise.all([fetch("/api/my/courses"), fetch("/api/drivers"), fetch("/api/training-assignments"), fetch("/api/admin/accounts")]);
      return { mine: (await mine.json()).courses.length, drivers: drivers.status, assignments: assignments.status, accounts: accounts.status };
    });
    expect(isolation).toEqual({ mine: 1, drivers: 403, assignments: 403, accounts: 403 });
    await clickNavigation(page, "My tests");
    await expect(page.locator(".test-card").filter({ hasText: courseTitle })).toBeVisible();
    await expect(page.locator(".test-card").filter({ hasText: otherCourseTitle })).toHaveCount(0);
    await page.locator("#backend-logout").click();
    await expectLoginPage(page);

    // The temporary password is dead; the chosen password goes straight to the portal.
    await signInWithUsername(page, driverId, credentials[driverId]);
    await expect(page.locator("#toast")).toContainText("incorrect");
    await signInWithUsername(page, driverId, newPassword, "Driver Training Portal");
    credentials[`${driverId}:current`] = newPassword;
    await page.locator("#backend-logout").click();
    await expectLoginPage(page);
  });

  test("office employee signs in with the employee ID and the office portal shows the administrator's assignment", async ({ page }) => {
    await signInWithUsername(page, officeId, credentials[officeId]);
    const newPassword = `Robin-Chen-${stamp}-Secure1!`;
    await changeTemporaryPassword(page, credentials[officeId], newPassword);
    await expect(page.getByRole("heading", { name: "Office Employee Training Portal" })).toBeVisible();
    await expect(page.locator(".user-info")).toContainText(officeId);
    await expect(page.locator(".user-info")).toContainText("Safety");
    const card = page.locator(".course-assignment").filter({ hasText: courseTitle });
    await expect(card).toBeVisible();
    await expect(page.locator(".course-assignment").filter({ hasText: otherCourseTitle })).toHaveCount(0);
    // Complete the course from the portal and confirm the administrator sees the completion.
    await card.getByRole("button", { name: "Start Course" }).click();
    await page.locator(".course-viewer-layout .content-list button").filter({ hasText: "Assessment" }).click();
    await page.getByRole("button", { name: "Start assessment" }).click();
    await page.locator("#course-assessment-form .quiz-question").first().getByLabel("True", { exact: true }).check();
    await page.getByRole("button", { name: "Submit assessment" }).click();
    await expect(page.getByRole("heading", { name: "Passed" })).toBeVisible();
    await clickNavigation(page, "My certificates");
    await expect(page.locator(".certificate").filter({ hasText: courseTitle })).toContainText("Robin Chen");
    await page.locator("#backend-logout").click();
    await expectLoginPage(page);

    await signIn(page, accounts.admin);
    await clickNavigation(page, "Assignments");
    const row = page.locator(".assignment-table tbody tr").filter({ hasText: officeId });
    await expect(row).toContainText("Completed");
    await expect(row).toContainText("100%");
    await page.locator("#backend-logout").click();
    await expectLoginPage(page);
  });

  test("administrator issues a new temporary password, which replaces the employee's password and forces another change", async ({ page }) => {
    await page.goto("/");
    await signIn(page, accounts.admin);
    await clickNavigation(page, "Account management");
    const row = page.locator(".account-table tbody tr").filter({ hasText: driverId });
    page.once("dialog", (dialog) => dialog.accept());
    await row.getByRole("button", { name: "Issue temporary password" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Temporary password issued" })).toBeVisible();
    await expect(dialog.locator(".account-username")).toHaveText(driverId);
    const temporary = (await dialog.locator("#issued-temporary-password").textContent()).trim();
    expect(temporary.length).toBeGreaterThanOrEqual(12);
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(page.locator(".temporary-password")).toHaveCount(0);
    expect((await page.locator("body").textContent()).includes(temporary)).toBe(false);
    await expect(page.locator(".account-table tbody tr").filter({ hasText: driverId })).toContainText("Password change required");
    await page.locator("#backend-logout").click();
    await expectLoginPage(page);

    await signInWithUsername(page, driverId, credentials[`${driverId}:current`]);
    await expect(page.locator("#toast")).toContainText("incorrect");
    await signInWithUsername(page, driverId, temporary);
    await changeTemporaryPassword(page, temporary, `Pat-Rivera-${stamp}-Again1!`);
    await expect(page.getByRole("heading", { name: "Driver Training Portal" })).toBeVisible();
    await page.locator("#backend-logout").click();
    await expectLoginPage(page);
    // Pre-existing demo accounts keep working.
    await signIn(page, accounts.admin);
    await expect(page.getByRole("heading", { name: "Developer Dashboard" })).toBeVisible();
  });
});
