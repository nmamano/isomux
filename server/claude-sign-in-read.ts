// How the end monitor (claude-sign-in-end.ts) reads one Claude sign-in: its
// credentials file, and on macOS, where the login is in the Keychain and the
// file holds none, `claude auth status`.

import { join } from "node:path";
import {
  readClaudeAuthStatus,
  type ClaudeAuthStatus,
} from "./backends/claude-install-check.ts";
import {
  MAX_CLAUDE_CREDENTIALS_BYTES,
  parseClaudeCredentials,
  type ClaudeSignInReading,
} from "./backends/claude/credentials-file.ts";
import { claudeEngineEnv } from "./backends/claude/engine-env.ts";
import type { ClaudeSignIn } from "./claude-sign-in-end.ts";
import { hostForEnv, isMemberEnv } from "./member-hosts.ts";

// `claude auth status` is asked at most this often per folder. A fresh read
// asks it at once.
export const AUTH_STATUS_REREAD_MS = 60 * 60_000;

export type { ClaudeAuthStatus };

export interface ClaudeSignInReaderDeps {
  platform?: NodeJS.Platform;
  now?: () => number;
  authStatus?: (
    env: Record<string, string | undefined>,
  ) => Promise<ClaudeAuthStatus>;
}

// Reads through the host of the sign-in's env. "signed_out" only for a file
// that does not exist (ENOENT) or holds no tokens, and on macOS only when the
// CLI says so too; every other failure is "unknown". A member host that is not
// connected is "unknown" and stays so: no read connects it. Never rejects.
//
// `fresh`: right after a sign-in or a sign-out, so no answer from before it.
export function createClaudeSignInReader(
  deps: ClaudeSignInReaderDeps = {},
): (
  signIn: Pick<ClaudeSignIn, "dir" | "env">,
  fresh: boolean,
) => Promise<ClaudeSignInReading> {
  const now = deps.now ?? Date.now;
  const authStatus = deps.authStatus ?? readClaudeAuthStatus;
  // The CLI's last answer per folder.
  const asked = new Map<string, { at: number; reading: ClaudeSignInReading }>();

  async function readFile({
    dir,
    env,
  }: Pick<ClaudeSignIn, "dir" | "env">): Promise<ClaudeSignInReading> {
    let text: string | null;
    try {
      const bytes = await hostForEnv(env).fs.readBytes(
        join(dir, ".credentials.json"),
        MAX_CLAUDE_CREDENTIALS_BYTES,
      );
      text = bytes.toString("utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException | null)?.code !== "ENOENT")
        return { kind: "unknown" };
      text = null;
    }
    return parseClaudeCredentials(text);
  }

  async function askCli(
    env: Record<string, string | undefined>,
  ): Promise<ClaudeSignInReading> {
    try {
      // The env the engine starts on: with a variable key in its env, the CLI
      // would report the key as a sign-in.
      const status = await authStatus(claudeEngineEnv(env).engine);
      if (status.state === "signed_in")
        return { kind: "live", endsAt: status.endsAt };
      return { kind: status.state };
    } catch {
      return { kind: "unknown" };
    }
  }

  return async (signIn, fresh) => {
    const inFile = await readFile(signIn);
    if (
      inFile.kind !== "signed_out" ||
      (deps.platform ?? process.platform) !== "darwin" ||
      isMemberEnv(signIn.env)
    )
      return inFile;
    const last = asked.get(signIn.dir);
    if (!fresh && last && now() - last.at < AUTH_STATUS_REREAD_MS)
      return last.reading;
    const reading = await askCli(signIn.env);
    asked.set(signIn.dir, { at: now(), reading });
    return reading;
  };
}
