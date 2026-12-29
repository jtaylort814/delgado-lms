import { expect, test } from "@playwright/test";
import { accounts, clickNavigation, signIn } from "./helpers.js";

test("developer can add, preview, reorder, and remove interactive lesson components", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await signIn(page, accounts.admin);
  await clickNavigation(page, "Course library");

  await page.getByRole("button", { name: "Create course" }).click();
  const stamp = Date.now();
  const title = `Interactive Browser ${stamp}`;
  await page.getByLabel("Course title").fill(title);
  await page.getByLabel("Category").fill("Safety");
  await page.getByLabel("Description").fill("A professional interactive learning exercise.");
  await page.getByLabel("Optional introductory text").fill("Review the instructions before continuing.");
  await page.locator("#backend-course-form").getByRole("button", { name: "Create course", exact: true }).click();
  await expect(page.getByText(title)).toBeVisible();

  await page.getByRole("button", { name: "Edit course" }).last().click();
  await page.getByLabel("Component title").fill("Securement knowledge check");
  await page.getByLabel("Component type").selectOption("multiple-choice");
  await page.getByLabel("Component configuration (JSON)").fill(JSON.stringify({ body: "Choose the correct first step.", options: ["Inspect cargo", "Drive away"], correctAnswer: 0, correctFeedback: "Correct.", incorrectFeedback: "Review the securement procedure." }));
  await page.getByText("Required for assessment access").click();
  await page.getByRole("button", { name: "Add component" }).click();

  await expect(page.getByText("Securement knowledge check")).toBeVisible();
  await expect(page.getByText("multiple-choice · Required")).toBeVisible();
  await page.getByRole("button", { name: "Duplicate" }).click();
  await expect(page.getByText("Securement knowledge check (Copy)")).toBeVisible();
  await page.getByRole("button", { name: "Move up" }).last().click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Remove" }).last().click();

  await page.getByRole("button", { name: "Cancel" }).click();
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
