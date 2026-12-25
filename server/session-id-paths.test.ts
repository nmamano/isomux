// Each function that makes a file or folder name of a session id, called with
// an id that isSafeId refuses: it reads nothing, writes nothing, and answers
// as for no such session, or throws. The resume route's own check is in
// test-support/routes-conversation-rest.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { tagMemberEnv } from "./agent-host.ts";
import { claudeBackend } from "./backends/claude.ts";
import { claudeSessionStore } from "./backends/claude/session-store.ts";
import { moveSessionFilesBetween } from "./claude-session-files.ts";
import { STATE_ROOT } from "./config.ts";
import { appendRunLog, loadRunLog } from "./cronjob-persistence.ts";
import {
  claudeProjectDir,
  claudeSessionFileExists,
  claudeSessionFileExistsOnHost,
  claudeSessionInterruptedByShutdown,
  claudeStoredSessionState,
} from "./cwd-utils.ts";
import {
  agentStoreDir,
  keepSessionFiles,
  putBackSession,
  removeSessionStore,
  sessionStoreDir,
} from "./engine-session-store.ts";
import { claudeConfigRoot } from "./claude-session-root.ts";
import { buildOfficeEnv } from "./env-loader.ts";
import { planAgentMoveIn } from "./member-move.ts";
import { appendLog, loadLog } from "./persistence.ts";
import {
  copySessionFiles,
  removeSessionSource,
  type SessionMove,
} from "./session-account-move.ts";
import { removeStateDir } from "./test-support/temp-state.ts";
import {
  commitCompressed,
  gzipTranscript,
  inflateTranscript,
  resolveTranscript,
} from "./transcript-files.ts";
import type { LogEntry } from "../shared/types.ts";

// Ids that isSafeId refuses. seed() makes the files they name.
const PLAIN = "../other";
const PACKED = "../packed";
const LINE =
  JSON.stringify({
    id: "e1",
    agentId: "a",
    timestamp: 1,
    kind: "text",
    content: "text",
    uuid: "u1",
    interruptedByShutdown: true,
  }) + "\n";
const ENTRY: LogEntry = {
  id: "e2",
  agentId: "a",
  timestamp: 2,
  kind: "text",
  content: "added",
};

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0))
    if (dir.includes("isomux-session-id-")) removeStateDir(dir);
    else rmSync(dir, { recursive: true });
});

// `parent` with the folder the function works in, beside the files.
function seed(parent: string): string {
  const own = join(parent, "own");
  mkdirSync(join(parent, "other"), { recursive: true });
  mkdirSync(own, { recursive: true });
  writeFileSync(join(parent, "other.jsonl"), LINE);
  writeFileSync(join(parent, "other", "part.txt"), "part");
  writeFileSync(join(parent, "packed.jsonl.gz"), gzipSync(LINE));
  return own;
}

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "isomux-session-id-"));
  made.push(dir);
  return dir;
}

// A folder of its own in the office state, for the two persistence modules.
function stateScratch(kind: "logs" | "cronjobs"): { id: string; dir: string } {
  const id = `ids-${crypto.randomUUID()}`;
  const dir = join(STATE_ROOT, kind, id);
  mkdirSync(dir, { recursive: true });
  made.push(dir);
  return { id, dir };
}

const tree = (dir: string): Record<string, string> =>
  Object.fromEntries(
    (readdirSync(dir, { recursive: true }) as string[]).sort().map((rel) => {
      const path = join(dir, rel);
      return [
        rel,
        statSync(path).isDirectory()
          ? "folder"
          : readFileSync(path).toString("base64"),
      ];
    }),
  );

const THROWS = "throws";

interface Row {
  name: string;
  answer: unknown;
  // The folder to watch, and the call.
  make: () => { watch: string; run: () => unknown };
}

