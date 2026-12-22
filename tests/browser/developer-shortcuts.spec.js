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
