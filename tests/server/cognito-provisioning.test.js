import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { config } from "../../server/config.js";
import { initializeDatabase } from "../../server/database.js";
import { acceptInvitation, completePasswordReset, hashToken, issuePasswordReset, inviteAccount, revokeInvitation, suspendAccount, reactivateAccount, getAccount } from "../../server/accounts.js";
import { createCognitoAccountProvider } from "../../server/cognito-accounts.js";
import { cognitoSessionAllowed } from "../../server/app.js";

let db;
const saved = { ...config };
const password = "Test-Example-2027!";
const sender = { id: "developer-test", email: "developer@example.invalid" };
before(async () => {
  db = new PGlite();
  await initializeDatabase(db, { authMode: "cognito" });
  Object.assign(config, { authMode: "cognito", cognitoProvisioningEnabled: true, cognitoProvisioningAccessKeyId: "test-only", cognitoProvisioningSecretAccessKey: "test-only", emailDeliveryEnabled: true, sesFromEmail: "sender@example.invalid", sesTestRecipient: "" });
});
after(async () => { Object.assign(config, saved); await db?.close(); });

async function fixture({ sent = true, role = "office_employee", active = true } = {}) {
  const id = randomUUID(), person = randomUUID(), token = randomUUID(), message = randomUUID(), invite = randomUUID();
  const email = `${id}@example.invalid`;
  if (role === "office_employee") await db.query("INSERT INTO office_employees (id,employee_id,first_name,last_name,email,employment_status) VALUES ($1,$2,'Test','Employee',$3,$4)", [person, person, email, active ? "Active" : "Inactive"]);
  else await db.query("INSERT INTO drivers (id,employee_id,name,email,status) VALUES ($1,$2,'Test Driver',$3,$4)", [person, person, email, active ? "Active" : "Inactive"]);
  await db.query("INSERT INTO users (id,email,role,driver_id,office_employee_id,account_status) VALUES ($1,$2,$3,$4,$5,'invited')", [id,email,role,role === "driver" ? person : null,role === "office_employee" ? person : null]);
  await db.query("INSERT INTO notification_outbox (id,notification_type,recipient,subject,body,delivery_status,notification_key) VALUES ($1,'account_invitation',$2,'Example','[redacted]',$3,$1)", [message,email,sent ? "Sent" : "Simulated"]);
  await db.query("INSERT INTO account_invitations (id,user_id,token_hash,sent_to,expires_at,outbox_id) VALUES ($1,$2,$3,$4,now()+interval '1 day',$5)", [invite,id,hashToken(token),email,message]);
  return { id, person, email, token, invite };
}

function fakeProvider({ failPasswordOnce = false } = {}) {
  const calls = [];
  let fail = failPasswordOnce;
  return { calls, async create(email) { calls.push(["create",email]); return { sub: randomUUID(), username: email }; },
    async setPassword(identity, value) { calls.push(["password",identity,value]); if (fail) { fail = false; throw Error("mock failure"); } },
    async resetPassword(identity) { calls.push(["reset",identity]); } };
}

test("production invitation requires feature flag, verified test recipient and no standalone admin role", async () => {
  const original = config.cognitoProvisioningEnabled;
  try {
    config.cognitoProvisioningEnabled = false;
    await assert.rejects(inviteAccount(db, { role: "driver", email: "test@example.invalid" }, sender, { baseUrl: "https://example.invalid" }), /not enabled/);
    config.cognitoProvisioningEnabled = true;
    config.sesTestRecipient = "only@example.invalid";
    await assert.rejects(inviteAccount(db, { role: "office_employee", email: "other@example.invalid" }, sender, { baseUrl: "https://example.invalid" }), /restricted/);
    await assert.rejects(inviteAccount(db, { role: "admin", email: "only@example.invalid" }, sender, { baseUrl: "https://example.invalid" }), /Grant Administrator access separately/);
  } finally { config.cognitoProvisioningEnabled = original; config.sesTestRecipient = ""; }
});

test("driver and office employee activation links a Cognito subject, consumes token, and never hashes a local password", async () => {
  for (const role of ["driver", "office_employee"]) {
    const person = await fixture({ role });
    const provider = fakeProvider();
    const activated = await acceptInvitation(db, person.token, password, password, { provider });
    assert.equal(activated.role, role);
    assert.equal(activated.staff_access, "none");
    assert.equal(activated.account_status, "active");
    assert.equal(activated.password_hash, null);
    assert.ok(activated.cognito_sub);
    assert.equal(activated.cognito_username, person.email);
    assert.equal(activated.driver_id || activated.office_employee_id, person.person);
    assert.equal(provider.calls.length, 2);
    assert.equal((await getAccount(db, person.id)).cognitoManaged, true);
    await assert.rejects(acceptInvitation(db, person.token, password, password, { provider }), /already been used/);
    assert.equal(provider.calls.length, 2);
  }
});

