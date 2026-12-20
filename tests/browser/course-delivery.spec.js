import { expect, test } from "@playwright/test";
import { accounts, clickNavigation, expectLoginPage, signIn } from "./helpers.js";
import { samplePdf, samplePng, samplePptx } from "./fixtures/course-files.js";

// The test database persists between runs, so every run uses a unique course title.
const stamp = Date.now().toString(36);
const courseTitle = `Dock Safety ${stamp}`;
const questions = [
  { prompt: `${stamp} D1: Who may operate the dock leveler?`, options: ["Anyone", "Trained employees", "Visitors", "Drivers only"], correct: "Trained employees" },
  { prompt: `${stamp} D2: Wheel chocks are optional.`, type: "true-false", correct: "False" },
  { prompt: `${stamp} D3: Before entering a trailer you should…`, options: ["Run", "Check the floor", "Turn off lights", "Skip inspection"], correct: "Check the floor" },
  { prompt: `${stamp} D4: Dock plates must be secured.`, type: "true-false", correct: "True" }
];

async function addQuestion(page, question) {
  await page.locator("#main").getByRole("button", { name: "Add question" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("#question-prompt").fill(question.prompt);
  await dialog.locator("#question-kind").selectOption(question.type || "multiple-choice");
  if (question.type === "true-false") {
    await dialog.getByLabel("Correct answer number").fill(question.correct === "True" ? "1" : "2");
  } else {
    await dialog.getByLabel("Answer options (one per line; 2–6)").fill(question.options.join("\n"));
    await dialog.getByLabel("Correct answer number").fill(String(question.options.indexOf(question.correct) + 1));
  }
  await dialog.getByRole("button", { name: "Add question" }).click();
  await expect(page.locator("#toast")).toContainText("Question added.");
}

async function answerCorrectly(page) {
  const fieldsets = page.locator("#course-assessment-form .quiz-question");
  const count = await fieldsets.count();
  for (let index = 0; index < count; index += 1) {
    const fieldset = fieldsets.nth(index);
    const legend = await fieldset.locator("legend").textContent();
    const question = questions.find((item) => legend.includes(item.prompt));
    expect(question, `unexpected question "${legend}" — assessments must only use this course's bank`).toBeTruthy();
    await fieldset.getByLabel(question.correct, { exact: true }).check();
  }
  return count;
}

function courseCard(page) {
  return page.locator(".course-assignment").filter({ hasText: courseTitle });
}

test.describe.serial("course delivery for drivers and office employees", () => {
  test("administrator builds a course with PDF, image, and PowerPoint materials, publishes it, and assigns it", async ({ page }) => {
    await page.goto("/");
    await signIn(page, accounts.admin);
    await clickNavigation(page, "Course library");
    await page.locator("#main").getByRole("button", { name: "Create course" }).click();
    const form = page.locator("#backend-course-form");
    await form.getByLabel("Course title").fill(courseTitle);
    await form.getByLabel("Category").fill("Safety");
    await form.getByLabel("Description").fill("Loading dock procedures and hazards.");
    await form.getByLabel("Number of questions to include").fill("3");
    await form.getByLabel("Minimum passing percentage").fill("67");
    await form.getByLabel("Maximum allowed attempts").fill("2");
    await form.getByRole("button", { name: "Create course" }).click();
    await expect(page.locator("#toast")).toContainText("Course created");

    // Upload the training materials from the course editor.
    const card = page.locator(".course-card").filter({ hasText: courseTitle });
    await card.getByRole("button", { name: "Edit course" }).click();
    await page.locator("#backend-course-files").setInputFiles([
      { name: "dock-guide.pdf", mimeType: "application/pdf", buffer: samplePdf() },
      { name: "dock-diagram.png", mimeType: "image/png", buffer: samplePng() },
      { name: "dock-slides.pptx", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", buffer: await samplePptx(["Welcome to dock safety", "Always chock the wheels"]) }
    ]);
    await expect(page.locator("#toast")).toContainText("3 files uploaded.");
    const contentList = page.locator("#backend-course-content");
    await expect(contentList.locator(".course-content-row")).toHaveCount(3);
    await expect(contentList).toContainText("PDF document");
    await expect(contentList).toContainText("Image");
    await expect(contentList).toContainText("PowerPoint presentation");

    await page.locator("#backend-course-form").getByRole("button", { name: "Manage question bank" }).click();
    await expect(page.locator("#question-bank-context")).toContainText(`Managing the question bank for “${courseTitle}”`);
    for (const question of questions) await addQuestion(page, question);
    await page.locator("#question-bank-context").getByRole("button", { name: "Back to course library" }).click();
    await page.locator(".course-card").filter({ hasText: courseTitle }).getByRole("button", { name: "Publish" }).click();
    await expect(page.locator("#toast")).toContainText("assessment is published");

    // Assign the course to the driver and to the office employee from the server-backed Assignments page.
    await clickNavigation(page, "Assignments");
    for (const [audience, personField, personId] of [["driver", "driverId", "DRV-LOCAL"], ["office", "officeEmployeeId", "OFFICE-LOCAL"]]) {
      await page.locator("#main").getByRole("button", { name: "Assign training", exact: true }).click();
      const assignmentForm = page.locator("#backend-assignment-form");
      await assignmentForm.locator("#assignment-audience").selectOption(audience);
      await assignmentForm.locator(`[name="${personField}"]`).selectOption(personId);
      await assignmentForm.locator("#assignment-course").selectOption({ label: `${courseTitle} · Both` });
      await assignmentForm.locator("#assignment-due").fill("2030-01-31");
      await assignmentForm.getByRole("button", { name: "Assign training" }).click();
      await expect(page.locator("#toast")).toContainText("Training assigned.");
    }
    const rows = page.locator(".assignment-table tbody tr").filter({ hasText: courseTitle });
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText("Open");
    await expect(rows.first()).toContainText("0%");
  });

  test("driver starts the course, reviews every material with saved progress, passes the assessment, and reviews the completed course", async ({ page }) => {
    await page.goto("/");
    await signIn(page, accounts.driver);
    const card = courseCard(page);
    await expect(card).toBeVisible();
    await expect(card).toContainText("Not started");
    await expect(card).toContainText("0% complete");
    await card.getByRole("button", { name: "Start Course" }).click();

    // The viewer opens on the first material with the course outline alongside it.
    await expect(page.getByRole("heading", { level: 1, name: courseTitle })).toBeVisible();
    const outline = page.locator(".course-viewer-layout .content-list button");
    await expect(outline).toHaveCount(4);
    await expect(outline.nth(0)).toContainText("dock-guide.pdf");
    await expect(outline.nth(3)).toContainText("Assessment");
    await expect(outline.nth(3)).toContainText("Complete required content first");
    await expect(page.locator("#pdf-page")).toHaveText("Page 1 of 2");
    await expect(page.locator("#course-progress-label")).toHaveText("13% complete");
    await page.getByRole("button", { name: "Next page" }).click();
    await expect(page.locator("#pdf-page")).toHaveText("Page 2 of 2");
    await expect(page.locator("#toast")).toContainText("dock-guide.pdf\" completed.");
    await expect(page.locator("#course-progress-label")).toHaveText("25% complete");
    await expect(outline.nth(0)).toContainText("Completed");

    // Progress is saved on the server: the list shows Continue Course and resumes at the next material.
    await page.locator(".course-viewer-title").getByRole("button", { name: "Back to my training" }).click();
    await expect(page.getByRole("heading", { name: accounts.driver.heading })).toBeVisible();
    await expect(card).toContainText("In progress");
    await expect(card).toContainText("25% complete");
    await page.reload();
    await expect(page.getByRole("heading", { name: accounts.driver.heading })).toBeVisible();
    await expect(card).toContainText("25% complete");
    await card.getByRole("button", { name: "Continue Course" }).click();
    await expect(page.locator(".viewer-title h2")).toHaveText("dock-diagram.png");
    await expect(page.locator(".image-viewer img")).toBeVisible();
    await expect(page.locator("#course-progress-label")).toHaveText("50% complete");

    await page.locator(".course-viewer-layout .content-list button").filter({ hasText: "dock-slides.pptx" }).click();
    await expect(page.locator("#pptx-page")).toHaveText("Slide 1 of 2");
    await expect(page.locator("#pptx-slide")).toContainText("Welcome to dock safety");
    await page.getByRole("button", { name: "Next slide" }).click();
    await expect(page.locator("#pptx-page")).toHaveText("Slide 2 of 2");
    await expect(page.locator("#pptx-slide")).toContainText("Always chock the wheels");
    await expect(page.locator("#course-progress-label")).toHaveText("75% complete");

    // Assessment: generated from the course bank with the configured count, graded on the server.
    await page.locator(".course-viewer-layout .content-list button").filter({ hasText: "Assessment" }).click();
    await expect(page.locator("#training-content")).toContainText("3 questions drawn from this course's question bank");
    const start = page.getByRole("button", { name: "Start assessment" });
    await expect(start).toBeEnabled();
    await start.click();
    await expect(page.locator("#course-assessment-form .quiz-question")).toHaveCount(3);
    await expect(page.locator("#main")).not.toContainText("Correct answer");
    expect(await answerCorrectly(page)).toBe(3);
    await page.getByRole("button", { name: "Submit assessment" }).click();
    await expect(page.getByRole("heading", { name: "Passed" })).toBeVisible();
    await expect(page.locator(".result-card")).toContainText("100%");
    await expect(page.locator("#course-progress-label")).toHaveText("100% complete");
    await expect(page.locator("#course-viewer-meta .badge")).toHaveText("Completed");

    // The completed record is visible on the dashboard, survives a reload, and opens in review mode.
    await page.locator(".course-viewer-title").getByRole("button", { name: "Back to my training" }).click();
    await expect(card).toContainText("Completed");
    await expect(card).toContainText("Latest score 100%");
    await expect(page.locator(".stat-card").filter({ hasText: "Certificates" }).locator(".stat-value")).not.toHaveText("0");
    await page.reload();
    await expect(page.getByRole("heading", { name: accounts.driver.heading })).toBeVisible();
    await card.getByRole("button", { name: "Review Course" }).click();
    await expect(page.locator(".result-card")).toContainText("Passed");
    await expect(page.locator(".attempt-history tbody tr")).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Start assessment" })).toHaveCount(0);
    // Materials stay available for review after completion.
    await page.locator(".course-viewer-layout .content-list button").filter({ hasText: "dock-guide.pdf" }).click();
    await expect(page.locator("#pdf-page")).toContainText("of 2");
    await clickNavigation(page, "My certificates");
    await expect(page.locator(".certificate").filter({ hasText: courseTitle })).toBeVisible();
    await page.locator("#backend-logout").click();
    await expectLoginPage(page);
  });

  test("office employee uses the responsive viewer on a phone and cannot take the assessment before the required content", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await signIn(page, accounts.office);
    const card = courseCard(page);
    await expect(card).toBeVisible();
    await card.getByRole("button", { name: "Start Course" }).click();
    await expect(page.getByRole("heading", { level: 1, name: courseTitle })).toBeVisible();
    // Single-column layout: the outline sits above the content and nothing overflows the viewport.
    const aside = await page.locator(".course-viewer-layout > aside").boundingBox();
    const content = await page.locator("#training-content").boundingBox();
    expect(content.y).toBeGreaterThanOrEqual(aside.y + aside.height - 1);
    expect(aside.width).toBeLessThanOrEqual(390);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await expect(page.locator("#pdf-page")).toHaveText("Page 1 of 2");
    const canvas = await page.locator("#pdf-canvas").boundingBox();
    expect(canvas.width).toBeLessThanOrEqual(390);

    await page.locator(".course-viewer-layout .content-list button").filter({ hasText: "Assessment" }).click();
    await expect(page.locator("#training-content")).toContainText("Complete all required training content before starting the assessment.");
    await expect(page.getByRole("button", { name: "Start assessment" })).toBeDisabled();
    // The server enforces the same rule regardless of the UI.
    const blocked = await page.evaluate(async () => {
      const { courses } = await (await fetch("/api/my/courses")).json();
      const mine = courses.find((course) => course.title.startsWith("Dock Safety"));
      const response = await fetch(`/api/my/courses/${mine.assignmentId}/attempts`, { method: "POST" });
      return response.status;
    });
    expect(blocked).toBe(409);
    await page.locator("#backend-logout").click();
    await expectLoginPage(page);
  });

  test("administrator reports reflect the saved progress and completion automatically", async ({ page }) => {
    await page.goto("/");
    await signIn(page, accounts.admin);
    await clickNavigation(page, "Assignments");
    const rows = page.locator(".assignment-table tbody tr").filter({ hasText: courseTitle });
    await expect(rows).toHaveCount(2);
    const driverRow = rows.filter({ hasText: "DRV-LOCAL" });
    await expect(driverRow).toContainText("Completed");
    await expect(driverRow).toContainText("100%");
    await expect(driverRow).toContainText("3/3 items");
    const officeRow = rows.filter({ hasText: "OFFICE-LOCAL" });
    await expect(officeRow).toContainText("In progress");
    await expect(officeRow).toContainText("0/3 items");

    await clickNavigation(page, "Reports");
    await page.locator("#report-course-filter").selectOption({ label: courseTitle });
    await expect(page.locator(".metric").filter({ hasText: "Completion rate" })).toContainText("50%");
    await expect(page.locator(".metric").filter({ hasText: "Completion rate" })).toContainText("1 of 2 assignments completed");
    await expect(page.locator(".assignment-table tbody tr")).toHaveCount(2);
    await clickNavigation(page, "Course library");
    await expect(page.locator(".course-card").filter({ hasText: courseTitle })).toContainText("1 graded attempt");
  });
});
