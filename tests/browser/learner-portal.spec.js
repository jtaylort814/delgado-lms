import { expect, test } from "@playwright/test";
import { accounts, expectLoginPage, signIn } from "./helpers.js";
import { samplePdf } from "./fixtures/course-files.js";

// The test database persists between runs, so every record created here carries a unique stamp.
const stamp = Date.now().toString(36);
const handbookTitle = `Resume Handbook ${stamp}`;
const overdueTitle = `Overdue Check ${stamp}`;
// Local calendar dates, matching how the browser works out "due in N days" on the same machine.
const isoDate = (offsetDays) => {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};

const cardFor = (page, title) => page.locator(".course-assignment").filter({ hasText: title });

test.describe.serial("learner portal (driver / office employee experience)", () => {
  test("administrator publishes a four-page handbook course and an overdue course for the driver", async ({ page }) => {
    await page.goto("/");
    await signIn(page, accounts.admin);
    const created = await page.evaluate(async ({ handbookTitle, overdueTitle, pdfBase64, dueSoon, pastDue }) => {
      const headers = { "Content-Type": "application/json" };
      const json = async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(`${response.status} ${body.error}`);
        return body;
      };
      // Handbook: configured duration, one required four-page PDF, due in three days.
      const { course: handbook } = await json(await fetch("/api/courses", { method: "POST", headers, body: JSON.stringify({
        title: handbookTitle, category: "Safety", description: "Company driver handbook.", durationMinutes: 35, questionCount: 1, passingScore: 50, maxAttempts: 2
      }) }));
      await json(await fetch(`/api/question-banks/${handbook.questionBankId}/questions`, { method: "POST", headers, body: JSON.stringify({ prompt: `${handbookTitle}: seat belts are required.`, type: "true-false", correctAnswer: 0 }) }));
      const { contentId } = await json(await fetch(`/api/courses/${handbook.id}/content`, { method: "POST", headers, body: JSON.stringify({ title: "handbook.pdf", fileName: "handbook.pdf", mimeType: "application/pdf", size: 0 }) }));
      const bytes = Uint8Array.from(atob(pdfBase64), (character) => character.charCodeAt(0));
      await json(await fetch(`/api/courses/${handbook.id}/content/${contentId}/file`, { method: "PUT", headers: { "content-type": "application/pdf", "x-file-name": "handbook.pdf" }, body: bytes }));
      await json(await fetch(`/api/courses/${handbook.id}/publish`, { method: "POST" }));
      await json(await fetch("/api/training-assignments", { method: "POST", headers, body: JSON.stringify({ driverId: "DRV-LOCAL", testId: handbook.testId, dueDate: dueSoon }) }));
      // Overdue: no training material, assessment only, due date already passed.
      const { course: overdue } = await json(await fetch("/api/courses", { method: "POST", headers, body: JSON.stringify({
        title: overdueTitle, category: "Compliance", durationMinutes: 5, questionCount: 1, passingScore: 50, maxAttempts: 1, requireUploads: false, randomizeAnswers: false
      }) }));
      await json(await fetch(`/api/question-banks/${overdue.questionBankId}/questions`, { method: "POST", headers, body: JSON.stringify({ prompt: `${overdueTitle}: logs must be current.`, type: "true-false", correctAnswer: 0 }) }));
      await json(await fetch(`/api/courses/${overdue.id}/publish`, { method: "POST" }));
      await json(await fetch("/api/training-assignments", { method: "POST", headers, body: JSON.stringify({ driverId: "DRV-LOCAL", testId: overdue.testId, dueDate: pastDue }) }));
      return { handbookTestId: handbook.testId, overdueTestId: overdue.testId };
    }, { handbookTitle, overdueTitle, pdfBase64: samplePdf(4).toString("base64"), dueSoon: isoDate(3), pastDue: isoDate(-2) });
    expect(created.handbookTestId).toBeTruthy();
    await page.locator("#backend-logout").click();
    await expectLoginPage(page);
  });

  test("driver dashboard shows real completion data, groups overdue and due-soon work, and resumes a course at the saved page", async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto("/");
    await signIn(page, accounts.driver);

    // Everything on the page is derived from the driver's own assignments.
    const mine = await page.evaluate(async () => (await (await fetch("/api/my/courses")).json()).courses);
    const completedCount = mine.filter((course) => course.status === "Completed").length;
    const expectedPercent = mine.length ? Math.round(completedCount / mine.length * 100) : 0;
    await expect(page.locator(".learner-greeting")).toContainText("Welcome back, Demo Driver");
    await expect(page.locator(".user-info")).toContainText("DRV-LOCAL");
    const ring = page.locator(".learner-overview .completion-ring");
    await expect(ring).toHaveAttribute("aria-label", `Overall training completion: ${expectedPercent}% complete`);
    await expect(ring.locator(".ring-text strong")).toHaveText(`${expectedPercent}%`);
    await expect(page.locator(".overview-ring-caption")).toHaveText(`${completedCount} course${completedCount === 1 ? "" : "s"} completed of ${mine.length} assigned`);
    await expect(page.locator(".stat-card")).toHaveCount(4);
    await expect(page.locator(".stat-card").filter({ hasText: "Assigned Courses" }).locator(".stat-value")).toHaveText(String(mine.length));
    await expect(page.locator(".stat-card").filter({ hasText: "Due This Week" }).locator(".stat-value")).toHaveText(String(mine.filter((course) => course.status === "Open" && !course.overdue && course.dueDate >= isoDate(0) && course.dueDate <= isoDate(7)).length));
    await expect(page.locator(".stat-card").filter({ hasText: "Certificates" }).locator(".stat-value")).toHaveText(String(completedCount));

    // Overdue and due-soon assignments are labelled with text and a glyph, never colour alone.
    const overdueCard = cardFor(page, overdueTitle);
    await expect(overdueCard).toHaveAttribute("data-course-group", "overdue");
    await expect(overdueCard.locator(".badge")).toHaveText("Overdue");
    await expect(overdueCard.locator(".fact.due")).toContainText(/Overdue by \d+ days?/);
    expect(await overdueCard.locator(".badge").evaluate((badge) => getComputedStyle(badge, "::before").content)).toMatch(/!/);
    const handbookCard = cardFor(page, handbookTitle);
    await expect(handbookCard).toHaveAttribute("data-course-group", "due-soon");
    await expect(handbookCard.locator(".badge")).toHaveText("Not started");
    await expect(handbookCard.locator(".fact.due")).toContainText("Due in 3 days");
    await expect(handbookCard.locator(".fact.duration")).toHaveText("Est. 35 min");
    await expect(handbookCard).toContainText("0% complete");
    await expect(handbookCard.locator(".completion-ring")).toHaveAttribute("aria-label", `${handbookTitle} progress: 0% complete`);
    await expect(page.locator(".learner-reminders")).toContainText(`${overdueTitle} was due`);
    await expect(page.locator(".learner-reminders")).toContainText(`${handbookTitle} is due in 3 days`);

    // Filter chips narrow the list without reloading anything.
    const chips = page.locator(".course-filters .filter-chip");
    await expect(chips.filter({ hasText: "All" })).toHaveAttribute("aria-pressed", "true");
    await chips.filter({ hasText: "Overdue" }).click();
    await expect(overdueCard).toBeVisible();
    await expect(handbookCard).toBeHidden();
    await chips.filter({ hasText: "Due soon" }).click();
    await expect(handbookCard).toBeVisible();
    await expect(overdueCard).toBeHidden();
    await chips.filter({ hasText: "All" }).click();
    await expect(overdueCard).toBeVisible();
    await expect(handbookCard).toBeVisible();

    // Start the handbook, read to page 2 of 4, and leave: the saved position becomes the resume point.
    await handbookCard.getByRole("button", { name: "Start Course" }).click();
    await expect(page.getByRole("heading", { level: 1, name: handbookTitle })).toBeVisible();
    await expect(page.locator("#course-viewer-meta")).toContainText("Est. 35 min");
    await expect(page.locator("#outline-head")).toContainText("0 of 2 steps complete");
    await expect(page.locator("#pdf-page")).toHaveText("Page 1 of 4");
    await page.getByRole("button", { name: "Next page" }).click();
    await expect(page.locator("#pdf-page")).toHaveText("Page 2 of 4");
    await expect(page.locator("#course-progress-label")).toHaveText("25% complete");
    await page.locator(".course-viewer-title").getByRole("button", { name: "Back to my training" }).click();
    await expect(page.getByRole("heading", { name: accounts.driver.heading })).toBeVisible();
    await expect(handbookCard.locator(".badge")).toHaveText("In progress");
    await expect(handbookCard.locator(".resume-hint")).toHaveText("Resume at Page 2 of 4 · handbook.pdf");
    const resumeCard = page.locator(".resume-card");
    await expect(resumeCard).toContainText(handbookTitle);
    await expect(resumeCard).toContainText("Resume at Page 2 of 4 · handbook.pdf");
    await expect(resumeCard.getByRole("button", { name: "Resume Course" })).toBeVisible();

    // The position is stored on the server, survives a reload, and Resume Course opens exactly there.
    const stored = await page.evaluate(async (title) => (await (await fetch("/api/my/courses")).json()).courses.find((course) => course.title === title).resume, handbookTitle);
    expect(stored.position).toEqual({ page: 2, pageCount: 4 });
    expect(stored.title).toBe("handbook.pdf");
    await page.reload();
    await expect(page.getByRole("heading", { name: accounts.driver.heading })).toBeVisible();
    await handbookCard.getByRole("button", { name: "Resume Course" }).click();
    await expect(page.locator("#pdf-page")).toHaveText("Page 2 of 4");
    await expect(page.locator("#toast")).toContainText("Resumed at Page 2 of 4 · handbook.pdf");
    await page.locator(".course-viewer-title").getByRole("button", { name: "Back to my training" }).click();

    // Completing the overdue assessment moves it into the training history with its recorded score.
    const outcome = await page.evaluate(async (title) => {
      const { courses } = await (await fetch("/api/my/courses")).json();
      const mine = courses.find((course) => course.title === title);
      const { attempt } = await (await fetch(`/api/my/courses/${mine.assignmentId}/attempts`, { method: "POST" })).json();
      const answers = Object.fromEntries(attempt.questions.map((question) => [question.id, 0]));
      const response = await fetch(`/api/my/courses/${mine.assignmentId}/attempts/${attempt.id}/submit`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ answers }) });
      return (await response.json()).course?.status;
    }, overdueTitle);
    expect(outcome).toBe("Completed");
    await page.reload();
    await expect(page.getByRole("heading", { name: accounts.driver.heading })).toBeVisible();
    await expect(overdueCard).toHaveAttribute("data-course-group", "completed");
    await expect(overdueCard.locator(".badge")).toHaveText("Completed");
    const historyItem = page.locator(".training-history-item").filter({ hasText: overdueTitle });
    await expect(historyItem).toHaveCount(1);
    await expect(historyItem).toContainText("Completed");
    await expect(historyItem).toContainText("Score 100%");
    await expect(page.locator(".learner-reminders")).not.toContainText(overdueTitle);
    await page.locator("#backend-logout").click();
    await expectLoginPage(page);
  });

  test("phone: participants get a bottom tab bar that navigates, never overflows, and stays out of the admin workspace", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await signIn(page, accounts.driver);
    const bar = page.locator("#mobile-nav");
    await expect(bar).toBeVisible();
    const items = bar.locator(".mobile-nav-item");
    await expect(items).toHaveText(["📚My training", "📝My tests", "🏆My certificates", "🏅My achievements"]);
    await expect(items.filter({ hasText: "My training" })).toHaveAttribute("aria-current", "page");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const geometry = await bar.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return { position: getComputedStyle(element).position, bottom: Math.round(box.bottom), width: Math.round(box.width), itemHeight: Math.min(...[...element.querySelectorAll(".mobile-nav-item")].map((item) => item.getBoundingClientRect().height)) };
    });
    expect(geometry.position).toBe("fixed");
    expect(geometry.bottom).toBe(844);
    expect(geometry.width).toBe(390);
    expect(geometry.itemHeight).toBeGreaterThanOrEqual(44);

    // The page content (including the footer) is never hidden behind the bar.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const clearance = await page.evaluate(() => Math.round(document.querySelector("#mobile-nav").getBoundingClientRect().top - document.querySelector("footer").getBoundingClientRect().bottom));
    expect(clearance).toBeGreaterThanOrEqual(0);

    // Tabs navigate and reflect the current destination; the dropdown menu keeps working alongside them.
    await items.filter({ hasText: "My certificates" }).click();
    await expect(page.getByRole("heading", { name: "My certificates" })).toBeVisible();
    await expect(items.filter({ hasText: "My certificates" })).toHaveAttribute("aria-current", "page");
    await expect(items.filter({ hasText: "My training" })).not.toHaveAttribute("aria-current", "page");
    await page.locator("#nav-toggle").click();
    await page.locator("#dropdown-nav").getByRole("button", { name: "My tests" }).click();
    await expect(page.getByRole("heading", { name: "My tests" })).toBeVisible();
    await expect(items.filter({ hasText: "My tests" })).toHaveAttribute("aria-current", "page");

    // Desktop widths use the sidebar instead; signing out removes the bar entirely.
    await page.setViewportSize({ width: 1366, height: 900 });
    await expect(bar).toBeHidden();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(bar).toBeVisible();
    await page.locator("#backend-logout").click();
    await expectLoginPage(page);
    await expect(bar).toBeHidden();
    expect(await bar.locator(".mobile-nav-item").count()).toBe(0);

    // Administrators keep the dropdown only.
    await signIn(page, accounts.admin);
    await expect(bar).toBeHidden();
    await expect(page.locator("#nav-toggle")).toBeVisible();
  });
});
