// Every dependency a tracked package.json declares is pinned to one exact
// version (task 41c8491e), so a fresh install without the lock gets the
// versions we tested, and a bump is a reviewed diff. "overrides" is not a
// dependency list: it constrains a transitive package and may stay a range.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const LISTS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;
const EXACT = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
// An npm alias: npm:<name>@<exact>, the name optionally scoped.
const ALIAS = /^npm:(@[^/@\s]+\/)?[^/@\s]+@(.+)$/;

function manifests(): string[] {
  const listed = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: ROOT });
  if (listed.exitCode !== 0)
    throw new Error(`git ls-files failed: ${listed.stderr}`);
  return listed.stdout
    .toString()
    .split("\0")
    .filter((f) => basename(f) === "package.json");
}

function isExact(spec: string): boolean {
  const alias = ALIAS.exec(spec);
  return EXACT.test(alias ? alias[2] : spec);
}

test("every dependency in every package.json is an exact version", () => {
  const files = manifests();
  // The scan reaches the office and each separately installed tree.
  for (const f of [
    "package.json",
    "control-plane/web/package.json",
    "control-plane/deploy/package.json",
    "control-plane/deploy/web-root/package.json",
    "server/whatsapp/bridge/package.json",
  ])
    expect(files).toContain(f);

  const specs: string[] = [];
  const loose: string[] = [];
  for (const file of files) {
    const manifest = JSON.parse(readFileSync(join(ROOT, file), "utf8"));
    for (const list of LISTS) {
      for (const [name, spec] of Object.entries(manifest[list] ?? {})) {
        const line = `${file} ${list} ${name}: ${String(spec)}`;
        specs.push(line);
        if (typeof spec !== "string" || !isExact(spec)) loose.push(line);
      }
    }
  }
  // The office's own list is read, not skipped.
  expect(specs.some((s) => s.startsWith("package.json dependencies "))).toBe(
    true,
  );
  expect(loose).toStrictEqual([]);
});

test.each([
  ["1.2.3", true],
  ["5.0.0-beta.32", true],
  ["7.0.0-rc14", true],
  ["npm:typescript@7.0.2", true],
  ["npm:@scope/pkg@1.0.0", true],
  ["^1.2.3", false],
  ["~1.2.3", false],
  [">=1.2.3", false],
  ["1.2", false],
  ["1.x", false],
  ["latest", false],
  ["*", false],
  ["npm:typescript@^7.0.2", false],
  ["npm:typescript@latest", false],
  ["github:owner/repo", false],
  ["file:../x", false],
  ["workspace:*", false],
])("reads %s as exact: %p", (spec, exact) => {
  expect(isExact(spec)).toBe(exact);
});

// Task 69bff5c8. bun links the commands that bun.lock names in "bin". When an
// update from v2026.12.25 or older goes back, the old release's install leaves
// node_modules/.bin/mermaid with no target, and the old release then starts no
// runner for members with their own OS user. Isomux does not use the command.
test("bun.lock gives mermaid no command", () => {
  const { packages } = Bun.JSONC.parse(
    readFileSync(join(ROOT, "bun.lock"), "utf8"),
  ) as { packages: Record<string, [string, string, { bin?: unknown }]> };
  // Where bun.lock names a command, it does so here.
  expect(packages.prettier[2].bin).toBeDefined();
  expect(packages.mermaid[0]).toStartWith("mermaid@");
  expect(
    packages.mermaid[2].bin,
    'delete the "bin" field of the mermaid entry in bun.lock: the way back to v2026.12.25 breaks with it (task 69bff5c8)',
  ).toBeUndefined();
});
