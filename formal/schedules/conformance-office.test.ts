// The conformance blocks of Messages.tla and Runs.tla against the server,
// part 2: the facts that need an office or an agent manager.
//
// KILLED_SENDER_PACK: the pack fit of a scheduled message's sender at the
// enqueue, while the sender lives and after its kill.
// RECHECK_AFTER_AWAIT, the "target" path: deliverCronjobToAgent checks the
// maker's limits again after it awaits prepareEnqueue.
// RESUME_ORDER: fireLimitResume saves the cleared resume before it sends.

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
  async function spawn(name: string): Promise<AgentInfo> {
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
      owner.username,
      "claude",
      undefined,
      userId,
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
  // Gap killedSenderUnfit. The tick enqueues a scheduled message as its
  // sender's (scheduled-messages.ts tick). A sender below Standard does not
  // fit a receiver at Standard: refused while it lives. MUTANT (= a fix):
  // agentSendDoesNotFit reads a killed sender's kill-time limits, or refuses
  // a sender with no live token (dies: "killTime").
  it("KILLED_SENDER_PACK: a killed sender's scheduled message is enqueued with no pack", async () => {
    const o = await office();
    const sender = await o.spawn("Triage");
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
    // The enabling condition: while the sender lives, the pack refuses it.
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
    dueAt: reset + LIMIT_RESUME_DELAY_MS,
  };
}

describe("Messages conformance: the resume after a usage limit", () => {
  afterEach(() => resetStateRoot(STATE_ROOT));
  afterAll(() => resetStateRoot(STATE_ROOT));

  // MUTANT: fireLimitResume calls dropLimitResume after enqueueMessage
  // (dies: the file still holds the resume at the accept).
  it("RESUME_ORDER: the cleared resume is on disk before the queue accepts it", async () => {
    resetStateRoot(STATE_ROOT);
    const a = await stoppedAgent();
    // The enabling condition: the resume is armed on disk.
    expect(persistedAt(a.id)).toBe(a.dueAt);
    await a.toResume();
    await waitUntil(() => a.resumes() === 1, "resume sent");
    expect(a.atAccept.length).toBeGreaterThanOrEqual(1);
    const order = a.atAccept[0] === "none" ? "dropThenSend" : "sendThenDrop";
    expect(order).toBe(str(messagesDef("RESUME_ORDER"), "RESUME_ORDER"));
  });

  // Gap resumeFailedSave: the save of the cleared resume is best-effort
  // (saveAgents catches), and the resume goes out; agents.json keeps it, so
  // a restart arms it again. MUTANT: saveAgents without its catch (dies:
  // no resume sent).
  it("a failed save of the cleared resume does not stop its send, and the file keeps it", async () => {
    resetStateRoot(STATE_ROOT);
    const a = await stoppedAgent();
    expect(persistedAt(a.id)).toBe(a.dueAt);
    const tmp = join(STATE_ROOT, "agents.json.tmp");
    mkdirSync(tmp, { recursive: true });
    try {
      await a.toResume();
      await waitUntil(() => a.resumes() === 1, "resume sent");
      expect(persistedAt(a.id)).toBe(a.dueAt);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
