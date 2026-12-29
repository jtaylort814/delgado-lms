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

  const courseCard = page.locator(".course-card").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  await courseCard.getByRole("button", { name: "Edit course" }).click();
  const components = page.locator("#backend-interactive-list");
  await expect(components.getByText("No interactive components yet.")).toBeVisible();
  await page.getByLabel("Component title").fill("Securement knowledge check");
  await page.getByLabel("Component type").selectOption("multiple-choice");
  await page.getByLabel("Component configuration (JSON)").fill(JSON.stringify({ body: "Choose the correct first step.", options: ["Inspect cargo", "Drive away"], correctAnswer: 0, correctFeedback: "Correct.", incorrectFeedback: "Review the securement procedure." }));
  await page.getByText("Required for assessment access").click();
  await page.getByRole("button", { name: "Add component" }).click();

  await expect(components.locator(".course-content-name strong")).toHaveText(["Securement knowledge check"]);
  await expect(components.getByText("multiple-choice · Required")).toBeVisible();
  await components.getByRole("button", { name: "Duplicate" }).click();
  await expect(components.locator(".course-content-name strong")).toHaveText(["Securement knowledge check", "Securement knowledge check (Copy)"]);
  await components.locator(".course-content-row").filter({ hasText: "Securement knowledge check (Copy)" }).getByRole("button", { name: "Move up" }).click();
  await expect(components.locator(".course-content-name strong")).toHaveText(["Securement knowledge check (Copy)", "Securement knowledge check"]);
  page.once("dialog", (dialog) => dialog.accept());
  await components.locator(".course-content-row").filter({ hasText: "Securement knowledge check (Copy)" }).getByRole("button", { name: "Remove" }).click();
  await expect(components.locator(".course-content-name strong")).toHaveText(["Securement knowledge check"]);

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
