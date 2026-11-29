// The Mac companion download (task 545c377a), on the shared builder with a
// stub build (companion-build.test.ts covers the builder itself):
// - the browser download is a zip whose one entry is the darwin build, mode
//   0755, because a browser drops the exec bit of a bare file;
// - the darwin build itself stays the bare program, which the update route
//   serves (computer-service.ts serves binary(target).path);
// - Windows and Mac requests from cold, run together, both stay on disk.
import { afterAll, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { companionBuilder, companionMacZip } from "./companion-build";

const root = mkdtempSync(join(tmpdir(), "companion-build-mac-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

// A stub build: distinct bytes per target, so a swapped file shows.
const stubBuild = async (cmd: string[]) => {
  const outfile = cmd[cmd.indexOf("--outfile") + 1];
  const target = cmd.find((a) => a.startsWith("--target="));
  await Bun.write(outfile, `program for ${target}`);
  return { code: 0, stderr: "" };
};

test("the Mac download is a zip with one entry, the darwin build, that unzip extracts with mode 0755; the build itself stays the bare program", async () => {
  const build = companionBuilder(join(root, "zip"), stubBuild);
  const mac = await build("darwin-arm64");
  expect(mac).not.toBeNull();
  const program = readFileSync(mac!.path);
  const zip = await companionMacZip(mac!);
  expect(zip).not.toBeNull();
  expect(zip).not.toBe(mac!.path);

  const out = join(root, "unzipped");
  const unzip = Bun.spawnSync(["unzip", "-o", "-q", zip!, "-d", out], {
    stderr: "pipe",
  });
  expect(unzip.exitCode).toBe(0);
  expect(readdirSync(out)).toEqual(["isomux-companion"]);
  const entry = join(out, "isomux-companion");
  expect(statSync(entry).mode & 0o777).toBe(0o755);
  expect(readFileSync(entry).equals(program)).toBe(true);
  // The update route's file: still the build's bytes, not the zip.
  expect(readFileSync(mac!.path).equals(program)).toBe(true);
  // A second download reuses the zip.
  expect(await companionMacZip(mac!)).toBe(zip);
});

test("Windows and Mac downloads from cold, together: both succeed and both stay on disk", async () => {
  const build = companionBuilder(join(root, "both"), stubBuild);
  const [exe, zip] = await Promise.all([
    build("windows-x64").then((b) => b?.path ?? null),
    build("darwin-arm64").then((b) => (b ? companionMacZip(b) : null)),
  ]);
  expect(exe).not.toBeNull();
  expect(zip).not.toBeNull();
  expect(existsSync(exe!)).toBe(true);
  expect(existsSync(zip!)).toBe(true);
  expect(readFileSync(exe!, "utf8")).toBe(
    "program for --target=bun-windows-x64",
  );
});
