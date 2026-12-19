import { expect, test } from "@playwright/test";
import { accounts, expectLoginPage, expectShieldFavicon, signIn } from "./helpers.js";

test("frontend displays login page with demo accounts", async ({ page }) => {
  await page.goto("/");
  await expectLoginPage(page);
  await expect(page.locator("h1")).toContainText("Sign in to the Training Center");
  await expect(page.locator(".demo-accounts-notice")).toBeVisible();
  // Prototype-only controls and the Sign Out button stay hidden until a user is authenticated.
  await expect(page.locator("#role")).toBeHidden();
  await expect(page.locator("#reset")).toBeHidden();
  await expect(page.locator("#backend-logout")).toBeHidden();
  await expect(page.locator("#profile-avatar")).toBeHidden();
  await expectShieldFavicon(page);
});

test("admin login succeeds", async ({ page }) => {
  await page.goto("/");
  await signIn(page, accounts.admin);
  await expect(page.locator("h1:has-text('Administrator Dashboard')")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Quick Actions" })).toBeVisible();
  await expect(page.locator("#backend-logout")).toBeVisible();
});

test("driver login succeeds", async ({ page }) => {
  await page.goto("/");
  await signIn(page, accounts.driver);
  await expect(page.locator("h1:has-text('Driver Training Portal')")).toBeVisible();
});

test("office employee login succeeds", async ({ page }) => {
  await page.goto("/");
  await signIn(page, accounts.office);
  await expect(page.locator("h1:has-text('Office Employee Training Portal')")).toBeVisible();
});

test("sign out returns to the login page and clears the session", async ({ page }) => {
  await page.goto("/");
  await signIn(page, accounts.admin);
  await page.locator("#backend-logout").click();
  await expectLoginPage(page);
  await expect(page.locator("#backend-logout")).toBeHidden();
  const sessionStatus = await page.evaluate(async () => (await fetch("/api/session")).status);
  expect(sessionStatus).toBe(401);
  await page.reload();
  await expectLoginPage(page);
});

test("login page shows the session timeout notice after inactivity sign-out", async ({ page }) => {
  await page.goto("/?sessionTimeout=true");
  await expectLoginPage(page);
  await expect(page.getByRole("alert")).toContainText("session expired due to inactivity");
});
