// A member's agent whose stored conversation the engine cannot find
// (internal-docs/member-os-user-design.md, slice 1, "Agent space"; task
// b94dfd25 part 2b-i). The sync checks trust an isolated member's stored
// session, so the engine's own error at resume is the first word of it: the
// office drops the id, starts a new conversation and sends the waiting
// message to it once. Since task 3a2de351 an office agent recovers the same
// way; an error that names another id changes nothing. The end-to-end proof with the real engine errors is the
// member rig case "recovers a member's agent whose stored conversation is
// gone or empty"; this file pins the manager's part.
//
// Seam: the DI manager with a FakeBackend, and the recording member host of
// member-host-fixture.ts, so hostFor(member) is a runner host. The engine's
// report is a failed turn_completed with sessionNotFound (Claude, OpenCode)
// or a send that throws StoredSessionNotFoundError before the engine takes
// the message (Codex's thread/resume). The real Codex session also ends its
// stream before that send throws (its failed bootstrap), so the office has
// released it by then (task b4532776).
//
// A stream that ends before the send answers is late-send-answer.di.test.ts.
//
// What each test pins, and the mutant it was seen red on, is named above it.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { FakeBackend, type FakeSession } from "./fake-backend.ts";
import { OfficeState } from "../../shared/office-state.ts";
import { createAgentManager, type LimitResumeClock } from "../agent-manager.ts";
import { STATE_ROOT } from "../config.ts";
import { StoredSessionNotFoundError } from "../internal-types.ts";
import type { PersistedAgent } from "../persistence.ts";
import { loadMessageQueuesRaw } from "../persistence.ts";
import { createMember, deleteUserById } from "../users.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";
import {
  officeAgentHost,
  setOfficeAgentHost,
  type AgentHost,
} from "../agent-host.ts";
import { hostFor } from "../member-hosts.ts";
import { settle } from "./settle.ts";
import { blockAtomicFileReplacement, removeStateDir } from "./temp-state.ts";

type Manager = ReturnType<typeof createAgentManager>;

const ROOM = "room-gone-session";
// An existing folder: the wake checks it.
const CWD = tmpdir();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2000;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(5);
  }
}

let iso: IsolatedMember;
let alice: string;
let bob: string;
const created: string[] = [];

function member(name: string): string {
  const made = createMember(name, { role: "member" });
  if (!made.ok) throw new Error(made.error);
  created.push(made.user.id);
  return made.user.id;
}

beforeEach(async () => {
  alice = member(`GoneAlice${created.length}`);
  bob = member(`GoneBob${created.length}`);
  iso = await isolateMember(alice);
});

afterEach(() => {
  iso.dispose();
  for (const id of created.splice(0)) deleteUserById(id);
});

// How the engine reports the stored id it cannot find.
type Report = "turn" | "send" | "ended" | "dead";

// The first session resumes `stored`; the engine reports `reported` as gone,
// the Claude way (a failed turn, then the process exits) or the Codex way (a
// send that throws before the engine takes the message). "ended" is the real
// Codex order: the stream ends, the office handles that, then the send
// throws; `beforeThrow` runs right before the throw. "dead" is that order for
// a process that dies during the first send, with its conversation intact.
// Every later session answers each send.
function backend(
  stored: string,
  reported: string,
  how: Report,
  beforeThrow?: () => void,
): { fake: FakeBackend; gone: () => FakeSession[] } {
  const notFound = () =>
    new StoredSessionNotFoundError(
      `no rollout found for thread id ${reported} (code -32600)`,
      reported,
      true,
    );
  // A parked send is the only one that can throw after the stream's end.
  const parked = how === "ended" || how === "dead";
  let died = false;
  const fake: FakeBackend = new FakeBackend({
    storedSessionState: "durable",
    session: {
      manualSend: parked,
      onSend: (_t, _a, s) => {
        if (!(s.isResume && s.sessionId === stored) || died) {
          if (!parked) {
            s.completeTurn({ text: "ok" });
            return;
          }
          setTimeout(() => {
            s.releaseSends();
            s.completeTurn({ text: "ok" });
          }, 0);
          return;
        }
        if (how === "send") throw notFound();
        if (parked) {
          died = how === "dead";
          if (!died)
            s.push({ kind: "system_init", sessionId: "", slashCommands: [] });
          s.endStream();
          setTimeout(() => {
            beforeThrow?.();
            s.failSends(died ? new Error("session is closed") : notFound());
          }, 5);
          return;
        }
        s.push({
          kind: "turn_completed",
          status: "failed",
          error: `Agent stopped: error_during_execution. No conversation found with session ID: ${reported}`,
          sessionNotFound: reported,
        });
        s.endStream();
      },
    },
  });
  const gone = () =>
    fake.sessions.filter((s) => s.isResume && s.sessionId === stored);
  return { fake, gone };
}

