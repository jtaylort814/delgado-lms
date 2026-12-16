import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createObjectStore } from "../../server/object-store.js";

test("local object storage round-trips content and rejects path traversal", async () => {
  const directory = await mkdtemp(join(tmpdir(), "delgado-lms-store-"));
  const store = createObjectStore({ localPath: directory, bucket: "" });
  try {
    await store.put("training/course-one/guide.pdf", Buffer.from("training file"), "application/pdf");
    const stored = await store.get("training/course-one/guide.pdf");
    assert.equal(stored.body.toString(), "training file");
    assert.equal(stored.contentType, "application/pdf");
    await assert.rejects(() => store.get("../outside"), /Invalid object key/);
    await store.delete("training/course-one/guide.pdf");
    await assert.rejects(() => store.get("training/course-one/guide.pdf"), { code: "ENOENT" });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
