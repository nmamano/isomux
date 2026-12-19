// The Codex sign-in of the live tests (live-smoke, the safety-hook live
// suites). Codex itself always runs in a temp home: a real home would get the
// test's temp safety hook in its hooks.json and the test's rollouts. Only the
// sign-in comes from a real home, the auth home:
//   ISOMUX_TEST_CODEX_AUTH_HOME, else the CODEX_HOME the test process
//   inherited (the preload keeps it in ISOMUX_TEST_INHERITED_CODEX_HOME),
//   else the office Codex home under the product's default state root.
import { chmodSync, copyFileSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";

import { ISOMUX_CODEX_HOME_NAME } from "../backends/codex/native-bin.ts";
import { resolveStateRoot } from "../config.ts";
import {
  createOfficeLoginSync,
  readCodexHomeTokens,
  renewCodexHome,
  type OfficeAuth,
} from "../office-login-sync.ts";

export function liveCodexAuthHome(): string {
  return (
    process.env.ISOMUX_TEST_CODEX_AUTH_HOME ||
    process.env.ISOMUX_TEST_INHERITED_CODEX_HOME ||
    join(resolveStateRoot({}), ISOMUX_CODEX_HOME_NAME)
  );
}

// The ChatGPT sign-in of `home` as an office login: Codex gets its access
// token in memory and never its refresh token, so the test cannot rotate
// it. A refused token renews in `home` through the production renew path,
// beside the office server's own renew; Codex re-reads auth.json before a
// refresh, so only two renewals at the same moment can race.
export function liveCodexOfficeAuth(home: string): OfficeAuth {
  return createOfficeLoginSync({
    liveClaudeMembers: () => [],
    readOfficeCodex: () => readCodexHomeTokens(home),
    // No turn runs on this client, so it needs no safety hook in `home`.
    renewOfficeCodex: () =>
      renewCodexHome(home, { skipSafetyPreflightForTestProbe: true }),
  }).codexOfficeAuth()!;
}

function apiKeyIn(home: string): boolean {
  try {
    const file = JSON.parse(readFileSync(join(home, "auth.json"), "utf8"));
    return (
      typeof file?.OPENAI_API_KEY === "string" && file.OPENAI_API_KEY !== ""
    );
  } catch {
    return false;
  }
}

// Sign-in for a Codex that runs in `tempHome`: a ChatGPT sign-in in the auth
// home gives `officeAuth` (pass it to the session or client); an API-key
// auth.json is copied into `tempHome`; else OPENAI_API_KEY from the test's
// env is written as an API-key auth.json in `tempHome` (an env key signs
// Codex in no more, task b34bf45c). Throws when there is none of the three.
export async function prepareLiveCodexSignIn(
  tempHome: string,
): Promise<{ officeAuth?: OfficeAuth }> {
  const home = liveCodexAuthHome();
  if (await readCodexHomeTokens(home))
    return { officeAuth: liveCodexOfficeAuth(home) };
  if (apiKeyIn(home)) {
    const copy = join(tempHome, "auth.json");
    copyFileSync(join(home, "auth.json"), copy);
    chmodSync(copy, 0o600);
    return {};
  }
  const envKey = process.env.OPENAI_API_KEY;
  if (envKey) {
    writeFileSync(
      join(tempHome, "auth.json"),
      JSON.stringify({ OPENAI_API_KEY: envKey }),
      { mode: 0o600 },
    );
    return {};
  }
  throw new Error(
    `No Codex sign-in for the live tests: ${join(home, "auth.json")} holds ` +
      "no ChatGPT sign-in or API key, and OPENAI_API_KEY is empty. Set " +
      "ISOMUX_TEST_CODEX_AUTH_HOME to a signed-in Codex home, or set " +
      "OPENAI_API_KEY.",
  );
}
