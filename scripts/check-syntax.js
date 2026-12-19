// Syntax-checks every ES module in the frontend, scripts, and server so a stray brace fails fast.
// Usage: node scripts/check-syntax.js
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directories = ["assets", "scripts", "server"];
const files = directories.flatMap((directory) =>
  readdirSync(join(root, directory), { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(m?js)$/.test(entry.name))
    .map((entry) => join(root, directory, entry.name))
);

let failed = false;
for (const file of files) {
  const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  if (result.status !== 0) {
    failed = true;
    console.error(result.stderr || result.stdout);
  }
}
if (failed) {
  console.error("Syntax check failed.");
  process.exit(1);
}
console.log(`Syntax check passed for ${files.length} files (${directories.map((directory) => relative(root, join(root, directory))).join(", ")}).`);
