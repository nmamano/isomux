// saveFileStream (task 9074113e): a file that arrives in chunks is saved in
// the agent's files dir as saveFile saves a buffer, without holding it whole.
// Seam: the function and the files dir on disk, under the test preload's
// temp state root.

import { afterAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import { STATE_ROOT } from "../config.ts";
import { sanitizeFilename, saveFileStream } from "../persistence.ts";

let n = 0;
const agents: string[] = [];
function agent(): { id: string; dir: string } {
  const id = `t9074113e-save-${++n}`;
  agents.push(id);
  return { id, dir: join(STATE_ROOT, "logs", id, "files") };
}
afterAll(() => {
  for (const id of agents)
    rmSync(join(STATE_ROOT, "logs", id), { recursive: true, force: true });
});

const enc = new TextEncoder();

async function* chunksOf(...parts: (string | Uint8Array)[]) {
  for (const p of parts) yield typeof p === "string" ? enc.encode(p) : p;
}

const list = (dir: string) => readdirSync(dir).sort();
const text = (dir: string, name: string) =>
  readFileSync(join(dir, name), "utf8");

describe("saveFileStream", () => {
  test("the chunks become one file under the sanitized name, and the answer is its attachment", async () => {
    const a = agent();
    const got = await saveFileStream(
      a.id,
      chunksOf("first ", "second ", "third"),
      "text/plain",
      "my report!.txt",
      1000,
    );
    expect(got).toEqual({
      ok: true,
      attachment: {
        filename: "my report_.txt",
        originalName: "my report!.txt",
        mediaType: "text/plain",
        size: 18,
      },
    });
    expect(list(a.dir)).toEqual(["my report_.txt"]);
    expect(text(a.dir, "my report_.txt")).toBe("first second third");
  });

  test("the same name with the same bytes reuses the file; with other bytes it takes the next free stem_N", async () => {
    const a = agent();
    const save = async (name: string, ...parts: string[]) => {
      const r = await saveFileStream(
        a.id,
        chunksOf(...parts),
        "text/plain",
        name,
        1000,
      );
      return r.ok ? r.attachment.filename : r.kind;
    };
    expect(await save("a.txt", "one")).toBe("a.txt");
    expect(await save("a.txt", "o", "ne")).toBe("a.txt");
    expect(await save("a.txt", "two")).toBe("a_2.txt");
    expect(await save("a.txt", "three")).toBe("a_3.txt");
    expect(await save("README", "one")).toBe("README");
    expect(await save("README", "two")).toBe("README_2");
    expect(list(a.dir)).toEqual([
      "README",
      "README_2",
      "a.txt",
      "a_2.txt",
      "a_3.txt",
    ]);
    expect(["a.txt", "a_2.txt", "a_3.txt"].map((f) => text(a.dir, f))).toEqual([
      "one",
      "two",
      "three",
    ]);
  });

  test("more than maxBytes is too_large with size maxBytes + 1: it stops reading an endless source, closes it, and leaves the files dir as it was", async () => {
    const a = agent();
    mkdirSync(a.dir, { recursive: true });
    writeFileSync(join(a.dir, "big.bin"), "kept");
    // The boundary: exactly maxBytes is saved.
    const at = await saveFileStream(
      a.id,
      chunksOf(new Uint8Array(3000), new Uint8Array(2000)),
      "application/octet-stream",
      "at.bin",
      5000,
    );
    expect(at.ok && at.attachment.size).toBe(5000);
    let read = 0;
    let closed = false;
    async function* endless() {
      try {
        for (;;) {
          read++;
          yield new Uint8Array(1000);
        }
      } finally {
        closed = true;
      }
    }
    const over = await saveFileStream(
      a.id,
      endless(),
      "application/octet-stream",
      "big.bin",
      5000,
    );
    expect(over).toEqual({ ok: false, kind: "too_large", size: 5001 });
    expect(read).toBeLessThan(10);
    expect(closed).toBe(true);
    expect(list(a.dir)).toEqual(["at.bin", "big.bin"]);
    expect(text(a.dir, "big.bin")).toBe("kept");
  });

  test("a source that fails is read_failed and leaves the files dir as it was", async () => {
    const a = agent();
    mkdirSync(a.dir, { recursive: true });
    writeFileSync(join(a.dir, "other.txt"), "kept");
    async function* failing() {
      yield enc.encode("part of it");
      throw new Error("the host stopped sending");
    }
    const got = await saveFileStream(
      a.id,
      failing(),
      "text/plain",
      "notes.txt",
      1000,
    );
    expect(got.ok ? "ok" : got.kind).toBe("read_failed");
    expect(list(a.dir)).toEqual(["other.txt"]);
  });

  test("two copies at once with one name and other bytes take two names, each with its own bytes; a copy in progress has a name no attachment can have", async () => {
    const a = agent();
    const gate = () => {
      let open = () => {};
      const opened = new Promise<void>((r) => (open = r));
      return { open, opened };
    };
    const started = [gate(), gate()];
    const release = [gate(), gate()];
    async function* source(i: number, body: string) {
      yield enc.encode(body.slice(0, 4));
      started[i].open();
      await release[i].opened;
      yield enc.encode(body.slice(4));
    }
    const bodies = ["copy one, longer", "copy two"];
    const saves = bodies.map((b, i) =>
      saveFileStream(a.id, source(i, b), "text/plain", "same.txt", 1000),
    );
    await Promise.all(started.map((g) => g.opened));
    // The condition: both copies are part way, with their bytes on disk.
    const during = list(a.dir);
    expect(during.length).toBeGreaterThan(0);
    expect(during.filter((f) => sanitizeFilename(f) === f)).toEqual([]);
    release[1].open();
    await saves[1];
    release[0].open();
    const got = await Promise.all(saves);
    const names = got.map((r) => (r.ok ? r.attachment.filename : r.kind));
    expect([...names].sort()).toEqual(["same.txt", "same_2.txt"]);
    expect(names.map((f) => text(a.dir, f))).toEqual(bodies);
    expect(list(a.dir)).toEqual(["same.txt", "same_2.txt"]);
  });

  test("a files dir that cannot be made is save_failed", async () => {
    const a = agent();
    // The agent's log dir is a file, so its files dir cannot exist.
    mkdirSync(join(STATE_ROOT, "logs"), { recursive: true });
    writeFileSync(join(STATE_ROOT, "logs", a.id), "not a folder");
    const got = await saveFileStream(
      a.id,
      chunksOf("bytes"),
      "text/plain",
      "x.txt",
      1000,
    );
    expect(got).toEqual({ ok: false, kind: "save_failed" });
  });
});
