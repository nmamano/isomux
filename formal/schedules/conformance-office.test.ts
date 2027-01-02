// The conformance blocks of Messages.tla and Runs.tla against the server,
// part 2: the facts that need an office or an agent manager.
//
// KILLED_SENDER_PACK: the pack fit of a scheduled message's sender at the
// enqueue, while the sender lives and after its kill.
// RECHECK_AFTER_AWAIT, the "target" path: deliverCronjobToAgent checks the
// maker's limits again after it awaits prepareEnqueue.
// RESUME_ORDER: fireLimitResume checks the skip, sends, then clears.
// RESUME_DEDUPE_KEY: the key the queue keeps for the resume.
// RESUME_RETRY_STATUSES: the enqueue answers that keep the resume.

import { afterAll, afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { OfficeState } from "../../shared/office-state.ts";
import type { AgentInfo, RoomWire } from "../../shared/types.ts";
import {
  createAgentManager,
  type LimitResumeClock,
} from "../../server/agent-manager.ts";
import { STATE_ROOT } from "../../server/config.ts";
import {
  LIMIT_RESUME_DELAY_MS,
  LIMIT_RESUME_TEXT,
} from "../../server/limit-resume.ts";
import { loadAgents } from "../../server/persistence.ts";
import { getUserByName } from "../../server/users.ts";
import { FakeBackend } from "../../server/test-support/fake-backend.ts";
import {
  startTestServer,
  type TestServer,
} from "../../server/test-support/harness.ts";
import { resetStateRoot } from "../../server/test-support/temp-state.ts";
import { parseConformanceBlock, type TlaValue } from "../tla-literal.ts";

function block(spec: string): (name: string) => TlaValue {
  const defs = parseConformanceBlock(
    readFileSync(join(import.meta.dir, spec), "utf8"),
  );
  return (name) => {
    const value = defs.get(name);
    if (!value) throw new Error(`${name} is not in the block of ${spec}`);
    return value;
  };
}
const messagesDef = block("Messages.tla");
const runsDef = block("Runs.tla");

function str(v: TlaValue, name: string): string {
  if (v.kind !== "string") throw new Error(`${name} is not a string`);
  return v.value;
}
function strings(v: TlaValue, name: string): string[] {
  if (v.kind !== "set") throw new Error(`${name} is not a set`);
  return v.items.map((item, i) => {
    if (item.kind !== "string")
      throw new Error(`${name}[${i}] is not a string`);
    return item.value;
  });
}

function numbers(v: TlaValue, name: string): number[] {
  if (v.kind !== "set") throw new Error(`${name} is not a set`);
  return v.items
    .map((item, i) => {
      if (item.kind !== "number")
        throw new Error(`${name}[${i}] is not a number`);
      return item.value;
    })
    .sort((x, y) => x - y);
}

async function waitUntil(pred: () => boolean, label: string) {
  const deadline = Date.now() + 3_000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await Bun.sleep(10);
  }
}

// --- An office --------------------------------------------------------------

let server: TestServer | null = null;
const folders: string[] = [];
afterEach(async () => {
  await server?.stop();
  server = null;
  for (const dir of folders.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

// Morgan owns the office. Each agent works in its own folder.
async function office() {
  const srv = await startTestServer({
    fakeBackend: new FakeBackend({
      storedSessionState: "durable",
      session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
    }),
  });
  server = srv;
  const owner = await srv.seedOwner("Morgan");
  const userId = getUserByName(owner.username)!.id;
  const room = srv.agentManager.getRooms()[0].id;
  async function spawn(
    name: string,
    manager = { username: owner.username, userId },
  ): Promise<AgentInfo> {
    const cwd = mkdtempSync(join(tmpdir(), "formal-schedules-office-"));
    folders.push(cwd);
    const agent = await srv.agentManager.spawn(
      name,
      cwd,
      "default",
      undefined,
      undefined,
      room,
      undefined,
      undefined,
      undefined,
      manager.username,
      "claude",
      undefined,
      manager.userId,
    );
    if (!agent) throw new Error(`spawn failed: ${name}`);
    return agent;
  }
  // The member's access slider.
  async function setAccess(agent: AgentInfo, access: "office" | "standard") {
    const res = await srv.http(`/api/agents/${agent.id}/access`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ access }),
      rawSessionId: owner.rawSessionId,
    });
    expect({ agent: agent.name, status: res.status }).toEqual({
      agent: agent.name,
      status: 200,
    });
  }
  return { srv, owner, userId, room, spawn, setAccess };
}

