import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import { once } from "node:events";
import { PGlite } from "@electric-sql/pglite";
import { config } from "../../server/config.js";
import { createSelfMfaProvider, isFreshAuthentication, COGNITO_SELF_SCOPE } from "../../server/cognito-mfa.js";
import { createCognitoLogin, cognitoLogoutUrl } from "../../server/auth.js";
import { createApp } from "../../server/app.js";
import { initializeDatabase } from "../../server/database.js";

test("authenticator enrollment uses only the signed-in user's token, verifies the code, and enables a preferred factor", async () => {
  const calls = [];
  let enrolled = false;
  const provider = createSelfMfaProvider({ send: async command => {
    calls.push(command);
    switch (command.constructor.name) {
      case "GetUserCommand": return { UserAttributes: [{ Name: "sub", Value: "self" }], UserMFASettingList: enrolled ? ["SOFTWARE_TOKEN_MFA"] : [], PreferredMfaSetting: enrolled ? "SOFTWARE_TOKEN_MFA" : undefined };
      case "AssociateSoftwareTokenCommand": return { SecretCode: "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567" };
      case "VerifySoftwareTokenCommand": return { Status: command.input.UserCode === "012345" ? "SUCCESS" : "ERROR" };
      case "SetUserMFAPreferenceCommand": enrolled = true; return {};
      default: throw Error("Unexpected command");
    }
  } });
  await assert.rejects(provider.begin("token", "other"), /does not match/);
  assert.deepEqual(await provider.begin("token", "self"), { secret: "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567" });
  await assert.rejects(provider.complete("token", "self", "123"), /six-digit/);
  await assert.rejects(provider.complete("token", "self", "123456"), /not accepted/);
  assert.equal(enrolled, false);
  let cutoffSaved = false;
  const state = await provider.complete("token", "self", "012345", async () => { assert.equal(enrolled, false); cutoffSaved = true; });
  assert.equal(cutoffSaved, true);
  assert.deepEqual(state, { enrolled: true, preferred: true });
  assert.deepEqual(calls.find(c => c.constructor.name === "SetUserMFAPreferenceCommand").input.SoftwareTokenMfaSettings, { Enabled: true, PreferredMfa: true });
  assert.ok(calls.every(c => c.input.AccessToken === "token" && !c.input.Username && !c.input.UserPoolId));
  const associates = calls.filter(c => c.constructor.name === "AssociateSoftwareTokenCommand").length;
  await assert.rejects(provider.begin("token", "self"), /already enrolled/);
  assert.equal(calls.filter(c => c.constructor.name === "AssociateSoftwareTokenCommand").length, associates);
});

test("MFA provider errors never expose secrets, access tokens or provider messages", async () => {
  const provider = createSelfMfaProvider({ send: async () => { throw Object.assign(new Error("secret token text"), { name: "NotAuthorizedException" }); } });
  await assert.rejects(provider.status("token", "sub"), e => e.status === 403 && !e.message.includes("secret token text"));
  assert.equal(isFreshAuthentication(undefined), false);
  assert.equal(isFreshAuthentication(Math.floor(Date.now()/1000)-301), false);
  assert.equal(isFreshAuthentication(Math.floor(Date.now()/1000)), true);
});

