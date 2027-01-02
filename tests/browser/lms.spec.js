import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
import ffmpeg from "ffmpeg-static";
import JSZip from "jszip";
import { clickNavigation } from "./helpers.js";

const fixturesDir = join(process.cwd(), "tests", "fixtures");

function pdfFixture() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 150] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    "<< /Length 45 >>\nstream\nBT /F1 18 Tf 40 80 Td (Delgado LMS PDF) Tj ET\nendstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  offsets.slice(1).forEach((offset) => {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf);
}

async function pptxFixture() {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>');
  zip.file("_rels/.rels", '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>');
  zip.file("ppt/presentation.xml", '<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>');
  zip.file("ppt/_rels/presentation.xml.rels", '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>');
  zip.file("ppt/slides/slide1.xml", '<?xml version="1.0"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Delgado safety slide one</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>');
  zip.file("ppt/slides/slide2.xml", '<?xml version="1.0"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Delgado safety slide two</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>');
  zip.file("ppt/slides/_rels/slide1.xml.rels", '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>');
  zip.file("ppt/slides/_rels/slide2.xml.rels", '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>');
  return zip.generateAsync({ type: "nodebuffer" });
}

test.beforeAll(async () => {
  await mkdir(fixturesDir, { recursive: true });
  await writeFile(join(fixturesDir, "training.pdf"), pdfFixture());
  await writeFile(join(fixturesDir, "safety.pptx"), await pptxFixture());
  await writeFile(join(fixturesDir, "legacy.ppt"), Buffer.from("Legacy PowerPoint fixture"));
  const result = spawnSync(ffmpeg, [
    "-y", "-f", "lavfi", "-i", "color=c=black:s=320x180:d=3",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
    join(fixturesDir, "narration.mp4")
  ], { stdio: "ignore" });
  if (result.status !== 0) throw new Error("Could not generate MP4 fixture");
});

test("course library cards use polished depth styling and elevated hover", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await clickNavigation(page, "Course library");

  const card = page.locator(".course-card").first();
  await expect(card).toBeVisible();
  const base = await card.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      background: style.backgroundImage,
      boxShadow: style.boxShadow,
      transition: style.transitionDuration,
      minHeight: style.minHeight
    };
  });
  expect(base.background).toContain("linear-gradient");
  expect(base.boxShadow).not.toBe("none");
  expect(base.transition).toContain("0.2");
  expect(Number.parseFloat(base.minHeight)).toBeGreaterThanOrEqual(260);

  await card.hover();
  await page.waitForTimeout(220);
  const elevated = await card.evaluate((element) => ({
    transform: getComputedStyle(element).transform,
    boxShadow: getComputedStyle(element).boxShadow
  }));
  expect(elevated.transform).not.toBe("none");
  expect(elevated.boxShadow).not.toBe(base.boxShadow);

  const accent = await card.evaluate((element) => {
    const style = getComputedStyle(element, "::before");
    return { background: style.backgroundColor, height: style.height };
  });
  expect(accent.background).not.toBe("rgba(0, 0, 0, 0)");
  expect(Number.parseFloat(accent.height)).toBeGreaterThanOrEqual(5);
});

