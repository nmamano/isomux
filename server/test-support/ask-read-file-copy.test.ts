// copyAskReadFile on the office's own host (task 9074113e): the copy of a
// read file (the read-file chip, an ask's read file, a messaging reply's
// file) streams into the agent's files dir, holds the caller's byte cap, and
// never waits on a path that is not a regular file. Seam: the agent manager
// of a test office and the files dir on disk.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { STATE_ROOT } from "../config.ts";
import { getFilePath } from "../persistence.ts";
import { FakeBackend } from "./fake-backend.ts";
import { startTestServer, type TestServer } from "./harness.ts";

let srv: TestServer;
let agentId = "";
beforeAll(async () => {
  srv = await startTestServer({ fakeBackend: new FakeBackend() });
  const room = srv.agentManager.getRooms()[0];
  const info = await srv.agentManager.spawn(
    "Copier",
    srv.workDir,
    "default",
    undefined,
    undefined,
    room.id,
  );
  if (!info) throw new Error("spawn returned null");
  agentId = info.id;
});
afterAll(async () => {
  await srv?.stop();
});

const filesDir = () => join(STATE_ROOT, "logs", agentId, "files");
const filesNow = () =>
  existsSync(filesDir()) ? readdirSync(filesDir()).sort() : [];

describe("copyAskReadFile on the office's host", () => {
  test("a file of several read chunks is copied byte for byte", async () => {
    const bytes = new Uint8Array(2_500_000);
    for (let i = 0; i < bytes.length; i++)
      bytes[i] = (i * 7 + (i >> 12)) & 0xff;
    const path = join(srv.workDir, "large.bin");
    writeFileSync(path, bytes);
    const got = await srv.agentManager.copyAskReadFile(agentId, path);
    if (!got?.ok) throw new Error(`not copied: ${JSON.stringify(got)}`);
    expect(got.attachment).toMatchObject({
      originalName: "large.bin",
      size: bytes.length,
    });
    const copy = getFilePath(agentId, got.attachment.filename);
    expect(copy).not.toBeNull();
    expect(Buffer.from(readFileSync(copy!)).equals(Buffer.from(bytes))).toBe(
      true,
    );
  });

  test("a file over the caller's cap is too_large, and nothing is saved", async () => {
    const path = join(srv.workDir, "over.bin");
    writeFileSync(path, new Uint8Array(2000));
    const before = filesNow();
    const got = await srv.agentManager.copyAskReadFile(agentId, path, 1000);
    expect(got).toMatchObject({ ok: false, kind: "too_large", path });
    expect(
      got && !got.ok && got.kind === "too_large" && got.size,
    ).toBeGreaterThan(1000);
    expect(filesNow()).toEqual(before);
  });

  test("a path swapped for a FIFO after its check is io_error at once, with no wait for a writer", async () => {
    const fifo = join(srv.workDir, "swapped.fifo");
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
    // A writer that comes late: a copy that waits on the FIFO gets its bytes
    // after 3 seconds, and the timing below shows it.
    const writer = Bun.spawn(
      ["timeout", "8", "sh", "-c", 'sleep 3; echo late > "$1"', "sh", fifo],
      { stdout: "ignore", stderr: "ignore" },
    );
    try {
      const before = filesNow();
      const started = Date.now();
      const got = await srv.agentManager.copyAskReadFile(agentId, fifo);
      const took = Date.now() - started;
      expect({
        kind: got && !got.ok ? got.kind : "copied",
        fast: took < 1000,
      }).toEqual({
        kind: "io_error",
        fast: true,
      });
      expect(filesNow()).toEqual(before);
    } finally {
      writer.kill();
      await writer.exited;
    }
  });
});
