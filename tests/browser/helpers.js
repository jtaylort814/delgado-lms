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

// Each portal shows a white role icon in the circular profile indicator, labelled for assistive tech.
export async function expectProfileIcon(page, role, label) {
  const avatar = page.locator("#profile-avatar");
  await expect(avatar).toBeVisible();
  await expect(avatar).toHaveAttribute("data-role", role);
  await expect(avatar).toHaveAttribute("aria-label", `${label} account`);
  await expect(avatar).toHaveAttribute("title", `${label} account`);
  await expect(avatar.locator("svg")).toHaveCount(1);
  await expect(avatar).toHaveText("");
  const metrics = await avatar.evaluate((element) => {
    const style = getComputedStyle(element);
    const icon = element.querySelector("svg");
    const box = element.getBoundingClientRect();
    const iconBox = icon.getBoundingClientRect();
    return {
      size: [box.width, box.height],
      radius: style.borderRadius,
      background: style.backgroundColor,
      icon: [iconBox.width, iconBox.height],
      stroke: getComputedStyle(icon).stroke,
      centered: Math.abs((iconBox.left + iconBox.width / 2) - (box.left + box.width / 2)) < 1 && Math.abs((iconBox.top + iconBox.height / 2) - (box.top + box.height / 2)) < 1
    };
  });
  expect(metrics.size).toEqual([38, 38]);
  expect(metrics.radius).toBe("50%");
  expect(metrics.background).toBe("rgb(17, 39, 64)");
  expect(metrics.icon).toEqual([22, 22]);
  expect(metrics.stroke).toBe("rgb(255, 255, 255)");
  expect(metrics.centered).toBe(true);
}

export async function expectTextOnlySignOut(page) {
  const button = page.locator("#backend-logout");
  await expect(button).toBeVisible();
  await expect(button).toHaveText("Sign Out");
  await expect(button.locator("span, img, svg")).toHaveCount(0);
  await expect(button).toHaveCSS("justify-content", "center");
}

// The shield favicon is declared once in index.html, so it applies to the login page and every portal.
export async function expectShieldFavicon(page) {
  const links = await page.locator('link[rel~="icon"]').evaluateAll((elements) => elements.map((link) => link.getAttribute("href")));
  expect(links).toEqual([
    "assets/favicon-16.png?v=20261219",
    "assets/favicon-32.png?v=20261219",
    "assets/favicon-48.png?v=20261219",
    "assets/favicon.ico?v=20261219"
  ]);
  const loaded = await page.evaluate(async (hrefs) => Promise.all(hrefs.map(async (href) => {
    const response = await fetch(href, { cache: "no-store" });
    return [response.status, response.headers.get("content-type")];
  })), links);
  expect(loaded.map(([status]) => status)).toEqual([200, 200, 200, 200]);
  expect(loaded.slice(0, 3).every(([, type]) => type === "image/png")).toBe(true);
  expect(await page.locator('link[href*="favicon.svg"]').count()).toBe(0);
}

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