let db, server, base, original;
const sessions = {
  dev: { source: "cognito", cognitoSub: "dev-sub", scope: COGNITO_SELF_SCOPE, amr: ["pwd", "otp", "mfa"] },
  boss: { source: "cognito", cognitoSub: "boss-sub", scope: COGNITO_SELF_SCOPE, amr: ["pwd"] },
  employee: { source: "cognito", cognitoSub: "employee-sub", scope: COGNITO_SELF_SCOPE },
  stale: { source: "cognito", cognitoSub: "boss-sub", scope: COGNITO_SELF_SCOPE },
  unscoped: { source: "cognito", cognitoSub: "boss-sub", scope: "openid email" }
};
const enrolled = new Set();
let begins = 0;
const messages = [];
let mailStatus = "Sent";
let originalUrl;
before(async () => {
  original = {...config};
  originalUrl = process.env.PUBLIC_LMS_URL;
  process.env.PUBLIC_LMS_URL = "https://learning.example.invalid/";
  Object.assign(config, { authMode: "cognito", cognitoMfaEnrollmentEnabled: true, cognitoProvisioningEnabled: true, cognitoProvisioningAccessKeyId: "test", cognitoProvisioningSecretAccessKey: "test", emailDeliveryEnabled: true, sesFromEmail: "sender@example.invalid", cognitoDomain: "https://example.auth.us-east-2.amazoncognito.com", cognitoClientId: "example-client", cognitoRedirectUri: "https://learning.example.invalid/api/auth/cognito/callback" });
  db = new PGlite();
  await initializeDatabase(db, { authMode: "cognito" });
  await db.query("INSERT INTO office_employees (id,employee_id,first_name,last_name,email) VALUES ('boss-person','EMP-BOSS','Demo','Administrator','boss@example.invalid'),('employee-person','EMP-STAFF','Demo','Employee','employee@example.invalid')");
  await db.query("INSERT INTO users (id,email,role,cognito_sub,cognito_username,staff_access,office_employee_id) VALUES ('dev','dev@example.invalid','admin','dev-sub','dev','developer',NULL),('boss','boss@example.invalid','office_employee','boss-sub','boss','admin','boss-person'),('employee','employee@example.invalid','office_employee','employee-sub','employee','none','employee-person')");
  const provider = {
    async status(token, sub) { return { enrolled: enrolled.has(sub), preferred: enrolled.has(sub) }; },
    async begin(token, sub) { begins++; return { secret: "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567" }; },
    async complete(token, sub, code, beforeEnable) {
      if (code !== "012345") throw Object.assign(new Error("Code rejected."), { status: 400 });
      await beforeEnable();
      enrolled.add(sub);
    }
  };
  const accountProvider = {
    async mfaStatus(identity) { return { enrolled: enrolled.has(identity.sub), preferred: enrolled.has(identity.sub) }; },
    async requireMfa(identity) { if (!enrolled.has(identity.sub)) throw Object.assign(new Error("MFA required."), { status: 409 }); }
  };
  const now = Math.floor(Date.now()/1000);
  for (const [key, identity] of Object.entries(sessions)) identity.authTime = key === "stale" ? now - 301 : now;
  server = createApp({ db, objectStore: null, staticPath: "/nonexistent-static-directory", selfMfaProvider: provider, cognitoProvider: accountProvider, accountMailer: async (db, message) => { messages.push(message); return { deliveryStatus: mailStatus }; }, sessionVerifier: async token => {
    if (!sessions[token]) throw Error("invalid");
    return sessions[token];
  } }).listen(0, "127.0.0.1");
  await once(server, "listening");
  base = "http://127.0.0.1:" + server.address().port;
});
after(async () => { if (server) await new Promise(resolve => server.close(resolve)); await db?.close(); Object.assign(config, original); if (originalUrl === undefined) delete process.env.PUBLIC_LMS_URL; else process.env.PUBLIC_LMS_URL = originalUrl; });