describe("Messages conformance: the office", () => {
  // The tick enqueues a scheduled message as its sender's
  // (scheduled-messages.ts tick). A sender below Standard may not write first
  // to a receiver at Standard in a room that its manager does not reach:
  // refused while it lives, and after its kill by its
  // limits when it was killed (task 9bfc25df). MUTANT: agentSendDoesNotFit
  // gives a sender with no live token no pack (dies: "none").
  it("KILLED_SENDER_PACK: a killed sender's scheduled message is held to its kill-time limits", async () => {
    const o = await office();
    // Mia has no room grant.
    const { username } = await o.srv.seedMember("Mia");
    const sender = await o.spawn("Triage", {
      username,
      userId: getUserByName(username)!.id,
    });
    await o.setAccess(sender, "office");
    const receiver = await o.spawn("Target");
    const fire = () =>
      o.srv.agentManager.enqueueMessage(receiver.id, {
        sender: {
          kind: "agent",
          agentId: sender.id,
          agentName: sender.name,
          roomName: "Room",
        },
        text: "later",
        scheduledFor: Date.now() - 1_000,
      });
    // The enabling condition: while the sender lives, the rule refuses it.
    expect(fire()).toMatchObject({ ok: false, status: 403 });
    await o.srv.agentManager.kill(sender.id);
    expect(o.srv.agentManager.getAgent(sender.id)).toBeFalsy();
    const killed = fire();
    const measured = killed.ok
      ? "none"
      : killed.status === 403
        ? "killTime"
        : `refused ${killed.status}`;
    expect(measured).toBe(
      str(messagesDef("KILLED_SENDER_PACK"), "KILLED_SENDER_PACK"),
    );
  });
});

describe("Runs conformance: the office", () => {
  // RECHECK_AFTER_AWAIT, the send of a job with a target agent: the run
  // start checked the maker's limits; inside the await of prepareEnqueue
  // the member moves the maker below Standard; the send is refused with the
  // limit's reason, and no message goes out. MUTANT: deliverCronjobToAgent
  // with no recheck after the await (dies: "target" is not measured).
  it("RECHECK_AFTER_AWAIT: the send of a target job is refused after a demotion inside its await", async () => {
    const o = await office();
    const maker = await o.spawn("Maker");
    const receiver = await o.spawn("Receiver");
    const job = o.srv.cronjobManager.addCronjob({
      name: "Ping",
      schedule: { type: "interval", minutes: 60 },
      prompt: "ping the receiver",
      cwd: o.srv.workDir,
      agentType: "claude",
      username: o.owner.username,
      userId: o.userId,
      roomId: o.room,
      createdByAgentId: maker.id,
      target: { kind: "agent", agentId: receiver.id },
    });
    const prepare = o.srv.agentManager.prepareEnqueue.bind(o.srv.agentManager);
    let demoted = 0;
    const spy = spyOn(o.srv.agentManager, "prepareEnqueue").mockImplementation(
      async (agentId: string) => {
        if (demoted++ === 0) await o.setAccess(maker, "office");
        return prepare(agentId);
      },
    );
    const received = () =>
      o.srv.agentManager
        .getAgentLogs(receiver.id)
        .some((e) => JSON.stringify(e).includes("ping the receiver"));
    try {
      const run = o.srv.cronjobManager.runCronjobNow(job.id, "Morgan")!;
      // The enabling condition: the start passed the check (the maker was
      // at Standard), and the await ran with the demotion.
      expect(run.status).toBe("running");
      await waitUntil(
        () =>
          o.srv.cronjobManager.findRun(job.id, run.id)?.status !== "running",
        "the send ends",
      );
      expect(demoted).toBe(1);
      const first = o.srv.cronjobManager.findRun(job.id, run.id);
      const keyOf = (r: typeof first) =>
        (r?.errorReasonMessage?.[0] as { key?: string } | undefined)?.key;

      // The enabling condition: after the demotion, a run is refused at its
      // start, with the limit's reason.
      const next = o.srv.cronjobManager.runCronjobNow(job.id, "Morgan")!;
      expect(next.status).toBe("failed");
      expect(keyOf(next)).toBe("systemEntries.scheduleRun.limit.access");

      // Refused: failed with the same reason as a refusal at the start, and
      // nothing delivered.
      const refused =
        !received() &&
        first?.status === "failed" &&
        keyOf(first) === keyOf(next)
          ? ["target"]
          : [];
      expect(refused).toEqual(
        strings(runsDef("RECHECK_AFTER_AWAIT"), "RECHECK_AFTER_AWAIT").filter(
          (s) => s === "target",
        ),
      );
    } finally {
      spy.mockRestore();
    }
  });
});

