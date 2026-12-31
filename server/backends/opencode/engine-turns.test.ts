// OpenCode's turns of its own (task be6635ff). Since 2.3.0 a subagent always
// runs in the background (upstream #63382), and background work that ends
// (a subagent going idle, a background shell, a media or Code Mode job) is a
// synthetic inbox item that wakes the agent's session: OpenCode then runs an
// execution that Isomux did not send (core/src/session/synthetic.ts). Nil's
// decision: such an execution shows as a turn of the engine's own
// (Backend.engineTurns), as Claude's background work does.
//
// 2.4.4 reports each background job on the bus (experimental.job.updated,
// schema/src/job.ts; owner = info.sessionID) and lists the running ones at
// GET /api/experimental/job. Interrupting the agent's session does not stop
// its children: POST /api/experimental/job/:id/cancel, or an interrupt of
// the child's own session, does.
//
// Seam: the BackendSession of createOpenCodeBackend over the fake OpenCode 2
// server (fake-opencode-v2.ts). The live case is in adapter.live.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import { createOpenCodeBackend } from "./adapter.ts";
import { drivenTurn } from "./driven-turn.ts";
import {
  fakeOpenCode,
  fakeSupervisor,
  framesOf,
  jobRow,
  jobUpdated,
  settleUntil,
  sse,
  type FakeTurn,
  type Frame,
} from "./fake-opencode-v2.ts";
import type { CreateSessionOptions, NormalizedEvent } from "../types.ts";
import { OPENCODE_TURN_HANDLE_PLACEHOLDER } from "./office-proxy-shared.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const SESSION = "ses_parent";
const CHILD = "ses_child";
const OTHER_CHILD = "ses_child_b";
const parent = framesOf(SESSION);
const child = framesOf(CHILD);

const opts: CreateSessionOptions = {
  agentId: "agent-opencode-engine-turns",
  cwd: "/work/repo",
  systemPrompt: "test",
  modelFamily: "provider/model",
  effort: "high",
  permissionMode: "default",
};

let clock = 50_000;
const raw = (type: string, data: Record<string, unknown>): Frame =>
  ({ id: `evt_raw_${++clock}`, created: clock, type, data }) as Frame;

// The agent's text of one step: a part shows when it ends.
const reply = (message: string, text: string) => [
  parent.stepStarted(message),
  parent.textDelta(message, text),
  parent.textEnded(message, text),
  parent.stepEnded(message),
];

// A subagent call as 2.4.4 makes it: the tool returns at once with the
// child's session id, and the child session is created under the agent's.
const subagentJob = (
  session: string,
  status: "running" | "completed" | "cancelled",
) =>
  jobRow(`job_${session}`, SESSION, status, {
    kind: "subagent",
    childSessionID: session,
    description: `helper ${session}`,
  });
const subagentCall = (message: string, call: string, session: string) => [
  ...parent.toolCalled(message, call, "subagent", {
    agent: "general",
    description: `helper ${session}`,
    prompt: "work",
  }),
  parent.created(session, `helper ${session}`),
  jobUpdated(subagentJob(session, "running")),
  parent.toolProgress(message, call, { sessionID: session }),
  parent.toolSuccess(
    message,
    call,
    `The subagent is working in the background (sessionID: ${session}).`,
  ),
];

// The owned turn: the agent starts `children` and says so.
const startingTurn = (children: string[] = [CHILD]): FakeTurn => ({
  frames: [
    parent.delivered("INBOX"),
    parent.stepStarted("msg_1"),
    ...children.flatMap((session, index) =>
      subagentCall("msg_1", `call_sub_${index}`, session),
    ),
    parent.stepEnded("msg_1"),
    ...reply("msg_2", "Started a helper."),
    parent.succeeded(),
  ] as Frame[],
  session: SESSION,
  inbox: "INBOX",
});

// A child's own run: its text is the child's, not the agent's.
const childRun = (): Frame[] =>
  [
    raw("session.execution.started", { sessionID: CHILD }),
    child.stepStarted("msg_c"),
    child.textDelta("msg_c", "CHILD-OWN-TEXT"),
    child.textEnded("msg_c", "CHILD-OWN-TEXT"),
    child.stepEnded("msg_c"),
    child.succeeded(),
    jobUpdated(subagentJob(CHILD, "completed")),
  ] as Frame[];