test("uploads, previews, resumes, enforces, completes, and downloads", async ({ page }) => {
  page.on("pageerror", (error) => console.error("Browser error:", error.message));
  page.on("console", (message) => {
    if (message.type() === "error") console.error("Browser console:", message.text());
  });
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();

  await clickNavigation(page, "Course library");
  await page.locator("#main").getByRole("button", { name: "Create course" }).click();
  await page.getByLabel("Course title").fill("Browser Verified Safety");
  await page.getByLabel("Category").fill("Safety");
  await page.getByLabel("Description").fill("Browser-tested mixed media training.");
  await page.getByLabel("Optional introductory text").fill("Review every item before the assessment.");
  await page.getByLabel("Minimum passing score").fill("80");
  await page.getByLabel("Maximum assessment attempts").fill("2");
  await page.getByLabel("Default expiration (days)").fill("180");
  await page.getByLabel("Training files").setInputFiles([
    join(fixturesDir, "training.pdf"),
    join(fixturesDir, "safety.pptx"),
    join(fixturesDir, "narration.mp4")
  ]);
  await page.getByLabel("Question").fill("Which action is safest?");
  await page.getByLabel("Option 1").fill("Continue without checking");
  await page.getByLabel("Option 2").fill("Pause and verify");
  await page.getByLabel("Option 3").fill("Guess");
  await page.getByLabel("Option 4").fill("Ignore the warning");
  await page.getByLabel("Correct option").selectOption("1");
  await page.locator("#course-form").getByRole("button", { name: "Create course" }).click();
  await expect(page.getByText("Browser Verified Safety")).toBeVisible();

  await page.getByRole("button", { name: "Preview course" }).last().click();
  await expect(page.getByRole("heading", { name: "Course introduction" })).toBeVisible();
  await page.getByRole("button", { name: "Mark lesson complete" }).click();
  await page.getByRole("button", { name: /training.pdf/ }).click();
  await expect(page.locator("#pdf-canvas")).toBeVisible();
  await expect(page.getByText("Page 1 of 1")).toBeVisible();
  await page.getByRole("button", { name: /safety.pptx/ }).click();
  await expect(page.getByText("Delgado safety slide one")).toBeVisible();
  await page.getByRole("button", { name: "Next slide" }).click();
  await expect(page.getByText("Delgado safety slide two")).toBeVisible();
  await page.getByRole("button", { name: /narration.mp4/ }).click();
  await expect(page.locator("#training-video")).toBeVisible();
  await page.locator("#training-video").evaluate((video) => video.play());
  await expect(page.getByText("100% watched")).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();

  await clickNavigation(page, "Assignments");
  await page.locator("#main").getByRole("button", { name: "Assign training", exact: true }).click();
  await page.getByLabel("Demo driver").selectOption("DRV-101");
  await page.getByLabel("Course").selectOption({ label: "Browser Verified Safety" });
  await page.getByLabel("Due date").fill("2027-01-15");
  await page.getByLabel("Expiration date").fill("2027-06-15");
  await page.locator("#assignment-form").getByRole("button", { name: "Assign training" }).click();

  await page.getByLabel("Demo view").selectOption("DRV-101");
  await page.getByRole("row", { name: /Browser Verified Safety/ }).getByRole("button", { name: "Start" }).click();
  await expect(page.getByText("Complete all required training content")).toBeVisible();
  await page.getByRole("button", { name: "Mark lesson complete" }).click();
  await page.getByRole("button", { name: /training.pdf/ }).click();
  await expect(page.getByText("Page 1 of 1")).toBeVisible();
  await page.getByRole("button", { name: /safety.pptx/ }).click();
  await page.getByRole("button", { name: "Next slide" }).click();
  await expect(page.getByText("Delgado safety slide two")).toBeVisible();

  await page.reload();
  await page.getByLabel("Demo view").selectOption("DRV-101");
  await page.getByRole("row", { name: /Browser Verified Safety/ }).getByRole("button", { name: "Resume" }).click();
  await expect(page.getByText("75% complete")).toBeVisible();

  await page.getByRole("button", { name: /narration.mp4/ }).click();
  await page.locator("#training-video").evaluate((video) => video.play());
  await expect(page.getByText("100% watched")).toBeVisible({ timeout: 10_000 });
  await expect(page.locator(".training-progress").getByText("99% complete")).toBeVisible();
  await expect(page.getByRole("button", { name: "Submit assessment" })).toBeEnabled();
  await page.getByLabel("Pause and verify").check();
  await page.getByRole("button", { name: "Submit assessment" }).click();
  await expect(page.getByText("Passed with 100%.")).toBeVisible();

  await clickNavigation(page, "My certificates");
  await expect(page.getByText("Certificate of Completion")).toBeVisible();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download HTML" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/delgado-certificate-ASN-/);
});

test("uploads legacy PPT and identifies server conversion requirement", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await clickNavigation(page, "Course library");
  await page.locator("#main").getByRole("button", { name: "Create course" }).click();
  await page.getByLabel("Course title").fill("Legacy Presentation");
  await page.getByLabel("Description").fill("Legacy PPT upload boundary test.");
  await page.getByLabel("Training files").setInputFiles(join(fixturesDir, "legacy.ppt"));
  await page.getByLabel("Require uploaded content before assessment").uncheck();
  await page.getByLabel("Question").fill("Is the file uploaded?");
  await page.getByLabel("Option 1").fill("Yes");
  await page.getByLabel("Option 2").fill("No");
  await page.getByLabel("Option 3").fill("Unknown");
  await page.getByLabel("Option 4").fill("Not applicable");
  await page.locator("#course-form").getByRole("button", { name: "Create course" }).click();
  await page.getByRole("button", { name: "Preview course" }).last().click();
  await page.getByRole("button", { name: /legacy.ppt/ }).click();
  await expect(page.getByText(/server-side converter/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Download original PPT" })).toBeVisible();
});

test("adds files in separate selections while creating a course", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await clickNavigation(page, "Course library");
  await page.locator("#main").getByRole("button", { name: "Create course" }).click();
  await page.getByLabel("Course title").fill("Multi-file Creation");
  await page.getByLabel("Description").fill("Add files through separate selections.");
  await page.getByLabel("Training files").setInputFiles(join(fixturesDir, "training.pdf"));
  await expect(page.locator("#course-content-list")).toContainText("training.pdf");

  const chooserPromise = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Add More Training Files" }).click();
  await (await chooserPromise).setFiles([
    join(fixturesDir, "safety.pptx"),
    join(fixturesDir, "narration.mp4")
  ]);
  await expect(page.locator("#course-content-list")).toContainText("safety.pptx");
  await expect(page.locator("#course-content-list")).toContainText("narration.mp4");
  await page.getByLabel("Question").fill("Which action is safest?");
  await page.getByLabel("Option 1").fill("Pause and verify");
  await page.getByLabel("Option 2").fill("Guess");
  await page.getByLabel("Option 3").fill("Ignore the warning");
  await page.getByLabel("Option 4").fill("Continue without checking");
  await page.locator("#course-form").getByRole("button", { name: "Create course" }).click();
  await expect(page.locator("#dialog")).not.toBeVisible();

  const course = await page.evaluate(() => JSON.parse(localStorage.getItem("delgado-lms-state-v2")).courses.find((item) => item.title === "Multi-file Creation"));
  expect(course.content.map((item) => item.fileName)).toEqual(["training.pdf", "safety.pptx", "narration.mp4"]);
});

