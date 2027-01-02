import { API_VERSION, createApp } from "./app.js";
import { probeBackend, removePidFile, writePidFile } from "./backend-process.js";
import { config, validateConfig } from "./config.js";
import { createPool, initializeDatabase } from "./database.js";
import { createObjectStore } from "./object-store.js";
import { startReminderWorker } from "./training-notifications.js";
import { startOperationRetention } from "./operations.js";

validateConfig();
const db = createPool();
await initializeDatabase(db);
const objectStore = createObjectStore();
const app = createApp({ db, objectStore });

const server = app.listen(config.port, config.host);
let stopReminderWorker = async () => {};
let stopOperationRetention = async () => {};

server.on("listening", async () => {
  console.log(`Delgado LMS backend listening on http://${config.host}:${config.port} (API ${API_VERSION})`);
  stopReminderWorker = startReminderWorker(db);
  stopOperationRetention = startOperationRetention(db);
  console.log(`Authentication: ${config.authMode}; object storage: ${objectStore.provider}`);
  // Recorded so "npm run start:backend" can replace this process instead of leaving a stale API running.
  await writePidFile(config.port).catch((error) => console.warn(`Could not record the backend PID: ${error.message}`));
});

server.on("error", async (error) => {
  if (error.code === "EADDRINUSE") {
    const existing = await probeBackend(config.host, config.port);
    if (existing?.ok) {
      console.error(`Port ${config.port} is already in use by another Delgado LMS backend running API ${existing.apiVersion} (this code is API ${API_VERSION}). ` +
        `Browsers would load the rebuilt frontend from the old process and fail with "API route not found". Run "npm run start:backend", which stops the stale process before starting this one.`);
    } else {
      console.error(`Port ${config.port} is already in use by another process. Stop it or set PORT to a free port before starting the Delgado LMS backend.`);
    }
    await db.end().catch(() => {});
    process.exit(1);
  }
  throw error;
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}; shutting down.`);
  await removePidFile(config.port).catch(() => {});
  server.close(async () => {
    await stopReminderWorker();
    await stopOperationRetention();
    await db.end();
    process.exit(0);
  });
  // Keep-alive connections must not hold the port after a replacement has been requested.
  server.closeAllConnections?.();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
