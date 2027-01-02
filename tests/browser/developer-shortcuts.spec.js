import { expect, test } from "@playwright/test";
import { accounts, clickNavigation, signIn } from "./helpers.js";

test("both Developer Manage Users shortcuts open Account management", async ({ page }) => {
  await page.goto("/");
  await signIn(page, accounts.admin);
  await expect(page.getByRole("heading", { name: "Developer Dashboard" })).toBeVisible();
  await page.locator("#admin-action-users").click();
  await expect(page.getByRole("heading", { name: "Account management" })).toBeVisible();
  await clickNavigation(page, "Dashboard");
  await page.locator("#admin-action-manage-users").click();
  await expect(page.getByRole("heading", { name: "Account management" })).toBeVisible();
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`developer operations center is usable at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await signIn(page, accounts.admin);
    await clickNavigation(page, "Developer tools");
    await expect(page.getByRole("heading", { name: "Developer Operations Center" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Application Error Console" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Email Delivery Monitor" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Background Job Monitor" })).toBeVisible();
    await expect(page.getByText("Confirmed delivery unavailable")).toBeVisible();
    await expect(page.locator("#operations-errors")).not.toContainText("Loading");
    await page.locator("#operations-component").selectOption("API");
    await expect(page.locator("#operations-errors")).not.toContainText("Loading");
    await expect(page.locator("#operations-emails")).not.toContainText("Loading");
    await expect(page.locator("#operations-jobs")).not.toContainText("Loading");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}