test("adds, orders, removes, and persists multiple files on an existing course", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await clickNavigation(page, "Course library");
  const courseCard = page.getByRole("article").filter({ hasText: "Hours of Service Essentials" });
  await courseCard.getByRole("button", { name: "Edit course" }).click();

  const firstChooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Add More Training Files" }).click();
  await (await firstChooser).setFiles([
    join(fixturesDir, "training.pdf"),
    join(fixturesDir, "safety.pptx")
  ]);
  await expect(page.getByText("training.pdf", { exact: true })).toBeVisible();
  await expect(page.getByText(/PDF document/)).toBeVisible();
  await page.getByRole("button", { name: "Move safety.pptx up" }).click();
  await page.getByRole("button", { name: "Save course" }).click();
  await expect(page.locator("#dialog")).not.toBeVisible();
  await expect(page.getByText("Managed course updated.")).toBeVisible();

  let savedCourse = await page.evaluate(() => JSON.parse(localStorage.getItem("delgado-lms-state-v2")).courses.find((item) => item.id === "COURSE-001"));
  expect(savedCourse.content.map((item) => item.fileName || item.title)).toEqual([
    "Hours of Service lesson",
    "safety.pptx",
    "training.pdf"
  ]);

  await page.getByRole("article").filter({ hasText: "Hours of Service Essentials" }).getByRole("button", { name: "Edit course" }).click();
  const secondChooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Add More Training Files" }).click();
  await (await secondChooser).setFiles(join(fixturesDir, "narration.mp4"));
  await expect(page.locator("#course-content-list")).toContainText("narration.mp4");
  await page.getByRole("button", { name: "Remove training.pdf" }).click();
  await expect(page.locator("#course-content-list")).not.toContainText("training.pdf");
  await page.getByRole("button", { name: "Save course" }).click();
  await expect(page.locator("#dialog")).not.toBeVisible();
  await expect(page.getByText("Managed course updated.")).toBeVisible();
  await page.reload();

  const savedState = await page.evaluate(() => JSON.parse(localStorage.getItem("delgado-lms-state-v2")));
  savedCourse = savedState.courses.find((item) => item.id === "COURSE-001");
  expect(savedCourse.content.map((item) => item.fileName || item.title)).toEqual([
    "Hours of Service lesson",
    "safety.pptx",
    "narration.mp4"
  ]);
  expect(savedState.drivers).toHaveLength(4);
  expect(savedState.assignments).toHaveLength(8);
  const storedFiles = await page.evaluate(async (fileIds) => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open("delgado-lms-files", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction("training-content", "readonly");
    const store = transaction.objectStore("training-content");
    const records = await Promise.all(fileIds.map((id) => new Promise((resolve, reject) => {
      const request = store.get(id);
      request.onsuccess = () => resolve(Boolean(request.result));
      request.onerror = () => reject(request.error);
    })));
    database.close();
    return records;
  }, savedCourse.content.filter((item) => item.fileId).map((item) => item.fileId));
  expect(storedFiles).toEqual([true, true]);

  await page.getByLabel("Demo view").selectOption("DRV-101");
  await page.getByRole("row", { name: /Hours of Service Essentials/ }).getByRole("button", { name: "Start" }).click();
  await page.getByRole("button", { name: "Mark lesson complete" }).click();
  await expect(page.getByText("Complete all required training content before the assessment becomes available.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Submit assessment" })).toHaveCount(0);
});

test("creates, previews, enables, and test-sends notification templates", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await clickNavigation(page, "Notifications");
  await expect(page.getByRole("heading", { name: "Email notification settings" })).toBeVisible();
  await page.getByRole("button", { name: "Create template" }).click();
  await page.getByLabel("Template name").fill("Safety reminder");
  await page.getByLabel("Notification type").selectOption("upcoming");
  await page.getByLabel("Email subject").fill("{{companyName}}: {{courseName}} is due");
  await page.getByLabel("Message body").fill("Hello {{driverName}}, complete {{courseName}} by {{dueDate}}. {{lmsLoginLink}}");
  await page.getByLabel("Reminder schedule (one per line)").fill("24 hours\n3 days");
  await page.getByRole("button", { name: "Create template" }).last().click();
  await expect(page.getByText("Email template created.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Safety reminder" })).toBeVisible();
  await page.getByRole("article").filter({ hasText: "Safety reminder" }).getByRole("button", { name: "Preview" }).click();
  await expect(page.getByText("Delgado Logistics: Hours of Service Essentials is due")).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByLabel("Recipient email").fill("test@example.com");
  await page.getByRole("button", { name: "Send test email" }).click();
  await expect(page.getByText("Test email queued in the simulated outbox.")).toBeVisible();
  await expect(page.getByText("test@example.com").last()).toBeVisible();
});

test("bulk assigns active drivers with search, select-all, confirmation, and summary", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await clickNavigation(page, "Assignments");
  await page.getByRole("button", { name: "Bulk assign training" }).click();
  await expect(page.getByText("Select All Active Drivers")).toBeVisible();
  await page.getByLabel("Search drivers").fill("Avery");
  await expect(page.locator("#bulk-driver-list").getByText("Avery Morgan (DRV-101)", { exact: true })).toBeVisible();
  await page.getByLabel("Search drivers").fill("");
  await page.getByLabel("Select All Active Drivers").check();
  await page.getByLabel("Hours of Service Essentials").check();
  await page.getByLabel("Training deadline").fill("2027-01-31");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Review bulk assignments" }).click();
  await expect(page.getByText("Bulk assignment summary")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Skipped" })).toBeVisible();
});

