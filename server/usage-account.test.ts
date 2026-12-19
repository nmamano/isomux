// The account key a subscription usage reading is shared under (task
// 967a09d1). Two sessions get the same key exactly when they talk to the same
// provider account: the same provider, the same config directory, and the
// same values for the variables that select an account without that
// directory. Nothing else in the env may split or merge them, and the key is
// held in memory next to readings, so it must not carry a secret in clear.

import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { usageAccountKey } from "./usage-account.ts";
import { CODEX_PROVIDER_KEY_ENV } from "./backends/codex/engine-env.ts";
import { effectiveProviderDirectory } from "./provider-folders.ts";

const CLAUDE_AUTH_VARS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "ANTHROPIC_BASE_URL",
];
const CODEX_AUTH_VARS = [
  "CODEX_API_KEY",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  CODEX_PROVIDER_KEY_ENV,
];
// A Claude key in a variable never reaches the CLI without a base URL or a
// cloud (server/backends/claude/engine-env.ts): alone it selects nothing.
const CLAUDE_MOVED = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"];
// Codex signs in with no env key, only with its card key, and takes its base
// URL from config, not the env (task b34bf45c).
const CODEX_UNUSED = ["CODEX_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL"];

const PROVIDERS = [
  {
    provider: "claude" as const,
    dirVar: "CLAUDE_CONFIG_DIR",
    own: CLAUDE_AUTH_VARS,
    other: CODEX_AUTH_VARS,
  },
  {
    provider: "codex" as const,
    dirVar: "CODEX_HOME",
    own: CODEX_AUTH_VARS,
    other: CLAUDE_AUTH_VARS,
  },
];

describe("usageAccountKey", () => {
  for (const { provider, dirVar, own, other } of PROVIDERS) {
    const base = { [dirVar]: "/srv/accounts/one", PATH: "/usr/bin" };

    it(`${provider}: the agent token and unrelated variables do not split an account`, () => {
      const key = usageAccountKey(provider, base);
      expect(key).not.toBeNull();
      expect(
        usageAccountKey(provider, {
          ...base,
          ISOMUX_AGENT_TOKEN: "agent-token-a",
          PATH: "/opt/bin",
          HTTPS_PROXY: "http://127.0.0.1:1",
          ...Object.fromEntries(other.map((name) => [name, "x"])),
        }),
      ).toBe(key);
    });

    it(`${provider}: a different config directory is a different account`, () => {
      expect(usageAccountKey(provider, base)).not.toBe(
        usageAccountKey(provider, { ...base, [dirVar]: "/srv/accounts/two" }),
      );
    });

    it(`${provider}: the directory is compared resolved, with the engine default when unset`, () => {
      expect(
        usageAccountKey(provider, {
          ...base,
          [dirVar]: "/srv/accounts/x/../one/",
        }),
      ).toBe(usageAccountKey(provider, base));
      expect(usageAccountKey(provider, {})).toBe(
        usageAccountKey(provider, {
          [dirVar]: effectiveProviderDirectory(provider, {}),
        }),
      );
    });

    for (const name of own.filter(
      (name) => !CLAUDE_MOVED.includes(name) && !CODEX_UNUSED.includes(name),
    )) {
      it(`${provider}: ${name} selects the account`, () => {
        const unset = usageAccountKey(provider, base);
        const one = usageAccountKey(provider, { ...base, [name]: "value-1" });
        const two = usageAccountKey(provider, { ...base, [name]: "value-2" });
        expect(one).not.toBe(unset);
        expect(two).not.toBe(one);
      });
    }

    it(`${provider}: the key does not carry an auth value in clear`, () => {
      const secret = "sk-secret-0123456789abcdef";
      for (const name of own) {
        const key = usageAccountKey(provider, { ...base, [name]: secret })!;
        expect(key.includes(secret)).toBe(false);
        expect(key.includes(secret.slice(0, 12))).toBe(false);
      }
    });
  }

  it.each(CODEX_UNUSED)(
    "codex: %s in the env is the folder's account",
    (name) => {
      const base = { CODEX_HOME: "/srv/accounts/one", PATH: "/usr/bin" };
      expect(usageAccountKey("codex", { ...base, [name]: "k" })).toBe(
        usageAccountKey("codex", base),
      );
    },
  );

  it("the same directory under two engines is two accounts", () => {
    const env = { CLAUDE_CONFIG_DIR: "/srv/same", CODEX_HOME: "/srv/same" };
    const claude = usageAccountKey("claude", env);
    const codex = usageAccountKey("codex", env);
    expect(claude).not.toBeNull();
    expect(codex).not.toBeNull();
    expect(claude).not.toBe(codex);
  });

  // Task 2abdc171, task 36683fb5: a variable key never reaches the CLI
  // (server/backends/claude/engine-env.ts), with or without a Claude
  // sign-in, so the reading is the config folder's account. A base URL or a
  // cloud keeps the key in the engine.
  describe("claude: a variable key", () => {
    const signedIn = mkdtempSync(join(tmpdir(), "usage-account-claude-"));
    writeFileSync(
      join(signedIn, ".credentials.json"),
      JSON.stringify({
        claudeAiOauth: { refreshToken: "r", accessToken: "a" },
      }),
    );
    afterAll(() => rmSync(signedIn, { recursive: true, force: true }));
    const base = { CLAUDE_CONFIG_DIR: signedIn, PATH: "/usr/bin" };

    const signedOut = {
      CLAUDE_CONFIG_DIR: "/srv/accounts/one",
      PATH: "/usr/bin",
    };

    it.each(CLAUDE_MOVED)(
      "%s is the folder's account, beside a sign-in or with none",
      (name) => {
        expect(usageAccountKey("claude", { ...base, [name]: "k" })).toBe(
          usageAccountKey("claude", base),
        );
        expect(usageAccountKey("claude", { ...signedOut, [name]: "k" })).toBe(
          usageAccountKey("claude", signedOut),
        );
      },
    );

    it("CLAUDE_CODE_OAUTH_TOKEN and a key behind a base URL still select their account", () => {
      const plain = usageAccountKey("claude", base);
      expect(
        usageAccountKey("claude", { ...base, CLAUDE_CODE_OAUTH_TOKEN: "t" }),
      ).not.toBe(plain);
      const proxy = {
        ...base,
        ANTHROPIC_BASE_URL: "https://proxy.example.test",
      };
      expect(
        usageAccountKey("claude", { ...proxy, ANTHROPIC_API_KEY: "k" }),
      ).not.toBe(usageAccountKey("claude", proxy));
    });
  });

  it("an engine without shared readings has no key", () => {
    expect(usageAccountKey("opencode", { PATH: "/usr/bin" })).toBeNull();
  });
});
