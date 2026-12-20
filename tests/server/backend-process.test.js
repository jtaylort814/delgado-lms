import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { discoverListenerPid, pidFilePath, probeBackend, processIsAlive, readPidFile, stopStaleBackend, writePidFile } from "../../server/backend-process.js";

const fixture = fileURLToPath(new URL("./fixtures/stale-backend.js", import.meta.url));
let directory;

function startStaleBackend(version) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fixture, version], { stdio: ["ignore", "pipe", "inherit"] });
    child.stdout.once("data", (chunk) => resolve({ child, port: Number(String(chunk).trim()) }));
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`stale backend exited early (${code})`)));
  });
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "delgado-backend-pid-"));
});

after(async () => {
  await rm(directory, { recursive: true, force: true });
});

test("a stale Delgado backend recorded in the PID file is stopped and the port is released before the new backend starts", async () => {
  const { child, port } = await startStaleBackend("2026-12-19.4");
  const exited = new Promise((resolve) => child.once("exit", resolve));
  assert.equal((await probeBackend("127.0.0.1", port)).apiVersion, "2026-12-19.4");
  await writePidFile(port, { directory, pid: child.pid });
  assert.equal(await readPidFile(port, { directory }), child.pid);

  const messages = [];
  const result = await stopStaleBackend({ host: "127.0.0.1", port, currentVersion: "2026-12-20.1", directory, log: (message) => messages.push(message), commandLinePattern: /stale-backend\.js/ });
  assert.deepEqual(result, { action: "stopped", pid: child.pid, previousVersion: "2026-12-19.4" });
  assert.match(messages[0], /Stopping stale Delgado LMS backend .* API 2026-12-19\.4; current code is API 2026-12-20\.1/);
  await exited;
  assert.equal(processIsAlive(child.pid), false);
  assert.equal(await probeBackend("127.0.0.1", port), null, "port is free again");
  assert.equal(await readPidFile(port, { directory }), null, "PID file removed");

  // A free port needs no action, and a later start can take the port.
  assert.deepEqual(await stopStaleBackend({ host: "127.0.0.1", port, directory }), { action: "none" });
});

test("a backend started before PID files existed is located through the operating system, verified, and stopped", async (t) => {
  const { child, port } = await startStaleBackend("2026-12-19.4");
  const exited = new Promise((resolve) => child.once("exit", resolve));
  if (discoverListenerPid(port) !== child.pid) {
    child.kill("SIGKILL");
    t.skip("no lsof/ss/fuser available to discover listeners on this machine");
    return;
  }
  const result = await stopStaleBackend({ host: "127.0.0.1", port, directory, commandLinePattern: /stale-backend\.js/ });
  assert.deepEqual(result, { action: "stopped", pid: child.pid, previousVersion: "2026-12-19.4" });
  await exited;
  assert.equal(await probeBackend("127.0.0.1", port), null);
});

test("a backend that cannot be identified is never killed blindly", async () => {
  const { child, port } = await startStaleBackend("2026-12-19.4");
  try {
    await assert.rejects(stopStaleBackend({ host: "127.0.0.1", port, directory, discover: false }), /could not be identified .*no PID file was recorded/);
    await writePidFile(port, { directory, pid: 999_999_9 });
    await assert.rejects(stopStaleBackend({ host: "127.0.0.1", port, directory, discover: false }), /recorded PID 9999999 is not a running backend/);
    // Discovery finds the listener but refuses it because its command line is not a Delgado backend.
    await assert.rejects(stopStaleBackend({ host: "127.0.0.1", port, directory, commandLinePattern: /definitely-not-this-process/ }), /could not be identified/);
    assert.equal(processIsAlive(child.pid), true, "the listener is left running");
  } finally {
    child.kill("SIGKILL");
    await rm(pidFilePath(port, directory), { force: true });
  }
});

test("a port held by a non-Delgado process is reported instead of stopped", async () => {
  const other = createServer((request, response) => { response.statusCode = 200; response.end("<html>not the LMS</html>"); });
  await new Promise((resolve) => other.listen(0, "127.0.0.1", resolve));
  const { port } = other.address();
  try {
    await assert.rejects(stopStaleBackend({ host: "127.0.0.1", port, directory }), /not a Delgado LMS backend/);
  } finally {
    await new Promise((resolve) => other.close(resolve));
  }
});
