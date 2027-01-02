import { expect, test } from "@playwright/test";
import { accounts, clickNavigation, signIn } from "./helpers.js";

// The test database persists between runs, so every record created here carries a unique stamp.
const stamp = Date.now().toString(36).toUpperCase();

const DESKTOP = { width: 1366, height: 900 };
const MOBILE = { width: 390, height: 844 };

async function driverDirectory(page) {
  return page.evaluate(async () => (await (await fetch("/api/drivers")).json()).drivers);
}

function trackDriverWrites(page) {
  const writes = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/drivers") && request.method() !== "GET") writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  return writes;
}

async function openDriversPage(page) {
  await clickNavigation(page, "Drivers");
  await expect(page.locator("#main").getByRole("heading", { name: "Drivers", exact: true })).toBeVisible();
  await expect(page.locator("#backend-driver-rows tr").first()).not.toContainText("Loading drivers");
}

async function expectRegistrationForm(page) {
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Add driver" })).toBeVisible();
  const form = dialog.locator("#driver-form");
  for (const label of ["Employee ID", "Full name", "Truck/Unit number", "Email address", "Phone number"]) {
    const field = form.getByLabel(label);
    await expect(field, `${label} field`).toBeVisible();
    await expect(field, `${label} starts empty`).toHaveValue("");
  }
  await expect(form.getByLabel("Employee ID")).toHaveAttribute("required", "");
  await expect(form.getByLabel("Full name")).toHaveAttribute("required", "");
  await expect(form.getByRole("button", { name: "Add driver" })).toBeVisible();
  await expect(form.getByRole("button", { name: "Cancel" })).toBeVisible();
  await expect(dialog).not.toContainText(/demo|fictional/i);
  return form;
}