test("creates, validates, edits, and persists driver information", async ({ page }) => {
  const browserErrors = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));

  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();

  await clickNavigation(page, "Drivers");
  const existingDriverRow = page.getByRole("row", { name: /Avery Morgan/ });
  await expect(existingDriverRow.locator("a[href^='mailto:']")).toHaveCount(0);
  await expect(existingDriverRow.locator("a[href^='tel:']")).toHaveCount(0);
  await page.locator("#main").getByRole("button", { name: "Add driver" }).click();
  await page.evaluate(() => {
    document.addEventListener("submit", () => {
      window.__driverSubmitTriggered = true;
    }, { once: true });
  });
  await page.getByLabel("Full name").fill("Morgan Test Driver");
  await page.getByLabel("Employee ID").fill("DRV-999");
  await page.getByLabel("Truck/Unit number").fill("00124");
  await page.getByLabel("Email address").fill("invalid-email");
  await page.getByLabel("Phone number").fill("5555550100");
  await page.locator("#driver-form").getByRole("button", { name: "Add driver" }).click();
  await expect(page.getByText("Enter a valid email address.")).toBeVisible();
  await page.getByLabel("Email address").fill("morgan@example.com");
  await page.locator("#driver-form").getByRole("button", { name: "Add driver" }).click();

  expect(await page.evaluate(() => window.__driverSubmitTriggered)).toBe(true);
  expect(browserErrors).toEqual([]);
  await expect.poll(() => page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem("delgado-lms-state-v2") || "{}");
    return saved.drivers?.find((driver) => driver.id === "DRV-999");
  })).toEqual(expect.objectContaining({ id: "DRV-999", name: "Morgan Test Driver" }));
  const row = page.getByRole("row", { name: /Morgan Test Driver/ });
  await expect(row).toBeVisible();
  await expect(row.locator('a[href="mailto:morgan@example.com"]')).toBeVisible();
  await expect(row.getByText("(555) 555-0100", { exact: true })).toBeVisible();
  await expect(row.locator('a[href^="tel:"]')).toHaveCount(0);
  const generatedId = (await row.locator("td").first().textContent()).trim();
  expect(generatedId).toBe("DRV-999");

  const storedState = await page.evaluate(() => JSON.parse(localStorage.getItem("delgado-lms-state-v2")));
  expect(storedState.drivers).toContainEqual(expect.objectContaining({
    id: generatedId,
    name: "Morgan Test Driver",
    truckNumber: "00124",
    email: "morgan@example.com",
    phone: "5555550100",
    status: "Active"
  }));

  await page.reload();
  await clickNavigation(page, "Drivers");
  await expect(page.getByRole("row", { name: /Morgan Test Driver/ })).toBeVisible();
  await page.getByRole("row", { name: /Morgan Test Driver/ }).getByRole("button", { name: /^Edit / }).click();
  await expect(page.getByLabel("Truck/Unit number")).toHaveValue("00124");
  await expect(page.locator("#driver-form").locator('a[href="mailto:morgan@example.com"]')).toBeVisible();
  await page.getByLabel("Full name").fill("Morgan Updated");
  await page.getByLabel("Truck/Unit number").fill("00400");
  await page.getByLabel("Email address").fill("updated@example.com");
  await page.getByRole("button", { name: "Save Changes" }).click();
  await expect(page.getByText("Driver changes saved.")).toBeVisible();
  await expect(page.getByRole("row", { name: /Morgan Updated/ })).toBeVisible();
  const updatedRow = page.getByRole("row", { name: /Morgan Updated/ });
  await expect(updatedRow.locator('a[href="mailto:updated@example.com"]')).toBeVisible();
  await expect(updatedRow.getByText("(555) 555-0100", { exact: true })).toBeVisible();
  await expect(updatedRow.locator('a[href^="tel:"]')).toHaveCount(0);

  await clickNavigation(page, "Assignments");
  await page.locator("#main").getByRole("button", { name: "Assign training", exact: true }).click();
  await expect(page.getByLabel("Demo driver").locator(`option[value="${generatedId}"]`)).toHaveCount(1);
  expect(browserErrors).toEqual([]);
});

test("exports filtered driver training records as an Excel-readable CSV", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await clickNavigation(page, "Reports");

  await page.locator("#report-driver-filter").selectOption("DRV-101");
  await page.locator("#report-course-filter").selectOption("COURSE-001");
  await page.locator("#report-status-filter").selectOption("Overdue");
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("delgado-lms-demo-register.csv");
  const csv = await readFile(await download.path(), "utf8");
  expect(csv.charCodeAt(0)).toBe(0xFEFF);
  expect(csv).toContain('"Driver Name","Driver ID","Course Name","Training Status","Completion Date","Test Score","Assessment Result"');
  expect(csv).toContain('"Avery Morgan","DRV-101","Hours of Service Essentials","Overdue"');
  expect(csv).toContain('"Not taken"');
  expect(csv.split("\r\n")).toHaveLength(2);

  await page.locator("#report-course-filter").selectOption("COURSE-003");
  const unexpectedDownload = page.waitForEvent("download", { timeout: 1500 }).then(() => true).catch(() => false);
  await page.getByRole("button", { name: "Export CSV" }).click();
  await expect(page.locator("#toast")).toHaveText("No training records are available to export.");
  expect(await unexpectedDownload).toBe(false);
});

