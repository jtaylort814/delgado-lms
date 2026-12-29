import { expect, test } from "@playwright/test";
import { accounts, signIn } from "./helpers.js";

// The administrator menu has the most destinations (ending with System settings), so it is the one that
// must stay reachable when the browser is short. Each scenario opens the menu, checks the brand/header stays
// put, scrolls the list to its end, and verifies the page behind never moves or resizes.
const scenarios = [
  { name: "short desktop window", width: 1280, height: 520, compact: false },
  { name: "laptop", width: 1366, height: 640, compact: false },
  { name: "tall desktop", width: 1440, height: 1000, compact: false },
  { name: "tablet portrait", width: 820, height: 1180, compact: true },
  { name: "tablet landscape (short)", width: 1024, height: 560, compact: true },
  { name: "phone", width: 390, height: 700, compact: true },
  { name: "phone landscape", width: 740, height: 360, compact: true }
];

async function openMenu(page, compact) {
  if (compact) {
    await page.locator("#nav-toggle").click();
    await expect(page.locator("#dropdown-nav")).toHaveClass(/is-open/);
    return { menu: page.locator("#dropdown-nav"), items: "#dropdown-nav .dropdown-menu-item", anchor: page.locator("#nav-toggle") };
  }
  await page.locator("#sidebar-brand-toggle").hover();
  await expect(page.locator("#sidebar")).toHaveClass(/is-open/);
  return { menu: page.locator("#nav"), items: "#nav .nav-btn", anchor: page.locator("#sidebar-brand-toggle") };
}

const rect = (locator) => locator.evaluate((element) => {
  const { x, y, width, height } = element.getBoundingClientRect();
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
});

// Opening animates (sidebar width/max-height, dropdown slide); measure only once the geometry stops changing.
async function settled(locator) {
  let previous = await rect(locator);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await locator.page().waitForTimeout(60);
    const current = await rect(locator);
    if (JSON.stringify(current) === JSON.stringify(previous)) return current;
    previous = current;
  }
  return previous;
}

