import { requireSafeId } from "../../safe-id.ts";
import { msg } from "../../../shared/i18n/log-message.ts";
import { LocalizedError } from "../../localized-error.ts";
import type {
  SessionStore,
  SessionStoreEntry,
} from "@anthropic-ai/claude-agent-sdk";
import { claudeTranscriptPath } from "../../claude-session-files.ts";
import { claudeProjectDir } from "../../cwd-utils.ts";
import { hostForEnv } from "../../member-hosts.ts";

// The SDK's dir option is a cwd, not a storage directory. Its local helpers
// otherwise use the office process root. A per-call store confines native
// reads and forks to this session's recorded root without changing process.env.
// The transcripts are in agent space: in split mode the agent host reads and
// writes them as the agent user, so a fork belongs to that user.
export function claudeSessionStore(
  sessionId: string,
  cwd: string,
  env?: Record<string, string | undefined>,
): SessionStore {
  // An isolated member's env names its member: their host reads and forks.
  const host = hostForEnv(env);
  const projectDir = claudeProjectDir(cwd, env ?? host.baseEnv());
  return {
    async load(key) {
      if (key.sessionId !== sessionId || key.subpath)
        throw new LocalizedError(msg("systemEntries.claudeSession.invalid"));
      try {
        const text = await host.fs.readText(
          claudeTranscriptPath(projectDir, requireSafeId(sessionId)),
        );
        return text
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as SessionStoreEntry);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
    async append(key, entries) {
      // forkSession supplies a new UUID and one complete batch. Never overwrite
      // an existing transcript or accept a path supplied as a session id.
      if (
        key.sessionId === sessionId ||
        key.subpath ||
        !/^[0-9a-f-]{36}$/i.test(key.sessionId)
      ) {
        throw new LocalizedError(msg("systemEntries.claudeSession.invalid"));
      }
      await host.fs.writeText(
        claudeTranscriptPath(projectDir, requireSafeId(key.sessionId)),
        entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n",
        { exclusive: true, mode: 0o600 },
      );
    },
  };
}
