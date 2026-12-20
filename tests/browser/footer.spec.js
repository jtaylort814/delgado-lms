import { expect, test } from "@playwright/test";
import { accounts, signIn } from "./helpers.js";

const notice = `© ${new Date().getFullYear()} Delgado Logistics, LLC. All rights reserved.`;

async function footerMetrics(page) {
  return page.evaluate(() => {
    const footer = document.querySelector("footer").getBoundingClientRect();
    const copyright = document.querySelector("#footer-copyright");
    const box = copyright.getBoundingClientRect();
    const main = document.querySelector("#main").getBoundingClientRect();
    const sidebar = document.querySelector("#sidebar");
    const sidebarBox = sidebar && getComputedStyle(sidebar).display !== "none" ? sidebar.getBoundingClientRect() : null;
    const style = getComputedStyle(copyright);
    return {
      text: copyright.textContent.replace(/\s+/g, " ").trim(),
      footerLeft: footer.left, footerRight: footer.right, footerTop: footer.top,
      left: box.left, right: box.right, width: box.width,
      mainBottom: main.bottom, sidebarRight: sidebarBox ? sidebarBox.right : 0,
      fontSize: Number.parseFloat(style.fontSize), fontWeight: style.fontWeight, color: style.color, fontFamily: style.fontFamily,
      pageWidth: document.documentElement.scrollWidth
    };
  });
}

for (const [role, account] of Object.entries(accounts)) {
  test(`${role} portal shows the copyright notice bottom-right on desktop and centered on a phone`, async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 800 });
    await page.goto("/");
    await signIn(page, account);
    await expect(page.locator("#footer-copyright")).toHaveText(notice);
    let metrics = await footerMetrics(page);
    // Right-aligned inside the content column, below the page content, clear of the sidebar, subtle type.
    expect(metrics.footerRight - metrics.right).toBeLessThanOrEqual(40);
    expect(metrics.left).toBeGreaterThan((metrics.footerLeft + metrics.footerRight) / 2);
    expect(metrics.footerTop).toBeGreaterThanOrEqual(metrics.mainBottom - 1);
    expect(metrics.footerLeft).toBeGreaterThanOrEqual(metrics.sidebarRight - 1);
    expect(metrics.fontSize).toBeLessThanOrEqual(12);
    expect(metrics.fontWeight).toBe("400");
    expect(metrics.color).toBe("rgb(94, 113, 130)");
    expect(metrics.fontFamily).toContain("Aptos");
    expect(metrics.pageWidth).toBeLessThanOrEqual(1366);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator("#footer-copyright")).toHaveText(notice);
    metrics = await footerMetrics(page);
    const footerCenter = (metrics.footerLeft + metrics.footerRight) / 2;
    const textCenter = (metrics.left + metrics.right) / 2;
    expect(Math.abs(footerCenter - textCenter)).toBeLessThanOrEqual(2);
    expect(metrics.footerTop).toBeGreaterThanOrEqual(metrics.mainBottom - 1);
    expect(metrics.pageWidth).toBeLessThanOrEqual(390);
  });
}