async function restored(
  fake: FakeBackend,
  userId: string,
  sessionId: string,
  clock?: LimitResumeClock,
): Promise<{ mgr: Manager; id: string }> {
  const persisted = {
    id: `gone-agent-${crypto.randomUUID()}`,
    name: "Gone",
    desk: 0,
    cwd: CWD,
    outfit: {
      hat: "none",
      color: "#000000",
      hair: "#000000",
      hairStyle: "short",
      skin: "#ffffff",
      beard: "none",
      accessory: null,
    },
    permissionMode: "default",
    modelFamily: "opencode/fake",
    effort: "high",
    agentType: "opencode",
    lastSessionId: sessionId,
    topic: null,
    customInstructions: null,
    userId,
    username: null,
  } as unknown as PersistedAgent;
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({
      rooms: [{ id: ROOM, name: ROOM, prompt: null }],
    }),
    initialRooms: [{ id: ROOM, name: ROOM, prompt: null, agents: [persisted] }],
    ...(clock ? { restartWakeClock: clock } : {}),
  });
  mgr.configureAgentTurnDeps();
  await mgr.restoreAgents();
  expect(mgr.getCurrentSessionId(persisted.id)).toBe(sessionId);
  return { mgr, id: persisted.id };
}

const sendsOf = (sessions: FakeSession[], text: string) =>
  sessions.reduce(
    (n, s) => n + s.sent.filter((m) => m.text.includes(text)).length,
    0,
  );

const userMessages = (mgr: Manager, id: string, text: string) =>
  mgr
    .getAgentLogs(id)
    .filter(
      (e) =>
        e.kind === "user_message" &&
        typeof e.content === "string" &&
        e.content.includes(text),
    ).length;

// The chat lines that say why the conversation started again: the note for
// a gone conversation, or the line for messages sent again in its place.
function restartNotes(mgr: Manager, id: string): number {
  return mgr
    .getAgentLogs(id)
    .filter((entry) =>
      (entry.message ?? []).some(
        (part) =>
          typeof part !== "string" &&
          (part.key.startsWith("systemEntries.sessionNotResumable") ||
            part.key.startsWith("systemEntries.unsavedResent")),
      ),
    ).length;
}

function unsavedItems(id: string): number {
  const record = (loadMessageQueuesRaw()[id] ?? {}) as {
    unsaved?: { items: unknown[] };
  };
  return record.unsaved?.items.length ?? 0;
}

