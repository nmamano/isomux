// The runner of formal/server-code: a run that did not happen is never "good", and a changed server file finds its models. No search runs here.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "./cases.ts";

const run = async (args: string[], env: Record<string, string> = {}) => {
  const child = Bun.spawn(["bun", join(import.meta.dir, "run.ts"), ...args], {
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, errors] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code: await child.exited, text: out + errors };
};

describe("run.ts", () => {
  let empty = "";
  beforeAll(() => {
    empty = mkdtempSync(join(tmpdir(), "server-code-"));
  });
  afterAll(() => rmSync(empty, { recursive: true, force: true }));

  it("fails when it has no run of that name or kind", async () => {
    const asked = [
      ["editor", "bug:noSuchRun"],
      ["editor", "--kind", "noSuchKind"],
    ];
    const codes = await Promise.all(
      asked.map(async (args) => (await run(args)).code),
    );
    expect(codes).toEqual(asked.map(() => 1));
  });

  it("fails when it cannot read what changed since the commit", async () => {
    expect((await run(["--changed", "no-such-commit"])).code).toBe(1);
  });

  it("calls a model stale when a server file that it takes functions from is gone", async () => {
    const { code, text } = await run(["--match", "editor"], {
      SERVER_CODE_ROOT: empty,
    });
    expect(code, text).toBe(3);
  });
});

describe("inspect", () => {
  it("names the server files that a model reads through parts/, and the access rules", async () => {
    const { files } = await inspect("editor");
    // parts/editor.ts takes mayOpenFile out of isomux-office.ts, and search/setup.ts asks the rules.
    expect(files).toContain("server/isomux-office.ts");
    expect(files).toContain("server/policy/rules/app.cedar");
  });
});
