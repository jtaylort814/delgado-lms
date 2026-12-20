// Starts the Delgado LMS backend for local development.
//
// Order matters: a stale backend still bound to the port is stopped FIRST, then the frontend is rebuilt,
// then the current server code starts. Doing the build first (the previous behaviour) left an old process
// serving a new frontend whenever the new process failed with EADDRINUSE, which surfaced in the portals as
// "API route not found (GET /api/my/courses)".
import { spawnSync } from "node:child_process";
import { API_VERSION } from "../server/app.js";
import { stopStaleBackend } from "../server/backend-process.js";
import { config } from "../server/config.js";

try {
  const result = await stopStaleBackend({ host: config.host, port: config.port, currentVersion: API_VERSION, log: (message) => console.log(`[start-backend] ${message}`) });
  if (result.action === "stopped") console.log(`[start-backend] Stale backend (API ${result.previousVersion}) stopped; port ${config.port} is free.`);
} catch (error) {
  console.error(`[start-backend] ${error.message}`);
  process.exit(1);
}

const build = spawnSync(process.execPath, ["scripts/build.js"], { stdio: "inherit" });
if (build.status !== 0) process.exit(build.status ?? 1);

await import("../server/index.js");