describe("a member's agent whose stored conversation the engine cannot find", () => {
  const cases: {
    name: string;
    how: Report;
    via: "queue" | "send";
  }[] = [
    { name: "the turn fails (Claude, OpenCode)", how: "turn", via: "queue" },
    { name: "the turn fails, on a direct send", how: "turn", via: "send" },
    {
      name: "the send throws (Codex), from the queue",
      how: "send",
      via: "queue",
    },
    {
      name: "the send throws (Codex), on a direct send",
      how: "send",
      via: "send",
    },
  ];
  for (const c of cases)
    // MUTANTS: sessionGoneAtResume answers false (nothing is sent again);
    // recoverGoneSession without the drop (a failed turn's message is
    // lost; after a refused send, no line says why the chat is new); the
    // turn end clears the unsaved record anyway, or resolves the turn in
    // place of the rejection (the message is lost); the direct send's
    // requeue not called (the message is lost); the requeue with echoed:true
    // (the cleared chat does not show it).
    it(`starts a new conversation that gets the message once: ${c.name}`, async () => {
      const stored = crypto.randomUUID();
      const { fake, gone } = backend(stored, stored, c.how);
      const { mgr, id } = await restored(fake, alice, stored);

      if (c.via === "queue")
        expect(
          mgr.enqueueMessage(id, {
            sender: { kind: "user", username: "tester" },
            text: "hello",
          }).ok,
        ).toBe(true);
      else void mgr.sendMessage(id, "hello", "tester").catch(() => {});

      await waitUntil(
        () => fake.sessions.some((s) => !s.isResume && s.sent.length > 0),
        "a new conversation got a send",
      );
      await waitUntil(
        () => mgr.getAgent(id)?.state === "waiting_for_response",
        "the new conversation's turn ended",
      );
      // A loop would make a session per pass: give one the time to start.
      await settle();

      // The enabling condition: the gone session was resumed and got it.
      expect(gone().length).toBe(1);
      expect(sendsOf(gone(), "hello")).toBe(1);
      // One new conversation, which got it once; no loop.
      const fresh = fake.sessions.filter((s) => !s.isResume);
      expect(fake.sessions.length).toBe(2);
      expect(fresh.length).toBe(1);
      expect(sendsOf(fresh, "hello")).toBe(1);
      // The office dropped the gone id for the new conversation's.
      expect(mgr.getCurrentSessionId(id)).toBe(fresh[0].sessionId);
      expect(mgr.getAgent(id)?.state).toBe("waiting_for_response");
      expect(unsavedItems(id)).toBe(0);
      // The cleared chat shows the message once, and one line says why.
      expect(userMessages(mgr, id, "hello")).toBe(1);
      expect(restartNotes(mgr, id)).toBe(1);
    });

  // Task 3a2de351: the engine's own verdict decides for an office agent
  // too (the office keeps its own link to the conversation and puts it back
  // before the engine starts; when the engine still has none, nothing can).
  // An office in split mode (Hosted) runs its own agents through a runner
  // host: both office shapes recover the same way.
  // MUTANTS: the member check kept in sessionGoneAtResume (the office
  // agent's turn fails and stays in error); a check on the host's kind
  // (red in one office shape only).
  for (const office of ["local", "split"] as const)
    it(`recovers an office agent the same way (${office} office)`, async () => {
      const before = officeAgentHost();
      if (office === "split")
        setOfficeAgentHost({ ...before, kind: "runner" } as AgentHost);
      try {
        expect(hostFor(bob).kind).toBe(office === "split" ? "runner" : "local");
        const stored = crypto.randomUUID();
        const { fake, gone } = backend(stored, stored, "turn");
        const { mgr, id } = await restored(fake, bob, stored);

        void mgr.sendMessage(id, "hello", "tester").catch(() => {});
        await waitUntil(
          () => fake.sessions.some((s) => !s.isResume && s.sent.length > 0),
          "a new conversation got a send",
        );
        await waitUntil(
          () => mgr.getAgent(id)?.state === "waiting_for_response",
          "the new conversation's turn ended",
        );
        await settle();

        expect(sendsOf(gone(), "hello")).toBe(1);
        const fresh = fake.sessions.filter((s) => !s.isResume);
        expect(fresh.length).toBe(1);
        expect(sendsOf(fresh, "hello")).toBe(1);
        expect(mgr.getCurrentSessionId(id)).toBe(fresh[0].sessionId);
        expect(restartNotes(mgr, id)).toBe(1);
      } finally {
        setOfficeAgentHost(before);
      }
    });

  // A skill makes no unsaved record, so the drop has nothing to put back. An
  // office agent: the office reads an isolated member's skills through their
  // runner, which this file does not have.
  // MUTANT: a failed turn's error keeps beforeSend false for a send with no
  // record (the command is lost).
  it("sends a skill whose turn failed to the new conversation once", async () => {
    const name = "gone-turn-skill";
    const body = "Skill body of the failed turn.";
    const dir = join(STATE_ROOT, "skills", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), body);
    try {
      const stored = crypto.randomUUID();
      const { fake, gone } = backend(stored, stored, "turn");
      const { mgr, id } = await restored(fake, bob, stored);
      const fresh = () => fake.sessions.filter((s) => !s.isResume);
      void mgr.sendMessage(id, `/${name}`, "tester").catch(() => {});
      await waitUntil(
        () => sendsOf(fresh(), body) > 0,
        "the new conversation got the skill",
      );
      await waitUntil(
        () => mgr.getAgent(id)?.state === "waiting_for_response",
        "the new conversation's turn ended",
      );
      await settle();

      expect(sendsOf(gone(), body)).toBe(1);
      expect(fresh().length).toBe(1);
      expect(sendsOf(fresh(), body)).toBe(1);
      expect(userMessages(mgr, id, `/${name}`)).toBe(1);
      expect(restartNotes(mgr, id)).toBe(1);
    } finally {
      removeStateDir(dir);
    }
  });

  // MUTANT: sessionGoneAtResume without the id check (a report about any id
  // drops the member's stored conversation).
  for (const how of ["turn", "send"] as const)
    it(`keeps the stored conversation when the engine names another id (${how})`, async () => {
      const stored = crypto.randomUUID();
      const { fake, gone } = backend(stored, crypto.randomUUID(), how);
      const { mgr, id } = await restored(fake, alice, stored);

      void mgr.sendMessage(id, "hello", "tester").catch(() => {});
      await waitUntil(() => gone().length === 1, "the gone session resumed");
      await waitUntil(
        () => sendsOf(gone(), "hello") === 1,
        "the gone session got the send",
      );
      await settle();

      expect(
        sendsOf(
          fake.sessions.filter((s) => !s.isResume),
          "hello",
        ),
      ).toBe(0);
      expect(mgr.getCurrentSessionId(id)).toBe(stored);
    });
});

