import { expect, test } from "@playwright/test";
import { accounts, clickNavigation, expectLoginPage, signIn } from "./helpers.js";

// The test database persists between runs, so the seeded prototype ids (COURSE-001…) may already be imported.
// Each run adds one unique browser-authored course with an uploaded file to prove the migration path.
const stamp = Date.now().toString(36);
const customId = `COURSE-BROWSER-${stamp.toUpperCase()}`;
const customTitle = `Browser Authored ${stamp}`;

async function readDashboardStats(page) {
  const cards = page.locator(".stat-card");
  await expect(cards).toHaveCount(4);
  const text = await cards.allTextContents();
  const courses = text.find((value) => value.includes("Courses"));
  const [, active, archived] = courses.match(/(\d+) active, (\d+) archived/) || [];
  return { activeCourses: Number(active), archivedCourses: Number(archived), raw: text };
}

test.describe.serial("course data synchronization", () => {
  test("browser-local prototype courses are imported into the server without duplicates, preserving ids and files", async ({ page }) => {
    await page.goto("/");
    await signIn(page, accounts.admin);
    // Author a course in this browser's prototype workspace, including an uploaded document, as a user would have.
    await page.evaluate(async ({ customId, customTitle }) => {
      const key = "delgado-lms-state-v2";
      const { createInitialState } = await import("/assets/model.js");
      const state = JSON.parse(localStorage.getItem(key)) || createInitialState();
      const blob = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0x45, 0x4f, 0x46])], "browser-upload.pdf", { type: "application/pdf" });
      await new Promise((resolve, reject) => {
        const request = indexedDB.open("delgado-lms-files", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("training-content");
        request.onsuccess = () => {
          const tx = request.result.transaction("training-content", "readwrite");
          tx.objectStore("training-content").put(blob, `FILE-${customId}`);
          tx.oncomplete = () => { request.result.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
        request.onerror = () => reject(request.error);
      });
      state.courses.push({
        id: customId, title: customTitle, category: "Operations", duration: 30, description: "Created in the browser before the server migration.",
        lesson: "", acknowledgment: true, passThreshold: 70, maxAttempts: 2, expirationDays: 180,
        content: [{ id: `CONTENT-${customId}`, title: "Browser upload", type: "pdf", required: true, fileId: `FILE-${customId}`, fileName: "browser-upload.pdf", mimeType: "application/pdf", size: 13 }],
        questions: [
          { prompt: `${customTitle} Q1`, options: ["A", "B", "C"], answer: 1 },
          { prompt: `${customTitle} Q2`, options: ["True", "False"], answer: 0 }
        ]
      });
      localStorage.setItem(key, JSON.stringify(state));
    }, { customId, customTitle });
    await page.reload();
    await expect(page.getByRole("heading", { name: "Administrator Dashboard" })).toBeVisible();

    await clickNavigation(page, "Course library");
    const notice = page.locator("#course-import-pending");
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(customTitle);
    const downloadPromise = page.waitForEvent("download");
    page.once("dialog", (confirm) => confirm.accept());
    await notice.getByRole("button", { name: "Import browser courses to the server" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^delgado-lms-browser-backup-.*\.json$/);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Import complete" })).toBeVisible();
    await expect(dialog.locator(".metric").filter({ hasText: "Files" })).toContainText("0 could not be uploaded");
    await dialog.getByRole("button", { name: "Done" }).click();

    // The server library now holds the browser course with its original id, file, questions, and settings.
    await expect(page.locator("#course-import-pending")).toHaveCount(0);
    const card = page.locator(`[data-course-card="${customId}"]`);
    await expect(card).toContainText(customTitle);
    await expect(card).toContainText("Published");
    await expect(card).toContainText("2 questions per assessment · 70% to pass · 2 attempts · fixed question set · fixed order");
    await expect(card.locator(".course-files a", { hasText: "browser-upload.pdf" })).toHaveAttribute("href", `/api/courses/${customId}/content/CONTENT-${customId}/file`);
    for (const seeded of ["Hours of Service Essentials", "Defensive Driving", "Incident Reporting"]) {
      await expect(page.locator(".course-card").filter({ hasText: seeded })).toHaveCount(1);
    }
    const pdf = await page.evaluate(async (id) => {
      const response = await fetch(`/api/courses/${id}/content/CONTENT-${id}/file`);
      return { status: response.status, type: response.headers.get("content-type"), size: (await response.arrayBuffer()).byteLength };
    }, customId);
    expect(pdf).toEqual({ status: 200, type: "application/pdf", size: 13 });

    // Running the import again is a no-op: no duplicate courses.
    const again = await page.evaluate(async () => {
      const state = JSON.parse(localStorage.getItem("delgado-lms-state-v2"));
      const response = await fetch("/api/courses/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(state) });
      return (await response.json()).summary;
    });
    expect(again.courses.imported).toBe(0);
    expect(again.questions.imported).toBe(0);
  });

  test("dashboard statistics match the course library and follow archive/create changes", async ({ page }) => {
    await page.goto("/");
    await signIn(page, accounts.admin);
    const stats = await readDashboardStats(page);
    const libraryCounts = await page.evaluate(async () => {
      const all = (await (await fetch("/api/courses?includeArchived=true")).json()).courses;
      return { active: all.filter((course) => !course.archived).length, archived: all.filter((course) => course.archived).length };
    });
    expect(stats.activeCourses).toBe(libraryCounts.active);
    expect(stats.archivedCourses).toBe(libraryCounts.archived);

    await clickNavigation(page, "Course library");
    await expect(page.locator(".course-card")).toHaveCount(libraryCounts.active);
    page.once("dialog", (confirm) => confirm.accept());
    await page.locator(`[data-course-card="${customId}"]`).getByRole("button", { name: "Archive" }).click();
    await expect(page.locator("#toast")).toContainText("Course archived.");
    await clickNavigation(page, "Dashboard");
    const after = await readDashboardStats(page);
    expect(after.activeCourses).toBe(stats.activeCourses - 1);
    expect(after.archivedCourses).toBe(stats.archivedCourses + 1);
    await expect(page.locator("#admin-recent-activity")).toContainText("Course archived");
  });

  test("imported courses reach drivers and office employees only once assigned", async ({ page }) => {
    // Importing (and publishing) never assigns anything; the administrator assigns the imported course explicitly.
    await page.goto("/");
    await signIn(page, accounts.admin);
    const assignedTestId = await page.evaluate(async () => {
      const { courses } = await (await fetch("/api/courses")).json();
      const course = courses.find((item) => item.title === "Hours of Service Essentials");
      for (const body of [{ driverId: "DRV-LOCAL" }, { officeEmployeeId: "OFFICE-LOCAL" }]) {
        const response = await fetch("/api/training-assignments", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, testId: course.testId, dueDate: "2030-01-31" }) });
        if (response.status !== 201 && response.status !== 409) throw new Error(`assignment failed: ${response.status}`);
      }
      return course.testId;
    });
    await page.locator("#backend-logout").click();
    await expectLoginPage(page);
    for (const account of [accounts.driver, accounts.office]) {
      await page.goto("/");
      await signIn(page, account);
      await clickNavigation(page, "My tests");
      await expect(page.locator(`.test-card[data-test-id="${assignedTestId}"]`).first()).toBeVisible();
      await expect(page.locator(".test-card").filter({ hasText: customTitle })).toHaveCount(0, { timeout: 5_000 });
      await page.locator("#backend-logout").click();
      await expectLoginPage(page);
    }
  });
});