async function request(path, token, method = "GET", body) {
  const response = await fetch(base + path, { method, headers: {
    ...(token ? { cookie: `delgado_session=${token}` } : {}),
    ...(body ? { "content-type": "application/json" } : {})
  }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { response, body: await response.json() };
}
test("login and logout URLs use configured origin; fresh login requests the self-service scope only when enabled", async () => {
  const response = { setHeader() {} };
  const login = new URL(await createCognitoLogin(response));
  assert.equal(login.searchParams.get("prompt"), "login");
  assert.ok(login.searchParams.get("scope").includes(COGNITO_SELF_SCOPE));
  config.cognitoMfaEnrollmentEnabled = false;
  try { assert.equal(new URL(await createCognitoLogin(response)).searchParams.get("scope"), "openid email"); }
  finally { config.cognitoMfaEnrollmentEnabled = true; }
  const logout = new URL(cognitoLogoutUrl());
  assert.equal(logout.pathname, "/logout");
  assert.equal(logout.searchParams.get("logout_uri"), "https://learning.example.invalid/");
});
test("privileged routes fail closed while setup is incomplete; self-service is scoped, recent and requires real verification", async () => {
  assert.equal((await request("/api/security/mfa", null)).response.status, 401);
  assert.equal((await request("/api/session", "dev")).body.user.mfaSetupRequired, true);
  assert.equal((await request("/api/developer/diagnostics", "dev")).response.status, 403);
  assert.equal((await request("/api/developer/operations", "dev")).response.status, 403);
  assert.equal((await request("/api/admin/dashboard", "boss")).response.status, 403);
  assert.equal((await request("/api/security/mfa/begin", "stale", "POST")).response.status, 403);
  assert.equal((await request("/api/security/mfa/begin", "unscoped", "POST")).response.status, 403);
  assert.equal(begins, 0);
  const setup = await request("/api/security/mfa/begin", "boss", "POST");
  assert.equal(setup.response.status, 200);
  assert.equal(setup.response.headers.get("cache-control"), "no-store");
  assert.ok(setup.body.secret);
  assert.match(setup.body.qrCode, /^data:image\/png;base64,/);
  const image = PNG.sync.read(Buffer.from(setup.body.qrCode.split(",")[1], "base64"));
  const qr = jsQR(new Uint8ClampedArray(image.data), image.width, image.height);
  assert.ok(qr, "The enrollment response contains a scannable QR");
  const uri = new URL(qr.data);
  assert.equal(uri.protocol, "otpauth:");
  assert.equal(uri.hostname, "totp");
  assert.equal(uri.searchParams.get("secret"), setup.body.secret);
  assert.equal(decodeURIComponent(uri.pathname), "/Delgado LMS:boss@example.invalid");
  assert.equal(uri.searchParams.get("issuer"), "Delgado LMS");
  assert.equal((await request("/api/security/mfa/confirm", "boss", "POST", { code: "12" })).response.status, 400);
  assert.equal((await request("/api/security/mfa/confirm", "boss", "POST", { code: "999999" })).response.status, 400);
  assert.equal(enrolled.has("boss-sub"), false);
  const confirmation = await request("/api/security/mfa/confirm", "boss", "POST", { code: "012345", userId: "dev" });
  assert.equal(confirmation.response.status, 200, JSON.stringify(confirmation.body));
  assert.equal(confirmation.body.enrolled, true);
  assert.equal(enrolled.has("dev-sub"), false);
  assert.ok(confirmation.response.headers.getSetCookie().some(v => v.includes("delgado_session=;")));
  assert.equal((await request("/api/session", "boss")).response.status, 401);
  sessions.boss.authTime = Math.ceil(Date.now()/1000)+1;
  assert.equal((await request("/api/admin/dashboard", "boss")).response.status, 403);
  sessions.boss.amr = ["pwd", "otp", "mfa", "fed"];
  assert.equal((await request("/api/admin/dashboard", "boss")).response.status, 403);
  delete sessions.boss.amr;
  assert.equal((await request("/api/admin/dashboard", "boss")).response.status, 403);
  config.cognitoMfaEnrollmentEnabled = false;
  assert.equal((await request("/api/admin/dashboard", "boss")).response.status, 403);
  config.cognitoMfaEnrollmentEnabled = true;
  sessions.boss.amr = ["pwd", "otp", "mfa"];
  const boss = (await request("/api/session", "boss")).body.user;
  assert.equal(boss.mfaSetupRequired, false);
  assert.equal(boss.staffAccess, "admin");
  assert.equal(boss.officeEmployeeId, "boss-person");
  assert.equal((await request("/api/admin/dashboard", "boss")).response.status, 200);
  assert.equal((await request("/api/admin/accounts", "boss")).response.status, 403);
  enrolled.add("dev-sub");
  assert.equal((await request("/api/developer/diagnostics", "dev")).response.status, 200);
  assert.equal((await request("/api/developer/operations", "dev")).response.status, 200);
  enrolled.delete("dev-sub");
  assert.equal((await request("/api/developer/diagnostics", "dev")).response.status, 403);
});
test("ordinary office accounts remain optional, retain training, and cannot access admin tools", async () => {
  const result = await request("/api/session", "employee");
  assert.equal(result.response.status, 200);
  assert.equal(result.body.user.mfaSetupRequired, false);
  assert.equal(result.body.user.staffAccess, "none");
  assert.equal((await request("/api/my/courses", "employee")).response.status, 200);
  assert.equal((await request("/api/admin/dashboard", "employee")).response.status, 403);
  assert.equal((await request("/api/security/mfa", "employee")).body.enrolled, false);
});
test("invitations, enrollment and promotion remain separate and developer-only", async () => {
  enrolled.add("dev-sub");
  assert.equal((await request("/api/admin/accounts/employee/mfa-invitation", "employee", "POST")).response.status, 403);
  assert.equal((await request("/api/admin/accounts/employee/staff-access", "employee", "PATCH", { access: "admin" })).response.status, 403);
  assert.equal((await request("/api/admin/accounts/employee/staff-access", "dev", "PATCH", { access: "admin" })).response.status, 409);
  assert.equal((await request("/api/admin/accounts/employee/mfa-status", "dev")).body.enrolled, false);
  assert.equal((await request("/api/admin/accounts/employee/mfa-invitation", "dev", "POST")).response.status, 200);
  assert.equal((await request("/api/admin/accounts/employee/mfa-invitation", "dev", "POST")).response.status, 200);
  assert.equal(messages.length, 2);
  assert.match(messages[0].body, /https:\/\/learning\.example\.invalid/);
  assert.doesNotMatch(messages[0].body, /ABCDEFGHIJKLMNOPQRSTUVWXYZ234567|012345/);
  assert.equal((await db.query("SELECT staff_access FROM users WHERE id='employee'")).rows[0].staff_access, "none");
  mailStatus = "Failed";
  assert.equal((await request("/api/admin/accounts/employee/mfa-invitation", "dev", "POST")).response.status, 502);
  mailStatus = "Sent";
  assert.equal((await request("/api/security/mfa/confirm", "employee", "POST", { code: "012345", userId: "dev" })).response.status, 200);
  assert.equal((await db.query("SELECT staff_access FROM users WHERE id='employee'")).rows[0].staff_access, "none");
  assert.equal((await request("/api/admin/accounts/employee/mfa-status", "dev")).body.enrolled, true);
  assert.equal((await request("/api/admin/accounts/employee/mfa-invitation", "dev", "POST")).response.status, 409);
  assert.equal((await request("/api/admin/accounts/employee/staff-access", "dev", "PATCH", { access: "admin" })).response.status, 200);
  const events = await db.query("SELECT action, updated_values FROM audit_events WHERE affected_record='employee'");
  assert.equal(events.rows.filter(e => e.action === "MFA enrollment invitation").length, 3);
  assert.equal(events.rows.filter(e => e.action === "MFA enrollment invitation requested").length, 3);
  assert.ok(events.rows.some(e => e.action === "Authenticator MFA code verified"));
  assert.ok(events.rows.some(e => e.action === "Authenticator MFA enrolled"));
  assert.ok(events.rows.some(e => e.action === "Staff access changed"));
  assert.doesNotMatch(JSON.stringify(events.rows), /ABCDEFGHIJKLMNOPQRSTUVWXYZ234567|012345/);
});
test("Cognito logout clears both cookies and returns a browser-navigation URL", async () => {
  const { response, body } = await request("/api/auth/logout", "boss", "POST", { logoutUrl: "https://malicious.invalid" });
  assert.equal(response.status, 200);
  assert.equal(body.logoutUrl, cognitoLogoutUrl());
  // The session, the OAuth state, and any Developer learner-preview cookie are all cleared.
  const cleared = response.headers.getSetCookie().filter(v => /Max-Age=0/.test(v)).map(v => v.split("=")[0]).sort();
  assert.deepEqual(cleared, ["delgado_oauth", "delgado_preview", "delgado_session"]);
});
