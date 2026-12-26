// Ids that name a file or a folder (safe-id.ts). A function that joins one to
// a path takes a SafeId: the type check turns red when it takes any text. A
// function that takes a session id of our own state as text, called with an id
// that isSafeId refuses, reads nothing, writes nothing, and answers as for no
// such session, or throws. The routes' own checks (RouteDef.safeIds) are in
// test-support/route-executor.test.ts.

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
import { tagMemberEnv } from "./agent-host.ts";
import { claudeBackend } from "./backends/claude.ts";
import { claudeSessionStore } from "./backends/claude/session-store.ts";
import type { AgentManager } from "./agent-manager.ts";
import type {
  claudeTranscriptPath,
  moveSessionFilesBetween,
} from "./claude-session-files.ts";
import { STATE_ROOT } from "./config.ts";
import { appendRunLog, loadRunLog } from "./cronjob-persistence.ts";
import {
  claudeProjectDir,
  claudeSessionFileExists,
  claudeSessionFileExistsOnHost,
  claudeSessionInterruptedByShutdown,
  claudeStoredSessionState,
} from "./cwd-utils.ts";
import type {
  agentStoreDir,
  KeepInput,
  putBackSession,
  removeSessionStore,
  sessionStoreDir,
} from "./engine-session-store.ts";
import { claudeConfigRoot } from "./claude-session-root.ts";
import { buildOfficeEnv } from "./env-loader.ts";
import { planAgentMoveIn } from "./member-move.ts";
import type { LogQuery, parseLogQuery } from "./log-search.ts";
import type { memberShareFilesDir } from "./member-share-files.ts";
import type { MemoryStore } from "./memory-store.ts";
import { appendLog, loadLog, type agentHasSession } from "./persistence.ts";
import type { RoomChats } from "./room-chats.ts";
import type { ConversationDeps } from "./routes/handlers/conversation.ts";
import type { LogsDeps } from "./routes/handlers/logs.ts";
import type { MemoryDeps } from "./routes/handlers/memory.ts";
import {
  copySessionFiles,
  removeSessionSource,
  type SessionMove,
} from "./session-account-move.ts";
import { removeStateDir } from "./test-support/temp-state.ts";
import type { terminalRecordingPath } from "./terminal-recorder.ts";
import type {
  commitCompressed,
  gzipTranscript,
  inflateTranscript,
  resolveTranscript,
  sessionIdOfTranscript,
} from "./transcript-files.ts";
import type { LogEntry } from "../shared/types.ts";
import { isSafeId, type SafeId } from "./safe-id.ts";

// An id that isSafeId refuses. seed() makes the files it names.
const PLAIN = "../other";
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

const move = (cwd: string, root: string): SessionMove => ({
  engine: "claude",
  sessionId: PLAIN,
  cwd,
  fromRoot: root,
  toRoot: join(root, "target"),
});

const rows: Row[] = [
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
];

// A line here is a type error when P takes any text, or no SafeId.
function checked<P>(
  ..._: string extends P
    ? ["it takes any text"]
    : SafeId extends P
      ? []
      : ["it takes no SafeId"]
): void {}
// The parameter N of a function; the field F of its one input object.
type Arg<
  T extends (...args: never[]) => unknown,
  N extends number,
> = Parameters<T>[N];
type Field<
  T extends (input: never) => unknown,
  F extends keyof Parameters<T>[0],
> = Parameters<T>[0][F];

