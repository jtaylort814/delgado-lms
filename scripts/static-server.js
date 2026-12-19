// Static file server for the browser-local prototype build in _site/.
// It serves files only; /api/* intentionally returns 404 so the frontend runs in prototype mode.
// Usage: node scripts/static-server.js [port] [directory]
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.argv[2] || process.env.PORT || 8000);
const host = process.env.HOST || "127.0.0.1";
const directory = resolve(process.argv[3] || process.env.STATIC_PATH || join(root, "_site"));

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".map": "application/json; charset=utf-8"
};

function send(res, status, body = "", headers = {}) {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", ...headers });
  res.end(body);
}

const server = createServer(async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "Method not allowed");
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, `http://${req.headers.host || "localhost"}`).pathname);
  } catch {
    return send(res, 400, "Bad request");
  }
  if (pathname.endsWith("/")) pathname += "index.html";
  const filePath = normalize(join(directory, pathname));
  if (!filePath.startsWith(directory + sep) && filePath !== directory) return send(res, 403, "Forbidden");
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return send(res, 404, "File not found");
    res.writeHead(200, {
      "content-type": contentTypes[extname(filePath).toLowerCase()] || "application/octet-stream",
      "content-length": info.size,
      "cache-control": "no-store"
    });
    if (req.method === "HEAD") return res.end();
    createReadStream(filePath).on("error", () => res.destroy()).pipe(res);
  } catch {
    return send(res, 404, "File not found");
  }
});

server.listen(port, host, () => {
  console.log(`Serving ${directory} at http://${host}:${port} (prototype mode, no backend)`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