// The real Codex order: the office has released the session, and rejected its
// turn, when the send throws. A state of "thinking" then belongs to no turn.
describe("a stored conversation gone after the session's stream ended", () => {
  // Holds what waits RESTART_WAKE_CLEAR_DELAY_MS; `runAll` is that delay over.
  function heldClock() {
    const waiting = new Set<() => void>();
    const clock: LimitResumeClock = {
      now: () => Date.now(),
      setTimeout: (fn) => {
        const entry = () => fn();
        waiting.add(entry);
        return entry;
      },
      clearTimeout: (handle) => {
        waiting.delete(handle as () => void);
      },
    };
    const runAll = () => {
      for (const fn of [...waiting]) {
        waiting.delete(fn);
        fn();
      }
    };
    return { clock, runAll };
  }

  const enqueue = (mgr: Manager, id: string, text: string) =>
    expect(
      mgr.enqueueMessage(id, {
        sender: { kind: "user", username: "tester" },
        text,
      }).ok,
    ).toBe(true);

  // The office's view of the session right before the send throws.
  type View = { released: boolean | undefined; state: string | undefined };
  const RELEASED_BUSY: View[] = [{ released: true, state: "thinking" }];

  async function goneAgent(
    userId: string,
    beforeThrow?: () => void,
    how: "ended" | "dead" = "ended",
  ) {
    const stored = crypto.randomUUID();
    const seen: View[] = [];
    const { clock, runAll } = heldClock();
    const { fake, gone } = backend(stored, stored, how, () => {
      const info = agent.mgr.getAgent(agent.id);
      seen.push({ released: info?.dormant, state: info?.state });
      beforeThrow?.();
    });
    const agent = await restored(fake, userId, stored, clock);
    const fresh = () => fake.sessions.filter((s) => !s.isResume);
    const answered = async (text: string) => {
      await waitUntil(
        () => sendsOf(fresh(), text) > 0,
        `the new conversation got "${text}"`,
      );
      await waitUntil(
        () => agent.mgr.getAgent(agent.id)?.state === "waiting_for_response",
        `the turn of "${text}" ended`,
      );
      // A loop would make a session per pass: give one the time to start.
      await settle();
    };
    return { ...agent, fake, gone, fresh, seen, answered, runAll };
  }

  // MUTANTS: startFreshAfterError changes only "error" (the agent stays in
  // "thinking", nothing is sent); the direct send's requeue not called (the
  // message is lost); recoverGoneSession keeps the held line (the new chat
  // says the backend stopped).
  for (const via of ["queue", "send"] as const)
    it(`starts a new conversation that gets the message once (${via})`, async () => {
      const a = await goneAgent(alice);
      if (via === "queue") enqueue(a.mgr, a.id, "hello");
      else void a.mgr.sendMessage(a.id, "hello", "tester").catch(() => {});
      await a.answered("hello");

      expect(a.seen).toEqual(RELEASED_BUSY);
      expect(sendsOf(a.gone(), "hello")).toBe(1);
      expect(a.fake.sessions.length).toBe(2);
      expect(sendsOf(a.fresh(), "hello")).toBe(1);
      expect(a.mgr.getCurrentSessionId(a.id)).toBe(a.fresh()[0].sessionId);
      expect(userMessages(a.mgr, a.id, "hello")).toBe(1);

      // The death line waits for a server stop: past that wait, the chat
      // still has only the line that says why it is new.
      a.runAll();
      expect(
        a.mgr
          .getAgentLogs(a.id)
          .filter((e) => e.kind === "error" || e.metadata?.backendFailureRaw),
      ).toHaveLength(0);
      expect(restartNotes(a.mgr, a.id)).toBe(1);

      // The agent works on: the next message goes to the same conversation.
      enqueue(a.mgr, a.id, "second");
      await a.answered("second");
      expect(a.fake.sessions.length).toBe(2);
      expect(sendsOf(a.fresh(), "second")).toBe(1);
      expect(sendsOf(a.fresh(), "hello")).toBe(1);
    });

  // MUTANTS: the requeue after the new conversation starts, or at the end of
  // the queue (the later message reaches the engine first).
  it("sends a refused direct message ahead of one that came during its turn", async () => {
    const a = await goneAgent(alice, () => enqueue(a.mgr, a.id, "later"));
    void a.mgr.sendMessage(a.id, "hello", "tester").catch(() => {});
    await a.answered("hello");
    await a.answered("later");

    expect(a.seen).toEqual(RELEASED_BUSY);
    expect(a.fresh().length).toBe(1);
    expect(sendsOf(a.fresh(), "hello")).toBe(1);
    expect(sendsOf(a.fresh(), "later")).toBe(1);
    const all = a
      .fresh()[0]
      .sent.map((m) => m.text)
      .join("\n");
    expect(all.indexOf("hello")).toBeLessThan(all.indexOf("later"));
    expect(userMessages(a.mgr, a.id, "hello")).toBe(1);
    expect(userMessages(a.mgr, a.id, "later")).toBe(1);
  });

  // MUTANT: the rollback takes the queue's last item (the later message is
  // lost with the refused one).
  it("keeps the later message when the refused one cannot be stored", async () => {
    const store = join(STATE_ROOT, "message-queues.json");
    const a = await goneAgent(alice, () => {
      enqueue(a.mgr, a.id, "later");
      blockAtomicFileReplacement(store);
    });
    try {
      void a.mgr.sendMessage(a.id, "hello", "tester").catch(() => {});
      await a.answered("later");

      expect(a.seen).toEqual(RELEASED_BUSY);
      expect(sendsOf(a.fresh(), "later")).toBe(1);
      expect(sendsOf(a.fresh(), "hello")).toBe(0);
      // The member is told that the refused one did not go back.
      expect(
        a.mgr
          .getAgentLogs(a.id)
          .flatMap((e) => e.message ?? [])
          .filter(
            (part) =>
              typeof part !== "string" &&
              part.key === "systemEntries.queueFailed",
          ),
      ).toHaveLength(1);
    } finally {
      removeStateDir(store);
    }
  });

  // An office agent: the office reads an isolated member's skills through
  // their runner, which this file does not have.
  // MUTANT: executeSkill passes no requeue (the command goes with the chat).
  it("sends a refused skill to the new conversation once", async () => {
    const name = "gone-session-skill";
    const dir = join(STATE_ROOT, "skills", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), "Skill body of the gone session.");
    try {
      const a = await goneAgent(bob);
      void a.mgr.sendMessage(a.id, `/${name}`, "tester").catch(() => {});
      await a.answered("Skill body of the gone session.");

      expect(a.seen).toEqual(RELEASED_BUSY);
      expect(sendsOf(a.gone(), "Skill body of the gone session.")).toBe(1);
      expect(a.fresh().length).toBe(1);
      expect(sendsOf(a.fresh(), "Skill body of the gone session.")).toBe(1);
      expect(userMessages(a.mgr, a.id, `/${name}`)).toBe(1);
    } finally {
      removeStateDir(dir);
    }
  });

  // The brief needs the old conversation, so the handoff fails; the agent
  // must not stay busy with it.
  // MUTANT: startFreshAfterError changes only "error".
  it("answers the next message after a refused handoff brief", async () => {
    const a = await goneAgent(alice);
    void a.mgr.sendMessage(a.id, "/handoff", "tester").catch(() => {});
    await waitUntil(() => a.seen.length === 1, "the brief was refused");
    await settle();
    enqueue(a.mgr, a.id, "hello");
    await a.answered("hello");

    expect(a.seen).toEqual(RELEASED_BUSY);
    expect(a.fresh().length).toBe(1);
    expect(sendsOf(a.fresh(), "hello")).toBe(1);
  });

  // A cancel between the stream's end and the send's throw. The stream's end
  // already rejected the turn, so the cancel shows only in the cancel token.
  type Cancel = "new conversation" | "stop" | "send now";
  async function cancelledInGap(how: "ended" | "dead", cancel: Cancel) {
    let cancels = 0;
    const a = await goneAgent(
      alice,
      () => {
        // The first throw only: a cancel at each retry would never end.
        if (cancels++ > 0) return;
        if (cancel === "new conversation") void a.mgr.newConversation(a.id);
        else if (cancel === "stop") void a.mgr.abort(a.id);
        else expect(a.mgr.sendNow(a.id, "member_send_now").ok).toBe(true);
      },
      how,
    );
    return a;
  }
  const state = (a: { mgr: Manager; id: string }) =>
    a.mgr.getAgent(a.id)?.state;

  // The delay of the failed-turn recovery never ends here (heldClock), so
  // only the cancel's own flush can deliver the message.
  // MUTANT: runAgentTurn's catch reads the cancel only from the turn's
  // rejection (gone: the queue is held; dead: the agent stays in error).
  for (const c of [
    { how: "ended", cancel: "new conversation", to: "fresh" },
    { how: "dead", cancel: "new conversation", to: "fresh" },
    { how: "dead", cancel: "stop", to: "resumed" },
    { how: "dead", cancel: "send now", to: "resumed" },
  ] as const)
    it(`delivers the queued message after a ${c.cancel} before the send throws (${c.how === "ended" ? "gone conversation" : "dead process"})`, async () => {
      const a = await cancelledInGap(c.how, c.cancel);
      enqueue(a.mgr, a.id, "hello");
      await waitUntil(
        () => sendsOf(a.fake.sessions.slice(1), "hello") > 0,
        "a later session got the message",
      );
      await waitUntil(
        () => state(a) === "waiting_for_response",
        "its turn ended",
      );
      await settle();

      expect(a.seen).toEqual(RELEASED_BUSY);
      expect(a.fake.sessions.map((s) => s.isResume)).toEqual([
        true,
        c.to === "resumed",
      ]);
      expect(sendsOf(a.fake.sessions.slice(1), "hello")).toBe(1);
      expect(state(a)).toBe("waiting_for_response");
    });

  // A Stop ends a direct send for good, also when the process was already
  // gone. MUTANT: the same as above (gone: the stopped message is sent to a
  // new conversation; dead: the stopped agent shows an error).
  for (const how of ["ended", "dead"] as const)
    it(`does not send a direct message that a stop ended before the send throws (${how === "ended" ? "gone conversation" : "dead process"})`, async () => {
      const a = await cancelledInGap(how, "stop");
      await a.mgr.sendMessage(a.id, "hello", "tester").catch(() => {});
      await settle();
      expect(a.seen).toEqual(RELEASED_BUSY);
      expect(state(a)).toBe("waiting_for_response");

      enqueue(a.mgr, a.id, "second");
      await waitUntil(
        () => sendsOf(a.fake.sessions.slice(1), "second") > 0,
        "a later session got the next message",
      );
      await settle();
      expect(sendsOf(a.fake.sessions.slice(1), "hello")).toBe(0);
    });

  // MUTANT: the stream end's own token bump counts as a cancel (the death
  // reads as a swap: no error, and the queue is sent again at once).
  it("still fails the turn when the process died and nothing cancelled it", async () => {
    const a = await goneAgent(alice, undefined, "dead");
    enqueue(a.mgr, a.id, "hello");
    await waitUntil(() => a.seen.length === 1, "the send was refused");
    await settle();
    expect(state(a)).toBe("error");
    expect(a.fake.sessions.length).toBe(1);

    a.runAll();
    await waitUntil(
      () => sendsOf(a.fake.sessions.slice(1), "hello") === 1,
      "the recovery delivered the message",
    );
  });
});
