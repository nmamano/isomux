// What the chat entry of a member's typed command tells the page (task
// 946a5301): metadata.clientMessageId, the send that it shows, and
// metadata.starts, what it starts. A call reads both to know whose turn runs
// (ui/voice-call/call-commands.test.ts).
//
// Seam: the DI manager with FakeBackend. The entries and the agent's states
// are the frames that a page gets.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { STATE_ROOT } from "../config.ts";
import { commands } from "../commands.ts";
import { createAgentManager } from "../agent-manager.ts";
import type { EventHandler } from "../internal-types.ts";
import { OfficeState } from "../../shared/office-state.ts";
import type {
  AgentInfo,
  LogEntry,
  RoomWire,
  UserEntryStarts,
} from "../../shared/types.ts";
import {
  FakeBackend,
  type FakeSession,
  type FakeSessionConfig,
} from "./fake-backend.ts";
import { resetStateRoot } from "./temp-state.ts";

const ROOM: RoomWire = {
  id: "room-a",
  name: "room-a",
  prompt: null,
  canCloseWhenEmpty: false,
};
const MEMBER = "Ann";
const SKILL = "/loose-ends";
const NATIVE = "/simplify";

const fakes: FakeBackend[] = [];
beforeEach(() => resetStateRoot(STATE_ROOT));
afterEach(() => {
  for (const fake of fakes.splice(0))
    for (const session of fake.sessions) session.close();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await sleep(2);
  }
}

function office(session: FakeSessionConfig = {}) {
  const fake = new FakeBackend({
    storedSessionState: "durable",
    planMode: true,
    session,
  });
  fakes.push(fake);
  const logs: LogEntry[] = [];
  const states: string[] = [];
  const sink: EventHandler = (e) => {
    const ev = e as {
      type?: string;
      entry?: LogEntry;
      changes?: Partial<AgentInfo>;
    };
    if (ev.type === "log_entry" && ev.entry) logs.push(ev.entry);
    if (ev.type === "agent_updated" && ev.changes?.state)
      states.push(ev.changes.state);
  };
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({ rooms: [ROOM] }),
    initialRooms: [],
    eventSink: sink,
  });
  mgr.configureAgentTurnDeps();
  let sends = 0;
  let agents = 0;
  const o = {
    mgr,
    fake,
    logs,
    states,
    async spawn(agentType: AgentInfo["agentType"] = "claude", model?: string) {
      const info = await mgr.spawn(
        `Agent ${++agents}`,
        STATE_ROOT,
        "default",
        undefined,
        undefined,
        ROOM.id,
        undefined,
        model,
        undefined,
        undefined,
        agentType,
      );
      if (!info) throw new Error("spawn failed");
      await mgr.editAgent(info.id, { autoHandoff: false });
      return info.id;
    },
    state: (id: string) => mgr.getAgent(id)?.state,
    queue: (id: string) =>
      mgr.getAllAgents().find((a) => a.id === id)?.queue ?? [],
    session: (id: string): FakeSession => fake.sessionForAgent(id)!,
    // Sends it, and waits until the office has taken or refused it. The turn
    // that it starts goes on.
    async send(id: string, text: string, files?: string[]) {
      const clientMessageId = `attempt-${++sends}`;
      const { promise, resolve } = Promise.withResolvers<boolean>();
      const done = mgr.sendMessage(
        id,
        text,
        MEMBER,
        undefined,
        files?.map((name) => ({
          filename: name,
          originalName: name,
          mediaType: "text/plain",
          size: 1,
        })),
        { clientMessageId, onAccepted: (r) => resolve(r.ok) },
      );
      return { clientMessageId, taken: await promise, done };
    },
    // The entries that show `text`: what each tells the page.
    shown: (text: string) =>
      logs
        .filter((e) => e.kind === "user_message" && e.content === text)
        .map((e) => ({
          id: e.metadata?.clientMessageId,
          starts: e.metadata?.starts,
        })),
    // A turn that runs until the test ends it.
    async works(id: string): Promise<FakeSession> {
      await o.send(id, "work");
      await waitUntil(
        () =>
          o.state(id) === "thinking" &&
          (fake.sessionForAgent(id)?.sent.length ?? 0) > 0,
        "a turn runs",
      );
      return o.session(id);
    },
    async rests(id: string) {
      const session = await o.works(id);
      session.completeTurn({ text: "done" });
      await waitUntil(() => o.state(id) === "waiting_for_response", "at rest");
      return session;
    },
  };
  return o;
}
type Office = ReturnType<typeof office>;

