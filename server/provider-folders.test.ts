// withProviderFolder: how an env names the folder an engine runs on. Claude
// Code keeps its user settings (MCP servers among them) in ~/.claude.json
// with CLAUDE_CONFIG_DIR unset and in <folder>/.claude.json with it set, so
// "~/.claude by default" and "~/.claude by name" are two different setups
// (task d1da64f7, GitHub #139).

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  localAgentHost,
  memberEnvOwner,
  setOfficeAgentHost,
  tagMemberEnv,
} from "./agent-host.ts";
import { hostFor } from "./member-hosts.ts";
import { withProviderFolder } from "./provider-folders.ts";
import {
  clearTestManagedOfficeEnv,
  setTestManagedOfficeEnv,
} from "./test-support/managed-office-env.ts";
import { isolateMember } from "./test-support/member-host-fixture.ts";

const before = {
  HOME: process.env.HOME,
  CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
};
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "provider-folders-"));
  process.env.HOME = home;
  // os.homedir() is fixed for the life of the process.
  setOfficeAgentHost({ ...localAgentHost, home: () => home });
  delete process.env.CLAUDE_CONFIG_DIR;
});
afterEach(() => {
  for (const [name, value] of Object.entries(before))
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  clearTestManagedOfficeEnv();
  setOfficeAgentHost(localAgentHost);
  rmSync(home, { recursive: true, force: true });
});

// What the CLI sees: a blank CLAUDE_CONFIG_DIR is none to it (2.1.358).
const named = (env: Record<string, string | undefined>) =>
  env.CLAUDE_CONFIG_DIR?.trim() || "none";

describe("withProviderFolder, Claude", () => {
  // `~` is the home of the office's agents.
  const rows: {
    name: string;
    env: Record<string, string>;
    // CLAUDE_CONFIG_DIR of the office's env file.
    office?: string;
    dir: string;
    want: string;
  }[] = [
    {
      name: "the default folder, with no variable: none",
      env: { HOME: "~" },
      dir: "~/.claude",
      want: "none",
    },
    {
      name: "the default folder, with a blank variable: none",
      env: { HOME: "~", CLAUDE_CONFIG_DIR: "" },
      dir: "~/.claude",
      want: "none",
    },
    {
      name: "the default folder, for an env with no HOME: none",
      env: {},
      dir: "~/.claude",
      want: "none",
    },
    {
      name: "the default folder, which the env names: kept",
      env: { HOME: "~", CLAUDE_CONFIG_DIR: "~/.claude" },
      dir: "~/.claude",
      want: "~/.claude",
    },
    {
      name: "the default folder, for an env on another one: removed",
      env: { HOME: "~", CLAUDE_CONFIG_DIR: "/personal" },
      dir: "~/.claude",
      want: "none",
    },
    {
      name: "the same, when the office's env file names a third one: removed",
      env: { HOME: "~", CLAUDE_CONFIG_DIR: "/personal" },
      office: "/office",
      dir: "~/.claude",
      want: "none",
    },
    {
      name: "the same, when the office's env file names the default one: set",
      env: { HOME: "~", CLAUDE_CONFIG_DIR: "/personal" },
      office: "~/.claude",
      dir: "~/.claude",
      want: "~/.claude",
    },
    {
      name: "another folder, with no variable: set",
      env: { HOME: "~" },
      dir: "/office",
      want: "/office",
    },
    {
      name: "another folder, for an env that names the default one: set",
      env: { HOME: "~", CLAUDE_CONFIG_DIR: "~/.claude" },
      dir: "/office",
      want: "/office",
    },
    {
      name: "~/.claude, for an env with a HOME of its own: set, or the engine would look in that HOME",
      env: { HOME: "/moved" },
      dir: "~/.claude",
      want: "~/.claude",
    },
    {
      name: "the .claude in the env's own HOME: none",
      env: { HOME: "/moved", CLAUDE_CONFIG_DIR: "/personal" },
      dir: "/moved/.claude",
      want: "none",
    },
  ];
  for (const row of rows)
    it(row.name, () => {
      const at = (path: string) => path.replace(/^~/, home);
      if (row.office)
        setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: at(row.office) });
      const env = {
        OTHER: "kept",
        ...Object.fromEntries(
          Object.entries(row.env).map(([name, value]) => [name, at(value)]),
        ),
      };
      const given = { ...env };
      const result = withProviderFolder("claude", env, at(row.dir));
      expect([named(result), result.OTHER]).toEqual([at(row.want), "kept"]);
      // The caller's env can be process.env itself: never changed, never
      // handed out.
      expect(env).toEqual(given);
      expect(result === env).toBe(false);
    });

  it("an isolated member's default folder is the one in their own home, not the office's", async () => {
    const userId = "pf-isolated";
    const iso = await isolateMember(userId);
    try {
      const env = tagMemberEnv(
        { ...hostFor(userId).baseEnv(), CLAUDE_CONFIG_DIR: "/personal" },
        userId,
      );
      const own = withProviderFolder("claude", env, join(iso.home, ".claude"));
      const office = withProviderFolder("claude", env, join(home, ".claude"));
      expect([named(own), named(office)]).toEqual([
        "none",
        join(home, ".claude"),
      ]);
      // Still the member's env: their host refuses any other.
      expect([memberEnvOwner(own), memberEnvOwner(office)]).toEqual([
        userId,
        userId,
      ]);
    } finally {
      iso.dispose();
    }
  });
});

it("withProviderFolder, Codex: always set, and the Claude folder stays as it is", () => {
  const env = { HOME: home, CLAUDE_CONFIG_DIR: "/personal" };
  expect(withProviderFolder("codex", env, join(home, ".codex"))).toEqual({
    ...env,
    CODEX_HOME: join(home, ".codex"),
  });
});
