import { expect, test } from "@playwright/test";
import { accounts, clickNavigation, expectProfileIcon, expectShieldFavicon, expectTextOnlySignOut, signIn } from "./helpers.js";

test("admin login succeeds and shows admin dashboard", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("h1")).toContainText("Sign in");
  await signIn(page, accounts.admin);
  await expect(page.locator("text='Administrator Dashboard'")).toBeVisible();
  await expectProfileIcon(page, "admin", "Administrator");
  await expectTextOnlySignOut(page);
  await expectShieldFavicon(page);
  // Statistics cards and Quick Actions are part of the admin dashboard.
  await expect(page.locator(".stat-card")).toHaveCount(4);
  await expect(page.locator(".action-card")).toHaveCount(6);
  // Admin navigation exposes the full workspace, including backend-only tools, in both the sidebar
  // and the brand dropdown (items stay collapsed until the menu is opened).
  for (const label of ["Course library", "Reports", "Notifications", "Audit log", "Question bank", "Test builder"]) {
    await expect(page.locator("#nav .nav-btn .nav-label", { hasText: label })).toHaveCount(1);
    await expect(page.locator("#dropdown-nav .dropdown-menu-item .dropdown-label", { hasText: label })).toHaveCount(1);
  }
  await clickNavigation(page, "Question bank");
  await expect(page.getByRole("heading", { name: "Question bank" })).toBeVisible();
});

test("driver login succeeds and shows driver dashboard", async ({ page }) => {
  await page.goto("/");
  await signIn(page, accounts.driver);
  await expect(page.locator("text='Driver Training Portal'")).toBeVisible();
  await expectProfileIcon(page, "driver", "Driver");
  await expectTextOnlySignOut(page);
  await expectShieldFavicon(page);
  await expect(page.locator("#nav .nav-label", { hasText: "My tests" })).toHaveCount(1);
  await expect(page.locator("#nav .nav-label", { hasText: "Question bank" })).toHaveCount(0);
  await clickNavigation(page, "My tests");
  await expect(page.getByRole("heading", { name: "My tests" })).toBeVisible();
});

test("office employee login succeeds and shows office dashboard", async ({ page }) => {
  await page.goto("/");
  await signIn(page, accounts.office);
  await expect(page.locator("text='Office Employee Training Portal'")).toBeVisible();
  await expectProfileIcon(page, "office_employee", "Office Employee");
  await expectTextOnlySignOut(page);
  await expectShieldFavicon(page);
  await expect(page.locator("#nav .nav-label", { hasText: "My office training" })).toHaveCount(1);
  await expect(page.locator("#nav .nav-label", { hasText: "Question bank" })).toHaveCount(0);
});