checked<Arg<typeof resolveTranscript, 1>>();
checked<Arg<typeof inflateTranscript, 1>>();
checked<Arg<typeof gzipTranscript, 1>>();
checked<Arg<typeof commitCompressed, 1>>();
checked<NonNullable<ReturnType<typeof sessionIdOfTranscript>>["sessionId"]>();
checked<Arg<typeof claudeTranscriptPath, 1>>();
checked<Arg<typeof moveSessionFilesBetween, 0>>();
checked<Arg<typeof agentStoreDir, 1>>();
checked<Arg<typeof sessionStoreDir, 1>>();
checked<Arg<typeof sessionStoreDir, 2>>();
checked<Arg<typeof removeSessionStore, 1>>();
checked<Arg<typeof removeSessionStore, 2>>();
checked<Arg<typeof putBackSession, 1>>();
checked<KeepInput["sessionId"]>();
checked<Arg<typeof agentHasSession, 1>>();
checked<Arg<typeof memberShareFilesDir, 1>>();
checked<Arg<typeof terminalRecordingPath, 0>>();
checked<Arg<RoomChats["forRoom"], 0>>();
checked<Arg<MemoryStore["read"], 1>>();
checked<Field<MemoryStore["append"], "scopeId">>();
checked<Field<MemoryStore["replace"], "scopeId">>();
checked<Arg<MemoryStore["findDuplicate"], 1>>();
checked<Arg<AgentManager["hasSession"], 1>>();
checked<Arg<AgentManager["resume"], 1>>();
checked<Arg<ConversationDeps["hasSession"], 1>>();
checked<Arg<ConversationDeps["resume"], 1>>();
checked<Arg<LogsDeps["agentKnown"], 0>>();
checked<Arg<LogsDeps["listSessionIds"], 0>>();
checked<Arg<LogsDeps["sessionIndex"], 0>>();
checked<Arg<LogsDeps["retrieveSession"], 0>>();
checked<Arg<LogsDeps["retrieveSession"], 1>>();
checked<Arg<LogsDeps["search"], 1>>();
checked<LogQuery["session"]>();
checked<Arg<typeof parseLogQuery, 1>>();
checked<Arg<MemoryDeps["read"], 1>>();
checked<Field<MemoryDeps["append"], "scopeId">>();
checked<Field<MemoryDeps["replace"], "scopeId">>();
checked<Arg<MemoryDeps["findDuplicate"], 1>>();

// What the type stands on: only the two functions of safe-id.ts make one.
it("no code but safe-id.ts casts to SafeId or declares its own check for it", () => {
  const files = [...new Bun.Glob("**/*.ts").scanSync({ cwd: import.meta.dir })];
  expect(files).toContain("safe-id.ts");
  const made = files
    .filter((file) => file !== "safe-id.ts")
    .filter((file) =>
      /\b(as|is)\s+(\(?\s*null\s*\|\s*)?SafeId\b|<\s*SafeId\s*>\s*[\w("'`]/.test(
        readFileSync(join(import.meta.dir, file), "utf8").replace(
          /^\s*\/\/.*$/gm,
          "",
        ),
      ),
    );
  expect(made).toEqual([]);
});

it.each([
  ["room-1_A", true],
  ["agent-1766000000000-ab12", true],
  ["a.b", true],
  ["a".repeat(128), true],
  ["a".repeat(129), false],
  ["", false],
  [".", false],
  ["..", false],
  ["../etc", false],
  ["a/b", false],
  ["a\\b", false],
  ["a\0b", false],
  ["a b", false],
  ["a\n", false],
])("isSafeId(%j) is %p", (id, safe) => {
  expect(isSafeId(id)).toBe(safe);
});

// The type does not cross a process: each of these reads its request as JSON.
describe("an id that is no plain name, in the request of another process", () => {
  const start = async (file: string, request: unknown) => {
    const child = Bun.spawn([process.execPath, "run", file], {
      cwd: import.meta.dir,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    void child.stdin.write(JSON.stringify(request));
    void child.stdin.end();
    const [out, code] = await Promise.all([
      new Response(child.stdout).text(),
      child.exited,
    ]);
    return { out, code };
  };

  it("the log search answers its error, not an empty result", async () => {
    const logsDir = scratch();
    seed(logsDir);
    writeFileSync(join(logsDir, "own", "good.jsonl"), LINE);
    const query = {
      mode: "search",
      q: "text",
      regex: false,
      kinds: ["text"],
      limit: 5,
    };
    const ask = async (agentId: string, session: string) => {
      const { out } = await start("log-search-child.ts", {
        logsDir,
        agentId,
        query: { ...query, session },
        budgetMs: 5_000,
      });
      return JSON.parse(out) as {
        ok: boolean;
        result?: { results: unknown[] };
      };
    };
    const [good, badSession, badAgent] = await Promise.all([
      ask("own", "good"),
      ask("own", PLAIN),
      ask("../own", "good"),
    ]);
    // The condition: the same request with good ids finds the line.
    expect(good).toMatchObject({ ok: true });
    expect(good.result?.results).toHaveLength(1);
    expect([badSession.ok, badAgent.ok]).toEqual([false, false]);
  }, 30_000);

  it("the keep of an agent's current session fails, and keeps nothing", async () => {
    const root = scratch();
    const own = seed(root);
    const keep = (sessionId: string) =>
      start("agent-runner/entries/engine-session-keep.ts", {
        agentStore: own,
        sessionId,
        root,
        entries: ["other.jsonl"],
      });
    const before = tree(root);
    expect((await keep("../store")).code).toBe(1);
    expect(tree(root)).toEqual(before);
    expect(await keep("store")).toEqual({ out: '{"kept":1}', code: 0 });
  }, 30_000);
});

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
