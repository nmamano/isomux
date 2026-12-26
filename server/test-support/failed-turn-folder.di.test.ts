// The second try after a failed turn (recoverQueueAfterFailedTurn) and the
// agent's folder (task f3d3b7c0). When no session can start in the folder,
// the same start fails again a moment later, so there is no second try: the
// member reads each error one time, with one line that names the folder, and
// the messages wait and go out with the next message, each once and in order.
// Any other failed check keeps the second try.
//
// The check is async, so the state can move on while it runs: the recovery
// belongs to the failure that scheduled it.
//
// Seam: the DI manager with a FakeBackend, an injected restart-wake clock, and
// the recording member host of member-host-fixture.ts, whose file calls the
// test answers. folderStopsStart itself: agent-folder.test.ts. The proof with
// a real OS user: member-rig-folder-cases.ts.
//
// What each test pins, and the mutant it was seen red on, is named above it.

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  spyOn,
  type Mock,
} from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { OfficeState } from "../../shared/office-state.ts";
import type { AgentInfo } from "../../shared/types.ts";
import * as agentFolder from "../agent-folder.ts";
import { localAgentFs, type AgentFs } from "../agent-host.ts";
import { createAgentManager, type LimitResumeClock } from "../agent-manager.ts";
import type { CwdProblem } from "../cwd-utils.ts";
import { loadMessageQueuesRaw } from "../persistence.ts";
import { RESTART_WAKE_CLEAR_DELAY_MS } from "../restart-wake.ts";
import { createMember, deleteUserById } from "../users.ts";
import { FakeBackend, type FakeSession } from "./fake-backend.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";
import { settle } from "./settle.ts";

const ROOM = "room-failed-folder";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2000;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(2);
  }
}

function fakeClock() {
  let now = Date.now();
  const timers: { at: number; fn: () => void; done: boolean }[] = [];
  const clock: LimitResumeClock & { advance(ms: number): Promise<void> } = {
    now: () => now,
    setTimeout(fn, ms) {
      const t = { at: now + ms, fn, done: false };
      timers.push(t);
      return t;
    },
    clearTimeout(handle) {
      if (handle) (handle as { done: boolean }).done = true;
    },
    async advance(ms) {
      now += ms;
      for (const t of timers.filter((t) => !t.done && t.at <= now)) {
        t.done = true;
        t.fn();
      }
      await sleep(0);
    },
  };
  return clock;
}

const undo: (() => void)[] = [];
let scratch: string;
beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "failed-turn-folder-")));
});
afterEach(() => {
  for (const fn of undo.splice(0).reverse()) fn();
  rmSync(scratch, { recursive: true, force: true });
});