test("deletes drivers, courses, and assigned training and persists deletions", async ({ page }) => {
  const browserErrors = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("dialog", (dialog) => dialog.accept());

  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();

  await clickNavigation(page, "Drivers");
  await page.getByRole("row", { name: /Avery Morgan/ }).getByRole("button", { name: /^Delete / }).click();
  await expect(page.getByRole("row", { name: /Avery Morgan/ })).toHaveCount(0);
  await expect(page.getByText("Driver deleted.", { exact: true })).toBeVisible();

  await clickNavigation(page, "Course library");
  await page.getByRole("article").filter({ hasText: "Hours of Service Essentials" }).getByRole("button", { name: "Delete course" }).click();
  await expect(page.getByRole("heading", { name: "Hours of Service Essentials" })).toHaveCount(0);
  await expect(page.getByText("Course deleted.", { exact: true })).toBeVisible();

  await clickNavigation(page, "Assignments");
  await page.getByRole("row", { name: /Cargo Securement/ }).getByRole("button", { name: "Delete assignment" }).click();
  await expect(page.getByRole("row", { name: /Cargo Securement/ })).toHaveCount(0);
  await expect(page.getByText("Assigned training deleted.", { exact: true })).toBeVisible();

  await page.reload();
  await clickNavigation(page, "Drivers");
  await expect(page.getByRole("row", { name: /Avery Morgan/ })).toHaveCount(0);
  await clickNavigation(page, "Course library");
  await expect(page.getByRole("heading", { name: "Hours of Service Essentials" })).toHaveCount(0);
  await clickNavigation(page, "Assignments");
  await expect(page.getByRole("row", { name: /Cargo Securement/ })).toHaveCount(0);
  expect(browserErrors).toEqual([]);
});

test("office employee add and edit dialogs use the refined desktop and mobile layout", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await clickNavigation(page, "Office Employees");

  await page.getByRole("button", { name: "Add office employee" }).click();
  const dialog = page.locator("dialog.office-employee-dialog");
  await expect(dialog).toBeVisible();

  const desktopLayout = await dialog.evaluate((element) => {
    const form = element.querySelector("#office-employee-form");
    const actionRow = element.querySelector(".office-employee-form-actions");
    const hireControl = element.querySelector(".office-hire-date-control");
    const department = element.querySelector("#office-department");
    const inputs = Array.from(form.querySelectorAll("input:not([type='date']), select"));
    return {
      width: element.getBoundingRect?.width || element.getBoundingClientRect().width,
      columns: getComputedStyle(form).gridTemplateColumns,
      gap: getComputedStyle(form).rowGap,
      actionJustify: getComputedStyle(actionRow).justifyContent,
      hireControlCount: hireControl ? 1 : 0,
      departmentWhiteSpace: getComputedStyle(department).whiteSpace,
      inputHeights: inputs.map((input) => getComputedStyle(input).height)
    };
  });
  expect(desktopLayout.width).toBeLessThanOrEqual(850);
  expect(desktopLayout.columns.split(" ").length).toBeGreaterThanOrEqual(2);
  expect(desktopLayout.gap).toBe("16px");
  expect(["flex-end", "flow-end"].includes(desktopLayout.actionJustify)).toBe(true);
  expect(desktopLayout.hireControlCount).toBe(1);
  expect(desktopLayout.departmentWhiteSpace).toBe("nowrap");
  expect(desktopLayout.inputHeights.every((height) => height === "42px")).toBe(true);

  await page.setViewportSize({ width: 390, height: 844 });
  const mobileColumns = await dialog.locator("#office-employee-form").evaluate((form) =>
    getComputedStyle(form).gridTemplateColumns);
  expect(mobileColumns.split(" ").length).toBe(1);

  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.locator("[data-edit-office]").first().click();
  await expect(page.locator("dialog.office-employee-dialog")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Edit Office Employee" })).toBeVisible();
});

test("office employee table stays on one line with side-by-side actions", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await clickNavigation(page, "Office Employees");

  const table = page.locator(".office-employees-table");
  await expect(table).toBeVisible();
  await expect(table.locator("thead th")).toHaveCount(9);

  const layout = await table.evaluate((element) => {
    const rows = Array.from(element.querySelectorAll("tbody tr"));
    const header = Array.from(element.querySelectorAll("thead th"));
    return {
      tableWhiteSpace: getComputedStyle(element).whiteSpace,
      headerWhiteSpace: header.map((cell) => getComputedStyle(cell).whiteSpace),
      rowWhiteSpace: rows.map((row) => Array.from(row.querySelectorAll("td")).map((cell) => getComputedStyle(cell).whiteSpace)),
      actionDisplays: rows.map((row) => {
        const actions = row.querySelector(".office-table-actions");
        return actions ? getComputedStyle(actions).display : "";
      }),
      clickableLinks: rows.flatMap((row) => Array.from(row.querySelectorAll("a")).map((link) => link.getAttribute("href") || "")),
      overflowX: getComputedStyle(element.closest(".table-wrap")).overflowX
    };
  });

  expect(layout.tableWhiteSpace).toBe("nowrap");
  expect(layout.headerWhiteSpace.every((value) => value === "nowrap")).toBe(true);
  expect(layout.rowWhiteSpace.every((cells) => cells.every((value) => value === "nowrap"))).toBe(true);
  expect(layout.actionDisplays.every((value) => value === "flex")).toBe(true);
  expect(layout.clickableLinks.every((href) => href.startsWith("mailto:"))).toBe(true);
  expect(layout.overflowX).toBe("auto");

  const actionGroups = table.locator("tbody tr .office-table-actions");
  await expect(actionGroups.first().getByRole("button", { name: "Edit" })).toBeVisible();
  await expect(actionGroups.first().getByRole("button", { name: "Deactivate" })).toBeVisible();
  await expect(actionGroups.first().getByRole("button", { name: "Delete" })).toBeVisible();
});

