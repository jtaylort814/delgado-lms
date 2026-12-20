import { expect, test } from "@playwright/test";
import { accounts, clickNavigation, signIn } from "./helpers.js";

// The test database persists between runs, so every record created here carries a unique stamp.
const stamp = Date.now().toString(36).toUpperCase();

async function readActiveUsers(page) {
  const card = page.locator(".stat-card").filter({ hasText: "Active Users" });
  await expect(card).toHaveCount(1);
  const value = Number(await card.locator(".stat-value").textContent());
  const detail = await card.locator(".stat-detail").textContent();
  const [, drivers, office] = detail.match(/(\d+) drivers?, (\d+) office staff/) || [];
  return { value, drivers: Number(drivers), office: Number(office), detail };
}

async function directoryActiveCounts(page) {
  return page.evaluate(async () => {
    const office = (await (await fetch("/api/office-employees")).json()).employees;
    const drivers = (await (await fetch("/api/drivers")).json()).drivers;
    const distinctActive = (records) => new Set(records.filter((record) => record.status === "Active").map((record) => record.employeeId.toUpperCase())).size;
    return { office: distinctActive(office), drivers: distinctActive(drivers), officeListed: office.length };
  });
}

async function addOfficeEmployee(page, { employeeId, firstName, lastName }) {
  await page.getByRole("button", { name: "Add office employee" }).click();
  await page.fill("#office-employee-id", employeeId);
  await page.fill("#office-first-name", firstName);
  await page.fill("#office-last-name", lastName);
  await page.fill("#office-hire-date", "01/15/2024");
  await page.locator("#office-employee-form").getByRole("button", { name: "Add office employee" }).click();
  await expect(page.locator("#toast")).toContainText("Office employee added.");
  await expect(page.locator(`[data-office-row="${employeeId}"]`)).toBeVisible();
}

