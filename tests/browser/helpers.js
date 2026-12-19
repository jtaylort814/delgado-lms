import { expect } from "@playwright/test";

// Navigation design: on desktop (> 1100px) the sidebar expands when the brand button is hovered and
// the main navigation lives in #nav; at compact widths the top-bar brand toggle (#nav-toggle) opens
// the dropdown menu (#dropdown-nav). Both menus render the same role-based items.
export async function clickNavigation(page, label) {
  const compactToggle = page.locator("#nav-toggle");
  if (await compactToggle.isVisible()) {
    if (await compactToggle.getAttribute("aria-expanded") !== "true") await compactToggle.click();
    await page.locator("#dropdown-nav").getByRole("button", { name: label }).click();
    return;
  }
  const sidebar = page.locator("#sidebar");
  if (!(await sidebar.evaluate((element) => element.classList.contains("is-open")))) {
    await page.locator("#sidebar-brand-toggle").hover();
  }
  await page.locator("#nav").getByRole("button", { name: label }).click();
}

export const accounts = {
  admin: { email: "admin@delgado.local", password: "local-only-change-me", heading: "Administrator Dashboard" },
  driver: { email: "driver@delgado.local", password: "local-only-change-me", heading: "Driver Training Portal" },
  office: { email: "office@delgado.local", password: "local-only-change-me", heading: "Office Employee Training Portal" }
};

export async function expectLoginPage(page) {
  await expect(page.getByRole("heading", { name: "Sign in to the Training Center" })).toBeVisible();
}

// Signs in through the branded login page and waits for the role-specific portal heading.
export async function signIn(page, account) {
  await expectLoginPage(page);
  await page.fill("#email", account.email);
  await page.fill("#password", account.password);
  await page.getByRole("button", { name: "Sign In" }).click();
  await expect(page.getByRole("heading", { name: account.heading })).toBeVisible();
}