// --- An agent manager with a fake clock (the resume after a usage limit) ----

const HOUR = 60 * 60 * 1000;
const rooms: RoomWire[] = [
  { id: "room-a", name: "room-a", prompt: null, canCloseWhenEmpty: false },
];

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
      const end = now + ms;
      for (;;) {
        const next = timers
          .filter((t) => !t.done && t.at <= end)
          .sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        now = next.at;
        next.done = true;
        next.fn();
        await Bun.sleep(0);
      }
      now = end;
    },
  };
  return clock;
}

const persistedAt = (id: string) =>
  loadAgents()
    .flatMap((r) => r.agents)
    .find((a) => a.id === id)?.limitResumeAt;

// An agent whose member turn a usage limit stopped. `atAccept` holds what
// agents.json said when the queue accepted the resume (the agent_updated
// event of the accept comes inside enqueueMessage, after its queue write).
async function stoppedAgent() {
  const fake = new FakeBackend();
  const clock = fakeClock();
  const atAccept: (number | undefined | "none")[] = [];
  let id = "";
  const mgr = createAgentManager({
    resolveBackend: () => fake,
    officeState: new OfficeState({ rooms }),
    initialRooms: [],
    eventSink: (e) => {
      const ev = e as {
        type?: string;
        agentId?: string;
        changes?: { queue?: { text?: string }[] };
      };
      if (
        ev.type === "agent_updated" &&
        ev.agentId === id &&
        ev.changes?.queue?.some((q) => q.text?.includes(LIMIT_RESUME_TEXT))
      )
        atAccept.push(persistedAt(id) ?? "none");
    },
    limitResumeClock: clock,
  });
  mgr.configureAgentTurnDeps();
  const info = await mgr.spawn(
    "Receiver",
    STATE_ROOT,
    "default",
    undefined,
    undefined,
    "room-a",
    undefined,
    undefined,
    undefined,
    undefined,
    "claude",
  );
  if (!info) throw new Error("spawn returned null");
  id = info.id;
  void mgr.sendMessage(id, "work");
  await waitUntil(
    () => mgr.getAgent(id)?.state === "thinking",
    "member turn running",
  );
  const s = fake.sessionForAgent(id)!;
  const reset = clock.now() + 5 * HOUR;
  s.push({ kind: "usage_limit_stop", resetsAtMs: reset });
  s.completeTurn();
  await waitUntil(
    () => mgr.getAgent(id)?.state === "waiting_for_response",
    "stopped turn at rest",
  );
  const resumes = () =>
    fake.sessions
      .flatMap((x) => x.sent.map((m) => m.text))
      .filter((t) => t.includes(LIMIT_RESUME_TEXT)).length;
  const toResume = () =>
    clock.advance(reset + LIMIT_RESUME_DELAY_MS - clock.now());
  return {
    id,
    fake,
    atAccept,
    resumes,
    toResume,
    advance: (ms: number) => clock.advance(ms),
    dueAt: reset + LIMIT_RESUME_DELAY_MS,
  };
}

