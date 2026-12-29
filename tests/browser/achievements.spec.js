import { expect, test } from "@playwright/test";
import { accounts, clickNavigation, expectLoginPage, signIn } from "./helpers.js";

// Learner gamification: a staff-published monthly challenge, the driver's achievements page, a personal
// goal, and the brief celebration after a verified completion. The test database persists between runs, so
// every record created here carries a unique stamp and assertions never depend on a fresh database.
const stamp = Date.now().toString(36);
const courseTitle = `Achievement Course ${stamp}`;
const challengeTitle = `Learning Challenge ${stamp}`;
// A per-run course category keeps the challenge and goal independent of completions from other specs or runs.
const category = `Focus ${stamp}`;
const month = (() => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
})();

test.describe.serial("learner achievements", () => {
  test("administrator publishes a course for the driver and schedules this month's challenge", async ({ page }) => {
    await page.goto("/");
    await signIn(page, accounts.admin);
    const created = await page.evaluate(async ({ courseTitle, category }) => {
      const headers = { "Content-Type": "application/json" };
      const json = async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(`${response.status} ${body.error}`);
        return body;
      };
      const { course } = await json(await fetch("/api/courses", { method: "POST", headers, body: JSON.stringify({
        title: courseTitle, category, questionCount: 1, passingScore: 50, maxAttempts: 2, requireUploads: false, randomizeAnswers: false
      }) }));
      await json(await fetch(`/api/question-banks/${course.questionBankId}/questions`, { method: "POST", headers, body: JSON.stringify({ prompt: `${courseTitle}: pre-trip inspections are required daily.`, type: "true-false", correctAnswer: 0 }) }));
      await json(await fetch(`/api/courses/${course.id}/publish`, { method: "POST" }));
      await json(await fetch("/api/training-assignments", { method: "POST", headers, body: JSON.stringify({ driverId: "DRV-LOCAL", testId: course.testId, dueDate: "2035-12-31" }) }));
      return course.id;
    }, { courseTitle, category });
    expect(created).toBeTruthy();

    // The Monthly challenges page: role-appropriate criteria, published through the form.
    await clickNavigation(page, "Monthly challenges");
    await expect(page.getByRole("heading", { name: "Monthly challenges" })).toBeVisible();
    const form = page.locator("#challenge-form");
    await form.locator("#challenge-title").fill(challengeTitle);
    await form.locator("#challenge-month").fill(month);
    await form.locator("#challenge-audience").selectOption("Drivers");
    await form.locator("#challenge-rule").selectOption("category_completions");
    await form.locator("#challenge-category").fill(category);
    await form.locator("#challenge-target").fill("1");
    await form.locator("#challenge-description").fill("Complete and pass one assigned course this month.");
    await form.getByRole("button", { name: "Publish challenge" }).click();
    await expect(page.locator("#toast")).toContainText(`Challenge "${challengeTitle}" published.`);
    const row = page.locator(".challenge-table tr").filter({ hasText: challengeTitle });
    await expect(row).toContainText("Drivers");
    await expect(row).toContainText(`Complete and pass 1 ${category} course`);
    await expect(row.locator(".badge")).toHaveText("✓ Active");
    await page.locator("#backend-logout").click();
    await expectLoginPage(page);
  });

  test("driver sees progress toward the next badge, sets a goal, completes the course, and is briefly congratulated", async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto("/");
    await signIn(page, accounts.driver);

    // Dashboard strip: badge count and the next achievement, computed from the driver's own record.
    const api = await page.evaluate(async () => (await (await fetch("/api/my/achievements")).json()).achievements);
    const strip = page.locator(".achievement-strip");
    await expect(strip).toBeVisible();
    await expect(strip).toContainText(`${api.summary.earned} badge${api.summary.earned === 1 ? "" : "s"} earned of ${api.summary.total}`);
    if (api.nextUp[0]) {
      await expect(strip).toContainText(api.nextUp[0].title);
      await expect(strip.locator("[role='progressbar']")).toHaveAttribute("aria-valuenow", String(api.nextUp[0].progress.percent));
    }
    await expect(page.locator(".stat-card")).toHaveCount(4);

    // My achievements: every badge is labelled Earned / Locked in text with its criteria; dates on earned ones.
    await strip.getByRole("button", { name: "View my achievements" }).click();
    await expect(page.getByRole("heading", { name: "My achievements" })).toBeVisible();
    await expect(page.locator("#achievement-badge-grid .achievement-badge")).toHaveCount(api.badges.length);
    for (const badge of api.badges.slice(0, 4)) {
      const card = page.locator(`.achievement-badge[data-badge-key="${badge.key}"]`).last();
      await expect(card.locator(".badge-state")).toHaveText(badge.earned ? /Earned|New/ : "🔒 Locked");
      await expect(card).toContainText(badge.criteria);
      if (badge.earned) await expect(card.locator(".badge-date")).toContainText("Earned");
      else await expect(card.locator("[role='progressbar']")).toHaveAttribute("aria-valuenow", String(badge.progress.percent));
    }
    await expect(page.locator(".milestone")).toHaveCount(4);
    const challengeCard = page.locator(".challenge-card").filter({ hasText: challengeTitle });
    await expect(challengeCard).toHaveAttribute("data-challenge-state", "open");
    await expect(challengeCard).toContainText(`Complete and pass 1 ${category} course`);

    // Badge filter chips only show/hide cards.
    await page.locator("[data-badge-filter='locked']").click();
    await expect(page.locator("#achievement-badge-grid .achievement-badge:visible")).toHaveCount(api.badges.filter((badge) => !badge.earned).length);
    await page.locator("[data-badge-filter='all']").click();

    // A personal goal: only completions after it is set count.
    const goalForm = page.locator("#learning-goal-form");
    await goalForm.locator("#goal-type").selectOption("complete_courses");
    await goalForm.locator("#goal-target").fill("1");
    await goalForm.locator("#goal-category").fill(category);
    await goalForm.getByRole("button", { name: "Set goal" }).click();
    await expect(page.locator("#toast")).toContainText(`Goal set: Complete 1 ${category} course.`);
    const goal = page.locator(".goal-item").filter({ hasText: `Complete 1 ${category} course` }).first();
    await expect(goal.locator(".badge")).toHaveText("◐ Active");
    await expect(goal.locator("[role='progressbar']")).toHaveAttribute("aria-valuenow", "0");

    // Complete the course: the celebration names the challenge and the goal this completion satisfied.
    await clickNavigation(page, "My training");
    await page.locator(".course-assignment").filter({ hasText: courseTitle }).getByRole("button", { name: "Start Course" }).click();
    await page.getByRole("button", { name: "Start assessment" }).click();
    await page.locator("#course-assessment-form .option").filter({ hasText: "True" }).locator("input").check();
    await page.getByRole("button", { name: "Submit assessment" }).click();
    await expect(page.getByRole("heading", { name: "Passed" })).toBeVisible();
    const celebration = page.locator(".celebration");
    await expect(celebration).toBeVisible();
    await expect(celebration).toContainText("your training record has been updated");
    await expect(celebration).toContainText(`Challenge complete: ${challengeTitle}`);
    await expect(celebration).toContainText(`Goal reached: Complete 1 ${category} course`);
    await expect(celebration.locator(".celebration-list li")).not.toHaveCount(0);
    await expect(page.locator(".celebration canvas, .celebration video")).toHaveCount(0);

    // The page records the outcome; acknowledging removes the "New" markers and is remembered.
    await celebration.getByRole("button", { name: "View my achievements" }).click();
    await expect(page.getByRole("heading", { name: "My achievements" })).toBeVisible();
    await expect(page.locator(".challenge-card").filter({ hasText: challengeTitle })).toHaveAttribute("data-challenge-state", "completed");
    await expect(page.locator(".goal-item").filter({ hasText: `Complete 1 ${category} course` }).first().locator(".badge")).toHaveText("✓ Achieved");
    await expect(page.locator(".celebration")).toBeVisible();
    await page.locator(".celebration").getByRole("button", { name: "Got it" }).click();
    await expect(page.locator(".celebration")).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("heading", { name: accounts.driver.heading })).toBeVisible();
    await expect(page.locator(".celebration")).toHaveCount(0);
    const after = await page.evaluate(async () => (await (await fetch("/api/my/achievements")).json()).achievements);
    expect(after.summary.newCount).toBe(0);
    expect(after.challenges.find((item) => item.title === challengeTitle).completed).toBe(true);
    expect(after.summary.completedCourses).toBeGreaterThanOrEqual(1);
    expect(after.badges.find((badge) => badge.key === "first-course").earned).toBe(true);
  });

  test("phone layout stacks the achievements page and honours reduced motion", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 780 }, reducedMotion: "reduce" });
    const page = await context.newPage();
    await page.goto("/");
    await signIn(page, accounts.driver);
    await expect(page.locator("#mobile-nav .mobile-nav-item")).toHaveText(["📚My training", "📝My tests", "🏆My certificates", "🏅My achievements"]);
    await page.locator("#mobile-nav .mobile-nav-item", { hasText: "My achievements" }).click();
    await expect(page.getByRole("heading", { name: "My achievements" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    // Single column: the first badge spans the full grid width and the emblem sits above its text.
    await expect(page.locator("#achievement-badge-grid .achievement-badge").first()).toBeVisible();
    const layout = await page.evaluate(() => {
      const grid = document.querySelector("#achievement-badge-grid");
      const badge = grid.querySelector(".achievement-badge");
      const emblem = badge.querySelector(".badge-emblem").getBoundingClientRect();
      const body = badge.querySelector(".badge-body").getBoundingClientRect();
      return { gridWidth: Math.round(grid.getBoundingClientRect().width), badgeWidth: Math.round(badge.getBoundingClientRect().width), stacked: body.top >= emblem.bottom };
    });
    expect(layout.badgeWidth).toBe(layout.gridWidth);
    expect(layout.stacked).toBe(true);
    const motion = await page.evaluate(() => {
      const probe = document.createElement("section");
      probe.className = "card celebration";
      document.body.append(probe);
      const name = getComputedStyle(probe).animationName;
      probe.remove();
      return name;
    });
    expect(motion).toBe("none");
    await context.close();
  });
});
