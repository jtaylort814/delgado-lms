import { expect, test } from "@playwright/test";
import { accounts, clickNavigation, signIn } from "./helpers.js";

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`new course opens the full builder and preserves work at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await signIn(page, accounts.admin);
    await clickNavigation(page, "Course library");
    await page.getByRole("button", { name: "Create course" }).click();
    const form = page.locator("#backend-course-form");
    await expect(page.locator("#visual-interactive-builder")).toBeVisible();
    await expect(page.locator("#backend-course-files")).toBeAttached();
    await expect(form.getByRole("button", { name: "Preview course" })).toBeVisible();
    await expect(form.getByLabel("Number of questions to include")).toBeVisible();
    await expect(form.getByRole("button", { name: "Create course", exact: true })).toHaveCount(0);
    const title = `New builder ${viewport.width} ${Date.now()}`;
    await form.getByLabel("Course title").fill(title);
    await form.getByLabel("Training audience").selectOption("Drivers");
    await form.getByLabel("Number of questions to include").fill("3");
    await form.getByLabel("Minimum passing percentage").fill("75");
    await form.getByLabel("Require acknowledgment").check();
    await expect(form.getByLabel("Training audience")).toHaveValue("Drivers");
    await expect(form.getByLabel("Require acknowledgment")).toBeChecked();
    await expect(form.getByLabel(/Require all uploaded/)).toBeChecked();
    await form.getByLabel("Description").fill("Unsaved settings survive component changes.");
    await form.getByLabel("Minimum passing percentage").fill("85");
    await page.getByRole("button", { name: /Multiple choice/ }).click();
    await page.getByLabel("Component title").fill("New course check");
    await page.getByLabel("Instructions").fill("Choose the safe action.");
    await page.getByLabel("Answer choice 1").fill("Inspect");
    await page.getByLabel("Answer choice 2").fill("Depart");
    await page.locator("#visual-choice-list").getByRole("radio", { name: "Correct" }).first().check();
    await page.getByText("Required for assessment access").click();
    await page.getByRole("button", { name: "Add component" }).click();

    const components = page.locator("#backend-interactive-list");
    await expect(components).toContainText("New course check");
    await expect(form.getByLabel("Description")).toHaveValue("Unsaved settings survive component changes.");
    await expect(form.getByLabel("Minimum passing percentage")).toHaveValue("85");
    await components.getByRole("button", { name: "Preview" }).click();
    await page.locator("#visual-individual-preview").getByRole("radio").first().check();
    await page.locator("#visual-individual-preview").getByRole("button", { name: "Check response" }).click();
    await expect(page.locator("#visual-individual-preview .preview-feedback")).toBeVisible();
    await page.locator("#visual-individual-preview").getByRole("button", { name: "Back to editor" }).click();
    await page.getByRole("button", { name: "Preview course" }).click();
    await expect(page.locator("#visual-course-preview")).toContainText("New course check");
    await page.locator("#visual-course-preview").getByRole("button", { name: "Back to editor" }).click();
    await form.getByRole("button", { name: "Save course" }).click();

    const card = page.locator(".course-card").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
    await expect(card).toContainText("Draft");
    await expect(card.getByRole("button", { name: "Publish" })).toBeDisabled();
    await card.getByRole("button", { name: "Edit course" }).click();
    await expect(form.getByLabel("Description")).toHaveValue("Unsaved settings survive component changes.");
    await expect(form.getByLabel("Minimum passing percentage")).toHaveValue("85");
    await expect(form.getByLabel("Number of questions to include")).toHaveValue("3");
    await expect(form.getByLabel("Training audience")).toHaveValue("Drivers");
    await expect(form.getByLabel("Require acknowledgment")).toBeChecked();
    await expect(form.getByLabel(/Require all uploaded/)).toBeChecked();
    await expect(components).toContainText("New course check");
    await expect(components).toContainText("Required");
  });
}

test("dashboard opens the builder and an abandoned draft can be resumed and archived", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await signIn(page, accounts.admin);
  await page.locator("#admin-action-create-course").click();
  await expect(page.locator("#visual-interactive-builder")).toBeVisible();
  const draftId = await page.locator("#backend-course-form").getAttribute("data-course-id");
  await page.reload();
  await expect(page.locator("#nav").getByRole("button", { name: "Course library", includeHidden: true })).toHaveCount(1);
  await clickNavigation(page, "Course library");
  const draft = page.locator(`[data-course-card="${draftId}"]`);
  await expect(draft).toContainText("Untitled course draft");
  await expect(draft.getByRole("button", { name: "Publish" })).toBeDisabled();
  await draft.getByRole("button", { name: "Edit course" }).click();
  await expect(page.locator("#visual-interactive-builder")).toBeVisible();
  await page.getByLabel("Course title").fill("Unsaved course information");
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator("#backend-course-form")).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(draft).toContainText("Untitled course draft");
  page.once("dialog", (dialog) => dialog.accept());
  await draft.getByRole("button", { name: "Archive" }).click();
  await expect(draft).toHaveCount(0);
});

test("finishing an upload after cancel does not reopen the builder", async ({ page }) => {
  await page.goto("/");
  await signIn(page, accounts.admin);
  await clickNavigation(page, "Course library");
  await page.getByRole("button", { name: "Create course" }).click();
  const form = page.locator("#backend-course-form");
  const draftId = await form.getAttribute("data-course-id");
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let received;
  const started = new Promise((resolve) => { received = resolve; });
  await page.route(`**/api/courses/${draftId}/content`, async (route) => {
    const response = await route.fetch();
    received();
    await held;
    await route.fulfill({ response });
  });
  await page.locator("#backend-course-files").setInputFiles({ name: "draft.txt", mimeType: "text/plain", buffer: Buffer.from("Draft content") });
  await started;
  await form.getByRole("button", { name: "Cancel" }).click();
  const uploadFinished = page.waitForResponse((response) => response.request().method() === "PUT" && response.url().includes(`/api/courses/${draftId}/content/`));
  release();
  expect((await uploadFinished).ok()).toBeTruthy();
  await expect(page.locator("#toast")).toContainText("1 file uploaded.");
  await expect(page.getByRole("dialog")).toBeHidden();
  await page.locator(`[data-course-card="${draftId}"]`).getByRole("button", { name: "Edit course" }).click();
  await expect(page.locator("#backend-course-content")).toContainText("draft.txt");
  await page.getByRole("button", { name: "Cancel" }).click();
});

test("developer can add, preview, reorder, and remove interactive lesson components", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await signIn(page, accounts.admin);
  await clickNavigation(page, "Course library");

  await page.getByRole("button", { name: "Create course" }).click();
  const draftId = await page.locator("#backend-course-form").getAttribute("data-course-id");
  const stamp = Date.now();
  const title = `Interactive Browser ${stamp}`;
  await page.getByLabel("Course title").fill(title);
  await page.getByLabel("Category").fill("Safety");
  await page.getByLabel("Description").fill("A professional interactive learning exercise.");
  await page.getByLabel("Optional introductory text").fill("Review the instructions before continuing.");
  await expect(page.locator("#visual-interactive-builder")).toBeVisible();
  const components = page.locator("#backend-interactive-list");
  await expect(components.getByText("No interactive components yet.")).toBeVisible();
  await page.getByRole("button", { name: /Multiple choice/ }).click();
  await page.getByLabel("Component title").fill("Securement knowledge check");
  await page.getByLabel("Instructions").fill("Choose the correct first step.");
  await page.locator("#visual-choice-list").getByLabel("Answer choice 1").fill("Inspect cargo");
  await page.locator("#visual-choice-list").getByLabel("Answer choice 2").fill("Drive away");
  await page.locator("#visual-choice-list").getByRole("radio", { name: "Correct" }).first().check();
  await page.getByText("Required for assessment access").click();
  await page.getByRole("button", { name: "Add component" }).click();

  await expect(components.locator(".visual-component-name strong")).toHaveText(["Securement knowledge check"]);
  await expect(components.getByText("Multiple choice · Required")).toBeVisible();
  await components.getByRole("button", { name: "Preview" }).click();
  await expect(page.locator("#visual-individual-preview")).toBeVisible();
  await expect(page.locator("#visual-individual-preview").getByText(/no learner record is modified/i)).toBeVisible();
  await page.locator("#visual-individual-preview").getByRole("button", { name: "Back to editor" }).click();
  for (const [label, type] of [["Text lesson", "text"], ["Image lesson", "image"], ["Video lesson", "video"], ["True / false", "true-false"], ["Multiple selection", "multiple-selection"], ["Sorting activity", "sorting"], ["Image hotspot", "hotspot"], ["Decision scenario", "scenario"], ["Matching activity", "matching"]]) {
    await page.getByRole("button", { name: new RegExp(label) }).click();
    await expect(page.locator("#visual-component-type")).toHaveValue(type);
    await page.getByRole("button", { name: "Close", exact: true }).click();
  }
  await components.getByRole("button", { name: "Duplicate" }).click();
  await expect(components.locator(".visual-component-name strong")).toHaveText(["Securement knowledge check", "Securement knowledge check (Copy)"]);
  await components.locator(".visual-component-card").filter({ hasText: "Securement knowledge check (Copy)" }).getByRole("button", { name: /Move .* up/ }).click();
  await expect(components.locator(".visual-component-name strong")).toHaveText(["Securement knowledge check (Copy)", "Securement knowledge check"]);
  page.once("dialog", (dialog) => dialog.accept());
  await components.locator(".visual-component-card").filter({ hasText: "Securement knowledge check (Copy)" }).getByRole("button", { name: "Remove" }).click();
  await expect(components.locator(".visual-component-name strong")).toHaveText(["Securement knowledge check"]);

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Cancel" }).click();
  const draft = page.locator(`[data-course-card="${draftId}"]`);
  await expect(draft).toContainText("Draft");
  await draft.getByRole("button", { name: "Edit course" }).click();
  await expect(page.locator("#backend-interactive-list")).toContainText("Securement knowledge check");
  await expect(page.getByLabel("Course title")).toHaveValue("");
  await page.getByRole("button", { name: "Cancel" }).click();
});

test("developer previews all ten component types and the complete course without learner writes", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await signIn(page, accounts.admin);

  const prohibitedWrites = [];
  page.on("request", (request) => {
    const method = request.method();
    const url = request.url();
    if (method !== "GET" && /\/api\/my\/|\/attempts|\/notifications|\/achievements|\/assignments/.test(url)) prohibitedWrites.push(`${method} ${url}`);
  });

  await clickNavigation(page, "Course library");
  await page.getByRole("button", { name: "Create course" }).click();
  const title = `Preview Verification ${Date.now()}`;
  await page.getByLabel("Course title").fill(title);
  await page.getByLabel("Category").fill("Safety");
  await page.getByLabel("Description").fill("No-assignment visual preview verification.");
  await expect(page.locator("#visual-interactive-builder")).toBeVisible();

  for (const [label, type] of [["Text lesson", "text"], ["Image lesson", "image"], ["Video lesson", "video"], ["Multiple choice", "multiple-choice"], ["True / false", "true-false"], ["Multiple selection", "multiple-selection"], ["Sorting activity", "sorting"], ["Image hotspot", "hotspot"], ["Decision scenario", "scenario"], ["Matching activity", "matching"]]) {
    await page.getByRole("button", { name: new RegExp(label) }).click();
    await expect(page.locator("#visual-component-type")).toHaveValue(type);
    await expect(page.locator("#interactive-editor-panel")).toBeVisible();
    await page.getByRole("button", { name: "Close", exact: true }).click();
  }

  await page.getByRole("button", { name: "Preview course" }).click();
  await expect(page.locator("#interactive-editor-panel")).toBeVisible();
  await expect(page.locator("#interactive-editor-panel").getByText(/Developer course preview|loading components/i).first()).toBeVisible();
  await page.locator("#interactive-editor-panel").getByRole("button", { name: "Back to editor" }).click();
  expect(prohibitedWrites).toEqual([]);
});

test("visual component previews exercise feedback, hotspots, sorting, matching, and branches", async ({ page }) => {
  await page.goto("/");
  await signIn(page, accounts.admin);

  const stamp = Date.now();
  const created = await page.evaluate(async ({ stamp }) => {
    const headers = { "content-type": "application/json" };
    const courseResponse = await fetch("/api/courses", { method: "POST", headers, body: JSON.stringify({ title: `Preview Interactions ${stamp}`, category: "Safety", audience: "Both", questionCount: 1, passingScore: 80, requireUploads: false }) });
    const coursePayload = await courseResponse.json();
    const course = coursePayload.course;
    const specs = [
      ["multiple-choice", { body: "Choose the correct response.", options: ["Correct option", "Wrong option"], correctAnswer: 0, correctFeedback: "Correct preview.", incorrectFeedback: "Incorrect preview." }],
      ["true-false", { body: "Choose the correct value.", statement: "This is true.", correctAnswer: true, correctFeedback: "Correct.", incorrectFeedback: "Incorrect." }],
      ["multiple-selection", { body: "Choose all correct items.", options: ["One", "Two"], correctAnswers: [0, 1], correctFeedback: "Correct.", incorrectFeedback: "Incorrect." }],
      ["sorting", { body: "Put the items in order.", items: [{ id: "a", label: "Inspect" }, { id: "b", label: "Secure" }], correctOrder: ["a", "b"], correctFeedback: "Correct.", incorrectFeedback: "Incorrect." }],
      ["hotspot", { body: "Identify the correct area.", imageUrl: "/favicon.ico", alt: "Preview hotspot image", hotspots: [{ id: "correct-area", label: "Correct area", x: .5, y: .5, width: .12, height: .12, correct: true }], correctHotspots: ["correct-area"], correctFeedback: "Correct.", incorrectFeedback: "Incorrect." }],
      ["scenario", { body: "Choose the safest response.", steps: [{ id: "start", title: "Decision point", body: "A cargo issue is discovered.", choices: [{ id: "stop", label: "Stop and inspect", consequence: "The load is secured safely.", feedback: "Correct path.", outcome: "correct", nextStepId: "" }] }], startStepId: "start", correctChoice: "stop", correctFeedback: "Correct.", incorrectFeedback: "Incorrect." }],
      ["matching", { body: "Match each item.", pairs: [{ id: "pair-a", left: "First", right: "A" }], rightOptions: [{ id: "right-a", label: "A" }], correctPairs: { "pair-a": "right-a" }, correctFeedback: "Correct.", incorrectFeedback: "Incorrect." }]
    ];
    for (const [index, [type, config]] of specs.entries()) {
      await fetch(`/api/courses/${course.id}/interactive`, { method: "POST", headers, body: JSON.stringify({ title: `${type}-${stamp}-${index}`, type, required: false, config }) });
    }
    return course;
  }, { stamp });

  await clickNavigation(page, "Course library");
  const card = page.locator(".course-card").filter({ has: page.getByRole("heading", { name: created.title, exact: true }) });
  await card.getByRole("button", { name: "Edit course" }).click();

  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await expect(page.locator("#visual-interactive-builder")).toBeVisible();

    const mc = page.locator(".visual-component-card").filter({ hasText: `multiple-choice-${stamp}-0` });
    await mc.getByRole("button", { name: "Preview" }).click();
    await expect(page.locator("#visual-individual-preview")).toBeVisible();
    await page.locator("#visual-individual-preview").getByRole("radio").first().check();
    await page.locator("#visual-individual-preview").getByRole("button", { name: "Check response" }).click();
    await expect(page.locator("#visual-individual-preview").locator(".preview-feedback")).toContainText(/Correct|completed/i);
    await page.locator("#visual-individual-preview").getByRole("button", { name: "Back to editor" }).click();

    const sorting = page.locator(".visual-component-card").filter({ hasText: `sorting-${stamp}-3` });
    await sorting.getByRole("button", { name: "Preview" }).click();
    await expect(page.locator("#visual-individual-preview").locator("[data-preview-sort]")).toBeVisible();
    await page.locator("#visual-individual-preview").getByRole("button", { name: "Check response" }).click();
    await expect(page.locator("#visual-individual-preview").locator(".preview-feedback")).toBeVisible();
    await page.locator("#visual-individual-preview").getByRole("button", { name: "Back to editor" }).click();

    const hotspot = page.locator(".visual-component-card").filter({ hasText: `hotspot-${stamp}-4` });
    await hotspot.getByRole("button", { name: "Preview" }).click();
    await expect(page.locator("#visual-individual-preview").locator("[data-preview-hotspot-id]")).toBeVisible();
    await page.locator("#visual-individual-preview").locator("[data-preview-hotspot-id]").click();
    await page.locator("#visual-individual-preview").getByRole("button", { name: "Check response" }).click();
    await expect(page.locator("#visual-individual-preview").locator(".preview-feedback")).toContainText(/Correct|completed/i);
    await page.locator("#visual-individual-preview").getByRole("button", { name: "Back to editor" }).click();

    const matching = page.locator(".visual-component-card").filter({ hasText: `matching-${stamp}-6` });
    await matching.getByRole("button", { name: "Preview" }).click();
    await page.locator("#visual-individual-preview").getByRole("combobox").selectOption("right-a");
    await page.locator("#visual-individual-preview").getByRole("button", { name: "Check response" }).click();
    await expect(page.locator("#visual-individual-preview").locator(".preview-feedback")).toContainText(/Correct|completed/i);
    await page.locator("#visual-individual-preview").getByRole("button", { name: "Back to editor" }).click();

    const scenario = page.locator(".visual-component-card").filter({ hasText: `scenario-${stamp}-5` });
    await scenario.getByRole("button", { name: "Preview" }).click();
    await expect(page.locator("#visual-individual-preview").getByText("Decision point")).toBeVisible();
    await page.locator("#visual-individual-preview").getByRole("button", { name: /Stop and inspect/ }).click();
    await expect(page.locator("#visual-individual-preview").getByText(/Correct path selected/i)).toBeVisible();
    await page.locator("#visual-individual-preview").getByRole("button", { name: "Back to editor" }).click();
  }

  await page.getByRole("button", { name: "Preview course" }).click();
  await expect(page.locator("#visual-course-preview")).toBeVisible({ timeout: 15000 });
  await expect(page.locator("#visual-course-preview").locator(".visual-course-preview-step")).toHaveCount(7);
  await page.locator("#visual-course-preview").getByRole("button", { name: "Back to editor" }).click();
});

test("learner preview read-only banner remains visible on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await signIn(page, accounts.admin);
  await clickNavigation(page, "Account management");
  const section = page.locator("#learner-preview-section");
  await expect(section.getByRole("heading", { name: "View as learner" })).toBeVisible();
  await expect(page.getByText(/Developer only/i)).toBeVisible();
});
