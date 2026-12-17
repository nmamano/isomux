// The Claude sign-in verdict of an isolated member's config folders, for the
// readers of the Claude key move (server/backends/claude/engine-env.ts
// claudeKeyInEngine: usage key, no-limit check, sign-in label). The
// member's runner decides each spawn from their files; the server cannot
// read those files in sync, so the readers use the last verdict read through
// the member's host. Refreshed at each session start of a member's Claude
// agent and at each sign-in change; until the first read, "unknown", which
// keeps the key in the readers' answer (as before task 2abdc171).
import { join, resolve } from "path";
import {
  claudeSignInInCredentials,
  setClaudeSignInLookup,
  type ClaudeSignInVerdict,
} from "./backends/claude/engine-env.ts";
import { hostForEnv, isMemberEnv } from "./member-hosts.ts";

type Env = { [key: string]: string | undefined };

const verdicts = new Map<string, ClaudeSignInVerdict>();

function memberConfigFolder(env: Env): string {
  const configured = env.CLAUDE_CONFIG_DIR?.trim();
  return resolve(configured || join(hostForEnv(env).home(), ".claude"));
}

// Reads the member's credentials file through their host and keeps the
// verdict. An office env: nothing to do. Never rejects.
export async function refreshMemberClaudeSignIn(env: Env): Promise<void> {
  if (!isMemberEnv(env)) return;
  let folder: string;
  try {
    folder = memberConfigFolder(env);
  } catch {
    return;
  }
  let text: string | null;
  try {
    text = await hostForEnv(env).fs.readText(join(folder, ".credentials.json"));
  } catch {
    text = null;
  }
  verdicts.set(
    folder,
    claudeSignInInCredentials(text) ? "signed_in" : "signed_out",
  );
}

setClaudeSignInLookup((env) => {
  if (!isMemberEnv(env)) return null;
  if (env.CLAUDE_CODE_OAUTH_TOKEN?.trim()) return "signed_in";
  try {
    return verdicts.get(memberConfigFolder(env)) ?? "unknown";
  } catch {
    return "unknown";
  }
});