// Answers of the office itself. /handoff starts a note, /clear ends the turn
// that it is typed in, and the schedules need an office (queue.test.ts).
const ANSWERED = Object.entries(commands)
  .filter(
    ([, c]) =>
      c.supported &&
      c.handler &&
      !["handoff", "isomuxCronjobSystemPrompt"].includes(c.handler),
  )
  .map(([name]) => `/${name}`);
// Not run: an unknown name, one that Isomux does not support, and one with a
// file that takes none.
const REFUSED: [string, string[]?][] = [
  ["/no-such-command"],
  [`/${Object.entries(commands).find(([, c]) => !c.supported)![0]}`],
  ["/help me", ["a.txt"]],
];

async function answered(o: Office, id: string, text: string, files?: string[]) {
  const { clientMessageId, done } = await o.send(id, text, files);
  await done;
  expect({ text, shown: o.shown(text) }).toEqual({
    text,
    shown: [{ id: clientMessageId, starts: "nothing" }],
  });
  // A picker that stays open would take the next command as its answer.
  if (o.mgr.getAgent(id)?.pendingPrompt) await o.send(id, "cancel");
}

describe("a command that the office answers starts nothing", () => {
  it("on an agent at rest, and a refused one too", async () => {
    const o = office();
    const id = await o.spawn();
    for (const text of ANSWERED) {
      await o.rests(id);
      await answered(o, id, text);
      if (o.state(id) === "thinking") o.session(id).completeTurn();
    }
    for (const [text, files] of REFUSED) await answered(o, id, text, files);
    const codex = await o.spawn("codex");
    await answered(o, codex, NATIVE);
    // Nothing to hand off.
    await answered(o, await o.spawn(), "/handoff");
  });

  it("in a turn, which goes on: the agent never looks at rest before its end", async () => {
    const o = office();
    const id = await o.spawn();
    const inTurn = [
      ...ANSWERED.filter((text) => commands[text.slice(1)].handler !== "clear"),
      "/handoff",
    ];
    const picked: string[] = [];
    for (const text of inTurn) {
      const session = await o.works(id);
      o.states.length = 0;
      const { clientMessageId, done } = await o.send(id, text);
      await done;
      expect({
        text,
        shown: o.shown(text),
        rested: o.states.filter((state) => state !== "thinking"),
      }).toEqual({
        text,
        shown: [{ id: clientMessageId, starts: "nothing" }],
        rested: [],
      });
      // The pick of what the agent uses already changes nothing.
      const picker = o.mgr.getPendingInteractions()[0];
      if (picker) {
        picked.push(text);
        const { modelFamily, effort } = o.mgr.getAgent(id)!;
        const at = picker.choices.findIndex(({ value }) =>
          [modelFamily, effort].includes(value as never),
        );
        await (
          await o.send(id, `${at + 1}`)
        ).done;
        expect({ text, state: o.state(id) }).toEqual({
          text,
          state: "thinking",
        });
      }
      expect({ text, same: o.session(id) === session }).toEqual({
        text,
        same: true,
      });
      session.completeTurn({ text: "done" });
      // The note's turn comes next.
      if (text !== "/handoff")
        await waitUntil(() => o.state(id) !== "thinking", text);
    }
    expect(picked.toSorted()).toEqual(["/effort", "/model"]);
  });
});

describe("an answer to a prompt or a picker starts nothing", () => {
  it("in /model, /effort and /resume", async () => {
    for (const picker of ["model", "effort", "resume"] as const) {
      const o = office();
      const id = await o.spawn();
      await o.rests(id);
      // An older conversation for /resume to offer.
      await (
        await o.send(id, "/clear")
      ).done;
      await o.rests(id);
      await (
        await o.send(id, `/${picker}`)
      ).done;
      expect(o.mgr.getAgent(id)?.pendingPrompt).toBe(picker);
      const { clientMessageId, done } = await o.send(id, "1");
      await done;
      expect({ picker, shown: o.shown("1") }).toEqual({
        picker,
        shown: [{ id: clientMessageId, starts: "nothing" }],
      });
    }
  });

  it("at a permission prompt", async () => {
    const o = office();
    const id = await o.spawn();
    const session = await o.works(id);
    session.push({
      kind: "approval_request",
      approvalId: "ap-1",
      toolName: "Bash",
      input: { command: "ls" },
      title: "Use Bash",
    });
    await waitUntil(
      () => o.mgr.getAgent(id)?.pendingPrompt === "permission",
      "a permission prompt",
    );
    const { clientMessageId, done } = await o.send(id, "no, use rg");
    await done;
    expect(session.approvals).toHaveLength(1);
    expect(o.shown("no, use rg")).toEqual([
      { id: clientMessageId, starts: "nothing" },
    ]);
  });
});