// The synthetic item that ends background work, and the start of the
// execution it wakes (2.4.4: enqueued, execution started, delivered).
const wakeStart = (inbox: string, source: "subagent" | "shell"): Frame[] => [
  raw("session.inbox.enqueued", {
    sessionID: SESSION,
    inboxID: inbox,
    item: {
      type: "synthetic",
      delivery: "steer",
      payload: {
        text: `<background-result kind="${source}" state="completed">\ndone\n</background-result>`,
        metadata: { source },
      },
    },
  }),
  raw("session.execution.started", { sessionID: SESSION }),
  parent.delivered(inbox) as Frame,
];

// A child's permission ask, as 2.1.4 recorded one (probe-subagent-permission).
const childAsk = (id: string): Frame =>
  raw("permission.asked", {
    id,
    sessionID: CHILD,
    action: "shell",
    resources: ["printf child > c.txt"],
    save: ["printf *"],
    source: { type: "tool", messageID: "msg_c", id: "call_c" },
  });
const asked = (events: NormalizedEvent[]) =>
  events.flatMap((event) =>
    event.kind === "approval_request" ? [event.approvalId] : [],
  );
const replied = (h: { fake: { replies: { session: string; id: string }[] } }) =>
  h.fake.replies.map((answer) => ({ session: answer.session, id: answer.id }));

// `running`: what GET /api/experimental/job lists, kept by each test as its
// frames start and end jobs.
function harness(
  turns: FakeTurn[],
  options: Partial<Parameters<typeof fakeOpenCode>[0]> = {},
) {
  const jobs: { running: Record<string, unknown>[] } = { running: [] };
  const fake = fakeOpenCode({
    sessionId: SESSION,
    turns,
    jobs: () => jobs.running,
    ...options,
  });
  cleanups.push(fake.restore);
  const lease = fakeSupervisor();
  const backend = createOpenCodeBackend({ supervisor: lease.supervisor });
  const session = backend.createSession(opts);
  cleanups.push(() => session.close());
  const events: NormalizedEvent[] = [];
  void (async () => {
    for await (const event of session.stream()) events.push(event);
  })();
  const completions = () =>
    events.filter((event) => event.kind === "turn_completed");
  return { fake, lease, backend, session, events, completions, jobs };
}

async function until(condition: () => boolean, ms = 1_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition() && Date.now() < deadline) await Bun.sleep(5);
}

// What the member reads, in order: the agent's text, the start of each
// turn of OpenCode's own and each turn's end; and the background list (by
// label; "none" when it empties).
const shown = (events: NormalizedEvent[]) =>
  events.flatMap((event) =>
    event.kind === "assistant_text"
      ? [`text:${event.text}`]
      : event.kind === "turn_started"
        ? ["start"]
        : event.kind === "turn_completed"
          ? [`end:${event.status}`]
          : [],
  );
const background = (events: NormalizedEvent[]) =>
  events.flatMap((event) =>
    event.kind === "background_tasks"
      ? [event.tasks.map((task) => task.label).join(",") || "none"]
      : [],
  );

// After the owned turn ends, the background work ends while the transport
// still reads the agent's session: the frames go out once it does.
async function afterOwnedTurn(h: ReturnType<typeof harness>) {
  await until(() => h.completions().length === 1);
  expect(h.completions()).toHaveLength(1);
  await until(() => h.fake.openStreams() > 0, 500);
}

// The sessions whose work a stop ended: an interrupt of the child's own
// session, or a cancel of its job, both stop it (U3).
function stopped(h: ReturnType<typeof harness>): Set<string> {
  const ended = new Set<string>();
  for (const request of h.fake.calls(
    "POST",
    /^\/api\/session\/[^/]+\/interrupt$/,
  ))
    ended.add(decodeURIComponent(request.path.split("/")[3]));
  for (const request of h.fake.calls(
    "POST",
    /^\/api\/experimental\/job\/[^/]+\/cancel$/,
  ))
    ended.add(
      decodeURIComponent(request.path.split("/")[4]).replace(/^job_/, ""),
    );
  return ended;
}

