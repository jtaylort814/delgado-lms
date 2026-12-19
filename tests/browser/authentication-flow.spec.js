import { expect, test } from "@playwright/test";

test("frontend displays login page with demo accounts", async ({ page }) => {
  await page.goto("http://127.0.0.1:8000/");
  await page.waitForTimeout(2500);
  
  const heading = page.locator("h1");
  const headingText = await heading.textContent();
  expect(headingText).toContain("Sign in to the Training Center");
  
  const demoNotice = page.locator(".demo-accounts-notice");
  await expect(demoNotice).toBeVisible();
});

test("admin login succeeds", async ({ page }) => {
  await page.goto("http://127.0.0.1:8000/");
  await page.waitForTimeout(2500);
  
  await page.fill("#email", "admin@delgado.local");
  await page.fill("#password", "local-only-change-me");
  
  // Find and click the Sign In button by role
  const signInButton = page.locator("button:has-text('Sign In')");
  await signInButton.click();
  
  // Wait for dashboard to render - check for the actual heading that appears
  await page.waitForTimeout(1000);
  const adminDashboard = page.locator("h1:has-text('Administrator Dashboard')");
  await expect(adminDashboard).toBeVisible({ timeout: 10000 });
});

test("driver login succeeds", async ({ page }) => {
  await page.goto("http://127.0.0.1:8000/");
  await page.waitForTimeout(2500);
  
  await page.fill("#email", "driver@delgado.local");
  await page.fill("#password", "local-only-change-me");
  
  const signInButton = page.locator("button:has-text('Sign In')");
  await signInButton.click();
  
  await page.waitForTimeout(1000);
  const driverPortal = page.locator("h1:has-text('Driver Training Portal')");
  await expect(driverPortal).toBeVisible({ timeout: 10000 });
});

test("office employee login succeeds", async ({ page }) => {
  await page.goto("http://127.0.0.1:8000/");
  await page.waitForTimeout(2500);
  
  await page.fill("#email", "office@delgado.local");
  await page.fill("#password", "local-only-change-me");
  
  const signInButton = page.locator("button:has-text('Sign In')");
  await signInButton.click();
  
  await page.waitForTimeout(1000);
  const officPortal = page.locator("h1:has-text('Office Employee Training Portal')");
  await expect(officPortal).toBeVisible({ timeout: 10000 });
});