describe("a command that the agent answers names its send", () => {
  // What is typed, and what its entry says that it starts.
  const RUNS: [string, UserEntryStarts | undefined][] = [
    [SKILL, undefined],
    ["/plan the party", undefined],
    [NATIVE, "engineCommand"],
  ];

  it("at once, and from the queue of an agent that works", async () => {
    for (const [text, starts] of RUNS)
      for (const busy of [false, true]) {
        const o = office();
        const id = await o.spawn();
        const first = busy ? await o.works(id) : null;
        const { clientMessageId } = await o.send(id, text);
        if (first) {
          await waitUntil(() => o.queue(id).length > 0, `${text} is queued`);
          expect(o.queue(id).map((m) => m.clientMessageId)).toEqual([
            clientMessageId,
          ]);
          first.completeTurn({ text: "done" });
        }
        await waitUntil(() => o.shown(text).length > 0, `${text} is shown`);
        expect({ text, busy, shown: o.shown(text) }).toEqual({
          text,
          busy,
          shown: [{ id: clientMessageId, starts }],
        });
      }
  });

  // The new conversation empties the chat, so the entry is written again.
  it("again after a new conversation cut it before the engine took it", async () => {
    for (const [text, starts] of RUNS) {
      const o = office({ manualSend: true });
      const id = await o.spawn();
      const { clientMessageId } = await o.send(id, text);
      await waitUntil(
        () => (o.session(id)?.sent.length ?? 0) > 0,
        `${text} goes out`,
      );
      const cold = o.session(id);
      await o.mgr.newConversation(id);
      cold.failSends(new Error("session is closed"));
      await waitUntil(
        () => o.session(id) !== cold && o.session(id).sent.length > 0,
        `${text} goes out again`,
      );
      o.session(id).releaseSends();
      await waitUntil(() => o.shown(text).length === 2, "shown again");
      const shown = { id: clientMessageId, starts };
      expect({ text, shown: o.shown(text) }).toEqual({
        text,
        shown: [shown, shown],
      });
    }
  });

  // No turn comes that the page could take for the member's.
  it("and starts nothing when no session starts for it", async () => {
    for (const [text] of RUNS) {
      const o = office();
      const id = await o.spawn();
      o.fake.createSession = () => {
        throw new Error("no start");
      };
      const { clientMessageId, done } = await o.send(id, text);
      await done;
      expect({
        text,
        state: o.state(id),
        worked: o.states.includes("thinking"),
        shown: o.shown(text),
      }).toEqual({
        text,
        state: "error",
        worked: false,
        shown: [{ id: clientMessageId, starts: "nothing" }],
      });
      // An answer of the office takes the agent out of that state.
      await answered(o, id, "/help");
      expect(o.state(id)).toBe("waiting_for_response");
    }
  });

  it("and starts nothing on an agent with no model", async () => {
    const o = office();
    // As the OpenCode adapter, whose list has no model that it can use.
    Object.assign(o.fake, { requiresModel: true });
    o.mgr.setOpenCodeModelLister(() => Promise.resolve([]));
    const id = await o.spawn("opencode", "");
    const { clientMessageId, done } = await o.send(id, SKILL);
    await done;
    expect({
      state: o.state(id),
      worked: o.states.includes("thinking"),
      shown: o.shown(SKILL),
    }).toEqual({
      state: "error",
      worked: false,
      shown: [{ id: clientMessageId, starts: "nothing" }],
    });
  });

  it("when another agent sent it, with no send of a member", async () => {
    const o = office();
    const id = await o.spawn();
    const ran = o.mgr.runCommand(id, NATIVE, {
      kind: "agent",
      agentId: await o.spawn(),
      agentName: "Sender",
      roomName: ROOM.name,
    });
    await waitUntil(() => o.shown(NATIVE).length > 0, "shown");
    expect(o.shown(NATIVE)).toEqual([
      { id: undefined, starts: "engineCommand" },
    ]);
    o.session(id).completeTurn({ text: "done" });
    expect(await ran).toMatchObject({ ok: true });
  });
});

describe("/handoff of a member", () => {
  it("on an agent at rest starts its note", async () => {
    const o = office();
    const id = await o.spawn();
    await o.rests(id);
    const { clientMessageId } = await o.send(id, "/handoff keep the list");
    expect(o.shown("/handoff keep the list")).toEqual([
      { id: clientMessageId, starts: "handoffNote" },
    ]);
  });
});
