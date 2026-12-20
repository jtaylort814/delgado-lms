// Local backend process management.
//
// `npm run start:backend` rebuilds the static frontend and then starts server/index.js. If an older backend
// process is still bound to the port, the new process cannot start, yet the old process keeps serving the
// freshly built frontend, so the browser calls routes the old process never registered ("API route not
// found"). To make a restart deterministic, the running backend records its PID next to the port it serves
// and the start script stops that stale process before building and starting the new one.
import { spawnSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export function pidFilePath(port, directory = resolve("./data")) {
  return resolve(directory, `.backend-${Number(port)}.pid`);
}

export async function writePidFile(port, { directory, pid = process.pid } = {}) {
  const file = pidFilePath(port, directory);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${pid}\n`, "utf8");
  return file;
}

export async function removePidFile(port, { directory } = {}) {
  await rm(pidFilePath(port, directory), { force: true });
}

export async function readPidFile(port, { directory } = {}) {
  try {
    const pid = Number(String(await readFile(pidFilePath(port, directory), "utf8")).trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** Fetches GET /api/health; resolves to the parsed body, or null when nothing answers on the port. */
export async function probeBackend(host, port, { timeoutMs = 2_000 } = {}) {
  try {
    const response = await fetch(`http://${host}:${port}/api/health`, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return { ok: false, status: response.status };
    const body = await response.json().catch(() => ({}));
    return { ...body, status: response.status };
  } catch (error) {
    if (error?.cause?.code === "ECONNREFUSED" || error?.code === "ECONNREFUSED") return null;
    if (error?.name === "TimeoutError") return { ok: false, status: 0, timeout: true };
    return null;
  }
}

export function isDelgadoBackend(health) {
  return Boolean(health && health.ok === true && typeof health.apiVersion === "string" && "authMode" in health);
}

export function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

// On Linux the command line confirms the PID still belongs to a Delgado backend (PIDs can be reused).
export const BACKEND_COMMAND_PATTERN = /server[\\/]index\.js|scripts[\\/](start|test)-backend\.js/;

export function processLooksLikeBackend(pid, commandLinePattern = BACKEND_COMMAND_PATTERN) {
  const file = `/proc/${pid}/cmdline`;
  if (!existsSync(file)) return processIsAlive(pid);
  try {
    const commandLine = readFileSync(file, "utf8").replaceAll("\0", " ");
    return /node/.test(commandLine) && commandLinePattern.test(commandLine);
  } catch {
    return false;
  }
}

/** Asks the operating system which process is listening on the port (used when no PID file exists). */
export function discoverListenerPid(port) {
  const attempts = [
    ["lsof", ["-t", `-iTCP:${port}`, "-sTCP:LISTEN"], (output) => output.match(/\d+/g) || []],
    ["ss", ["-ltnpH", `sport = :${port}`], (output) => [...output.matchAll(/pid=(\d+)/g)].map((match) => match[1])],
    ["fuser", [`${port}/tcp`], (output) => output.match(/\d+/g) || []]
  ];
  for (const [command, args, parse] of attempts) {
    try {
      const result = spawnSync(command, args, { encoding: "utf8", timeout: 3_000 });
      if (result.error) continue;
      const pids = parse(`${result.stdout || ""}${command === "fuser" ? result.stderr || "" : ""}`).map(Number).filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid);
      if (pids.length) return pids[0];
    } catch {
      // Try the next tool.
    }
  }
  return null;
}

/**
 * Stops a stale Delgado LMS backend still bound to host:port so the current code can take over.
 * Resolves to { action: "none" } when the port is free, { action: "stopped", pid, previousVersion } when an
 * older backend was terminated, and throws when the listener cannot be identified as a Delgado backend
 * that this script may stop.
 */
export async function stopStaleBackend({ host, port, currentVersion = null, directory, log = () => {}, waitMs = 15_000, signal = "SIGTERM", commandLinePattern = BACKEND_COMMAND_PATTERN, discover = true }) {
  const health = await probeBackend(host, port);
  if (!health) return { action: "none" };
  if (!isDelgadoBackend(health)) {
    throw new Error(`Port ${port} is in use by a process that is not a Delgado LMS backend (GET /api/health returned ${health.status || "no response"}). Stop it or choose another PORT.`);
  }
  const recorded = await readPidFile(port, { directory });
  let pid = recorded && recorded !== process.pid && processLooksLikeBackend(recorded, commandLinePattern) ? recorded : null;
  if (!pid && discover) {
    // Backends started before PID files existed are located through the operating system instead.
    const found = discoverListenerPid(port);
    if (found && processLooksLikeBackend(found, commandLinePattern)) pid = found;
  }
  if (!pid) {
    throw new Error(`A Delgado LMS backend (API ${health.apiVersion}) is already listening on port ${port}, but its process could not be identified${recorded ? ` (recorded PID ${recorded} is not a running backend)` : " (no PID file was recorded)"}. Stop that process manually, then run "npm run start:backend" again.`);
  }
  log(`Stopping stale Delgado LMS backend on port ${port} (PID ${pid}, API ${health.apiVersion}${currentVersion ? `; current code is API ${currentVersion}` : ""}).`);
  try {
    process.kill(pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw new Error(`Could not stop the stale backend (PID ${pid}): ${error.message}`);
  }
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    if (!processIsAlive(pid) && !(await probeBackend(host, port, { timeoutMs: 500 }))) {
      await removePidFile(port, { directory });
      return { action: "stopped", pid, previousVersion: health.apiVersion };
    }
    await sleep(200);
  }
  throw new Error(`The stale backend (PID ${pid}) did not release port ${port} within ${Math.round(waitMs / 1000)} seconds.`);
}