for (const scenario of scenarios) {
  test(`navigation scrolls independently and stays within the viewport: ${scenario.name}`, async ({ page }) => {
    await page.setViewportSize({ width: scenario.width, height: scenario.height });
    await page.goto("/");
    await signIn(page, accounts.admin);
    // Give the page some scroll offset so background movement would be detectable. At compact widths the
    // toggle lives in the non-sticky top bar, so the offset keeps it fully visible (as it must be to be tapped).
    await page.evaluate((offset) => window.scrollTo(0, offset), scenario.compact ? 8 : 80);
    const pageScroll = await page.evaluate(() => window.scrollY);
    const mainBefore = await rect(page.locator("#main"));

    const { menu, items, anchor } = await openMenu(page, scenario.compact);
    await settled(menu);
    const anchorBefore = await settled(anchor);
    const metrics = await menu.evaluate((element) => ({
      bottom: Math.round(element.getBoundingClientRect().bottom),
      scrollable: element.scrollHeight > element.clientHeight + 1,
      horizontal: element.scrollWidth > element.clientWidth + 1,
      overflowY: getComputedStyle(element).overflowY,
      overflowX: getComputedStyle(element).overflowX,
      overscroll: getComputedStyle(element).overscrollBehaviorY
    }));
    // The menu never extends past the bottom of the browser window, never scrolls sideways, and contains its scroll.
    expect(metrics.bottom).toBeLessThanOrEqual(scenario.height);
    expect(metrics.horizontal).toBe(false);
    expect(metrics.overflowX).toBe("hidden");
    expect(metrics.overflowY).toBe("auto");
    expect(metrics.overscroll).toBe("contain");
    expect(await page.locator(items).count()).toBe(15);

    const lastItem = page.locator(items).last();
    await expect(lastItem).toHaveText(/System settings/);
    const menuBox = await menu.boundingBox();
    const fitsWithoutScrolling = !metrics.scrollable;
    if (!fitsWithoutScrolling) {
      // The last item starts out of view and comes into view by scrolling the menu, not the page.
      const lastBefore = await rect(lastItem);
      expect(lastBefore.y + lastBefore.height).toBeGreaterThan(menuBox.y + menuBox.height + 1);
      await page.mouse.move(menuBox.x + menuBox.width / 2, menuBox.y + 30);
      await page.mouse.wheel(0, 4000);
      await expect.poll(() => menu.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    } else {
      await page.mouse.move(menuBox.x + menuBox.width / 2, menuBox.y + 30);
      await page.mouse.wheel(0, 4000);
    }
    const lastAfter = await rect(lastItem);
    expect(lastAfter.y).toBeGreaterThanOrEqual(Math.round(menuBox.y) - 1);
    expect(lastAfter.y + lastAfter.height).toBeLessThanOrEqual(Math.round(menuBox.y + menuBox.height) + 1);
    await expect(lastItem).toBeInViewport();

    // Logo/header is stationary; the page behind did not scroll, and the content area did not move or resize.
    expect(await rect(anchor)).toEqual(anchorBefore);
    expect(await page.evaluate(() => window.scrollY)).toBe(pageScroll);
    expect(await rect(page.locator("#main"))).toEqual(mainBefore);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(scenario.width);

    // Every destination remains usable: the last one navigates and closes the menu.
    await lastItem.click();
    await expect(page.getByRole("heading", { name: /System settings/i })).toBeVisible();
    if (scenario.compact) await expect(page.locator("#dropdown-nav")).not.toHaveClass(/is-open/);
    else await expect(page.locator("#sidebar")).not.toHaveClass(/is-open/);
    const mainAfterNavigation = await rect(page.locator("#main"));
    expect([mainAfterNavigation.x, mainAfterNavigation.width]).toEqual([mainBefore.x, mainBefore.width]);
  });
}

test("desktop sidebar keeps the brand header and footer fixed while only the list scrolls", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 520 });
  await page.goto("/");
  await signIn(page, accounts.admin);
  await page.locator("#sidebar-brand-toggle").hover();
  await expect(page.locator("#sidebar")).toHaveClass(/is-open/);
  await settled(page.locator("#nav"));
  const layout = await page.evaluate(() => {
    const sidebar = document.querySelector("#sidebar").getBoundingClientRect();
    const brand = document.querySelector("#sidebar-brand-toggle").getBoundingClientRect();
    const nav = document.querySelector("#nav").getBoundingClientRect();
    const foot = document.querySelector(".sidefoot").getBoundingClientRect();
    return {
      sidebarHeight: Math.round(sidebar.height), viewport: innerHeight, sidebarOverflow: getComputedStyle(document.querySelector("#sidebar")).overflow,
      brandBottom: Math.round(brand.bottom), navTop: Math.round(nav.top), navBottom: Math.round(nav.bottom), footTop: Math.round(foot.top), footBottom: Math.round(foot.bottom)
    };
  });
  expect(layout.sidebarHeight).toBe(layout.viewport);
  expect(layout.sidebarOverflow).toBe("hidden");
  expect(layout.brandBottom).toBeLessThanOrEqual(layout.navTop);
  expect(layout.navBottom).toBeLessThanOrEqual(layout.footTop);
  expect(layout.footBottom).toBeLessThanOrEqual(layout.viewport);

  const brandBefore = await rect(page.locator("#sidebar-brand-toggle"));
  const footBefore = await rect(page.locator(".sidefoot"));
  await page.locator("#nav").evaluate((element) => { element.scrollTop = element.scrollHeight; });
  expect(await rect(page.locator("#sidebar-brand-toggle"))).toEqual(brandBefore);
  expect(await rect(page.locator(".sidefoot"))).toEqual(footBefore);
  await expect(page.locator("#nav .nav-btn").last()).toBeInViewport();

  // Growing the window hands the extra height to the list (15 Developer destinations fit at 1100px);
  // shrinking it brings scrolling back.
  await page.setViewportSize({ width: 1280, height: 1100 });
  await page.locator("#sidebar-brand-toggle").hover();
  await settled(page.locator("#nav"));
  expect(await page.locator("#nav").evaluate((element) => element.scrollHeight > element.clientHeight + 1)).toBe(false);
  expect(await page.locator("#sidebar").evaluate((element) => Math.round(element.getBoundingClientRect().height))).toBe(1100);
  await page.setViewportSize({ width: 1280, height: 480 });
  await page.locator("#sidebar-brand-toggle").hover();
  await settled(page.locator("#nav"));
  expect(await page.locator("#nav").evaluate((element) => element.scrollHeight > element.clientHeight + 1)).toBe(true);
});
