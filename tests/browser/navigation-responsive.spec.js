import { expect, test } from "@playwright/test";
import { accounts, signIn } from "./helpers.js";

// Phones and tablets (<= 1100px) navigate with the white dropdown under the brand button only; the blue
// sidebar is removed from the layout and there is no backdrop. Desktop keeps the blue sidebar overlay.
const compactSizes = [
  { name: "phone portrait", width: 390, height: 844 },
  { name: "phone landscape", width: 740, height: 360 },
  { name: "tablet portrait", width: 820, height: 1180 },
  { name: "tablet landscape", width: 1024, height: 768 }
];

const rect = (locator) => locator.evaluate((element) => {
  const { x, y, width, height } = element.getBoundingClientRect();
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
});

for (const size of compactSizes) {
  test(`${size.name}: only the white dropdown is used, it overlays the content, closes on selection or outside tap, and never overflows`, async ({ page }) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    await page.goto("/");
    await signIn(page, accounts.driver);

    // The blue sidebar and its backdrop do not exist at this width.
    await expect(page.locator("#sidebar")).toBeHidden();
    expect(await page.locator("#sidebar").evaluate((element) => getComputedStyle(element).display)).toBe("none");
    expect(await page.locator("#nav-scrim, .nav-scrim").count()).toBe(0);
    await expect(page.locator("#nav-toggle")).toBeVisible();
    await expect(page.locator("#dropdown-nav")).not.toHaveClass(/is-open/);
    await expect(page.locator("#dropdown-nav")).toBeHidden();

    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    const mainBefore = await rect(page.locator("#main"));
    const scrollWidthBefore = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidthBefore).toBeLessThanOrEqual(size.width);

    // Tapping the logo/title opens the dropdown and nothing else.
    await page.locator("#nav-toggle").click();
    await expect(page.locator("#dropdown-nav")).toHaveClass(/is-open/);
    await expect(page.locator("#dropdown-nav")).toBeVisible();
    await expect(page.locator("#nav-toggle")).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#sidebar")).not.toHaveClass(/is-open/);
    expect(await page.locator("#sidebar").evaluate((element) => getComputedStyle(element).display)).toBe("none");
    expect(await page.evaluate(() => document.body.classList.contains("nav-open"))).toBe(false);

    // Role-based items are intact (driver: My training, My tests, My certificates, My achievements) with their icons.
    const items = page.locator("#dropdown-nav .dropdown-menu-item");
    await expect(items).toHaveText(["📚My training", "📝My tests", "🏆My certificates", "🏅My achievements"]);
    expect(await page.locator("#dropdown-nav").evaluate((element) => getComputedStyle(element).backgroundColor)).toBe("rgb(255, 255, 255)");

    // It overlays the page: the content area did not move or resize and the page did not grow sideways.
    const menu = await rect(page.locator("#dropdown-nav"));
    expect(await rect(page.locator("#main"))).toEqual(mainBefore);
    expect(menu.x + menu.width).toBeLessThanOrEqual(size.width);
    expect(menu.y + menu.height).toBeLessThanOrEqual(size.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
    expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(size.width);
    const scrolling = await page.locator("#dropdown-nav").evaluate((element) => ({
      overflowY: getComputedStyle(element).overflowY, overscroll: getComputedStyle(element).overscrollBehaviorY, position: getComputedStyle(element).position
    }));
    expect(scrolling).toEqual({ overflowY: "auto", overscroll: "contain", position: "absolute" });

    // Tapping outside closes it; tapping the brand again re-opens it; selecting an item navigates and closes it.
    await page.mouse.click(size.width - 10, size.height - 10);
    await expect(page.locator("#dropdown-nav")).not.toHaveClass(/is-open/);
    await expect(page.locator("#nav-toggle")).toHaveAttribute("aria-expanded", "false");
    await page.locator("#nav-toggle").click();
    await expect(page.locator("#dropdown-nav")).toHaveClass(/is-open/);
    await items.filter({ hasText: "My tests" }).click();
    await expect(page.getByRole("heading", { name: "My tests" })).toBeVisible();
    await expect(page.locator("#dropdown-nav")).not.toHaveClass(/is-open/);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    const mainAfter = await rect(page.locator("#main"));
    expect([mainAfter.x, mainAfter.width]).toEqual([mainBefore.x, mainBefore.width]);

    // Escape also closes it and returns focus to the brand button.
    await page.locator("#nav-toggle").click();
    await expect(page.locator("#dropdown-nav")).toHaveClass(/is-open/);
    await page.keyboard.press("Escape");
    await expect(page.locator("#dropdown-nav")).not.toHaveClass(/is-open/);
    await expect(page.locator("#nav-toggle")).toBeFocused();
  });
}

