// Driver management for production use: records are only created from explicit form input, employee IDs
// can never be duplicated, and both Administrators and Developers can manage the directory.
import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createApp } from "../../server/app.js";
import { initializeDatabase } from "../../server/database.js";

let db, server, baseUrl, developer, driverCookie, officeCookie;
const password = "local-only-change-me";

async function request(path, cookie = "", method = "GET", payload) {
  const response = await fetch(baseUrl + path, {
    method,
    headers: { cookie, ...(payload === undefined ? {} : { "content-type": "application/json" }) },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) })
  });
  return { response, body: response.status === 204 ? null : await response.json() };
}
async function login(email) {
  const { response, body } = await request("/api/auth/local", "", "POST", { email, password });
  assert.equal(response.status, 200, JSON.stringify(body));
  return response.headers.getSetCookie().find((value) => value.startsWith("delgado_session=")).split(";")[0];
}
async function expectStatus(path, cookie, expected, method = "GET", payload) {
  const result = await request(path, cookie, method, payload);
  assert.equal(result.response.status, expected, `${method} ${path}: ${JSON.stringify(result.body)}`);
  return result.body;
}
async function driverCount() {
  return (await db.query("SELECT count(*)::int AS count FROM drivers")).rows[0].count;
}

before(async () => {
  db = new PGlite();
  await initializeDatabase(db);
  server = createApp({ db, objectStore: null, staticPath: "/nonexistent-static-directory" }).listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  developer = await login("admin@delgado.local");
  driverCookie = await login("driver@delgado.local");
  officeCookie = await login("office@delgado.local");
});
after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await db?.close();
});

test("production authentication mode never seeds fictional driver records", async () => {
  const isolated = new PGlite();
  try {
    await initializeDatabase(isolated, { authMode: "cognito" });
    assert.equal((await isolated.query("SELECT count(*)::int AS count FROM drivers")).rows[0].count, 0);
    assert.equal((await isolated.query("SELECT count(*)::int AS count FROM office_employees")).rows[0].count, 0);
  } finally {
    await isolated.close();
  }
});

test("driver records require explicit form input; nothing is generated from an empty request", async () => {
  const before = await driverCount();
  const empty = await expectStatus("/api/drivers", developer, 400, "POST", {});
  assert.match(empty.error, /Enter a driver name/);
  const missingId = await expectStatus("/api/drivers", developer, 400, "POST", { name: "Only A Name" });
  assert.match(missingId.error, /Enter a driver ID/);
  await expectStatus("/api/drivers", developer, 400, "POST", { name: "Bad Email", employeeId: "DRV-BAD", email: "not-an-email" });
  await expectStatus("/api/drivers", developer, 400, "POST", { name: "Bad Phone", employeeId: "DRV-BAD", phone: "12345" });
  assert.equal(await driverCount(), before, "failed validation never creates a record");
});

test("duplicate employee IDs are rejected with a clear message, case-insensitively, on create and update", async () => {
  const { driver } = await expectStatus("/api/drivers", developer, 201, "POST", {
    name: "Jordan Reyes", employeeId: "drv-2001", truckNumber: "T-2001", email: "jordan.reyes@example.com", phone: "(555) 555-2001"
  });
  assert.equal(driver.employeeId, "DRV-2001", "employee IDs are normalised to upper case");
  const before = await driverCount();

  const exact = await expectStatus("/api/drivers", developer, 409, "POST", { name: "Someone Else", employeeId: "DRV-2001" });
  assert.equal(exact.error, "A driver with employee ID DRV-2001 already exists.");
  const lowerCase = await expectStatus("/api/drivers", developer, 409, "POST", { name: "Someone Else", employeeId: " drv-2001 " });
  assert.equal(lowerCase.error, "A driver with employee ID DRV-2001 already exists.");
  assert.equal(await driverCount(), before, "duplicates never create a record");

  const { driver: other } = await expectStatus("/api/drivers", developer, 201, "POST", { name: "Sam Patel", employeeId: "DRV-2002" });
  const renamed = await expectStatus(`/api/drivers/${other.id}`, developer, 409, "PATCH", { employeeId: "drv-2001" });
  assert.equal(renamed.error, "A driver with employee ID DRV-2001 already exists.");
  const unchanged = await expectStatus(`/api/drivers/${other.id}`, developer, 200, "PATCH", { name: "Sam Patel-Jones", truckNumber: "T-2002" });
  assert.equal(unchanged.driver.employeeId, "DRV-2002", "a record can keep its own employee ID when edited");
  assert.equal(unchanged.driver.name, "Sam Patel-Jones");

  const listed = (await expectStatus("/api/drivers", developer, 200)).drivers.filter((item) => ["DRV-2001", "DRV-2002"].includes(item.employeeId));
  assert.equal(listed.length, 2);
});

test("retired driver records keep their employee ID reserved for training history", async () => {
  const { driver } = await expectStatus("/api/drivers", developer, 201, "POST", { name: "Retired Driver", employeeId: "DRV-2003" });
  await db.query("INSERT INTO users (id,email,role,driver_id) VALUES ('retired-user','retired.driver@example.com','driver',$1)", [driver.id]);
  const removal = await expectStatus(`/api/drivers/${driver.id}`, developer, 409, "DELETE");
  assert.equal(removal.driver.status, "Inactive");
  const duplicate = await expectStatus("/api/drivers", developer, 409, "POST", { name: "New Hire", employeeId: "DRV-2003" });
  assert.match(duplicate.error, /retired driver record/);
});

test("Administrators and Developers manage drivers; learners cannot", async () => {
  await expectStatus("/api/drivers", driverCookie, 403);
  await expectStatus("/api/drivers", officeCookie, 403);
  await expectStatus("/api/drivers", driverCookie, 403, "POST", { name: "Not Allowed", employeeId: "DRV-NOPE" });

  const office = (await expectStatus("/api/session", officeCookie, 200)).user;
  const grantPath = `/api/admin/accounts/${office.id}/staff-access`;
  await expectStatus(grantPath, developer, 200, "PATCH", { access: "admin" });
  try {
    const { driver } = await expectStatus("/api/drivers", officeCookie, 201, "POST", { name: "Admin Created", employeeId: "DRV-2004", truckNumber: "T-2004" });
    assert.equal(driver.employeeId, "DRV-2004");
    const duplicate = await expectStatus("/api/drivers", officeCookie, 409, "POST", { name: "Admin Created Again", employeeId: "DRV-2004" });
    assert.equal(duplicate.error, "A driver with employee ID DRV-2004 already exists.");
    const updated = await expectStatus(`/api/drivers/${driver.id}`, officeCookie, 200, "PATCH", { status: "Inactive" });
    assert.equal(updated.driver.status, "Inactive");
    await expectStatus(`/api/drivers/${driver.id}`, officeCookie, 204, "DELETE");
  } finally {
    await expectStatus(grantPath, developer, 200, "PATCH", { access: "none" });
  }
  await expectStatus("/api/drivers", officeCookie, 403);
});