test("drivers table keeps each driver on one compact row across desktop, tablet, and phone widths", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await clickNavigation(page, "Drivers");
  await page.locator("#main").getByRole("button", { name: "Add driver" }).click();
  await page.getByLabel("Full name").fill("Alexandria Longname-Castellanos");
  await page.getByLabel("Employee ID").fill("DRV-LAYOUT");
  await page.getByLabel("Truck/Unit number").fill("00901");
  await page.getByLabel("Email address").fill("alexandria.castellanos@delgado-logistics.example");
  await page.getByLabel("Phone number").fill("5555550177");
  await page.locator("#driver-form").getByRole("button", { name: "Add driver" }).click();
  await expect(page.getByRole("row", { name: /Alexandria Longname-Castellanos/ })).toBeVisible();

  for (const [width, height] of [[1366, 900], [768, 1024], [375, 812]]) {
    await page.setViewportSize({ width, height });
    await clickNavigation(page, "Drivers");
    const table = page.locator(".drivers-table");
    await expect(table).toBeVisible();
    await expect(table.locator("thead th")).toHaveCount(9);

    const layout = await table.evaluate((element) => {
      const rows = Array.from(element.querySelectorAll("tbody tr"));
      const cellsOf = (row) => Array.from(row.querySelectorAll("td"));
      const singleLine = (cell) => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return range.getBoundingClientRect().height <= parseFloat(getComputedStyle(cell).fontSize) * 1.9;
      };
      return {
        wrapOverflowX: getComputedStyle(element.closest(".table-wrap")).overflowX,
        headerNoWrap: Array.from(element.querySelectorAll("thead th")).every((cell) => getComputedStyle(cell).whiteSpace === "nowrap"),
        cellNoWrap: rows.every((row) => cellsOf(row).every((cell) => getComputedStyle(cell).whiteSpace === "nowrap")),
        verticalMiddle: rows.every((row) => cellsOf(row).every((cell) => getComputedStyle(cell).verticalAlign === "middle")),
        rowHeights: rows.map((row) => row.getBoundingClientRect().height),
        cellPadding: getComputedStyle(element.querySelector("tbody td")).paddingTop,
        singleLineCells: rows.every((row) => cellsOf(row).slice(0, 8).every(singleLine)),
        actionsOnOneLine: rows.every((row) => {
          const buttons = Array.from(row.querySelectorAll(".drivers-table-actions .btn"));
          const tops = buttons.map((button) => Math.round(button.getBoundingClientRect().top));
          return getComputedStyle(row.querySelector(".drivers-table-actions")).flexWrap === "nowrap" && new Set(tops).size === 1;
        }),
        tableWiderThanViewport: element.getBoundingClientRect().width > element.closest(".table-wrap").getBoundingClientRect().width,
        mailLinks: rows.flatMap((row) => Array.from(row.querySelectorAll("a")).map((link) => link.getAttribute("href") || "")),
        phones: rows.map((row) => cellsOf(row)[4].textContent.trim())
      };
    });
    expect(layout.wrapOverflowX, `${width}px`).toBe("auto");
    expect(layout.headerNoWrap, `${width}px`).toBe(true);
    expect(layout.cellNoWrap, `${width}px`).toBe(true);
    expect(layout.verticalMiddle, `${width}px`).toBe(true);
    expect(layout.singleLineCells, `${width}px`).toBe(true);
    expect(layout.actionsOnOneLine, `${width}px`).toBe(true);
    expect(parseFloat(layout.cellPadding)).toBeLessThanOrEqual(8);
    // Desktop rows are compact; at touch widths the 44px accessible tap-target rule for buttons applies.
    const maxRowHeight = width > 1100 ? 50 : 64;
    expect(layout.rowHeights.every((rowHeight) => rowHeight <= maxRowHeight), `row heights at ${width}px: ${layout.rowHeights}`).toBe(true);
    expect(layout.mailLinks.length).toBeGreaterThan(0);
    expect(layout.mailLinks.every((href) => href.startsWith("mailto:"))).toBe(true);
    expect(layout.phones.every((phone) => phone === "—" || /^\(\d{3}\) \d{3}-\d{4}$/.test(phone)), `phones: ${layout.phones}`).toBe(true);
    // Narrow screens scroll the table horizontally instead of wrapping or widening the page.
    if (width < 1100) expect(layout.tableWiderThanViewport, `${width}px`).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

    const firstActions = table.locator("tbody tr .drivers-table-actions").first();
    await expect(firstActions.getByRole("button", { name: /^Edit / })).toHaveText("Edit");
    await expect(firstActions.getByRole("button", { name: /^Delete / })).toHaveText("Delete");
  }
});