test("phone: a long administrator menu scrolls inside the dropdown while the page stays still", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 560 });
  await page.goto("/");
  await signIn(page, accounts.admin);
  await page.evaluate(() => window.scrollTo(0, 6));
  const pageScroll = await page.evaluate(() => window.scrollY);
  await page.locator("#nav-toggle").click();
  const menu = page.locator("#dropdown-nav");
  await expect(menu).toHaveClass(/is-open/);
  await expect(menu.locator(".dropdown-menu-item")).toHaveCount(15);
  const metrics = await menu.evaluate((element) => ({ scrollable: element.scrollHeight > element.clientHeight + 1, bottom: Math.round(element.getBoundingClientRect().bottom) }));
  expect(metrics.scrollable).toBe(true);
  expect(metrics.bottom).toBeLessThanOrEqual(560);
  const box = await menu.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + 40);
  await page.mouse.wheel(0, 3000);
  await expect.poll(() => menu.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expect(menu.locator(".dropdown-menu-item").last()).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBe(pageScroll);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("desktop: the blue sidebar overlay works as before, the dropdown stays closed, and resizing never leaves both open", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 800 });
  await page.goto("/");
  await signIn(page, accounts.admin);
  await expect(page.locator("#nav-toggle")).toBeHidden();
  await expect(page.locator("#sidebar")).toBeVisible();
  const mainBefore = await rect(page.locator("#main"));
  const railWidth = (await rect(page.locator("#sidebar"))).width;
  expect(railWidth).toBe(76);

  await page.locator("#sidebar-brand-toggle").hover();
  await expect(page.locator("#sidebar")).toHaveClass(/is-open/);
  await expect(page.locator("#sidebar-brand-toggle")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#dropdown-nav")).not.toHaveClass(/is-open/);
  await expect(page.locator("#dropdown-nav")).toBeHidden();
  await expect.poll(async () => (await rect(page.locator("#sidebar"))).width).toBe(340);
  expect(await rect(page.locator("#main"))).toEqual(mainBefore);
  expect(await page.locator("#sidebar").evaluate((element) => getComputedStyle(element).backgroundColor)).toBe("rgb(17, 39, 64)");
  await expect(page.locator("#nav .nav-btn")).toHaveCount(15);
  expect(await page.locator("#nav").evaluate((element) => getComputedStyle(element).overflowY)).toBe("auto");

  // Clicking a destination closes the overlay; clicking outside closes it too.
  await page.locator("#nav .nav-btn", { hasText: "Reports" }).click();
  await expect(page.getByRole("heading", { name: "Reports" })).toBeVisible();
  await expect(page.locator("#sidebar")).not.toHaveClass(/is-open/);
  await page.locator("#sidebar-brand-toggle").hover();
  await expect(page.locator("#sidebar")).toHaveClass(/is-open/);
  await page.mouse.click(1200, 600);
  await expect(page.locator("#sidebar")).not.toHaveClass(/is-open/);

  // Shrinking to a phone while the sidebar is open closes it; the dropdown takes over and is closed too.
  await page.locator("#sidebar-brand-toggle").hover();
  await expect(page.locator("#sidebar")).toHaveClass(/is-open/);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator("#sidebar")).not.toHaveClass(/is-open/);
  await expect(page.locator("#sidebar")).toBeHidden();
  await expect(page.locator("#dropdown-nav")).not.toHaveClass(/is-open/);
  await page.locator("#nav-toggle").click();
  await expect(page.locator("#dropdown-nav")).toHaveClass(/is-open/);
  // Growing back to desktop closes the dropdown and restores the sidebar rail without opening it.
  await page.setViewportSize({ width: 1366, height: 800 });
  await expect(page.locator("#dropdown-nav")).not.toHaveClass(/is-open/);
  await expect(page.locator("#nav-toggle")).toBeHidden();
  await expect(page.locator("#sidebar")).toBeVisible();
  await expect(page.locator("#sidebar")).not.toHaveClass(/is-open/);
  const openStates = await page.evaluate(() => [document.querySelector("#sidebar").classList.contains("is-open"), document.querySelector("#dropdown-nav").classList.contains("is-open")]);
  expect(openStates).toEqual([false, false]);
});