test("password failure preserves the pending identity for safe retry; revocation and undelivered links cannot provision", async () => {
  const person = await fixture();
  const provider = fakeProvider({ failPasswordOnce: true });
  await assert.rejects(acceptInvitation(db, person.token, password, password, { provider }), /mock failure/);
  const pending = (await db.query("SELECT cognito_sub, account_status, password_hash FROM users WHERE id=$1", [person.id])).rows[0];
  assert.ok(pending.cognito_sub);
  assert.equal(pending.account_status, "invited");
  assert.equal(pending.password_hash, null);
  const activated = await acceptInvitation(db, person.token, password, password, { provider });
  assert.equal(activated.cognito_sub, pending.cognito_sub);
  assert.equal(provider.calls.filter(call => call[0] === "create").length, 1);
  const revoked = await fixture();
  await revokeInvitation(db, revoked.id, sender);
  await assert.rejects(acceptInvitation(db, revoked.token, password, password, { provider }), /revoked/);
  const unsent = await fixture({ sent: false });
  await assert.rejects(acceptInvitation(db, unsent.token, password, password, { provider }), /not sent successfully/);
  const inactive = await fixture({ active: false });
  await assert.rejects(acceptInvitation(db, inactive.token, password, password, { provider }), /active personnel/);
  assert.equal(provider.calls.filter(call => call[0] === "create").length, 1);
});

test("Cognito reset is provider-owned, suspension invalidates old sessions and reactivation retains managed identity", async () => {
  const person = await fixture();
  const provider = fakeProvider();
  await acceptInvitation(db, person.token, password, password, { provider });
  const reset = await issuePasswordReset(db, { userId: person.id }, sender, { byAdministrator: true, provider });
  assert.equal(reset.provider, "cognito");
  assert.equal(provider.calls.at(-1)[0], "reset");
  await assert.rejects(completePasswordReset(db, "old-token", password, password), /Cognito sign-in/);
  assert.equal((await db.query("SELECT count(*)::int AS count FROM password_reset_tokens WHERE user_id=$1", [person.id])).rows[0].count, 0);
  await suspendAccount(db, person.id, sender, "Test suspension");
  assert.equal((await getAccount(db, person.id)).status, "suspended");
  await reactivateAccount(db, person.id, sender);
  const row = (await db.query("SELECT * FROM users WHERE id=$1", [person.id])).rows[0];
  assert.equal(row.account_status, "active");
  assert.equal(row.password_hash, null);
  assert.equal(cognitoSessionAllowed(row, Math.floor(Date.now()/1000)-100), false);
  assert.equal(cognitoSessionAllowed(row, undefined), false);
  assert.equal(cognitoSessionAllowed(row, Math.ceil(Date.now()/1000)+1), true);
});

test("AWS transport suppresses duplicate emails, refuses alias takeover, validates subject and MFA, and sanitizes provider failures", async () => {
  const email = "test@example.invalid", sub = "test-sub", username = "test-username";
  const attrs = [{ Name: "sub", Value: sub }, { Name: "email", Value: email }, { Name: "email_verified", Value: "true" }];
  const calls = [];
  let current = { Enabled: true, UserAttributes: attrs, UserMFASettingList: ["SOFTWARE_TOKEN_MFA"] };
  const provider = createCognitoAccountProvider({ userPoolId: "test_pool", send: async command => {
    calls.push(command);
    if (command.constructor.name === "AdminCreateUserCommand") return { User: { Username: username, Attributes: attrs } };
    if (command.constructor.name === "AdminGetUserCommand") return current;
    return {};
  } });
  assert.deepEqual(await provider.create(email), { sub, username });
  assert.equal(calls[0].input.MessageAction, "SUPPRESS");
  assert.equal(calls[0].input.ForceAliasCreation, false);
  const id = { sub, username, email };
  await provider.setPassword(id, password);
  assert.equal(calls.at(-1).input.Permanent, true);
  assert.deepEqual(await provider.mfaStatus(id), { enrolled: true, preferred: false });
  await provider.requireMfa(id);
  await assert.rejects(provider.requireMfa(id, { authenticatorOnly: true }), /enroll in Cognito MFA/);
  current = { ...current, UserMFASettingList: [] };
  assert.deepEqual(await provider.mfaStatus(id), { enrolled: false, preferred: false });
  await assert.rejects(provider.requireMfa(id), /enroll in Cognito MFA/);
  current = { ...current, UserAttributes: attrs.map(a => a.Name === "sub" ? {...a, Value: "wrong"} : a) };
  await assert.rejects(provider.mfaStatus(id), /no longer matches/);
  await assert.rejects(provider.resetPassword(id), /no longer matches/);
  assert.equal(calls.at(-1).constructor.name, "AdminGetUserCommand");
  const conflict = createCognitoAccountProvider({ userPoolId: "test_pool", send: async () => { throw Object.assign(Error("private provider data"), { name: "UsernameExistsException" }); } });
  await assert.rejects(conflict.create(email), error => error.status === 409 && !error.message.includes("private provider data"));
});
