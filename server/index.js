import { createApp } from "./app.js";
import { config, validateConfig } from "./config.js";
import { createPool, initializeDatabase } from "./database.js";
import { createObjectStore } from "./object-store.js";

validateConfig();
const db = createPool();
await initializeDatabase(db);
const objectStore = createObjectStore();
const app = createApp({ db, objectStore });

const server = app.listen(config.port, config.host, () => {
  console.log(`Delgado LMS backend listening on http://${config.host}:${config.port}`);
  console.log(`Authentication: ${config.authMode}; object storage: ${objectStore.provider}`);
});

async function shutdown(signal) {
  console.log(`Received ${signal}; shutting down.`);
  server.close(async () => {
    await db.end();
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
