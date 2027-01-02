import { defineConfig } from "@playwright/test";

// Two servers back the browser tests:
//  - prototype: the static _site/ build served without any backend (GitHub Pages preview mode).
//  - authenticated: the real Node.js backend (server/index.js) on an isolated PostgreSQL *_test
//    database, started by scripts/test-backend.js. Tests never reuse a developer's running backend,
//    so the development LMS database is never used by the suite.
export const PROTOTYPE_URL = `http://127.0.0.1:${process.env.PROTOTYPE_PORT || 8101}`;
export const BACKEND_URL = `http://127.0.0.1:${process.env.BACKEND_TEST_PORT || 8100}`;

export default defineConfig({
  testDir: "./tests/browser",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  globalSetup: "./tests/browser/global-setup.js",
  use: {
    headless: true
  },
  projects: [
    {
      name: "authenticated",
      // These specs share the same database and demo accounts, including learner progress.
      workers: 1,
      testMatch: ["authentication-flow.spec.js", "mfa-enrollment.spec.js", "all-roles-login.spec.js", "backend.spec.js", "account-invitations.spec.js", "course-assessments.spec.js", "course-delivery.spec.js", "course-sync.spec.js", "dashboard.spec.js", "drivers.spec.js", "navigation-scroll.spec.js", "navigation-responsive.spec.js", "footer.spec.js", "certificates.spec.js", "employee-accounts.spec.js", "developer-shortcuts.spec.js", "learner-portal.spec.js", "learner-preview.spec.js", "achievements.spec.js", "interactive-learning.spec.js"],
      use: { baseURL: BACKEND_URL }
    },
    {
      name: "prototype",
      testMatch: ["lms.spec.js"],
      use: { baseURL: PROTOTYPE_URL }
    }
  ],
  webServer: [
    {
      command: `node scripts/static-server.js ${new URL(PROTOTYPE_URL).port}`,
      url: `${PROTOTYPE_URL}/index.html`,
      reuseExistingServer: false,
      timeout: 60_000
    },
    {
      command: "node scripts/test-backend.js",
      url: `${BACKEND_URL}/api/health`,
      env: { PORT: new URL(BACKEND_URL).port },
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: "pipe",
      stderr: "pipe"
    }
  ]
});
