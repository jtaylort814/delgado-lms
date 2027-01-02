import { strict as assert } from "node:assert";
import { test } from "node:test";
import config from "../playwright.config.js";

test("authenticated browser tests serialize access to shared learner data", () => {
  const project = config.projects.find(({ name }) => name === "authenticated");
  assert.equal(project?.workers, 1);
});

test("authenticated browser tests include MFA enrollment", () => {
  const project = config.projects.find(({ name }) => name === "authenticated");
  assert.ok(project?.testMatch.includes("mfa-enrollment.spec.js"));
});
