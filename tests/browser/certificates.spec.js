import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { accounts, clickNavigation, expectLoginPage, signIn } from "./helpers.js";

// US Letter landscape in PDF points.
const LETTER_LANDSCAPE = { width: 792, height: 612 };
const stamp = Date.now().toString(36);
const courseTitle = `Certificate Course ${stamp}`;

async function parsePdf(bytes) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const document = await pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const pages = [];
  for (let number = 1; number <= document.numPages; number += 1) {
    const page = await document.getPage(number);
    const viewport = page.getViewport({ scale: 1 });
    const text = (await page.getTextContent()).items.map((item) => item.str).join(" ").replace(/\s+/g, " ");
    pages.push({ width: Math.round(viewport.width), height: Math.round(viewport.height), text });
  }
  return pages;
}

// Creates a published one-question course, assigns it, and completes it for the signed-in participant.
async function completeCourseAs(page, account, assignBody, prefix) {
  await page.goto("/");
  await signIn(page, accounts.admin);
  const testId = await page.evaluate(async ({ title, assignBody }) => {
    const headers = { "Content-Type": "application/json" };
    const { course } = await (await fetch("/api/courses", { method: "POST", headers, body: JSON.stringify({ title, category: "Safety", questionCount: 1, passingScore: 50, maxAttempts: 1, randomizeAnswers: false }) })).json();
    await fetch(`/api/question-banks/${course.questionBankId}/questions`, { method: "POST", headers, body: JSON.stringify({ prompt: `${title}: dock plates must be secured.`, type: "true-false", correctAnswer: 0 }) });
    await fetch(`/api/courses/${course.id}/publish`, { method: "POST" });
    await fetch("/api/training-assignments", { method: "POST", headers, body: JSON.stringify({ ...assignBody, testId: course.testId, dueDate: "2030-01-31" }) });
    return course.testId;
  }, { title: courseTitle, assignBody });
  await page.locator("#backend-logout").click();
  await expectLoginPage(page);
  await page.goto("/");
  await signIn(page, account);
  const status = await page.evaluate(async ({ testId, prefix }) => {
    const { attempt } = await (await fetch(`/api/${prefix}/tests/${testId}/attempts`, { method: "POST" })).json();
    const answers = Object.fromEntries(attempt.questions.map((question) => [question.id, 0]));
    const response = await fetch(`/api/${prefix}/attempts/${attempt.id}/submit`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ answers }) });
    return (await response.json()).course?.status;
  }, { testId, prefix });
  expect(status).toBe("Completed");
}

