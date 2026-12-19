import { BACKEND_URL } from "../../playwright.config.js";

// Playwright only starts tests after the webServer URLs respond, but we additionally verify that the
// authenticated backend is healthy and running in local auth mode so failures are reported clearly.
export default async function globalSetup() {
  const response = await fetch(`${BACKEND_URL}/api/health`, { cache: "no-store" });
  if (response.status !== 200) {
    throw new Error(`Expected GET ${BACKEND_URL}/api/health to return 200 before running authenticated browser tests, received ${response.status}.`);
  }
  const body = await response.json();
  if (body.authMode !== "local") {
    throw new Error(`Authenticated browser tests require AUTH_MODE=local on the test backend, received "${body.authMode}".`);
  }
  console.log(`[global-setup] Backend healthy at ${BACKEND_URL} (authMode=${body.authMode}).`);
}