test("navigation menu overlays the content without shifting the layout", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  const mainRect = () => page.locator("#main").evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height, bodyScrollWidth: document.documentElement.scrollWidth };
  });

  // Desktop: hovering the brand expands the sidebar over the page; the content never moves.
  await page.setViewportSize({ width: 1366, height: 900 });
  // Let fonts and the freshly rendered dashboard settle so the baseline is not taken mid-layout.
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(async () => JSON.stringify(await mainRect()), { timeout: 10_000, intervals: [150, 250, 400] })
    .toBe(await (async () => { await page.waitForTimeout(300); return JSON.stringify(await mainRect()); })());
  const closed = await mainRect();
  await page.locator("#sidebar-brand-toggle").hover();
  await expect(page.locator("#sidebar")).toHaveClass(/is-open/);
  await expect(page.locator("#sidebar")).toHaveCSS("width", "340px");
  expect(await mainRect()).toEqual(closed);
  const overlay = await page.evaluate(() => {
    const sidebar = document.querySelector("#sidebar").getBoundingClientRect();
    const main = document.querySelector("#main").getBoundingClientRect();
    const probe = document.elementFromPoint(sidebar.right - 20, main.top + 40);
    return { coversContent: sidebar.right > main.left, topmostIsSidebar: Boolean(probe?.closest("#sidebar")), gridColumns: getComputedStyle(document.querySelector(".shell")).gridTemplateColumns };
  });
  expect(overlay.coversContent).toBe(true);
  expect(overlay.topmostIsSidebar).toBe(true);
  expect(overlay.gridColumns.startsWith("76px")).toBe(true);
  // Hover animation and icons are intact.
  await expect(page.locator("#nav .nav-btn").first()).toBeVisible();
  await expect(page.locator("#nav .nav-icon").first()).toBeVisible();
  // Selecting a destination closes the menu and leaves the layout untouched.
  await page.locator("#nav").getByRole("button", { name: "Reports" }).click();
  await expect(page.locator("#sidebar")).not.toHaveClass(/is-open/);
  await expect(page.getByRole("heading", { name: "Reports", exact: true })).toBeVisible();
  const afterNavigation = await mainRect();
  // The page content changed, but the content area's position and width did not.
  expect([afterNavigation.x, afterNavigation.y, afterNavigation.width]).toEqual([closed.x, closed.y, closed.width]);
  const reportsClosed = afterNavigation;
  // Keyboard-opened menu closes when clicking outside.
  await page.locator("#sidebar-brand-toggle").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#sidebar")).toHaveClass(/is-open/);
  expect(await mainRect()).toEqual(reportsClosed);
  await page.mouse.click(1000, 600);
  await expect(page.locator("#sidebar")).not.toHaveClass(/is-open/);
  expect(await mainRect()).toEqual(reportsClosed);

  // Compact: the tap-to-open dropdown overlays the page as well (the sidebar is removed at this width).
  await page.setViewportSize({ width: 768, height: 1024 });
  const compactClosed = await mainRect();
  await page.locator("#nav-toggle").click();
  await expect(page.locator("#nav-toggle")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#dropdown-nav")).toHaveClass(/is-open/);
  expect(await mainRect()).toEqual(compactClosed);
  await page.locator("#dropdown-nav").getByRole("button", { name: "Course library" }).click();
  await expect(page.locator("#nav-toggle")).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#sidebar")).not.toHaveClass(/is-open/);
  const compactAfterNavigation = await mainRect();
  expect([compactAfterNavigation.x, compactAfterNavigation.width, compactAfterNavigation.bodyScrollWidth]).toEqual([compactClosed.x, compactClosed.width, compactClosed.bodyScrollWidth]);
  expect(compactClosed.bodyScrollWidth).toBeLessThanOrEqual(768);
});