test("driver certificates print on exactly one US Letter landscape page with the chrome hidden, and export to a matching PDF", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 900 });
  await completeCourseAs(page, accounts.driver, { driverId: "DRV-LOCAL" }, "driver");
  await clickNavigation(page, "My certificates");
  const certificate = page.locator(".certificate").filter({ hasText: courseTitle });
  await expect(certificate).toBeVisible();
  await expect(certificate.locator(".certificate-logo")).toBeVisible();
  await expect(certificate).toContainText("Certificate of Completion");
  await expect(certificate).toContainText("Demo Driver");
  await expect(certificate).toContainText("Employee ID DRV-LOCAL");
  await expect(certificate).toContainText("Score 100%");
  const entry = certificate.locator("xpath=ancestor::section[contains(@class,'certificate-entry')]");
  await expect(entry.getByRole("button", { name: "Print Certificate" })).toBeVisible();
  await expect(entry.getByRole("button", { name: "Download PDF" })).toBeVisible();

  // Print Certificate: window.print() is stubbed so the print-mode classes can be inspected, then the page is
  // rendered the way the browser's print preview does (@page letter landscape, 0.5in margins).
  await page.evaluate(() => { window.__printed = 0; window.print = () => { window.__printed += 1; }; });
  await entry.getByRole("button", { name: "Print Certificate" }).click();
  expect(await page.evaluate(() => window.__printed)).toBe(1);
  await expect(page.locator("body")).toHaveClass(/printing-certificate/);
  await expect(certificate).toHaveClass(/is-printing/);
  await page.emulateMedia({ media: "print" });
  const printLayout = await page.evaluate(() => {
    const hidden = (selector) => [...document.querySelectorAll(selector)].every((element) => getComputedStyle(element).display === "none");
    const box = document.querySelector(".certificate.is-printing").getBoundingClientRect();
    const others = [...document.querySelectorAll(".certificate:not(.is-printing)")].filter((element) => getComputedStyle(element).display !== "none").length;
    return {
      chromeHidden: hidden("#sidebar") && hidden(".topbar") && hidden("footer") && hidden(".certificate-actions") && hidden("button"),
      widthInches: Math.round(box.width / 96 * 100) / 100,
      heightInches: Math.round(box.height / 96 * 100) / 100,
      othersVisible: others,
      pageRule: [...document.styleSheets].some((sheet) => { try { return [...sheet.cssRules].some((rule) => rule instanceof CSSPageRule && /letter\s+landscape/.test(rule.style.size)); } catch { return false; } })
    };
  });
  expect(printLayout.chromeHidden).toBe(true);
  expect(printLayout.othersVisible).toBe(0);
  expect(printLayout.pageRule).toBe(true);
  expect([printLayout.widthInches, printLayout.heightInches]).toEqual([10, 7.5]);
  const printed = await parsePdf(await page.pdf({ preferCSSPageSize: true, printBackground: true }));
  expect(printed.length).toBe(1);
  expect([printed[0].width, printed[0].height]).toEqual([LETTER_LANDSCAPE.width, LETTER_LANDSCAPE.height]);
  expect(printed[0].text).toContain("Certificate of Completion");
  expect(printed[0].text).toContain(courseTitle);
  expect(printed[0].text).not.toContain("Sign Out");
  expect(printed[0].text).not.toContain("All rights reserved");
  await page.emulateMedia({ media: null });
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await expect(page.locator("body")).not.toHaveClass(/printing-certificate/);

  // Without a selection (browser File > Print), every certificate still gets exactly one page.
  await page.emulateMedia({ media: "print" });
  const all = await parsePdf(await page.pdf({ preferCSSPageSize: true, printBackground: true }));
  expect(all.length).toBe(await page.locator(".certificate").count());
  expect(all.every((entry) => entry.width === LETTER_LANDSCAPE.width && entry.height === LETTER_LANDSCAPE.height)).toBe(true);
  await page.emulateMedia({ media: null });

  // Download PDF: a real PDF with the same page size, one page, logo and certificate data.
  const [download] = await Promise.all([page.waitForEvent("download"), entry.getByRole("button", { name: "Download PDF" }).click()]);
  expect(download.suggestedFilename()).toMatch(/^Delgado-Certificate-Certificate-Course-.*\.pdf$/);
  const exported = await parsePdf(await readFile(await download.path()));
  expect(exported.length).toBe(1);
  expect([exported[0].width, exported[0].height]).toEqual([LETTER_LANDSCAPE.width, LETTER_LANDSCAPE.height]);
  for (const fragment of ["DELGADO LOGISTICS", "Certificate of Completion", "Demo Driver", courseTitle, "Employee ID DRV-LOCAL", "Score 100%"]) {
    expect(exported[0].text).toContain(fragment);
  }

  // Phone: the certificate remains readable and nothing overflows sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  await certificate.scrollIntoViewIfNeeded();
  await expect(certificate).toBeVisible();
  const phone = await certificate.evaluate((element) => ({
    width: element.getBoundingClientRect().width,
    nameSize: Number.parseFloat(getComputedStyle(element.querySelector(".certificate-name")).fontSize),
    pageWidth: document.documentElement.scrollWidth
  }));
  expect(phone.width).toBeLessThanOrEqual(390);
  expect(phone.nameSize).toBeGreaterThanOrEqual(20);
  expect(phone.pageWidth).toBeLessThanOrEqual(390);
});

test("office employee certificates use the same single-page letter landscape output", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 900 });
  await completeCourseAs(page, accounts.office, { officeEmployeeId: "OFFICE-LOCAL" }, "office");
  await clickNavigation(page, "My certificates");
  const certificate = page.locator(".certificate").filter({ hasText: courseTitle });
  await expect(certificate).toBeVisible();
  await expect(certificate).toContainText("Employee ID OFFICE-LOCAL");
  const entry = certificate.locator("xpath=ancestor::section[contains(@class,'certificate-entry')]");
  await page.evaluate(() => { window.print = () => {}; });
  await entry.getByRole("button", { name: "Print Certificate" }).click();
  await page.emulateMedia({ media: "print" });
  const printed = await parsePdf(await page.pdf({ preferCSSPageSize: true, printBackground: true }));
  expect(printed.length).toBe(1);
  expect([printed[0].width, printed[0].height]).toEqual([LETTER_LANDSCAPE.width, LETTER_LANDSCAPE.height]);
  expect(printed[0].text).toContain("Demo Office Employee");
  await page.emulateMedia({ media: null });
  const [download] = await Promise.all([page.waitForEvent("download"), entry.getByRole("button", { name: "Download PDF" }).click()]);
  const exported = await parsePdf(await readFile(await download.path()));
  expect(exported.length).toBe(1);
  expect([exported[0].width, exported[0].height]).toEqual([LETTER_LANDSCAPE.width, LETTER_LANDSCAPE.height]);
  expect(exported[0].text).toContain("Demo Office Employee");
  expect(exported[0].text).toContain(courseTitle);
});