test.describe.serial("administrator dashboard", () => {
  test("Active Users matches the Drivers and Office Employees directories and follows record changes", async ({ page }) => {
    await page.goto("/");
    await signIn(page, accounts.admin);
    const before = await readActiveUsers(page);
    const directory = await directoryActiveCounts(page);
    expect(before.drivers).toBe(directory.drivers);
    expect(before.office).toBe(directory.office);
    expect(before.value).toBe(directory.drivers + directory.office);
    const accountCount = await page.evaluate(async () => (await (await fetch("/api/admin/accounts")).json()).accounts?.length ?? null);
    if (accountCount !== null) expect(before.value).not.toBe(accountCount);

    // Add an office employee from its management page, then confirm the dashboard reflects it.
    await clickNavigation(page, "Office Employees");
    const employeeId = `OE-UI-${stamp}`;
    await addOfficeEmployee(page, { employeeId, firstName: "Jamie", lastName: `Dash${stamp}` });
    await clickNavigation(page, "Dashboard");
    const afterAdd = await readActiveUsers(page);
    expect(afterAdd.office).toBe(before.office + 1);
    expect(afterAdd.value).toBe(before.value + 1);

    // Deactivating keeps the record in the directory but removes it from Active Users; the card says so.
    await clickNavigation(page, "Office Employees");
    await page.locator(`[data-office-row="${employeeId}"]`).getByRole("button", { name: "Deactivate" }).click();
    await expect(page.locator("#toast")).toContainText("Office employee deactivated.");
    await expect(page.locator(`[data-office-row="${employeeId}"]`)).toContainText("Inactive");
    await clickNavigation(page, "Dashboard");
    const afterDeactivate = await readActiveUsers(page);
    expect(afterDeactivate.office).toBe(before.office);
    expect(afterDeactivate.detail).toMatch(/\d+ inactive not counted/);
    const listed = await directoryActiveCounts(page);
    expect(listed.officeListed).toBeGreaterThan(afterDeactivate.office);
    expect(listed.office).toBe(afterDeactivate.office);

    // A personnel change made elsewhere (another tab, another admin) refreshes the open dashboard in place.
    await page.evaluate(async (id) => {
      await fetch(`/api/office-employees/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "Active" }) });
      localStorage.setItem("delgado-lms-personnel-changed", String(Date.now()));
      window.dispatchEvent(new StorageEvent("storage", { key: "delgado-lms-personnel-changed", newValue: String(Date.now()) }));
    }, employeeId);
    await expect(page.locator(".stat-card").filter({ hasText: "Active Users" }).locator(".stat-value")).toHaveText(String(before.value + 1));

    // Cleanup: deleting the record (no training history) refreshes the count again.
    await clickNavigation(page, "Office Employees");
    page.once("dialog", (confirm) => confirm.accept());
    await page.locator(`[data-office-row="${employeeId}"]`).getByRole("button", { name: "Delete" }).click();
    await expect(page.locator("#toast")).toContainText("Office employee deleted.");
    await clickNavigation(page, "Dashboard");
    expect((await readActiveUsers(page)).value).toBe(before.value);
  });

  test("Recent Activity cards share one aligned grid, read as sentences, and name people instead of UUIDs", async ({ page }) => {
    await page.goto("/");
    await signIn(page, accounts.admin);
    // Include another user's logout so the test cannot rely on the newest logout belonging to the admin.
    const { userId, driverId, statuses } = await page.evaluate(async (driverEmail) => {
      const { user } = await (await fetch("/api/session")).json();
      const { accounts } = await (await fetch("/api/admin/accounts")).json();
      const driverId = accounts.find((account) => account.email === driverEmail).id;
      const statuses = [];
      for (const userId of [user.id, driverId]) {
        const response = await fetch("/api/audit-log", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ eventType: "logout", userId }) });
        statuses.push(response.status);
      }
      return { userId: user.id, driverId, statuses };
    }, accounts.driver.email);
    expect(statuses).toEqual([204, 204]);
    await clickNavigation(page, "Course library");
    await clickNavigation(page, "Dashboard");

    const items = page.locator("#admin-recent-activity .activity-item");
    await expect(items.first()).toBeVisible();
    const count = await items.count();
    expect(count).toBeGreaterThanOrEqual(2);

    const logoutCards = page.locator('#admin-recent-activity .activity-item[data-action="user_logout"]');
    const driverLogout = logoutCards.filter({ has: page.locator(`.activity-detail[data-record="user:${driverId}"]`) });
    await expect(driverLogout.first()).toBeVisible();
    const logout = logoutCards.filter({ has: page.locator(`.activity-detail[data-record="user:${userId}"]`) });
    await expect(logout.first()).toBeVisible();
    await expect(logout.first().locator(".activity-action")).toHaveText("User logged out");
    await expect(logout.first().locator(".activity-detail")).toContainText(accounts.admin.email);
    for (const card of [logout.first(), driverLogout.first()]) {
      await expect(card.locator(".activity-detail")).not.toContainText(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    }
    const feedText = await page.locator("#admin-recent-activity").textContent();
    expect(feedText).not.toContain("user_logout");
    // The raw audit reference remains available on the card for traceability.
    await expect(logout.first().locator(".activity-detail")).toHaveAttribute("data-record", `user:${userId}`);

    const geometry = async () => page.evaluate(() => {
      const cards = [...document.querySelectorAll("#admin-recent-activity .activity-item")];
      return cards.map((card) => {
        const box = card.getBoundingClientRect();
        const style = getComputedStyle(card);
        const left = (selector) => Math.round(card.querySelector(selector).getBoundingClientRect().left);
        return {
          width: Math.round(box.width),
          padding: `${style.paddingTop} ${style.paddingRight} ${style.paddingBottom} ${style.paddingLeft}`,
          columns: style.gridTemplateColumns.split(" ").length,
          time: left(".activity-time"),
          action: left(".activity-action"),
          detail: left(".activity-detail"),
          textAlign: [".activity-time", ".activity-action", ".activity-detail"].map((selector) => getComputedStyle(card.querySelector(selector)).textAlign),
          overflow: card.scrollWidth > card.clientWidth + 1
        };
      });
    });

    const desktop = await geometry();
    const first = desktop[0];
    for (const card of desktop) {
      expect(card.width).toBe(first.width);
      expect(card.padding).toBe(first.padding);
      expect(card.columns).toBe(3);
      expect(card.time).toBe(first.time);
      expect(card.action).toBe(first.action);
      expect(card.detail).toBe(first.detail);
      expect(card.textAlign.every((value) => value === "left" || value === "start")).toBe(true);
      expect(card.overflow).toBe(false);
    }
    expect(first.time).toBeLessThan(first.action);
    expect(first.action).toBeLessThan(first.detail);

    // On a phone the three fields stack in one column and nothing overflows the card.
    await page.setViewportSize({ width: 390, height: 844 });
    const mobile = await geometry();
    for (const card of mobile) {
      expect(card.columns).toBe(1);
      expect(card.time).toBe(card.action);
      expect(card.action).toBe(card.detail);
      expect(card.width).toBe(mobile[0].width);
      expect(card.overflow).toBe(false);
    }
  });
});