test.describe.serial("driver management for production use", () => {
  for (const [device, viewport] of [["desktop", DESKTOP], ["mobile", MOBILE]]) {
    test(`Add driver opens an empty registration form and never generates a record (${device})`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto("/");
      await signIn(page, accounts.admin);
      const writes = trackDriverWrites(page);
      await openDriversPage(page);

      const pageHead = page.locator("#main .page-head");
      await expect(pageHead.getByRole("button", { name: "Add driver" })).toBeVisible();
      await expect(pageHead.getByRole("button", { name: /demo/i })).toHaveCount(0);
      await expect(pageHead).not.toContainText(/demo|fictional/i);
      const before = await driverDirectory(page);

      await pageHead.getByRole("button", { name: "Add driver" }).click();
      const form = await expectRegistrationForm(page);
      expect(writes, "opening the form must not create anything").toEqual([]);
      // The form fits the viewport: every field and both actions are on screen without horizontal overflow.
      const fit = await form.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return { right: box.right, viewport: window.innerWidth, overflow: element.scrollWidth - element.clientWidth };
      });
      expect(fit.right).toBeLessThanOrEqual(fit.viewport);
      expect(fit.overflow).toBeLessThanOrEqual(1);

      // Submitting the blank form is rejected by the server; the directory is untouched.
      const rejected = page.waitForResponse((response) => response.url().includes("/api/drivers") && response.request().method() === "POST");
      await form.getByRole("button", { name: "Add driver" }).click();
      expect((await rejected).status()).toBe(400);
      await expect(form.locator(".form-error")).toContainText(/Enter a driver name|Enter a driver ID|employee ID/i);
      await form.getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByRole("dialog")).toBeHidden();
      expect(writes).toEqual(["POST /api/drivers"]);
      const after = await driverDirectory(page);
      expect(after.map((driver) => driver.employeeId).sort()).toEqual(before.map((driver) => driver.employeeId).sort());
    });
  }

  test("registers a driver from the form, then blocks a duplicate employee ID on desktop and mobile", async ({ page }) => {
    const employeeId = `DRV-${stamp}`;
    await page.setViewportSize(DESKTOP);
    await page.goto("/");
    await signIn(page, accounts.admin);
    await openDriversPage(page);
    const before = await driverDirectory(page);

    await page.locator("#main .page-head").getByRole("button", { name: "Add driver" }).click();
    let form = await expectRegistrationForm(page);
    await form.getByLabel("Employee ID").fill(employeeId.toLowerCase());
    await form.getByLabel("Full name").fill("Taylor Production Driver");
    await form.getByLabel("Truck/Unit number").fill("T-0042");
    await form.getByLabel("Email address").fill(`taylor.${stamp.toLowerCase()}@example.com`);
    await form.getByLabel("Phone number").fill("5555550142");
    await form.getByRole("button", { name: "Add driver" }).click();
    await expect(page.locator("#toast")).toContainText("Driver added.");
    const row = page.locator(`tr[data-driver-row="${employeeId}"]`);
    await expect(row).toBeVisible();
    await expect(row).toContainText("Taylor Production Driver");
    await expect(row).toContainText("T-0042");
    await expect(row).toContainText("(555) 555-0142");
    await expect(row.locator(`a[href="mailto:taylor.${stamp.toLowerCase()}@example.com"]`)).toBeVisible();
    const afterCreate = await driverDirectory(page);
    expect(afterCreate.length).toBe(before.length + 1);
    expect(afterCreate.find((driver) => driver.employeeId === employeeId)).toEqual(expect.objectContaining({
      name: "Taylor Production Driver", truckNumber: "T-0042", phone: "5555550142", status: "Active"
    }));

    // Duplicate employee IDs are refused at both widths, regardless of letter case.
    for (const viewport of [DESKTOP, MOBILE]) {
      await page.setViewportSize(viewport);
      await openDriversPage(page);
      await page.locator("#main .page-head").getByRole("button", { name: "Add driver" }).click();
      form = await expectRegistrationForm(page);
      await form.getByLabel("Employee ID").fill(employeeId.toLowerCase());
      await form.getByLabel("Full name").fill("Duplicate Attempt");
      await form.getByRole("button", { name: "Add driver" }).click();
      await expect(form.locator(".form-error")).toContainText(`A driver with employee ID ${employeeId} already exists.`);
      await expect(page.getByRole("dialog")).toBeVisible();
      await form.getByRole("button", { name: "Cancel" }).click();
      const directory = await driverDirectory(page);
      expect(directory.filter((driver) => driver.employeeId === employeeId)).toHaveLength(1);
      expect(directory.length).toBe(afterCreate.length);
    }

    // The server refuses the duplicate too, even when the browser-side check is bypassed.
    const direct = await page.evaluate(async (id) => {
      const response = await fetch("/api/drivers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Bypass Attempt", employeeId: id }) });
      return { status: response.status, body: await response.json() };
    }, employeeId);
    expect(direct.status).toBe(409);
    expect(direct.body.error).toBe(`A driver with employee ID ${employeeId} already exists.`);

    // Existing edit flow still works from the same directory.
    await page.setViewportSize(DESKTOP);
    await openDriversPage(page);
    await row.getByRole("button", { name: "Edit Taylor Production Driver" }).click();
    await expect(page.getByRole("dialog").getByRole("heading", { name: "Edit Driver" })).toBeVisible();
    await expect(page.locator("#driver-form").getByLabel("Employee ID")).toHaveValue(employeeId);
    await expect(page.locator("#driver-form").getByLabel("Employee ID")).toHaveAttribute("readonly", "");
    await page.locator("#driver-form").getByLabel("Truck/Unit number").fill("T-0043");
    await page.locator("#driver-form").getByRole("button", { name: "Save Changes" }).click();
    await expect(page.locator("#toast")).toContainText("Driver changes saved.");
    await expect(page.locator(`tr[data-driver-row="${employeeId}"]`)).toContainText("T-0043");
    // Editing never rewrites the employee ID (the server record keeps its identity).
    const edited = (await driverDirectory(page)).find((driver) => driver.employeeId === employeeId);
    expect(edited).toEqual(expect.objectContaining({ name: "Taylor Production Driver", truckNumber: "T-0043" }));
  });

  test("the Office Employees page has no demo-record generation either", async ({ page }) => {
    await page.goto("/");
    await signIn(page, accounts.admin);
    await clickNavigation(page, "Office Employees");
    await expect(page.locator("#main").getByRole("heading", { name: "Office Employees" })).toBeVisible();
    await expect(page.locator("#main .page-head").getByRole("button", { name: /demo/i })).toHaveCount(0);
    await expect(page.locator("#main .page-head")).not.toContainText(/demo|fictional/i);
    await page.getByRole("button", { name: "Add office employee" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Add Office Employee" })).toBeVisible();
    await expect(dialog).not.toContainText(/demo|fictional/i);
    for (const id of ["#office-employee-id", "#office-first-name", "#office-last-name", "#office-email", "#office-phone"]) {
      await expect(dialog.locator(id)).toHaveValue("");
    }
    await dialog.getByRole("button", { name: "Cancel" }).click();
  });
});
