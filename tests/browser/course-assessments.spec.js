import { expect, test } from "@playwright/test";
import { accounts, clickNavigation, expectLoginPage, signIn } from "./helpers.js";

// The local test database persists between runs, so course titles are unique per run.
const stamp = Date.now().toString(36);
const courseTitle = `Winter Driving ${stamp}`;

// Known answers so the participant flows can answer deterministically even with shuffled options.
const questions = [
  { prompt: `${stamp} Q1: Safest following distance in snow?`, type: "multiple-choice", options: ["1 second", "2 seconds", "8+ seconds", "No change"], correct: "8+ seconds" },
  { prompt: `${stamp} Q2: Cruise control is recommended on ice.`, type: "true-false", correct: "False" },
  { prompt: `${stamp} Q3: First action when skidding?`, type: "multiple-choice", options: ["Brake hard", "Steer into the skid", "Accelerate", "Turn off lights"], correct: "Steer into the skid" },
  { prompt: `${stamp} Q4: Chains may be required on mountain passes.`, type: "true-false", correct: "True" }
];

async function addQuestionViaDialog(page, question) {
  await page.locator("#main").getByRole("button", { name: "Add question" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("#question-prompt").fill(question.prompt);
  await dialog.locator("#question-kind").selectOption(question.type);
  if (question.type === "true-false") {
    await dialog.getByLabel("Correct answer number").fill(question.correct === "True" ? "1" : "2");
  } else {
    await dialog.getByLabel("Answer options (one per line; 2–6)").fill(question.options.join("\n"));
    await dialog.getByLabel("Correct answer number").fill(String(question.options.indexOf(question.correct) + 1));
  }
  await dialog.getByRole("button", { name: "Add question" }).click();
  await expect(page.locator("#toast")).toContainText("Question added.");
}

async function answerAttempt(page, { correct }) {
  const fieldsets = page.locator(".quiz-question");
  const count = await fieldsets.count();
  for (let index = 0; index < count; index += 1) {
    const fieldset = fieldsets.nth(index);
    const legend = await fieldset.locator("legend").textContent();
    const question = questions.find((item) => legend.includes(item.prompt));
    expect(question, `unexpected question "${legend}" — assessments must only use this course's bank`).toBeTruthy();
    if (correct) {
      await fieldset.getByLabel(question.correct, { exact: true }).check();
    } else {
      const options = fieldset.locator("label.option");
      const total = await options.count();
      for (let option = 0; option < total; option += 1) {
        const text = (await options.nth(option).textContent()).trim();
        if (text !== question.correct) { await options.nth(option).locator("input").check(); break; }
      }
    }
  }
  return count;
}

async function participantRunsAssessment(page, account) {
  await page.goto("/");
  await signIn(page, account);
  await clickNavigation(page, "My tests");
  const card = page.locator(".test-card").filter({ hasText: courseTitle });
  await expect(card).toBeVisible();
  await expect(card).toContainText("3 questions");
  await card.getByRole("button", { name: "Start test" }).click();
  await expect(page.getByRole("heading", { name: courseTitle })).toBeVisible();
  await expect(page.locator(".quiz-question")).toHaveCount(3);
  // Correct answers and explanations are never present in the participant's page.
  await expect(page.locator("#main")).not.toContainText("Correct answer");
  const firstOrder = await page.locator(".quiz-question legend").allTextContents();
  // Refreshing resumes the same saved assessment instead of generating a new one.
  await page.reload();
  await expect(page.getByRole("heading", { name: account.heading })).toBeVisible();
  await clickNavigation(page, "My tests");
  await card.getByRole("button", { name: "Resume test" }).click();
  await expect(page.locator(".quiz-question legend")).toHaveText(firstOrder);
  const answered = await answerAttempt(page, { correct: true });
  expect(answered).toBe(3);
  await page.getByRole("button", { name: "Submit test" }).click();
  await expect(page.getByRole("heading", { name: "Passed" })).toBeVisible();
  await expect(page.getByText("100%", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Return to my tests" }).click();
  // Retake: a fresh server-generated attempt, graded as failed here, then attempts are exhausted.
  await card.getByRole("button", { name: "Retake test" }).click();
  await expect(page.locator(".quiz-question")).toHaveCount(3);
  await answerAttempt(page, { correct: false });
  await page.getByRole("button", { name: "Submit test" }).click();
  await expect(page.getByRole("heading", { name: "Not passed" })).toBeVisible();
  await page.getByRole("button", { name: "Return to my tests" }).click();
  await expect(card.getByRole("button", { name: "Retake test" })).toBeDisabled();
  await page.locator("#backend-logout").click();
  await expectLoginPage(page);
}

test.describe.serial("course-specific question banks and assessments", () => {
  test("administrator creates a course with its own bank and assessment settings, fills the bank, and publishes", async ({ page }) => {
    await page.goto("/");
    await signIn(page, accounts.admin);
    await clickNavigation(page, "Course library");
    await page.locator("#main").getByRole("button", { name: "Create course" }).click();
    const form = page.locator("#backend-course-form");
    await form.getByLabel("Course title").fill(courseTitle);
    await form.getByLabel("Category").fill("Safety");
    await form.getByLabel("Description").fill("Winter operations refresher.");
    await form.getByLabel("Number of questions to include").fill("3");
    await form.getByLabel("Minimum passing percentage").fill("67");
    await form.getByLabel("Maximum allowed attempts").fill("2");
    await expect(form.getByLabel(/Randomly select questions/)).toBeChecked();
    await form.getByRole("button", { name: "Create course" }).click();
    await expect(page.locator("#toast")).toContainText("Course created with its own question bank");

    const card = page.locator(".course-card").filter({ hasText: courseTitle });
    await expect(card).toContainText("Draft");
    await expect(card).toContainText("0 active questions · need 3");
    await expect(card).toContainText("3 questions per assessment · 67% to pass · 2 attempts · random selection");
    await expect(card.getByRole("button", { name: "Publish" })).toBeDisabled();

    // Course editing interface exposes assessment settings and the Manage Question Bank button.
    await card.getByRole("button", { name: "Edit course" }).click();
    await expect(page.locator("#backend-course-form").getByLabel("Number of questions to include")).toHaveValue("3");
    await page.locator("#backend-course-form").getByRole("button", { name: "Manage question bank" }).click();
    await expect(page.getByRole("heading", { name: "Question bank" })).toBeVisible();
    await expect(page.locator("#question-bank-context")).toContainText(`Managing the question bank for “${courseTitle}”`);
    await expect(page.locator("#question-bank-context")).toContainText("needs 3 more active questions");

    for (const question of questions) await addQuestionViaDialog(page, question);
    await expect(page.locator("#question-bank-context")).toContainText("4 active of 4 questions");
    await expect(page.locator("#question-bank-content tbody tr")).toHaveCount(4);
    // Questions are scoped to this course's bank only.
    await expect(page.locator("#question-bank-content")).not.toContainText("Defensive Driving");

    // Archive one question; the assessment still has enough (3 of 3) to publish.
    await page.locator("#question-bank-content tr").filter({ hasText: `${stamp} Q4` }).getByRole("button", { name: "Archive" }).click();
    await expect(page.locator("#question-bank-context")).toContainText("3 active of 4 questions");

    // The centralized Question Bank page lets administrators switch between course banks.
    await expect(page.locator("#question-course-bank option:checked")).toHaveText(courseTitle);
    await page.locator("#question-bank-context").getByRole("button", { name: "Back to course library" }).click();
    const refreshed = page.locator(".course-card").filter({ hasText: courseTitle });
    await expect(refreshed).toContainText("3 active questions");
    await refreshed.getByRole("button", { name: "Preview assessment" }).click();
    await expect(page.getByRole("dialog").locator(".admin-preview-question")).toHaveCount(3);
    await expect(page.getByRole("dialog")).toContainText("Correct answer");
    await page.getByRole("dialog").getByRole("button", { name: "Close preview" }).click();
    await refreshed.getByRole("button", { name: "Publish" }).click();
    await expect(page.locator("#toast")).toContainText("assessment is published");
    await expect(refreshed).toContainText("Published");

    // The Test builder shows the course-managed assessment without a separate editable copy.
    await clickNavigation(page, "Test builder");
    const testCard = page.locator(".test-card").filter({ hasText: courseTitle });
    await expect(testCard).toContainText(`Course: ${courseTitle}`);
    await expect(testCard).toContainText("3 questions · random selection");
    await expect(testCard.getByRole("button", { name: "Course settings" })).toBeVisible();
    await expect(testCard.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
  });

  test("driver completes the course assessment with server-side grading, resume, and retake limits", async ({ page }) => {
    await participantRunsAssessment(page, accounts.driver);
  });

  test("office employee completes the same course assessment from the office portal", async ({ page }) => {
    await participantRunsAssessment(page, accounts.office);
  });

  test("attempt history is preserved after questions change and is visible to administrators", async ({ page }) => {
    await page.goto("/");
    await signIn(page, accounts.admin);
    await clickNavigation(page, "Course library");
    const card = page.locator(".course-card").filter({ hasText: courseTitle });
    await expect(card).toContainText("4 graded attempts");
    await card.getByRole("button", { name: "Manage question bank" }).click();
    const row = page.locator("#question-bank-content tr").filter({ hasText: `${stamp} Q1` });
    await row.getByRole("button", { name: "Edit" }).click();
    await page.getByRole("dialog").locator("#question-prompt").fill(`${stamp} Q1 (revised wording)`);
    await page.getByRole("dialog").getByRole("button", { name: "Save question" }).click();
    await expect(page.locator("#toast")).toContainText("Question updated.");
    await clickNavigation(page, "Test builder");
    await page.locator(".test-card").filter({ hasText: courseTitle }).getByRole("button", { name: "Attempts" }).click();
    const attempts = page.getByRole("dialog");
    await expect(attempts.locator("tbody tr")).toHaveCount(4);
    await attempts.getByText("View snapshot").first().click();
    await expect(attempts).toContainText(`${stamp} Q`);
    await expect(attempts).not.toContainText("revised wording");
  });
});