test("responsive layouts work across desktop, tablet, and phone widths", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();

  for (const width of [375, 390, 768, 1024, 1366, 1920]) {
    const height = width === 768 ? 1024 : width === 1024 ? 768 : 900;
    await page.setViewportSize({ width, height });
    const compact = width <= 1100;
    const menu = page.locator("#nav-toggle");

    if (compact) {
      await expect(menu).toBeVisible();
      const brand = menu.locator(".brand-copy");
      await expect(brand).toContainText("Delgado Logistics");
      await expect(brand).toContainText("Safety • Compliance • Training");
      await menu.click();
      await expect(menu).toHaveAttribute("aria-expanded", "true");
      // Only the white dropdown opens at compact widths; the blue sidebar is not part of the layout here.
      await expect(page.locator("#dropdown-nav")).toHaveClass(/is-open/);
      await expect(page.locator("#sidebar")).not.toHaveClass(/is-open/);
      await expect(page.locator("#sidebar")).toBeHidden();
      const menuHeight = await menu.evaluate((element) => element.getBoundingClientRect().height);
      expect(menuHeight).toBeGreaterThanOrEqual(44);
      await menu.click();
      await expect(menu).toHaveAttribute("aria-expanded", "false");
      await menu.click();
      // Click the dropdown menu item (which should close the menu)
      await page.locator("#dropdown-nav").getByRole("button", { name: "Reports" }).click();
      await expect(menu).toHaveAttribute("aria-expanded", "false");
    } else {
      await expect(menu).toBeHidden();
      await expect(page.locator("#sidebar")).toBeVisible();
      const brand = page.locator("#sidebar-brand-toggle");
      await expect(brand).toBeVisible();
      await expect(brand.locator(".brand-copy")).toContainText("Delgado Logistics");
      await expect(brand.locator(".brand-copy")).toContainText("Safety • Compliance • Training");
      await expect(page.locator("#nav").getByRole("button", { name: "Reports" })).toBeHidden();
      await brand.hover();
      await expect(page.locator("#sidebar")).toHaveClass(/is-open/);
      await page.locator("#nav").getByRole("button", { name: "Reports" }).hover();
      await expect(page.locator("#sidebar")).toHaveClass(/is-open/);
      await page.locator("#main").hover();
      await expect(page.locator("#sidebar")).not.toHaveClass(/is-open/);
      await brand.focus();
      await brand.press("Enter");
      await expect(page.locator("#sidebar")).toHaveClass(/is-open/);
      await page.keyboard.press("Escape");
      await expect(page.locator("#sidebar")).not.toHaveClass(/is-open/);
      await brand.hover();
      await page.locator("#nav").getByRole("button", { name: "Reports" }).click();
      // Choosing a destination closes the overlay; re-open it to measure the expanded brand typography.
      await expect(page.locator("#sidebar")).not.toHaveClass(/is-open/);
      await page.locator("#main").hover();
      await brand.hover();
      await expect(page.locator("#sidebar")).toHaveClass(/is-open/);
      await expect(page.locator("#sidebar")).toHaveCSS("width", "340px");
    }

    const activeBrand = compact ? menu.locator(".brand-copy") : page.locator("#sidebar-brand-toggle .brand-copy");
    const brandMetrics = await activeBrand.evaluate((element) => ({
      fontFamily: getComputedStyle(document.documentElement).fontFamily,
      firstSize: Number.parseFloat(getComputedStyle(element.querySelector("strong")).fontSize),
      firstWeight: getComputedStyle(element.querySelector("strong")).fontWeight,
      secondSize: Number.parseFloat(getComputedStyle(element.querySelector("small")).fontSize),
      secondWeight: getComputedStyle(element.querySelector("small")).fontWeight,
      sameContainer: element.querySelector("strong").parentElement === element.querySelector("small").parentElement,
      lineCenters: [...element.children].map((line) => {
        const range = document.createRange();
        range.selectNodeContents(line);
        const rect = range.getBoundingClientRect();
        return rect.left + rect.width / 2;
      }),
      lines: [...element.children].map((line) => ({
        text: line.textContent,
        width: line.clientWidth,
        scrollWidth: line.scrollWidth
      }))
    }));
    const navigationTypography = await page.locator("#nav .nav-btn").first().evaluate((element) => ({
      size: getComputedStyle(element).fontSize,
      weight: getComputedStyle(element).fontWeight
    }));
    expect(brandMetrics.fontFamily).toContain("Aptos");
    if (compact) {
      expect(brandMetrics.firstSize).toBeGreaterThanOrEqual(16);
      expect(brandMetrics.firstSize).toBeLessThanOrEqual(26);
      expect(brandMetrics.secondSize).toBeGreaterThanOrEqual(10);
      expect(brandMetrics.secondSize).toBeLessThanOrEqual(13);
    } else {
      expect(brandMetrics.firstSize).toBe(26);
      expect(brandMetrics.secondSize).toBe(13);
    }
    expect(brandMetrics.firstWeight).toBe("400");
    expect(brandMetrics.secondWeight).toBe("400");
    expect(brandMetrics.sameContainer).toBe(true);
    expect(Math.abs(brandMetrics.lineCenters[0] - brandMetrics.lineCenters[1])).toBeLessThanOrEqual(1);
    expect(brandMetrics.lines.every((line) => line.scrollWidth <= line.width), `brand lines should fit at ${width}px: ${JSON.stringify(brandMetrics.lines)}`).toBe(true);
    expect(navigationTypography).toEqual({ size: "16px", weight: "400" });

    const tableWrap = page.locator(".table-wrap").first();
    await expect(tableWrap).toBeVisible();
    await expect(tableWrap).toHaveCSS("overflow-x", "auto");
    const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(pageWidth, `page should not scroll horizontally at ${width}px`).toBeLessThanOrEqual(width);

    if (compact) {
      await menu.click();
      await page.locator("#dropdown-nav").getByRole("button", { name: "Course library" }).click();
    } else {
      await page.locator("#sidebar-brand-toggle").hover();
      await page.getByRole("button", { name: "Course library" }).click();
    }
    await page.locator("#main").getByRole("button", { name: "Create course" }).click();
    const dialog = page.locator("#dialog");
    await expect(dialog).toBeVisible();
    const dialogBounds = await dialog.evaluate((element) => {
      const { left, right, width: dialogWidth } = element.getBoundingClientRect();
      return { left, right, width: dialogWidth };
    });
    expect(dialogBounds.left).toBeGreaterThanOrEqual(0);
    expect(dialogBounds.right).toBeLessThanOrEqual(width);
    expect(dialogBounds.width).toBeLessThanOrEqual(width);
    const inputBounds = await page.locator("#course-form input").evaluateAll((inputs) =>
      inputs.map((input) => input.getBoundingClientRect().right)
    );
    expect(inputBounds.every((right) => right <= dialogBounds.right)).toBe(true);
    await page.getByRole("button", { name: "Cancel" }).click();
  }
});
