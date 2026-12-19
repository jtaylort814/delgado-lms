import { expect, test } from "@playwright/test";

test("admin login succeeds and shows admin dashboard", async ({ page }) => {
  await page.goto("http://127.0.0.1:8000/");
  await page.waitForTimeout(2500);
  
  // Check login page
  const loginHeading = page.locator("h1");
  const headingText = await loginHeading.textContent();
  expect(headingText).toContain("Sign in");
  
  // Login
  await page.fill("#email", "admin@delgado.local");
  await page.fill("#password", "local-only-change-me");
  
  const submit = page.locator("button[type='submit']");
  await submit.click();
  
  // Wait for dashboard to render
  await page.waitForTimeout(3000);
  
  // Check if dashboard loaded
  const dashboardHeading = page.locator("text='Administrator Dashboard'");
  await expect(dashboardHeading).toBeVisible();
});

test("driver login succeeds and shows driver dashboard", async ({ page }) => {
  await page.goto("http://127.0.0.1:8000/");
  await page.waitForTimeout(2500);
  
  await page.fill("#email", "driver@delgado.local");
  await page.fill("#password", "local-only-change-me");
  
  const submit = page.locator("button[type='submit']");
  await submit.click();
  
  await page.waitForTimeout(3000);
  
  const driverPortal = page.locator("text='Driver Training Portal'");
  await expect(driverPortal).toBeVisible();
});

test("office employee login succeeds and shows office dashboard", async ({ page }) => {
  await page.goto("http://127.0.0.1:8000/");
  await page.waitForTimeout(2500);
  
  await page.fill("#email", "office@delgado.local");
  await page.fill("#password", "local-only-change-me");
  
  const submit = page.locator("button[type='submit']");
  await submit.click();
  
  await page.waitForTimeout(3000);
  
  const officePortal = page.locator("text='Office Employee Training Portal'");
  await expect(officePortal).toBeVisible();
});
