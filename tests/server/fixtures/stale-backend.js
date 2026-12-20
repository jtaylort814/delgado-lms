// Stands in for an older Delgado LMS backend process during tests: answers GET /api/health like the real
// server and exits on SIGTERM. Prints the port it bound to on stdout.
import { createServer } from "node:http";

const apiVersion = process.argv[2] || "2000-01-01.0";
const server = createServer((request, response) => {
  if (request.url === "/api/health") {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ ok: true, apiVersion, authMode: "local" }));
    return;
  }
  response.statusCode = 404;
  response.end(JSON.stringify({ error: "API route not found." }));
});
server.listen(0, "127.0.0.1", () => {
  process.stdout.write(`${server.address().port}\n`);
});
process.on("SIGTERM", () => {
  server.close(() => process.exit(0));
  server.closeAllConnections?.();
});
