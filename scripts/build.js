import { cp, mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const vendor = join(root, "assets", "vendor");
const output = join(root, "_site");

await rm(vendor, { recursive: true, force: true });
await mkdir(vendor, { recursive: true });
await cp(join(root, "node_modules", "pdfjs-dist", "build", "pdf.mjs"), join(vendor, "pdf.mjs"));
await cp(join(root, "node_modules", "pdfjs-dist", "build", "pdf.worker.mjs"), join(vendor, "pdf.worker.mjs"));
await cp(join(root, "node_modules", "jszip", "dist", "jszip.min.js"), join(vendor, "jszip.min.js"));
// Client-side PDF generation for completion certificates (US Letter landscape).
await cp(join(root, "node_modules", "pdf-lib", "dist", "pdf-lib.esm.min.js"), join(vendor, "pdf-lib.mjs"));

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await cp(join(root, "assets"), join(output, "assets"), { recursive: true });
await cp(join(root, "index.html"), join(output, "index.html"));
// Browsers also request /favicon.ico from the site root; publish the same icon there.
await cp(join(root, "assets", "favicon.ico"), join(output, "favicon.ico"));
await cp(join(root, "README.md"), join(output, "README.md"));