const inFolder =
  (run: (own: string, parent: string) => unknown): Row["make"] =>
  () => {
    const parent = scratch();
    const own = seed(parent);
    return { watch: parent, run: () => run(own, parent) };
  };

// A Claude account folder whose projects/ holds the files.
const inAccount =
  (run: (cwd: string, root: string) => unknown): Row["make"] =>
  () => {
    const root = scratch();
    const cwd = "/work";
    seed(join(root, "projects"));
    mkdirSync(claudeProjectDir(cwd, { CLAUDE_CONFIG_DIR: root }));
    return { watch: root, run: () => run(cwd, root) };
  };

// The agent space whose store folder of the agent is "own".
const inStore =
  (run: (agentRoot: string, own: string) => unknown): Row["make"] =>
  () => {
    const root = scratch();
    const own = agentStoreDir(root, "own");
    seed(join(own, ".."));
    return { watch: root, run: () => run(root, own) };
  };

const move = (cwd: string, root: string): SessionMove => ({
  engine: "claude",
  sessionId: PLAIN,
  cwd,
  fromRoot: root,
  toRoot: join(root, "target"),
});

const rows: Row[] = [
  {
    name: "resolveTranscript",
    answer: null,
    make: inFolder((own) => resolveTranscript(own, PLAIN)),
  },
  {
    name: "inflateTranscript",
    answer: THROWS,
    make: inFolder((own) => inflateTranscript(own, PACKED)),
  },
  {
    name: "gzipTranscript",
    answer: THROWS,
    make: inFolder((own) => gzipTranscript(own, PLAIN)),
  },
  {
    name: "commitCompressed",
    answer: THROWS,
    make: inFolder((own, parent) => {
      const { size, mtimeMs } = statSync(join(parent, "other.jsonl"));
      return commitCompressed(own, PLAIN, { size, mtimeMs }, gzipSync(LINE));
    }),
  },
  {
    name: "loadLog",
    answer: [],
    make: () => {
      const { id, dir } = stateScratch("logs");
      seed(dir);
      return { watch: dir, run: () => loadLog(join(id, "own"), PLAIN) };
    },
  },
  {
    name: "appendLog",
    answer: undefined,
    make: () => {
      const { id, dir } = stateScratch("logs");
      seed(dir);
      return {
        watch: dir,
        run: () => appendLog(join(id, "own"), PLAIN, { ...ENTRY }),
      };
    },
  },
  {
    name: "loadRunLog",
    answer: [],
    make: () => {
      const { id, dir } = stateScratch("cronjobs");
      seed(dir);
      return { watch: dir, run: () => loadRunLog(id, "own", PLAIN) };
    },
  },
  {
    name: "appendRunLog",
    answer: false,
    make: () => {
      const { id, dir } = stateScratch("cronjobs");
      seed(dir);
      return {
        watch: dir,
        run: () => appendRunLog(id, "own", PLAIN, { ...ENTRY }),
      };
    },
  },
  {
    name: "moveSessionFilesBetween",
    answer: { ok: false, moved: false, error: expect.any(String) },
    make: inFolder((own, parent) =>
      moveSessionFilesBetween(PLAIN, own, join(parent, "new", "own")),
    ),
  },
  {
    name: "claudeSessionFileExists",
    answer: false,
    make: inAccount((cwd, root) =>
      claudeSessionFileExists(cwd, PLAIN, { CLAUDE_CONFIG_DIR: root }),
    ),
  },
  {
    name: "claudeSessionFileExistsOnHost",
    answer: false,
    make: inAccount((cwd, root) =>
      claudeSessionFileExistsOnHost(cwd, PLAIN, { CLAUDE_CONFIG_DIR: root }),
    ),
  },
  {
    name: "claudeSessionInterruptedByShutdown",
    answer: false,
    make: inAccount((cwd, root) =>
      claudeSessionInterruptedByShutdown(cwd, PLAIN, {
        CLAUDE_CONFIG_DIR: root,
      }),
    ),
  },
  {
    // "empty": an agent that stored such an id starts a fresh conversation.
    name: "claudeStoredSessionState",
    answer: "empty",
    make: inAccount((cwd, root) =>
      claudeStoredSessionState(cwd, PLAIN, { CLAUDE_CONFIG_DIR: root }),
    ),
  },
  {
    name: "Claude inspectStoredSession, an isolated member's env",
    answer: "empty",
    make: inAccount((cwd, root) =>
      claudeBackend.inspectStoredSession(PLAIN, {
        cwd,
        env: tagMemberEnv({ CLAUDE_CONFIG_DIR: root }, "member-1"),
      }),
    ),
  },
  {
    name: "Claude sessionFiles",
    answer: THROWS,
    make: inAccount((cwd, root) =>
      claudeBackend.sessionFiles!(PLAIN, {
        cwd,
        env: { CLAUDE_CONFIG_DIR: root },
      }),
    ),
  },
  {
    name: "claudeSessionStore",
    answer: THROWS,
    make: inAccount((cwd, root) =>
      claudeSessionStore(PLAIN, cwd, { CLAUDE_CONFIG_DIR: root }).load({
        projectKey: "p",
        sessionId: PLAIN,
      }),
    ),
  },
  {
    name: "copySessionFiles",
    answer: THROWS,
    make: inAccount((cwd, root) => copySessionFiles(move(cwd, root))),
  },
  {
    name: "removeSessionSource",
    answer: THROWS,
    make: inAccount((cwd, root) => removeSessionSource(move(cwd, root))),
  },
  {
    name: "sessionStoreDir",
    answer: THROWS,
    make: inStore((root) => sessionStoreDir(root, "own", PLAIN)),
  },
  {
    name: "removeSessionStore",
    answer: THROWS,
    make: inStore((root) => removeSessionStore(root, "own", PLAIN)),
  },
  {
    name: "keepSessionFiles",
    answer: THROWS,
    make: inStore((root, own) =>
      keepSessionFiles({
        agentStore: own,
        sessionId: PLAIN,
        root: join(own, ".."),
        entries: ["other.jsonl"],
      }),
    ),
  },
  {
    // One such id in an agent's sessions.json costs only that session.
    name: "planAgentMoveIn",
    answer: ["good"],
    make: () => {
      const { id, dir } = stateScratch("logs");
      const root = claudeConfigRoot(buildOfficeEnv());
      if (!root.startsWith(tmpdir()))
        throw new Error(`not a test folder: ${root}`);
      const cwd = `/work-${id}`;
      const project = claudeProjectDir(cwd, { CLAUDE_CONFIG_DIR: root });
      mkdirSync(project, { recursive: true });
      made.push(project);
      writeFileSync(join(project, "good.jsonl"), LINE);
      mkdirSync(join(project, "sub"));
      writeFileSync(join(project, "sub", "other.jsonl"), LINE);
      const meta = { agentType: "claude", cwd, lastModified: 1 };
      writeFileSync(
        join(dir, "sessions.json"),
        JSON.stringify({ "sub/other": meta, good: meta }),
      );
      const agent = { id, name: "A", agentType: "claude", cwd };
      return {
        watch: project,
        run: () =>
          planAgentMoveIn(agent, null, "member-1", []).claude.map(
            (session) => session.sessionId,
          ),
      };
    },
  },
  {
    name: "putBackSession",
    answer: THROWS,
    make: inFolder((own, parent) =>
      putBackSession(join(parent, "store"), PLAIN, own, own),
    ),
  },
];

describe("a session id that is no plain name", () => {
  it.each(rows)("$name", async ({ answer, make }) => {
    const { watch, run } = make();
    const before = tree(watch);
    let got: unknown;
    try {
      got = await run();
    } catch {
      got = THROWS;
    }
    expect({ got, after: tree(watch) }).toEqual({
      got: answer,
      after: before,
    });
  });
});