// A folder that exists.
function folder(name: string): string {
  const path = join(scratch, name);
  mkdirSync(path, { recursive: true });
  return path;
}

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: test`), { code });
}

// An agent whose turns run until the test ends them. `silent`: its engine
// takes a send and reports no session, as one that dies at its start.
async function agentIn(
  cwd: string,
  opts: {
    type?: AgentInfo["agentType"];
    silent?: boolean;
    userId?: string;
  } = {},
) {
  let silent = opts.silent ?? false;
  const make = () =>
    new FakeBackend({
      session: { autoSystemInit: !silent, onSend: () => {} },
    });
  const engines = [make()];
  const clock = fakeClock();
  let stopping = false;
  const mgr = createAgentManager({
    resolveBackend: () => engines.at(-1)!,
    officeState: new OfficeState({
      rooms: [{ id: ROOM, name: ROOM, prompt: null }],
    }),
    initialRooms: [],
    restartWakeClock: clock,
    serverStopping: () => stopping,
  });
  mgr.configureAgentTurnDeps();
  const info = await mgr.spawn(
    "Worker",
    cwd,
    "default",
    undefined,
    undefined,
    ROOM,
    undefined,
    undefined,
    undefined,
    undefined,
    opts.type ?? "codex",
    undefined,
    opts.userId ?? null,
  );
  if (!info) throw new Error("spawn returned null");
  const id = info.id;
  const sessions = (): FakeSession[] => engines.flatMap((e) => e.sessions);
  undo.push(() => {
    for (const s of sessions()) s.close();
  });
  const texts = () => sessions().flatMap((s) => s.sent.map((m) => m.text));
  const messages = () =>
    mgr.getAgentLogs(id).map((e) => JSON.stringify(e.message ?? ""));
  const a = {
    mgr,
    id,
    clock,
    sessions,
    last: () => sessions().at(-1)!,
    stop: () => {
      stopping = true;
    },
    // From here each new engine reports its session.
    engineWorks: () => {
      silent = false;
      engines.push(make());
    },
    state: () => mgr.getAgent(id)?.state,
    // Texts that wait: in the queue, or taken by an engine that saved nothing.
    waiting: () => {
      const stored = (loadMessageQueuesRaw()[id] ?? {}) as {
        queue?: { text: string }[];
        unsaved?: { items: { text: string }[] };
      };
      return [...(stored.unsaved?.items ?? []), ...(stored.queue ?? [])].map(
        (m) => m.text,
      );
    },
    sent: (text: string) => texts().filter((t) => t.includes(text)).length,
    // Chat lines that name the folder as the cause, one key each.
    folderLines: () =>
      messages().flatMap(
        (m) =>
          m.match(
            /systemEntries\.(cwdInvalid\.\w+|claudeExit\.cwdMissing|memberFolder\w+)/,
          )?.[0] ?? [],
      ),
    // Chat lines of a start that failed.
    failedStarts: () =>
      messages().filter((m) =>
        /systemEntries\.(resumeFailed|flushStartFailed|sessionStartFailed)/.test(
          m,
        ),
      ).length,
    send(text: string) {
      expect(
        mgr.enqueueMessage(id, {
          sender: { kind: "user", username: "tester" },
          text,
        }).ok,
      ).toBe(true);
    },
    // Sent, and the engine took it.
    async run(text: string) {
      const before = a.sent(text);
      a.send(text);
      await waitUntil(
        () => a.sent(text) === before + 1 && a.state() === "thinking",
        `turn "${text}" runs`,
      );
      await settle();
    },
    // The running turn fails. "report": the engine says so. "error": its
    // error event. "stream": its stream breaks. "exit": its process ends.
    async fails(how: "report" | "error" | "stream" | "exit" = "report") {
      const s = a.last();
      if (how === "report") s.completeTurn({ status: "failed", error: "boom" });
      else if (how === "error") s.push({ kind: "error", message: "boom" });
      else if (how === "stream") s.failStream(new Error("boom"));
      else s.endStream();
      await waitUntil(() => a.state() === "error", "turn failed");
      await settle();
    },
    // Past the recovery's wait, and what it starts.
    async pastWait() {
      await clock.advance(RESTART_WAKE_CLEAR_DELAY_MS);
      await settle();
    },
  };
  return a;
}

// Holds each folder check of the recovery until the test answers it.
function holdFolderCheck() {
  const asks: {
    cwd: string;
    answer: (problem: CwdProblem | null) => void;
    fail: (err: Error) => void;
  }[] = [];
  const spy: Mock<typeof agentFolder.folderStopsStart> = spyOn(
    agentFolder,
    "folderStopsStart",
  ).mockImplementation(
    (cwd) =>
      new Promise((resolve, reject) => {
        asks.push({ cwd, answer: resolve, fail: reject });
      }),
  );
  undo.push(() => spy.mockRestore());
  return asks;
}
const gone = (path: string): CwdProblem => ({ kind: "missing", path });

describe("an office agent whose folder is gone when its turn fails", () => {
  // A turn that an engine reports as failed says nothing about the folder;
  // Claude's error event and broken stream write their own hint. Either way:
  // no second start, one line that names the folder. MUTANTS: the second try
  // kept (dies on failedStarts); no line at the skip (dies on the report
  // rows); the line written with no look at what the turn said (dies on the
  // error and stream rows).
  for (const [type, how] of [
    ["codex", "report"],
    ["opencode", "report"],
    ["claude", "report"],
    ["claude", "error"],
    ["claude", "stream"],
  ] as const)
    it(`${type}, failure by ${how}: no second start, one folder line, and the message goes with the next one`, async () => {
      const dir = folder("work");
      const a = await agentIn(dir, { type });
      await a.run("first");
      a.send("parcel");
      await settle();
      rmSync(dir, { recursive: true });
      await a.fails(how);
      expect(a.waiting()).toContain("parcel");

      await a.pastWait();
      await a.pastWait();
      expect({
        state: a.state(),
        failedStarts: a.failedStarts(),
        sessions: a.sessions().length,
        folderLines: a.folderLines().length,
      }).toEqual({
        state: "error",
        failedStarts: 0,
        sessions: 1,
        folderLines: 1,
      });
      expect(a.waiting()).toContain("parcel");

      folder("work");
      await a.run("next");
      expect(a.sent("parcel")).toBe(1);
      const text = a.last().sent.map((m) => m.text);
      const all = text.join("\n");
      expect(all.indexOf("parcel")).toBeLessThan(all.indexOf("next"));
    });

  // A message sent while the folder is still gone fails at its own start,
  // with that start's one line, and gets no second try either. MUTANT: a
  // line at every skip (dies on the last count).
  it("gives a new message in the same folder its one line", async () => {
    const dir = folder("work");
    const a = await agentIn(dir, { silent: true });
    await a.run("first");
    rmSync(dir, { recursive: true });
    await a.fails("exit");
    await a.pastWait();
    expect(a.folderLines()).toHaveLength(1);

    a.send("second");
    await settle();
    expect(a.state()).toBe("error");
    await a.pastWait();
    expect(a.folderLines()).toHaveLength(2);
    expect(a.sessions()).toHaveLength(1);
    expect(a.waiting()).toEqual(["first", "second"]);
  });

  // The start's own line has the folder's reason inside it. MUTANT: only the
  // line's own key read, not the message inside it (dies on two lines).
  it("adds no line when a message sent before the recovery already failed at the folder", async () => {
    const dir = folder("work");
    const a = await agentIn(dir, { silent: true });
    await a.run("first");
    rmSync(dir, { recursive: true });
    await a.fails("exit");
    a.send("second");
    await settle();
    expect([a.state(), a.failedStarts(), a.folderLines().length]).toEqual([
      "error",
      1,
      1,
    ]);
    await a.pastWait();
    expect([a.failedStarts(), a.folderLines().length]).toEqual([1, 1]);
    expect(a.waiting()).toEqual(["first", "second"]);
  });

  // A skip tried nothing. A settings edit starts the agent again and claims
  // no new failure streak, so it shows. MUTANT: failedTurnRecoveryUsed set at
  // the skip (dies on the second ask).
  it("does not use up the second try at the skip", async () => {
    const asks = holdFolderCheck();
    const dir = folder("work");
    const a = await agentIn(dir);
    await a.run("first");
    a.send("parcel");
    await settle();
    await a.fails();
    await a.pastWait();
    asks[0].answer(gone(dir));
    await settle();
    expect([a.sessions().length, a.state()]).toEqual([1, "error"]);

    await a.mgr.editAgent(a.id, { effort: "low" });
    await waitUntil(() => a.sent("parcel") === 1, "the edit starts it again");
    a.send("third");
    await settle();
    await a.fails();
    await a.pastWait();
    expect(asks).toHaveLength(2);
    asks[1].answer(null);
    await waitUntil(() => a.sent("third") === 1, "second try");
  });
});

describe("a member's agent whose engine cannot start in its folder", () => {
  let iso: IsolatedMember;
  let alice: string;
  // What the member's host answers when it enters a folder.
  let enter: (path: string) => Promise<void>;
  beforeEach(async () => {
    const made = createMember(
      `FailedFolder${crypto.randomUUID().slice(0, 8)}`,
      {
        role: "member",
      },
    );
    if (!made.ok) throw new Error(made.error);
    alice = made.user.id;
    iso = await isolateMember(alice);
    enter = () => Promise.resolve();
    (iso.member.host as { fs: AgentFs }).fs = {
      ...localAgentFs,
      enter: (path) => enter(path),
    };
    undo.push(() => {
      iso.dispose();
      deleteUserById(alice);
    });
  });
  const ACL = "systemEntries.memberFolderUnreachable";

  // The bug: the second start failed as the first, so the member read each
  // line two times. MUTANT: the second try kept (dies on the sessions).
  it("starts once and says why once; the open folder and the next message send both", async () => {
    const a = await agentIn(folder("locked"), { silent: true, userId: alice });
    enter = () => Promise.reject(errno("EACCES"));
    await a.run("first");
    await a.fails("exit");
    await a.pastWait();
    await a.pastWait();
    expect(a.sessions()).toHaveLength(1);
    expect(a.state()).toBe("error");
    expect(a.folderLines()).toEqual([ACL]);
    expect(a.waiting()).toEqual(["first"]);

    enter = () => Promise.resolve();
    a.engineWorks();
    await a.run("second");
    await a.pastWait();
    const text = a.last().sent.map((m) => m.text);
    expect(a.sessions()).toHaveLength(2);
    expect(text.filter((t) => t.includes("first"))).toHaveLength(1);
    expect(text.filter((t) => t.includes("second"))).toHaveLength(1);
    const all = text.join("\n");
    expect(all.indexOf("first")).toBeLessThan(all.indexOf("second"));
  });

  // The short failure that task bb1adfc9 added the second try for. MUTANT:
  // agentCwdProblem in place of folderStopsStart, which reads every error as
  // no access (dies on the wait).
  it("keeps the second try when the check itself fails for another reason", async () => {
    const a = await agentIn(folder("work"), { silent: true, userId: alice });
    enter = () => Promise.reject(errno("ECONNRESET"));
    await a.run("first");
    await a.fails("exit");
    a.engineWorks();
    await a.pastWait();
    await waitUntil(() => a.sent("first") === 2, "sent by the second try");
    expect(a.folderLines()).toEqual([]);
  });

  // The runner restarts while the turn fails: the turn's own check says
  // nothing, and the recovery finds the folder closed. MUTANT: "asked" taken
  // for "told" (dies on the line).
  it("still names the folder when the check after the failure gave no answer", async () => {
    const a = await agentIn(folder("locked"), { silent: true, userId: alice });
    enter = () => Promise.reject(errno("ECONNRESET"));
    await a.run("first");
    await a.fails("exit");
    expect(a.folderLines()).toEqual([]);
    enter = () => Promise.reject(errno("EACCES"));
    await a.pastWait();
    expect(a.sessions()).toHaveLength(1);
    expect(a.folderLines()).toEqual([ACL]);
  });

  // MUTANT: a skip that does not wait for the turn's own check (dies on two
  // lines).
  it("writes one line when the check after the failure is still open at the skip", async () => {
    const a = await agentIn(folder("locked"), { silent: true, userId: alice });
    let answerFirst = () => {};
    let asked = 0;
    enter = () =>
      asked++ === 0
        ? new Promise((_resolve, reject) => {
            answerFirst = () => reject(errno("EACCES"));
          })
        : Promise.reject(errno("EACCES"));
    await a.run("first");
    await a.fails("exit");
    expect(asked).toBe(1);
    await a.pastWait();
    answerFirst();
    await settle();
    expect(a.sessions()).toHaveLength(1);
    expect(a.folderLines()).toEqual([ACL]);
  });
});

describe("while the folder check runs", () => {
  // A failed turn with "parcel" in the queue, and the recovery at its check.
  async function atCheck() {
    const asks = holdFolderCheck();
    const dir = folder("work");
    const a = await agentIn(dir);
    await a.run("first");
    a.send("parcel");
    await settle();
    await a.fails();
    await a.pastWait();
    expect(asks.map((ask) => ask.cwd)).toEqual([dir]);
    expect([a.sessions().length, a.state()]).toEqual([1, "error"]);
    return { a, asks, dir };
  }

  it("a folder that is fine keeps the second try", async () => {
    const { a, asks } = await atCheck();
    asks[0].answer(null);
    await waitUntil(() => a.sent("parcel") === 1, "second try");
    await settle();
    expect(a.sessions()).toHaveLength(2);
    expect(a.folderLines()).toEqual([]);
  });

  // The new failure waits its own time for a server stop to show, so the old
  // recovery must not act for it. MUTANT: only the state read again after
  // the check (dies on the sessions, and on the line).
  for (const old of ["fine", "gone"] as const)
    it(`a new turn that fails too gets its own recovery (old answer: ${old})`, async () => {
      const { a, asks, dir } = await atCheck();
      await a.run("second");
      expect(a.sent("parcel")).toBe(1);
      a.send("third");
      await settle();
      await a.fails();
      const before = a.sessions().length;

      asks[0].answer(old === "fine" ? null : gone(dir));
      await settle();
      expect({
        sessions: a.sessions().length,
        state: a.state(),
        folderLines: a.folderLines(),
        asks: asks.length,
      }).toEqual({
        sessions: before,
        state: "error",
        folderLines: [],
        asks: 1,
      });

      await a.pastWait();
      expect(asks).toHaveLength(2);
      asks[1].answer(null);
      await waitUntil(() => a.sent("third") === 1, "the new recovery");
      expect(a.sent("parcel")).toBe(1);
    });

  it("a new conversation takes the message, with no line about the folder", async () => {
    const { a, asks, dir } = await atCheck();
    await a.mgr.newConversation(a.id);
    await waitUntil(() => a.sent("parcel") === 1, "sent to the new one");
    asks[0].answer(gone(dir));
    await settle();
    expect(a.state()).toBe("thinking");
    expect(a.folderLines()).toEqual([]);
    expect(a.sent("parcel")).toBe(1);
  });

  // A stop signal can wait for its handler while the check's answer runs:
  // the recovery gives it the event loop turns that afterStopShows gives.
  // MUTANT: the claim right after the answer (dies on the sessions).
  it("a server stop that shows right after the answer starts nothing", async () => {
    const { a, asks } = await atCheck();
    asks[0].answer(null);
    setImmediate(a.stop);
    await settle();
    expect(a.sessions()).toHaveLength(1);
    expect(a.failedStarts()).toBe(0);
    expect(a.waiting()).toContain("parcel");
  });

  // MUTANT: the answer about the old folder used for the new one (dies on
  // the second ask).
  it("a change of the agent's folder is asked about again", async () => {
    const asks = holdFolderCheck();
    const [from, to] = [folder("from"), folder("to")];
    const a = await agentIn(from, { silent: true });
    await a.run("first");
    await a.fails("exit");
    await a.pastWait();
    await a.mgr.editAgent(a.id, { cwd: to });
    expect([a.state(), a.mgr.getAgent(a.id)?.cwd]).toEqual(["error", to]);
    a.engineWorks();
    asks[0].answer(gone(from));
    await waitUntil(() => asks.length === 2, "asked again");
    expect(asks[1].cwd).toBe(to);
    asks[1].answer(null);
    await waitUntil(() => a.sent("first") === 2, "second try");
    expect(a.folderLines()).toEqual([]);
  });

  // A rejection that nobody catches ends the server; bun fails the test.
  // MUTANT: the async recovery with no catch at its timer.
  it("a check that throws ends neither the server nor the message", async () => {
    const { a, asks } = await atCheck();
    asks[0].fail(new Error("check failed"));
    await settle();
    expect(a.state()).toBe("error");
    await a.run("second");
    expect(a.sent("parcel")).toBe(1);
  });
});