describe("Messages conformance: the resume after a usage limit", () => {
  afterEach(() => resetStateRoot(STATE_ROOT));
  afterAll(() => resetStateRoot(STATE_ROOT));

  // The resume is cleared after the queue accepted it: a crash or a failed
  // save between the two fires it again after the restart, and the queue
  // drops that copy by its key (RESUME_DEDUPE_KEY; the restart itself:
  // limit-resume.test.ts). MUTANT: dropLimitResume before enqueueMessage
  // (dies: the file no longer holds the resume at the accept).
  it("RESUME_ORDER and RESUME_DEDUPE_KEY: the resume is still on disk when the queue accepts it, under a key of its agent and due time", async () => {
    resetStateRoot(STATE_ROOT);
    const a = await stoppedAgent();
    // The enabling condition: the resume is armed on disk.
    expect(persistedAt(a.id)).toBe(a.dueAt);
    await a.toResume();
    await waitUntil(() => a.resumes() === 1, "resume sent");
    expect(a.atAccept.length).toBeGreaterThanOrEqual(1);
    const order = a.atAccept[0] === "none" ? "dropThenSend" : "skipSendDrop";
    expect(order).toBe(str(messagesDef("RESUME_ORDER"), "RESUME_ORDER"));
    // The clear is saved after the accept.
    await waitUntil(() => persistedAt(a.id) === undefined, "resume cleared");

    const keys =
      (
        JSON.parse(
          readFileSync(join(STATE_ROOT, "message-queues.json"), "utf8"),
        ) as Record<string, { dedupe?: Record<string, number> }>
      )[a.id]?.dedupe ?? {};
    const expiry = keys[`limit-resume:${a.id}:${a.dueAt}`];
    // Kept for 24 h, as long as a restart may fire the resume again.
    const measured =
      expiry !== undefined && expiry > Date.now() + 23 * HOUR
        ? "dueAt"
        : "none";
    expect(measured).toBe(
      str(messagesDef("RESUME_DEDUPE_KEY"), "RESUME_DEDUPE_KEY"),
    );
  });

  // A queue write that fails (500) keeps the resume, and it goes out once
  // the disk works. Only 500 is reachable at a due resume: the skip check
  // runs first, so a stopped, busy or queued agent never reaches the
  // enqueue. A failed write is a directory where the atomic write puts its
  // temp file. MUTANT: drop whatever the enqueue answered (dies: the file
  // loses the resume, set {}).
  it("RESUME_RETRY_STATUSES: a resume whose queue write fails is kept, and sent once the disk works", async () => {
    resetStateRoot(STATE_ROOT);
    const a = await stoppedAgent();
    expect(persistedAt(a.id)).toBe(a.dueAt);
    const tmp = join(STATE_ROOT, "message-queues.json.tmp");
    mkdirSync(tmp, { recursive: true });
    let atFailure: [number, number | undefined];
    try {
      await a.toResume();
      await Bun.sleep(20);
      atFailure = [a.resumes(), persistedAt(a.id)];
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
    expect(atFailure).toEqual([0, a.dueAt]);
    await a.advance(5 * 60_000);
    await waitUntil(() => a.resumes() === 1, "resume sent after the retry");
    await waitUntil(() => persistedAt(a.id) === undefined, "resume cleared");
    const kept = atFailure[1] === a.dueAt ? [500] : [];
    expect(kept).toEqual(
      numbers(messagesDef("RESUME_RETRY_STATUSES"), "RESUME_RETRY_STATUSES"),
    );
  });
});