describe("OpenCode turns of its own", () => {
  it("declares Backend.engineTurns", () => {
    const { supervisor } = fakeSupervisor();
    // MUTANT: the flag left off, so the agent manager shows the desk idle.
    expect(createOpenCodeBackend({ supervisor }).engineTurns).toBe(true);
  });

  it("shows the execution a background subagent's end wakes as a turn of its own, after the owned turn", async () => {
    const h = harness([startingTurn()]);
    await h.session.send("start a helper");
    h.jobs.running = [subagentJob(CHILD, "running")];
    await afterOwnedTurn(h);
    h.jobs.running = [];
    h.fake.emit(
      ...childRun(),
      ...wakeStart("inb_wake", "subagent"),
      ...reply("msg_w", "Helper says 42."),
      parent.succeeded(),
    );
    await until(() => h.completions().length === 2);
    // MUTANT: the transport stops reading at the owned turn's end; no
    // turn_started before the woken turn's output.
    expect(shown(h.events)).toEqual([
      "text:Started a helper.",
      "end:completed",
      "start",
      "text:Helper says 42.",
      "end:completed",
    ]);
    // The desk lists the child while it works, and empties at its end.
    // MUTANT: no background_tasks from OpenCode.
    expect(background(h.events)).toEqual([`helper ${CHILD}`, "none"]);
    // With no work left the transport stops reading.
    // MUTANT: a reader left open after the last job.
    await until(() => h.fake.openStreams() === 0);
    expect(h.fake.openStreams()).toBe(0);
  });

  it("then runs the next owned turn as before, with each reply shown once", async () => {
    const h = harness([
      startingTurn(),
      {
        frames: [
          parent.delivered("INBOX"),
          ...reply("msg_3", "Second reply."),
          parent.succeeded(),
        ] as Frame[],
        session: SESSION,
        inbox: "INBOX",
      },
    ]);
    await h.session.send("start a helper");
    h.jobs.running = [subagentJob(CHILD, "running")];
    await afterOwnedTurn(h);
    h.jobs.running = [];
    h.fake.emit(
      jobUpdated(subagentJob(CHILD, "completed")),
      ...wakeStart("inb_wake", "subagent"),
      ...reply("msg_w", "Helper says 42."),
      parent.succeeded(),
    );
    await until(() => h.completions().length === 2);
    await h.session.send("next");
    await until(() => h.completions().length === 3);
    await settleUntil(() => false, 20);
    expect(shown(h.events)).toEqual([
      "text:Started a helper.",
      "end:completed",
      "start",
      "text:Helper says 42.",
      "end:completed",
      "text:Second reply.",
      "end:completed",
    ]);
  });

  // 2.4.4 also wakes the agent when a shell it moved to the background ends
  // (core/src/shell/result.ts): not only subagents.
  it("shows the execution a background shell's end wakes as a turn of its own", async () => {
    const shellJob = (status: "running" | "completed") =>
      jobRow("job_shell", SESSION, status, {
        kind: "shell",
        shellID: "shl_1",
        command: "sleep 5 && echo done",
      });
    const h = harness([
      {
        frames: [
          parent.delivered("INBOX"),
          parent.stepStarted("msg_1"),
          ...parent.toolCalled("msg_1", "call_sh", "shell", {
            command: "sleep 5 && echo done",
          }),
          jobUpdated(shellJob("running")),
          parent.backgroundSuccess("msg_1", "call_sh", "shl_1"),
          parent.stepEnded("msg_1"),
          ...reply("msg_2", "The build runs in the background."),
          parent.succeeded(),
        ] as Frame[],
        session: SESSION,
        inbox: "INBOX",
      },
    ]);
    await h.session.send("build it");
    h.jobs.running = [shellJob("running")];
    await afterOwnedTurn(h);
    h.jobs.running = [];
    h.fake.emit(
      jobUpdated(shellJob("completed")),
      ...wakeStart("inb_shell", "shell"),
      ...reply("msg_w", "The build passed."),
      parent.succeeded(),
    );
    await until(() => h.completions().length === 2);
    // MUTANT: an engine turn only for a subagent's result.
    expect(shown(h.events)).toEqual([
      "text:The build runs in the background.",
      "end:completed",
      "start",
      "text:The build passed.",
      "end:completed",
    ]);
  });

  // The read between turns stops at the execution's start and hands its
  // stream over with what it already read.
  it("takes the frames that came in one chunk with the wake's start", async () => {
    const h = harness([startingTurn()]);
    await h.session.send("start a helper");
    h.jobs.running = [subagentJob(CHILD, "running")];
    await afterOwnedTurn(h);
    h.jobs.running = [];
    h.fake.write(
      [
        jobUpdated(subagentJob(CHILD, "completed")),
        ...wakeStart("inb_wake", "subagent"),
        ...reply("msg_w", "Helper says 42."),
        parent.succeeded(),
      ]
        .map(sse)
        .join(""),
    );
    await until(() => h.completions().length === 2);
    // MUTANT: the rest of the chunk is lost, or waits for a next one.
    expect(shown(h.events).slice(2)).toEqual([
      "start",
      "text:Helper says 42.",
      "end:completed",
    ]);
  });

  it("ends a turn of its own that fails once, stops its session, and sends no prompt", async () => {
    const h = harness([startingTurn()]);
    await h.session.send("start a helper");
    h.jobs.running = [subagentJob(CHILD, "running")];
    await afterOwnedTurn(h);
    h.jobs.running = [];
    h.fake.emit(
      jobUpdated(subagentJob(CHILD, "completed")),
      ...wakeStart("inb_wake", "subagent"),
      ...reply("msg_w", "Helper says"),
      // A shutdown that Isomux did not cause.
      parent.interrupted("shutdown"),
    );
    await until(() => stopped(h).has(SESSION));
    // MUTANT: the failure reaches nobody, and the desk stays busy.
    expect(shown(h.events).slice(2)).toEqual([
      "start",
      "text:Helper says",
      "end:failed",
    ]);
    expect(stopped(h)).toEqual(new Set([SESSION]));
    expect(h.fake.prompts()).toBe(1);
  });

  // The list follows frames, and a frame sent while no stream is open (the
  // reconnect after a stream breaks, the handover at a turn's end) is lost:
  // each new stream reads the running jobs first.
  it("reads the running jobs again when the stream between turns is opened again", async () => {
    let running = [subagentJob(CHILD, "running")];
    // The pause before the next stream runs on the driven clock: on real
    // time, a slow machine can end the test's wait before it.
    const h = drivenTurn(cleanups, {
      fake: {
        sessionId: SESSION,
        turns: [startingTurn()],
        jobs: () => running,
      },
      transport: { sessionId: SESSION },
    });
    await h.send();
    await until(() => h.completions.length === 1 && h.fake.openStreams() > 0);
    await settleUntil(() => false);
    expect(background(h.events), "the condition").toEqual([`helper ${CHILD}`]);
    const arms = h.clock.arms();
    h.fake.failStreams();
    // The child ends while no stream is open.
    running = [];
    h.fake.emit(jobUpdated(subagentJob(CHILD, "completed")));
    await until(() => h.clock.arms() > arms);
    h.clock.advance(1_000);
    await until(() => background(h.events).at(-1) === "none");
    // The condition: the stream between turns was opened again.
    expect(h.fake.openStreams()).toBeGreaterThan(0);
    // MUTANT: no read of the running jobs when a stream opens.
    expect(background(h.events)).toEqual([`helper ${CHILD}`, "none"]);
  });

  // On 2.2.7 the child ran inside the owned turn, which held the server
  // (a saved setting's replacement waits for a turn) and the office calls'
  // authority. A turn that ends while a child runs keeps both until the last
  // child ends.
  it("keeps the turn's hold on the server while a child runs on, and ends it at the child's end", async () => {
    const h = harness([startingTurn()]);
    await h.session.send("start a helper");
    h.jobs.running = [subagentJob(CHILD, "running")];
    await afterOwnedTurn(h);
    // The condition: the owned turn entered the server's turn count.
    expect(h.lease.turnsBegun()).toBe(1);
    // MUTANT: the turn's end releases its hold while the child runs.
    expect(h.lease.turnsEnded()).toBe(0);
    h.jobs.running = [];
    h.fake.emit(jobUpdated(subagentJob(CHILD, "completed")));
    await until(() => h.lease.turnsEnded() === 1);
    // MUTANT: the hold is never released.
    expect(h.lease.turnsEnded()).toBe(1);
  });

  // A turn that fails before it enters the server's turn count (here: an
  // office call with no authority binding) still ends with the hold it found.
  it("ends the hold at the child's end after a turn that failed before it began", async () => {
    const h = harness([startingTurn()]);
    await h.session.send("start a helper");
    h.jobs.running = [subagentJob(CHILD, "running")];
    await afterOwnedTurn(h);
    await h.session.send(`call ${OPENCODE_TURN_HANDLE_PLACEHOLDER}`);
    await until(() => h.completions().length === 2);
    // The condition: the second turn failed and never entered the count.
    expect(h.completions().map((event) => event.status)).toEqual([
      "completed",
      "failed",
    ]);
    expect(h.lease.turnsBegun()).toBe(1);
    // MUTANT: the failed turn's end drops the hold while the child runs.
    expect(h.lease.turnsEnded()).toBe(0);
    await until(() => h.fake.openStreams() > 0, 1_500);
    h.jobs.running = [];
    h.fake.emit(jobUpdated(subagentJob(CHILD, "completed")));
    await until(() => h.lease.turnsEnded() === 1);
    // MUTANT: a turn that never began drops the hold it found without
    // ending it.
    expect(h.lease.turnsEnded()).toBe(1);
  });

  // A result that arrives while the owned turn still runs is steered into
  // its execution: it is part of that turn, not a turn of its own.
  it("keeps a background result delivered into the owned turn's execution in that turn", async () => {
    const h = harness([
      {
        frames: [
          parent.delivered("INBOX"),
          parent.stepStarted("msg_1"),
          ...subagentCall("msg_1", "call_sub", CHILD),
          parent.stepEnded("msg_1"),
          ...reply("msg_2", "Working."),
          jobUpdated(subagentJob(CHILD, "completed")),
          ...wakeStart("inb_mid", "subagent").filter(
            (frame) => frame.type !== "session.execution.started",
          ),
          ...reply("msg_3", "The helper finished."),
          parent.succeeded(),
        ] as Frame[],
        session: SESSION,
        inbox: "INBOX",
      },
    ]);
    await h.session.send("go");
    await until(() => h.completions().length === 1);
    await settleUntil(() => false, 50);
    // MUTANT: every synthetic item opens a turn of its own.
    expect(shown(h.events)).toEqual([
      "text:Working.",
      "text:The helper finished.",
      "end:completed",
    ]);
  });

  // A background child asks after the owned turn ended: the ask reaches the
  // member, and the answer goes to the child's request.
  it("shows a background child's permission ask after the owned turn, and answers it on the child's session", async () => {
    const h = harness([startingTurn()]);
    await h.session.send("start a helper");
    h.jobs.running = [subagentJob(CHILD, "running")];
    await afterOwnedTurn(h);
    h.fake.emit(
      raw("session.execution.started", { sessionID: CHILD }),
      childAsk("per_child"),
    );
    await until(() =>
      h.events.some((event) => event.kind === "approval_request"),
    );
    // MUTANT: no reader after the owned turn (or the ask refused unseen).
    expect(asked(h.events)).toEqual(["per_child"]);
    await h.session.approve("per_child", { kind: "allow_once" });
    await until(() => h.fake.replies.length > 0);
    expect(replied(h)).toEqual([{ session: CHILD, id: "per_child" }]);
  });

  // A live child's ask open when the owned turn ends stays open: the child
  // still waits on it. (An ask of the agent's own session is withdrawn at
  // its turn's end, as before.)
  it("keeps a live child's open ask across the owned turn's end", async () => {
    const h = harness([
      {
        ...startingTurn(),
        frames: [
          ...startingTurn().frames.slice(0, -1),
          raw("session.execution.started", { sessionID: CHILD }),
          childAsk("per_open"),
          parent.succeeded(),
        ] as Frame[],
        waitForReplies: false,
      },
    ]);
    await h.session.send("start a helper");
    h.jobs.running = [subagentJob(CHILD, "running")];
    await until(() => h.completions().length === 1);
    await settleUntil(() => false, 50);
    expect(asked(h.events)).toEqual(["per_open"]);
    // MUTANT: the turn's end rejects or withdraws every open ask.
    expect(
      h.events.some(
        (event) =>
          event.kind === "approval_withdrawn" &&
          event.approvalId === "per_open",
      ),
    ).toBe(false);
    expect(h.fake.replies).toEqual([]);
    await h.session.approve("per_open", { kind: "allow_once" });
    await until(() => h.fake.replies.length > 0);
    expect(replied(h)).toEqual([{ session: CHILD, id: "per_open" }]);
  });

  // Stop on a busy desk during such a turn replaces the session
  // (agent-manager: an engine turn has no owned turn to wait for). The close
  // stops the agent's execution and every child still at work, so none
  // wakes the agent again with nobody reading.
  it("stops the woken execution and every live child when the session closes during a turn of its own", async () => {
    const h = harness([startingTurn([CHILD, OTHER_CHILD])]);
    await h.session.send("start two helpers");
    h.jobs.running = [
      subagentJob(CHILD, "running"),
      subagentJob(OTHER_CHILD, "running"),
    ];
    await afterOwnedTurn(h);
    h.jobs.running = [subagentJob(OTHER_CHILD, "running")];
    h.fake.emit(
      ...childRun(),
      ...wakeStart("inb_wake", "subagent"),
      ...reply("msg_w", "One helper is done."),
    );
    // The condition: the turn of its own is open (its text shows) and has
    // not ended.
    await until(() => shown(h.events).includes("text:One helper is done."));
    expect(shown(h.events)).toEqual([
      "text:Started a helper.",
      "end:completed",
      "start",
      "text:One helper is done.",
    ]);
    h.session.close();
    await until(() => stopped(h).has(SESSION) && stopped(h).has(OTHER_CHILD));
    // MUTANT: a close outside an owned turn interrupts nothing.
    expect(stopped(h).has(SESSION)).toBe(true);
    // MUTANT: only the agent's execution, so the second child wakes it later.
    expect(stopped(h).has(OTHER_CHILD)).toBe(true);
  });

  // Stop during the owned turn (the hot path: abort in place) ends the
  // children it started too: an interrupt of the agent's session alone
  // leaves them running (U3).
  it("stops the live children when the owned turn is stopped", async () => {
    const turn = startingTurn();
    const childStarted = raw("session.execution.started", { sessionID: CHILD });
    const h = harness(
      [
        {
          ...turn,
          frames: [
            ...turn.frames.slice(0, -1),
            // The child's frames still come after the stop (live 2.4.4).
            childStarted,
            parent.interrupted("user"),
          ] as Frame[],
          interruptBefore: (frame) =>
            frame.type === "session.execution.started" &&
            frame.data.sessionID === CHILD,
        },
        // The cancel answers only after the turn's end.
      ],
      { hold: { "job.cancel": "always" } },
    );
    await h.session.send("start a helper");
    h.jobs.running = [subagentJob(CHILD, "running")];
    await until(() => shown(h.events).includes("text:Started a helper."));
    // The server lists the child as running no more once it is cancelled.
    h.jobs.running = [];
    const stopping = h.session.abort();
    await until(() => h.completions().length === 1);
    await until(() => stopped(h).has(CHILD));
    expect(stopped(h).has(SESSION)).toBe(true);
    // MUTANT: abort interrupts the agent's session only.
    expect(stopped(h).has(CHILD)).toBe(true);
    // The list empties before the turn's end: work that ends with no owned
    // turn reads as work that ended on its own, and the agent manager then
    // holds the next message for a wake that the stop cut.
    // MUTANT: the stop empties the list after the turn's end; a stopped
    // child's late frame puts it back on the list.
    await settleUntil(() => false, 50);
    expect(
      h.events.flatMap((event) =>
        event.kind === "background_tasks"
          ? [`list:${event.tasks.length}`]
          : event.kind === "turn_completed"
            ? ["end"]
            : [],
      ),
    ).toEqual(["list:1", "list:0", "end"]);
    h.fake.release("job.cancel");
    await stopping;
  });
});
