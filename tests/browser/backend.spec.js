// Pins the demo fixtures (DRV-LOCAL / OFFICE-LOCAL) before the server modules read .env.
import "../setup-env.js";
import { once } from "node:events";
import { expect, test } from "@playwright/test";
import { PGlite } from "@electric-sql/pglite";
import { createApp } from "../../server/app.js";
import { initializeDatabase } from "../../server/database.js";
import { accounts, clickNavigation, expectLoginPage, signIn } from "./helpers.js";

let db;
let server;
let backendUrl;

test.beforeAll(async () => {
  db = new PGlite();
  await initializeDatabase(db);
  server = createApp({ db }).listen(0, "127.0.0.1");
  await once(server, "listening");
  backendUrl = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await db?.close();
});

test("authenticated admin builds and publishes tests; drivers receive server-graded attempts", async ({ page }) => {
  const browserErrors = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  const healthCheck = await fetch(`${backendUrl}/api/health`);
  expect(healthCheck.ok, `backend should answer at ${backendUrl}`).toBe(true);
  await page.goto(backendUrl);
  await expectLoginPage(page);
  await signIn(page, accounts.admin);

  const driverApi = await page.evaluate(async () => {
    const invalid = await fetch("/api/drivers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "API Test Driver", employeeId: "DRV-API-001", truckNumber: "00177", email: "invalid", phone: "5555550100" })
    });
    if (invalid.status !== 400) return { invalidStatus: invalid.status };
    const created = await fetch("/api/drivers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "API Test Driver", employeeId: "DRV-API-001", truckNumber: "00177", email: "api@example.com", phone: "(555) 555-0177" })
    });
    const createdBody = await created.json();
    const updated = await fetch(`/api/drivers/${encodeURIComponent(createdBody.driver.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "API Updated Driver", employeeId: "DRV-API-001", truckNumber: "00477", email: "updated@example.com", phone: "5555550177", status: "Inactive" })
    });
    return { invalidStatus: invalid.status, createdStatus: created.status, updatedStatus: updated.status, updated: await updated.json() };
  });
  expect(driverApi.invalidStatus).toBe(400);
  expect(driverApi.createdStatus).toBe(201);
  expect(driverApi.updatedStatus).toBe(200);
  expect(driverApi.updated.driver).toEqual(expect.objectContaining({
    employeeId: "DRV-API-001",
    truckNumber: "00477",
    email: "updated@example.com",
    status: "Inactive"
  }));
  const notificationResponse = await page.evaluate(async () => {
    const response = await fetch("/api/notification-settings");
    return { status: response.status, body: await response.json() };
  });
  expect(notificationResponse.status).toBe(200);
  expect(notificationResponse.body.settings.length).toBeGreaterThanOrEqual(6);
  const templateApi = await page.evaluate(async () => {
    const created = await fetch("/api/notification-templates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Browser test reminder",
        notificationType: "upcoming",
        enabled: true,
        subject: "{{companyName}}: {{courseName}} due",
        body: "Hello {{driverName}}, due {{dueDate}}. Log in: {{lmsLoginLink}}",
        reminders: [{ amount: 24, unit: "hours", recurring: false }, { amount: 1, unit: "days", recurring: false }]
      })
    });
    const createdBody = await created.json();
    const preview = await fetch(`/api/notification-templates/${createdBody.template.id}/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ driverName: "Alex Driver", courseName: "Safety", dueDate: "2027-02-01" })
    });
    const testEmail = await fetch("/api/notifications/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recipient: "test@example.com", templateId: createdBody.template.id })
    });
    return { createdStatus: created.status, previewStatus: preview.status, preview: await preview.json(), testStatus: testEmail.status };
  });
  expect(templateApi.createdStatus).toBe(201);
  expect(templateApi.previewStatus).toBe(200);
  expect(templateApi.preview.preview.subject).toContain("Delgado Logistics");
  expect(templateApi.testStatus).toBe(201);
  const auditResponse = await page.evaluate(async () => {
    const response = await fetch("/api/audit-events");
    return { status: response.status, body: await response.json() };
  });
  expect(auditResponse.status).toBe(200);
  expect(Array.isArray(auditResponse.body.events)).toBe(true);
  await clickNavigation(page, "Notifications");
  await expect(page.getByRole("heading", { name: "Email notification settings" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Delivery history" })).toBeVisible();
  await clickNavigation(page, "Audit log");
  await expect(page.getByRole("heading", { name: "Administrative audit log" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Export CSV" })).toBeVisible();

  await clickNavigation(page, "Question bank");
  await page.getByRole("button", { name: "Create question bank" }).click();
  await page.getByLabel("Question bank name").fill("Defensive Driving Safety");
  await page.locator("#bank-course").fill("Defensive Driving");
  await page.locator("#bank-category").fill("Safety");
  await page.getByRole("button", { name: "Create question bank" }).last().click();
  await expect(page.getByText("Question bank created.")).toBeVisible();

  await page.getByRole("button", { name: "Add question" }).click();
  await page.locator("#question-prompt").fill("What should a defensive driver do?");
  await page.locator("#question-kind").selectOption("multiple-choice");
  await page.getByLabel("Answer options (one per line; 2–6)").fill("Follow closely\nMaintain following distance\nSpeed up");
  await page.getByLabel("Correct answer number").fill("2");
  await page.getByLabel("Answer explanation (optional)").fill("Maintaining space leaves time to respond.");
  await page.getByRole("button", { name: "Add question" }).last().click();
  await expect(page.getByText("Question added.")).toBeVisible();

  await page.getByRole("button", { name: "Add question" }).click();
  await page.locator("#question-prompt").fill("Should drivers inspect their surroundings?");
  await page.locator("#question-kind").selectOption("true-false");
  await page.getByLabel("Correct answer number").fill("1");
  await page.getByLabel("Answer explanation (optional)").fill("Check before moving.");
  await page.getByRole("button", { name: "Add question" }).last().click();
  await expect(page.getByText("Question added.")).toBeVisible();

  await clickNavigation(page, "Test builder");
  await page.getByRole("button", { name: "Create test" }).click();
  await page.getByLabel("Test title").fill("Defensive Driving Check");
  await page.getByLabel("Description (optional)").fill("A short safety knowledge check.");
  await page.getByLabel("Multiple-choice questions").fill("1");
  await page.getByLabel("True/false questions").fill("1");
  await page.getByLabel("Passing score (%)").fill("70");
  await page.getByLabel("Time limit in minutes (optional)").fill("5");
  await page.getByLabel("Maximum attempts").fill("2");
  await page.getByLabel("Randomize multiple-choice answers").uncheck();
  await page.locator("#test-form").getByRole("button", { name: "Create test draft" }).click();
  await expect(page.getByText("Test draft created. Preview it before publishing.")).toBeVisible();
  const testCard = page.getByRole("article").filter({ hasText: "Defensive Driving Check" });
  await testCard.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByText("Correct answer · Correct answer")).toHaveCount(0);
  await expect(page.getByText(/Correct answer/).first()).toBeVisible();
  await page.getByRole("button", { name: "Publish test" }).click();
  await expect(page.getByText('"Defensive Driving Check" is published.')).toBeVisible();

  // Publishing does not assign the test; the driver only receives it through an assignment.
  const newTestId = await page.evaluate(async () => {
    const { tests } = await (await fetch("/api/tests")).json();
    return tests.filter((test) => test.title === "Defensive Driving Check").sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0].id;
  });
  await clickNavigation(page, "Assignments");
  await page.locator("#main").getByRole("button", { name: "Assign training", exact: true }).click();
  const assignmentForm = page.locator("#backend-assignment-form");
  await assignmentForm.locator('[name="driverId"]').selectOption("DRV-LOCAL");
  await assignmentForm.locator("#assignment-course").selectOption(newTestId);
  await assignmentForm.locator("#assignment-due").fill("2030-01-31");
  await assignmentForm.getByRole("button", { name: "Assign training" }).click();
  await expect(page.locator("#toast")).toContainText("Training assigned.");

  await page.getByRole("button", { name: "Sign out" }).click();
  await expectLoginPage(page);
  await signIn(page, accounts.driver);
  await expect(page.getByRole("button", { name: "Question bank" })).toHaveCount(0);
  const driverReadStatus = await page.evaluate(async () => (await fetch("/api/drivers")).status);
  expect(driverReadStatus).toBe(403);
  const restrictedStatuses = await page.evaluate(async () => {
    const [notifications, audit, bulk] = await Promise.all([
      fetch("/api/notification-settings"),
      fetch("/api/audit-events"),
      fetch("/api/training-assignments/bulk", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ driverIds: ["DRV-LOCAL"], testIds: [], dueDate: "2027-01-31" }) })
    ]);
    return [notifications.status, audit.status, bulk.status];
  });
  expect(restrictedStatuses).toEqual([403, 403, 403]);
  await clickNavigation(page, "My tests");
  const assignedCard = page.locator(`.test-card[data-test-id="${newTestId}"]`);
  await assignedCard.getByRole("button", { name: "Start test" }).click();
  await expect(page.getByRole("heading", { name: "Defensive Driving Check" })).toBeVisible();
  await expect(page.locator("#main")).not.toContainText("Maintaining space leaves time to respond.");
  await expect(page.locator("#main")).not.toContainText("Check before moving.");
  await expect(page.locator("#main")).not.toContainText("Correct answer");

  // First attempt fails, leaving one retake; the retake passes and completes the training record.
  await page.locator(".quiz-question").filter({ hasText: "What should a defensive driver do?" }).getByLabel("Follow closely").check();
  await page.locator(".quiz-question").filter({ hasText: "Should drivers inspect their surroundings?" }).getByLabel("False").check();
  const firstAttemptId = await page.locator("#driver-test-form").getAttribute("data-attempt-id");
  await page.getByRole("button", { name: "Submit test" }).click();
  await expect(page.getByRole("heading", { name: "Not passed" })).toBeVisible();

  await page.getByRole("button", { name: "Return to my tests" }).click();
  await expect(assignedCard.getByRole("button", { name: "Retake test" })).toBeEnabled();
  await assignedCard.getByRole("button", { name: "Retake test" }).click();
  const secondAttemptId = await page.locator("#driver-test-form").getAttribute("data-attempt-id");
  expect(secondAttemptId).not.toBe(firstAttemptId);
  const multipleChoice = page.locator(".quiz-question").filter({ hasText: "What should a defensive driver do?" });
  await multipleChoice.getByLabel("Maintain following distance").check();
  const trueFalse = page.locator(".quiz-question").filter({ hasText: "Should drivers inspect their surroundings?" });
  await trueFalse.getByLabel("True").check();
  await page.getByRole("button", { name: "Submit test" }).click();
  await expect(page.getByRole("heading", { name: "Passed" })).toBeVisible();
  await expect(page.getByText("100%", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Return to my tests" }).click();
  await expect(assignedCard).toContainText("Passed with 100%");
  await expect(assignedCard.getByRole("button", { name: /Start test|Retake test/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expectLoginPage(page);
  await signIn(page, accounts.admin);
  await clickNavigation(page, "Test builder");
  const savedCard = page.getByRole("article").filter({ hasText: "Defensive Driving Check" });
  await savedCard.getByRole("button", { name: "Attempts" }).click();
  await page.getByText("View snapshot").first().click();
  await expect(page.getByText("What should a defensive driver do?").first()).toBeVisible();
  await expect(page.getByText("Maintain following distance · Correct").first()).toBeVisible();
  await expect(page.getByText("Should drivers inspect their surroundings?").first()).toBeVisible();
  await page.getByRole("button", { name: "Close dialog" }).click();
  for (const width of [375, 768]) {
    await page.setViewportSize({ width, height: width === 768 ? 1024 : 900 });
    await clickNavigation(page, "Question bank");
    await expect(page.getByRole("heading", { name: "Question bank" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.getByRole("button", { name: "Add question" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const questionDialog = await dialog.boundingBox();
    expect(questionDialog).not.toBeNull();
    expect(questionDialog.x).toBeGreaterThanOrEqual(0);
    expect(questionDialog.x + questionDialog.width).toBeLessThanOrEqual(width);
    await page.getByRole("button", { name: "Cancel" }).click();
    await clickNavigation(page, "Test builder");
    await expect(page.getByRole("heading", { name: "Test builder" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.getByRole("button", { name: "Create test" }).click();
    await expect(dialog).toBeVisible();
    const testDialog = await dialog.boundingBox();
    expect(testDialog).not.toBeNull();
    expect(testDialog.x).toBeGreaterThanOrEqual(0);
    expect(testDialog.x + testDialog.width).toBeLessThanOrEqual(width);
    await page.getByRole("button", { name: "Cancel" }).click();
  }
  expect(browserErrors).toEqual([]);
});
