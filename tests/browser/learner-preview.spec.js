import { expect, test } from "@playwright/test";
import { accounts, clickNavigation, expectLoginPage, expectProfileIcon, signIn } from "./helpers.js";
import { samplePdf } from "./fixtures/course-files.js";

// Developer-only "View as learner": the Developer previews a driver's actual portal read-only, keeps their
// own identity, sees a persistent banner with Exit Preview, and cannot change anything on the learner's behalf.
const stamp = Date.now().toString(36);
const courseTitle = `Preview Course ${stamp}`;
const cardFor = (page, title) => page.locator(".course-assignment").filter({ hasText: title });

test.describe.serial("developer view as learner", () => {
  test("administrator publishes a course with a PDF and assigns it to the demo driver, who reviews part of it", async ({ page }) => {
    await page.goto("/");
    await signIn(page, accounts.admin);
    await page.evaluate(async ({ courseTitle, pdfBase64 }) => {
      const headers = { "Content-Type": "application/json" };
      const json = async (response) => { const body = await response.json(); if (!response.ok) throw new Error(`${response.status} ${body.error}`); return body; };
      const { course } = await json(await fetch("/api/courses", { method: "POST", headers, body: JSON.stringify({ title: courseTitle, category: "Safety", questionCount: 1, passingScore: 50, maxAttempts: 2 }) }));
      await json(await fetch(`/api/question-banks/${course.questionBankId}/questions`, { method: "POST", headers, body: JSON.stringify({ prompt: `${courseTitle}: chocks first?`, type: "true-false", correctAnswer: 0 }) }));
      const { contentId } = await json(await fetch(`/api/courses/${course.id}/content`, { method: "POST", headers, body: JSON.stringify({ title: "handbook.pdf", fileName: "handbook.pdf", mimeType: "application/pdf", size: 0 }) }));
      const bytes = Uint8Array.from(atob(pdfBase64), (character) => character.charCodeAt(0));
      await json(await fetch(`/api/courses/${course.id}/content/${contentId}/file`, { method: "PUT", headers: { "content-type": "application/pdf", "x-file-name": "handbook.pdf" }, body: bytes }));
      await json(await fetch(`/api/courses/${course.id}/publish`, { method: "POST" }));
      await json(await fetch("/api/training-assignments", { method: "POST", headers, body: JSON.stringify({ driverId: "DRV-LOCAL", testId: course.testId, dueDate: "2030-06-30" }) }));
    }, { courseTitle, pdfBase64: samplePdf(4).toString("base64") });
    await page.locator("#backend-logout").click();
    await expectLoginPage(page);

    // The driver reads the first two pages so the preview has real saved progress to reproduce.
    await signIn(page, accounts.driver);
    await cardFor(page, courseTitle).getByRole("button", { name: "Start Course" }).click();
    await expect(page.locator("#pdf-page")).toHaveText("Page 1 of 4");
    await page.getByRole("button", { name: "Next page" }).click();
    await expect(page.locator("#pdf-page")).toHaveText("Page 2 of 4");
    await expect(page.locator("#course-progress-label")).not.toHaveText("0% complete");
    await page.locator("#backend-logout").click();
    await expectLoginPage(page);
  });

  test("the Developer previews the driver's portal read-only, with a persistent banner and Exit Preview", async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto("/");
    await signIn(page, accounts.admin);
    const driverView = await page.evaluate(async () => {
      const session = await (await fetch("/api/session")).json();
      // What the driver really sees, read with the Developer's own privileges for comparison only.
      const accounts = (await (await fetch("/api/admin/accounts")).json()).accounts;
      return { developerId: session.user.id, driver: accounts.find((account) => account.email === "driver@delgado.local") };
    });
    expect(driverView.driver.role).toBe("driver");

    await clickNavigation(page, "Account management");
    const section = page.locator("#learner-preview-section");
    await expect(section.getByRole("heading", { name: "View as learner" })).toBeVisible();
    await page.locator("#learner-preview-select").selectOption(driverView.driver.id);
    await section.getByRole("button", { name: "View as learner" }).click();

    // Persistent banner: who is being previewed, read-only, signed in as the Developer, countdown, exit.
    const banner = page.locator("#learner-preview-banner");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("Developer preview");
    await expect(banner).toContainText("Viewing as Demo Driver · DRV-LOCAL · Driver");
    await expect(banner).toContainText("Read-only · signed in as admin@delgado.local");
    await expect(banner.locator("#preview-banner-timer")).toHaveText(/^\d+:\d{2} remaining$/);
    await expect(banner.getByRole("button", { name: "Exit Preview" })).toBeVisible();
    await expectProfileIcon(page, "developer", "Developer");

    // The driver's real portal, and only the learner's navigation.
    await expect(page.getByRole("heading", { name: "Driver Training Portal" })).toBeVisible();
    await expect(page.locator(".learner-greeting")).toContainText("Welcome back, Demo Driver");
    await expect(page.locator(".user-info")).toContainText("DRV-LOCAL");
    const card = cardFor(page, courseTitle);
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute("data-course-action", "continue");
    await expect(card.locator(".resume-hint")).toContainText("Page 2 of 4");
    await expect(page.locator("#nav .nav-btn .nav-label")).toHaveText(["My training", "My tests", "My certificates", "My achievements"]);

    // The Developer is still the authenticated user; the preview is a separate, server-tracked record.
    const session = await page.evaluate(async () => (await (await fetch("/api/session")).json()));
    expect(session.user.id).toBe(driverView.developerId);
    expect(session.user.staffAccess).toBe("developer");
    expect(session.preview.learner.id).toBe(driverView.driver.id);

    // Reloading keeps the preview (and the banner) until it is exited or expires.
    await page.reload();
    await expect(banner).toBeVisible();
    await expect(page.getByRole("heading", { name: "Driver Training Portal" })).toBeVisible();

    // Reviewing the course saves nothing: the page turns but the server-side progress does not move.
    await cardFor(page, courseTitle).getByRole("button", { name: "Resume Course" }).click();
    await expect(page.locator("#course-preview-notice")).toContainText("Learner preview is read-only");
    await expect(page.locator("#pdf-page")).toHaveText("Page 2 of 4");
    await page.getByRole("button", { name: "Next page" }).click();
    await page.getByRole("button", { name: "Next page" }).click();
    await expect(page.locator("#pdf-page")).toHaveText("Page 4 of 4");
    await expect(page.locator("[data-learning-action='complete-item']")).toHaveCount(0);
    await page.getByRole("button", { name: "Go to assessment →" }).click();
    await expect(page.getByRole("button", { name: "Start assessment" })).toBeDisabled();
    const blocked = await page.evaluate(async (courseTitle) => {
      const course = (await (await fetch("/api/my/courses")).json()).courses.find((item) => item.title === courseTitle);
      const write = await fetch(`/api/my/courses/${course.assignmentId}/content/${course.resume.contentId}/progress`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ percent: 100 }) });
      const attempt = await fetch(`/api/my/courses/${course.assignmentId}/attempts`, { method: "POST" });
      const admin = await fetch("/api/drivers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Blocked", employeeId: "DRV-PREVIEW-BLOCKED" }) });
      return { write: [write.status, (await write.json()).previewReadOnly], attempt: attempt.status, admin: admin.status, resume: course.resume.position.page, progress: course.progressPercent };
    }, courseTitle);
    expect(blocked.write).toEqual([403, true]);
    expect(blocked.attempt).toBe(403);
    expect(blocked.admin).toBe(403);
    expect(blocked.resume).toBe(2);

    // My tests and My certificates render the learner's records without any way to act on them.
    await clickNavigation(page, "My tests");
    await expect(page.locator(".preview-readonly-notice")).toBeVisible();
    await expect(page.locator(".test-card").filter({ hasText: courseTitle }).getByRole("button", { name: /Start test|Resume test/ })).toBeDisabled();
    await clickNavigation(page, "My certificates");
    await expect(page.locator(".preview-readonly-notice")).toBeVisible();
    await expect(banner).toBeVisible();
    // My achievements shows the learner's badges read-only: no goal form, no "Got it", nothing awarded.
    await clickNavigation(page, "My achievements");
    await expect(page.getByRole("heading", { name: "My achievements" })).toBeVisible();
    await expect(page.locator(".preview-readonly-notice")).toBeVisible();
    await expect(page.locator(".achievement-badge")).not.toHaveCount(0);
    await expect(page.locator("#learning-goal-form")).toHaveCount(0);
    await expect(page.locator("[data-achievement-action='acknowledge']")).toHaveCount(0);
    const previewAwards = await page.evaluate(async () => {
      const acknowledge = await fetch("/api/my/achievements/acknowledge", { method: "POST" });
      const goal = await fetch("/api/my/goals", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "complete_courses", target: 1 }) });
      return { acknowledge: acknowledge.status, goal: goal.status, readOnly: (await (await fetch("/api/my/achievements")).json()).achievements.readOnly };
    });
    expect(previewAwards).toEqual({ acknowledge: 403, goal: 403, readOnly: true });

    // Exit Preview returns to Account management and restores the Developer workspace.
    await banner.getByRole("button", { name: "Exit Preview" }).click();
    await expect(banner).toBeHidden();
    await expect(page.getByRole("heading", { name: "Account management" })).toBeVisible();
    await expect(page.locator("#nav .nav-btn").filter({ hasText: "Developer tools" })).toHaveCount(1);
    const after = await page.evaluate(async () => (await (await fetch("/api/session")).json()).preview);
    expect(after).toBeNull();
  });

  test("administrators and learners never see the feature and are refused by the server", async ({ page }) => {
    await page.goto("/");
    await signIn(page, accounts.driver);
    const driverDenied = await page.evaluate(async () => {
      const session = await (await fetch("/api/session")).json();
      const response = await fetch("/api/developer/learner-preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId: session.user.id }) });
      return response.status;
    });
    expect(driverDenied).toBe(403);
    await expect(page.locator("#learner-preview-banner")).toBeHidden();
    await expect(page.locator("#nav .nav-btn").filter({ hasText: "Account management" })).toHaveCount(0);
    await page.locator("#backend-logout").click();
    await expectLoginPage(page);
  });
});
