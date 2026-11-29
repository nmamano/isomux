// The stored ZIP writer (task 545c377a): the browser extension ZIP keeps its
// exact bytes, and an entry with a Unix mode comes out of a real unzip tool
// with that mode (the Mac companion must stay executable after unzip).
import { test, expect, afterAll } from "bun:test";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { storedZip } from "./zip";

const dir = mkdtempSync(join(tmpdir(), "stored-zip-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const entries = [
  { name: "manifest.json", data: new TextEncoder().encode('{"name":"x"}') },
  {
    name: "popup.js",
    data: new Uint8Array(70000).map((_, i) => (i * 31) & 255),
  },
  { name: "empty.txt", data: new Uint8Array(0) },
];

test("without a mode, the bytes are those the extension ZIP always had", () => {
  // sha256 of scripts/extension-zip.ts's output for these entries, taken
  // from its last version before the move (a6c5f50b5).
  const zip = storedZip(entries);
  expect(zip.length).toBe(70322);
  expect(createHash("sha256").update(zip).digest("hex")).toBe(
    "a4fa2b05b746962cb677087ed9482dcc0002d838460410681ee2a8e5cfd93574",
  );
});

function unzip(zip: Buffer, name: string): string {
  const path = join(dir, `${name}.zip`);
  const out = join(dir, name);
  writeFileSync(path, zip);
  // -t checks every CRC; then extract as a member's unzip tool would.
  const check = Bun.spawnSync(["unzip", "-t", path], { stderr: "pipe" });
  expect(check.exitCode).toBe(0);
  const run = Bun.spawnSync(["unzip", "-o", "-q", path, "-d", out], {
    stderr: "pipe",
  });
  expect(run.exitCode).toBe(0);
  return out;
}

test("an entry with mode 0755 unzips executable; one without keeps the tool's default", () => {
  const program = new Uint8Array(4096).map((_, i) => (i * 7) & 255);
  const out = unzip(
    storedZip([
      { name: "isomux-companion", data: program, mode: 0o755 },
      { name: "readme.txt", data: new TextEncoder().encode("hi") },
    ]),
    "mode",
  );
  expect(readdirSync(out).sort()).toEqual(["isomux-companion", "readme.txt"]);
  expect(statSync(join(out, "isomux-companion")).mode & 0o777).toBe(0o755);
  expect(statSync(join(out, "readme.txt")).mode & 0o111).toBe(0);
});
