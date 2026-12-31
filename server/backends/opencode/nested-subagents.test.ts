// Nested subagents (task d4f350f0). Since 2.6.0 a subagent can start
// subagents of its own by default (experimental.subagent_depth 2), so the
// agent's subagent can be idle while its own subagent works, and run again,
// with no job, when that one reports. A Stop must end all of it and wake
// nobody, and none of it may be lost between turns.
//
// Seam: BackendSession over the fake server, with a session tree behind it
// that plays OpenCode's wake and interrupt rules (fake-subagent-tree.ts). The
// live case is in adapter.live.test.ts.
import { afterEach, describe, expect, it } from "bun:test";
import { createOpenCodeBackend } from "./adapter.ts";
import {
  drivenClock,
  FAKE_CWD,
  fakeOpenCode,
  fakeSupervisor,
  settleUntil,
  type FakeOptions,
} from "./fake-opencode-v2.ts";
import { subagentTree } from "./fake-subagent-tree.ts";
import {
  cutRunsOf,
  releaseFollowedStops,
  settleFollowedStops,
  StoppedSubagents,
} from "./stopped-subagents.ts";
import { OpenCodeTransport } from "./transport.ts";
import { OPENCODE_WAKE_WAIT_MS } from "./transport-background.ts";
import type {
  BackendSession,
  CreateSessionOptions,
  NormalizedEvent,
} from "../types.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const AGENT = "ses_agent";
const CHILD = "ses_child";
const OTHER = "ses_other";
const GRANDCHILD = "ses_grandchild";
const opts: CreateSessionOptions = {
  agentId: "agent-opencode-nested",
  cwd: FAKE_CWD,
  systemPrompt: "test",
  modelFamily: "provider/model",
  effort: "high",
  permissionMode: "default",
};

// Real time, bounded well under the 5 s that a stop reads the stream for.
async function until(condition: () => boolean, ms = 1_500): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition() && Date.now() < deadline) await Bun.sleep(2);
}

// Nothing runs, and nothing starts for a while.
async function quiet(tree: ReturnType<typeof subagentTree>): Promise<void> {
  for (let still = 0, end = Date.now() + 2_000; still < 15;) {
    still = tree.running().length === 0 ? still + 1 : 0;
    if (Date.now() > end) break;
    await Bun.sleep(5);
  }
}

// Closing stops what still runs with requests that go out later. They must
// not reach the next case's server, which has the same session ids.
const closing = (tree: ReturnType<typeof subagentTree>, close: () => void) =>
  cleanups.push(async () => {
    const works = tree.running().length > 0;
    close();
    if (works) await quiet(tree);
  });

// The agent's first prompt starts `children` and stays open or ends; each
// later one is answered "Reply <n>." after `replyMs`.
function harness(options: {
  children: string[];
  first: "open" | "end";
  replyMs?: number;
  // How long the agent's run lasts that only a report woke.
  wokenMs?: number;
  stopMs?: number;
  // What the agent does in its second turn, before it answers.
  second?: () => Promise<void>;
}) {
  const tree = subagentTree({
    session: AGENT,
    wokenMs: options.wokenMs,
    stopMs: options.stopMs,
    answer: async (n) => {
      if (n === 1) {
        for (const child of options.children) tree.spawn(AGENT, child);
        tree.say("msg_first", "Started.");
        return options.first;
      }
      if (n === 2) await options.second?.();
      await Bun.sleep(options.replyMs ?? 30);
      // A run that a stop ended says nothing more.
      if (tree.runs.findLast((run) => run.session === AGENT)?.end !== null)
        return "open";
      tree.say(`msg_reply_${n}`, `Reply ${n}.`);
      return "end";
    },
  });
  const fake = fakeOpenCode(tree.fake);
  tree.attach(fake.emit);
  cleanups.push(fake.restore);
  const lease = fakeSupervisor();
  const backend = createOpenCodeBackend({ supervisor: lease.supervisor });
  const watch = (session: BackendSession) => {
    closing(tree, () => session.close());
    const events: NormalizedEvent[] = [];
    void (async () => {
      for await (const event of session.stream()) events.push(event);
    })();
    return events;
  };
  const session = backend.createSession(opts);
  const events = watch(session);
  return {
    tree,
    fake,
    lease,
    backend,
    session,
    events,
    watch,
    quiet: () => quiet(tree),
  };
}
type Harness = ReturnType<typeof harness>;

// The first turn, up to where the agent said so and its subagents work.
async function start(h: Harness): Promise<void> {
  await h.session.send("start");
  const works = () =>
    shown(h.events).includes("text:Started.") &&
    [CHILD, OTHER].every((id) => !h.tree.has(id) || h.tree.works(id));
  await until(works);
  expect(works(), "the first turn started its subagents").toBe(true);
}

// What the member reads: the agent's text, the starts of OpenCode's own turns
// and each turn's end.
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
// Each state of the desk's background list, by label.
const desk = (events: NormalizedEvent[]) =>
  events.flatMap((event) =>
    event.kind === "background_tasks"
      ? [
          event.tasks
            .map((task) => task.label)
            .sort()
            .join(",") || "none",
        ]
      : [],
  );
const ends = (events: NormalizedEvent[]) =>
  events.filter((event) => event.kind === "turn_completed").length;

// The state of a child and a grandchild when something happens.
const STATES = {
  "both work": async () => {},
  "the child is idle and the grandchild works": async (h: Harness) => {
    h.tree.finish(CHILD);
    await until(() => !h.tree.running().includes(CHILD));
  },
  // The child's job ended with its first run, so it runs with no job.
  "the grandchild's report woke the child": async (h: Harness) => {
    h.tree.finish(CHILD);
    await until(() => !h.tree.running().includes(CHILD));
    h.tree.holdWoken(true);
    h.tree.finish(GRANDCHILD);
    await until(() => h.tree.works(CHILD));
    h.tree.holdWoken(false);
  },
} as const;
type State = keyof typeof STATES;

async function nested(
  state: State,
  first: "open" | "end",
  replyMs?: number,
  second?: () => Promise<void>,
) {
  const h = harness({ children: [CHILD], first, replyMs, second });
  await start(h);
  h.tree.spawn(CHILD, GRANDCHILD);
  await until(
    () =>
      h.tree.works(GRANDCHILD) &&
      desk(h.events).at(-1) === `${CHILD},${GRANDCHILD}`,
  );
  await STATES[state](h);
  // An owned turn that ended: each report of the child wakes the agent for a
  // turn of OpenCode's own. Wait for it.
  if (first === "end") await until(() => !h.tree.running().includes(AGENT));
  await Bun.sleep(20);
  const works = {
    "both work": [CHILD, GRANDCHILD],
    "the child is idle and the grandchild works": [GRANDCHILD],
    "the grandchild's report woke the child": [CHILD],
  }[state];
  expect(h.tree.running(), "the condition").toEqual([
    ...(first === "open" ? [AGENT] : []),
    ...works,
  ]);
  return h;
}

// Runs that nobody sent and that nobody cut: work after a stop.
const uncut = (h: Harness, from: number) =>
  h.tree.runs
    .slice(from)
    .filter((run) => !run.inputs.includes("user") && run.end !== "interrupted")
    .map((run) => run.session);

describe("a Stop with nested subagents", () => {
  for (const state of Object.keys(STATES) as State[]) {
    it(`during the turn, when ${state}, ends all of them, and no turn follows`, async () => {
      const h = await nested(state, "open");
      const from = h.tree.runs.length;
      const before = h.events.length;
      await h.session.abort();
      await until(() => ends(h.events) > 0);
      await h.quiet();
      // MUTANT (woken): only the child's ended job is cancelled.
      expect(h.tree.running()).toEqual([]);
      // MUTANT: only the agent's own wakes are cut, so a woken child works
      // on, and its report wakes the agent once more.
      expect(uncut(h, from)).toEqual([]);
      const after = h.events.slice(before);
      expect(shown(after)).toEqual(["end:interrupted"]);
      // MUTANT: a child that its grandchild's report wakes comes back on the
      // desk; its end then reads as work that ended by itself.
      expect(desk(after)).toEqual(["none"]);
    });

    // Outside an owned turn a Stop replaces the session.
    it(`after the turn, when ${state}, ends all of them`, async () => {
      const h = await nested(state, "end");
      const from = h.tree.runs.length;
      h.session.close();
      await until(() => h.tree.running().length === 0);
      await h.quiet();
      expect(h.tree.running()).toEqual([]);
      expect(uncut(h, from)).toEqual([]);
    });
  }
});

// A stop reads the stream for the reports of what it stopped, and cuts the
// executions they start. A prompt that comes meanwhile is not one of them.
describe("a message right after a Stop", () => {
  const HOW = {
    "the same session": async (h: Harness) => {
      await h.session.abort();
      await until(() => ends(h.events) > 0);
      return { session: h.session, events: h.events };
    },
    // agent-manager replaces the session when no owned turn runs.
    "the session that replaced it": async (h: Harness) => {
      h.session.close();
      const session = h.backend.resumeSession(AGENT, opts);
      return { session, events: h.watch(session) };
    },
  } as const;
  const first = (how: keyof typeof HOW) =>
    how === "the same session" ? ("open" as const) : ("end" as const);
  const answered = async (events: NormalizedEvent[]) => {
    await until(() => shown(events).some((line) => line === "text:Reply 2."));
    await until(() => shown(events).at(-1) === "end:completed", 300);
    return shown(events).slice(-2);
  };
  const REPLY = ["text:Reply 2.", "end:completed"];
  // Sends "next", up to the last request before its prompt.
  const sendNext = async (h: Harness, session: BackendSession) => {
    const models = h.fake.count("model.select");
    void session.send("next");
    await until(() => h.fake.count("model.select") > models);
    expect(h.fake.count("model.select"), "the turn began").toBe(models + 1);
  };
  const works = (h: Harness) => h.tree.works(AGENT);
  // The events that a chat shows.
  const cards = (events: NormalizedEvent[]) =>
    events.flatMap(({ kind }) =>
      ["model_call", "background_tasks", "system_init"].includes(kind)
        ? []
        : [kind],
    );

  for (const how of Object.keys(HOW) as (keyof typeof HOW)[]) {
    it(`runs on ${how} when it comes with a stopped subagent's report`, async () => {
      const h = harness({ children: [CHILD], first: first(how) });
      await start(h);
      const release = h.tree.holdStart(AGENT);
      const next = await HOW[how](h);
      await until(() => h.tree.waiting(AGENT).includes("subagent"));
      void next.session.send("next");
      await until(() => h.tree.waiting(AGENT).includes("user"));
      // The condition: one execution starts for the report and the prompt.
      expect(h.tree.waiting(AGENT)).toEqual(["subagent", "user"]);
      release();
      // MUTANT: the first execution after a report is cut, whatever it runs.
      expect(await answered(next.events)).toEqual(REPLY);
    });

    // The interrupt of the first report's execution silences the second
    // report, which then starts nothing: no execution comes for it.
    it(`runs on ${how} when a stopped subagent's report started nothing`, async () => {
      // The woken run must last until its interrupt lands.
      const h = harness({
        children: [CHILD, OTHER],
        first: first(how),
        wokenMs: 10_000,
      });
      await start(h);
      const from = h.tree.runs.length;
      const land = h.tree.holdInterrupt(AGENT);
      const stopOther = h.tree.holdInterrupt(OTHER);
      const next = await HOW[how](h);
      // The first report's execution runs, with its interrupt on the way.
      await until(() => h.tree.works(AGENT));
      stopOther();
      await until(() => !h.tree.works(OTHER));
      land();
      await h.quiet();
      // The condition: one woken execution for two reports, and it was cut.
      expect(
        h.tree.runs.slice(from).filter((run) => run.session === AGENT),
      ).toMatchObject([{ end: "interrupted" }]);
      void next.session.send("next");
      // MUTANT: the second report still waits for its execution, and takes
      // the prompt's.
      expect(await answered(next.events)).toEqual(REPLY);
    });

    // The report of the child reaches the agent after the message was sent.
    for (const late of ["starts", "stops"] as const)
      it(`runs on ${how} when a stopped child ${late} late, and its report shows nothing`, async () => {
        const h = await nested(
          "the child is idle and the grandchild works",
          first(how),
          150,
        );
        // Only the Stop's interrupt ends the woken child.
        h.tree.holdWoken(true);
        const release =
          late === "starts"
            ? h.tree.holdStart(CHILD)
            : h.tree.holdInterrupt(CHILD);
        const next = await HOW[how](h);
        await until(() =>
          late === "starts"
            ? h.tree.waiting(CHILD).includes("subagent")
            : h.tree.works(CHILD),
        );
        const before = shown(next.events).length;
        await sendNext(h, next.session);
        // Long enough for a prompt that does not wait to go out.
        await until(() => h.fake.count("prompt") > 1, 50);
        release();
        await answered(next.events);
        await h.quiet();
        // MUTANT: the message goes out before the child's report came, which
        // then wakes the agent: during the answer, or for a turn of its own.
        expect(shown(next.events).slice(before)).toEqual(REPLY);
        expect(h.tree.running(), "the child was stopped too").toEqual([]);
      });

    // The turn of the message reads the stream from before its prompt, so it
    // sees what a woken run writes until the Stop's interrupt cuts it.
    for (const what of [
      "a part of a text",
      "a step and a tool's call",
      "all of its answer",
    ] as const)
      it(`runs on ${how}, and ${what} of a cut run does not show`, async () => {
        const h = harness({
          children: [CHILD],
          first: first(how),
          wokenMs: 5,
          // The run's last frames come after the prompt.
          stopMs: 40,
        });
        await start(h);
        if (what !== "all of its answer") h.tree.writeWoken(what);
        const wake = h.tree.holdStart(AGENT);
        const land = h.tree.holdInterrupt(AGENT);
        const next = await HOW[how](h);
        await until(() => h.tree.waiting(AGENT).includes("subagent"));
        const before = next.events.length;
        const model = h.tree.holdModel();
        await sendNext(h, next.session);
        const from = h.tree.runs.length;
        const interrupts = h.fake.count("interrupt");
        wake();
        await until(() => h.fake.count("interrupt") > interrupts);
        // The run that ended by itself did so before the interrupt landed.
        if (what === "all of its answer") await until(() => !works(h));
        await Bun.sleep(10);
        land();
        model();
        await answered(next.events);
        // The conditions: a report's run came first, and how it ended.
        expect(
          h.tree.runs.slice(from).map(({ inputs, end }) => ({ inputs, end })),
        ).toEqual([
          {
            inputs: ["subagent"],
            end: what === "all of its answer" ? "succeeded" : "interrupted",
          },
          { inputs: ["user"], end: "succeeded" },
        ]);
        // MUTANT: only a part that is open when the run ends is dropped.
        expect(cards(next.events.slice(before))).toEqual([
          "assistant_text",
          "turn_completed",
        ]);
        expect(shown(next.events.slice(before))).toEqual(REPLY);
      });

    // The turn sees no start of that run, only its last frames.
    it(`runs on ${how}, and a cut run that began before the turn does not show`, async () => {
      const h = harness({ children: [CHILD], first: first(how), stopMs: 200 });
      await start(h);
      h.tree.writeWoken("a part of a text");
      const from = h.tree.runs.length;
      const next = await HOW[how](h);
      await until(() => h.tree.runs.length > from);
      const before = next.events.length;
      await sendNext(h, next.session);
      expect(h.tree.runs[from], "the condition").toMatchObject({
        inputs: ["subagent"],
        end: null,
      });
      await answered(next.events);
      expect(h.tree.runs[from].end).toBe("interrupted");
      // MUTANT: only a run whose start the turn saw is dropped; or the Stop
      // follows no more once it sent the interrupt.
      expect(cards(next.events.slice(before))).toEqual([
        "assistant_text",
        "turn_completed",
      ]);
      expect(shown(next.events.slice(before))).toEqual(REPLY);
    });
  }

  // Other work's end came with the report: the agent answers it.
  it("shows the answer to a shell's end that came with a stopped subagent's report", async () => {
    const h = harness({ children: [CHILD], first: "open", wokenMs: 5 });
    await start(h);
    h.tree.startShell("shl_1");
    await until(() => desk(h.events).at(-1) === `${CHILD},shl_1`);
    const wake = h.tree.holdStart(AGENT);
    const { session, events } = await HOW["the same session"](h);
    await until(() => h.tree.waiting(AGENT).includes("subagent"));
    const before = events.length;
    const model = h.tree.holdModel();
    await sendNext(h, session);
    const from = h.tree.runs.length;
    h.tree.endShell("shl_1");
    wake();
    await until(() => h.tree.runs.length > from && !works(h));
    await Bun.sleep(10);
    model();
    await answered(events);
    expect(h.tree.runs[from], "the condition").toMatchObject({
      inputs: ["subagent", "shell"],
      end: "succeeded",
    });
    // MUTANT: everything before the message's own input is dropped.
    expect(shown(events.slice(before))).toEqual(["text:WOKE", ...REPLY]);
  });

  // A subagent that its own shell woke works for as long as it needs.
  it("does not wait for a subagent that other work woke", async () => {
    const h = await nested(
      "the child is idle and the grandchild works",
      "open",
    );
    h.tree.startShell("shl_child", CHILD);
    await until(() => desk(h.events).at(-1)!.includes("shl_child"));
    h.tree.holdWoken(true);
    const land = h.tree.holdInterrupt(GRANDCHILD);
    const { session, events } = await HOW["the same session"](h);
    h.tree.endShell("shl_child");
    await until(() => h.tree.works(CHILD));
    await sendNext(h, session);
    land();
    // MUTANT: the wait is for each subagent that the Stop named.
    expect(await answered(events)).toEqual(REPLY);
    expect(h.tree.works(CHILD), "the condition").toBe(true);
    h.tree.finish(CHILD);
  });

  // The message waits for a child's report when the member stops its turn.
  for (const end of ["a second Stop", "a close"] as const)
    it(`does not go out after ${end}, and the report still wakes nobody`, async () => {
      const h = await nested(
        "the child is idle and the grandchild works",
        "open",
      );
      h.tree.holdWoken(true);
      const release = h.tree.holdInterrupt(CHILD);
      const { session, events } = await HOW["the same session"](h);
      await until(() => h.tree.works(CHILD));
      const before = shown(events).length;
      const from = h.tree.runs.length;
      await sendNext(h, session);
      await until(() => h.fake.count("prompt") > 1, 50);
      if (end === "a close") session.close();
      else {
        await session.abort();
        // MUTANT: the wait goes on after the Stop.
        await until(() => ends(events) > 1, 500);
        expect(shown(events).slice(before)).toEqual(["end:interrupted"]);
      }
      expect(h.tree.works(CHILD), "the report is still to come").toBe(true);
      release();
      await h.quiet();
      expect(h.fake.count("prompt"), "no prompt").toBe(1);
      // MUTANT: the first Stop follows the agent no more once the message's
      // wait ends, so the child's report wakes it.
      expect(uncut(h, from)).toEqual([]);
      if (end === "a second Stop")
        expect(shown(events).slice(before)).toEqual(["end:interrupted"]);
    });

  // The wake's interrupt went out before the prompt: it must not land on it.
  // With other work's end after it, no interrupt of the prompt's own follows.
  for (const other of [false, true])
    it(`waits for an interrupt that is on its way${other ? " when a shell ended meanwhile" : ""}`, async () => {
      const h = harness({ children: [CHILD], first: "open" });
      await start(h);
      if (other) h.tree.startShell("shl_1");
      const wake = h.tree.holdStart(AGENT);
      const next = await HOW["the same session"](h);
      await until(() => h.tree.waiting(AGENT).includes("subagent"));
      const interrupts = h.fake.count("interrupt");
      const land = h.tree.holdInterrupt(AGENT);
      wake();
      await until(() => h.fake.count("interrupt") > interrupts);
      expect(h.fake.count("interrupt"), "the wake's interrupt").toBe(
        interrupts + 1,
      );
      if (other) h.tree.endShell("shl_1");
      void next.session.send("next");
      // Long enough for a prompt that does not wait to go out.
      await until(() => h.fake.count("prompt") > 1, 300);
      land();
      // MUTANT: the prompt goes out first, and the interrupt silences it.
      expect(await answered(next.events)).toEqual(REPLY);
    });

  // A child stopped on a clock that the test drives. The agent's turns stay
  // open.
  const clocked = async (deadlineMs: number, fakeOptions?: FakeOptions) => {
    const clock = drivenClock();
    const tree = subagentTree({
      session: AGENT,
      answer: async (n) => {
        if (n === 1) tree.spawn(AGENT, CHILD);
        return "open";
      },
    });
    const fake = fakeOpenCode({ ...tree.fake, ...fakeOptions });
    tree.attach(fake.emit);
    cleanups.push(fake.restore);
    const transport = new OpenCodeTransport({
      supervisor: fakeSupervisor().supervisor,
      cwd: FAKE_CWD,
      model: "provider/model",
      effort: "high",
      systemPrompt: "system",
      deadlineScheduler: clock.scheduler,
      eventStreamDeadlineMs: deadlineMs,
    });
    closing(tree, () => transport.close());
    const events: NormalizedEvent[] = [];
    const send = (text: string) =>
      transport.send([{ type: "text", text }], (event) => events.push(event));
    await send("go");
    // A subagent that did not start yet sends no report.
    await until(() => desk(events).at(-1) === CHILD && tree.works(CHILD));
    return {
      clock,
      tree,
      fake,
      events,
      stop: async () => {
        await transport.abort();
        await until(() => ends(events) > 0);
      },
      abort: () => transport.abort(),
      // Up to where the prompt waits, or is out.
      sendNext: async () => {
        void send("next");
        await until(() => fake.calls("POST", /\/model$/).length > 1);
        await settleUntil(() => false);
      },
    };
  };

  // As for a failed turn's stop (previousSessionStop): a request without an
  // answer must not hold the agent for good.
  it("goes out when that interrupt gets no answer in time", async () => {
    const deadlineMs = 1_000;
    const { clock, tree, fake, ...h } = await clocked(deadlineMs);
    const wake = tree.holdStart(AGENT);
    await h.stop();
    await until(() => tree.waiting(AGENT).includes("subagent"));
    const interrupts = fake.count("interrupt");
    cleanups.push(tree.holdInterrupt(AGENT));
    wake();
    await until(() => fake.count("interrupt") > interrupts);
    await h.sendNext();
    expect(fake.count("prompt"), "the prompt waits").toBe(1);
    clock.advance(deadlineMs);
    await until(() => fake.count("prompt") > 1, 500);
    // MUTANT: a wait without a limit.
    expect(fake.count("prompt")).toBe(2);
  });

  // The Stop's own limit (5 s) is the longest wait for a report.
  const NEVER = {
    "a stopped subagent does not end": undefined,
    "the list of active sessions gets no answer": {
      hold: { "session.active": "always" },
    },
  } satisfies Record<string, FakeOptions | undefined>;
  for (const [why, fakeOptions] of Object.entries(NEVER)) {
    it(`goes out at the Stop's limit when ${why}`, async () => {
      const { clock, tree, fake, ...h } = await clocked(60_000, fakeOptions);
      cleanups.push(tree.holdInterrupt(CHILD));
      await h.stop();
      await h.sendNext();
      clock.advance(4_900);
      await settleUntil(() => false);
      // MUTANT: the prompt does not wait for the child's report.
      expect(fake.count("prompt"), "the prompt waits").toBe(1);
      clock.advance(200);
      await until(() => fake.count("prompt") > 1, 500);
      // MUTANT: a wait without a limit.
      expect(fake.count("prompt")).toBe(2);
    });

    it(`ends at once with a second Stop when ${why}`, async () => {
      const { tree, fake, events, ...h } = await clocked(60_000, fakeOptions);
      cleanups.push(tree.holdInterrupt(CHILD));
      await h.stop();
      await h.sendNext();
      await h.abort();
      await until(() => ends(events) > 1, 500);
      // MUTANT: the wait goes on to the Stop's limit.
      expect(shown(events)).toEqual(["end:interrupted", "end:interrupted"]);
      expect(fake.count("prompt")).toBe(1);
    });
  }
});

// After a Stop the agent can go on with its subagent, which can go on with its
// own: each names the stopped session (OpenCode's subagent tool takes a
// sessionID). Only the agent's call shows as a tool of the agent's turn.
describe("stopped subagents that work again", () => {
  const again = async () => {
    const h: Harness = await nested(
      "both work",
      "open",
      undefined,
      async () => {
        h.tree.resume(AGENT, CHILD);
        await until(() => h.tree.works(CHILD));
        h.tree.resume(CHILD, GRANDCHILD);
      },
    );
    await h.session.abort();
    await until(() => ends(h.events) > 0);
    await h.quiet();
    expect(h.tree.running(), "the Stop ended all of them").toEqual([]);
    await h.session.send("go on");
    await until(() => shown(h.events).at(-1) === "end:completed");
    await until(() => h.fake.openStreams() > 0);
    expect(h.tree.running(), "both work again").toEqual([CHILD, GRANDCHILD]);
    return h;
  };

  it("are on the desk, and a question of the inner one reaches the member", async () => {
    const h = await again();
    // MUTANT: only a call of the agent's own takes the mark of the Stop off.
    expect(desk(h.events).at(-1)).toBe(`${CHILD},${GRANDCHILD}`);
    h.tree.emitFor("permission.asked", {
      id: "per_inner",
      sessionID: GRANDCHILD,
      action: "shell",
      resources: ["printf inner > i.txt"],
      save: ["printf *"],
      source: { type: "tool", messageID: "msg_i", id: "call_i" },
    });
    // The safety check of the command comes first, and it is slow under load.
    await until(
      () => h.events.some((event) => event.kind === "approval_request"),
      3_000,
    );
    expect(
      h.events.flatMap((event) =>
        event.kind === "approval_request" ? [event.approvalId] : [],
      ),
    ).toEqual(["per_inner"]);
  });

  it("end with the next Stop", async () => {
    const h = await again();
    const from = h.tree.runs.length;
    h.session.close();
    await until(() => h.tree.running().length === 0);
    await h.quiet();
    expect(h.tree.running()).toEqual([]);
    expect(uncut(h, from)).toEqual([]);
  });
});

// Background shells stay after a Stop, and their end is a turn of OpenCode's
// own.
describe("another wake around a Stop", () => {
  const withShell = async () => {
    const h = harness({ children: [CHILD], first: "open" });
    await start(h);
    h.tree.startShell("shl_1");
    await until(() => desk(h.events).at(-1) === `${CHILD},shl_1`);
    return h;
  };
  const WOKE = ["end:interrupted", "start", "text:WOKE", "end:completed"];

  it("opens a turn after the stopped subagent's report was cut", async () => {
    const h = await withShell();
    const before = h.events.length;
    await h.session.abort();
    await until(() => ends(h.events) > 0);
    await h.quiet();
    h.tree.endShell("shl_1");
    await until(() => ends(h.events) > 1);
    // MUTANT: the read of the stop goes on after the last report.
    expect(shown(h.events.slice(before))).toEqual(WOKE);
  });

  it("opens a turn when it comes together with the stopped subagent's report", async () => {
    const h = await withShell();
    const before = h.events.length;
    const release = h.tree.holdStart(AGENT);
    await h.session.abort();
    await until(() => ends(h.events) > 0);
    await until(() => h.tree.waiting(AGENT).includes("subagent"));
    h.tree.endShell("shl_1");
    expect(h.tree.waiting(AGENT), "one execution for both").toEqual([
      "subagent",
      "shell",
    ]);
    release();
    await until(() => ends(h.events) > 1);
    // MUTANT: the execution is cut with the report, and the shell's result
    // reaches nobody.
    expect(shown(h.events.slice(before))).toEqual(WOKE);
  });
});

// Each reader of a stop has a stream of its own, and any can be ahead. No fake
// stream falls behind, so these ask the module itself.
describe("when the stop's own read is behind", () => {
  const behind = async () => {
    const clock = drivenClock();
    const interrupted: string[] = [];
    // The interrupts without an answer yet.
    const open: (() => void)[] = [];
    let events: ReadableStreamDefaultController<Uint8Array>;
    const stopped = new StoppedSubagents(
      async (path, { signal }) => {
        if (path.endsWith("/interrupt")) {
          interrupted.push(path);
          await new Promise<void>((resolve) => open.push(resolve));
        }
        return new Response(
          path === "/api/event"
            ? new ReadableStream({
                start: (stream) => {
                  events = stream;
                  signal!.addEventListener("abort", () => stream.close());
                },
              })
            : JSON.stringify({ data: {} }),
        );
      },
      clock.scheduler,
      1_000,
    );
    // Ends the stop, which the next case's agent would wait for.
    cleanups.push(async () => {
      clock.advance(60_000);
      for (const answer of open.splice(0)) answer();
      await settleUntil(() => false);
    });
    stopped.add([CHILD]);
    await stopped.stop(AGENT, [CHILD], [], new Map([[CHILD, "job_child"]]));
    return {
      stopped,
      interrupted,
      open,
      // The stop's read gets the report of the child, and the run it starts.
      catchUp: () => {
        const frame = (type: string, data: object) =>
          events.enqueue(
            new TextEncoder().encode(
              `data: ${JSON.stringify({ id: `evt_${type}`, type, data: { sessionID: AGENT, ...data } })}\n\n`,
            ),
          );
        frame("session.inbox.enqueued", {
          inboxID: "inb_1",
          item: {
            type: "synthetic",
            payload: { metadata: { source: "subagent", childID: CHILD } },
          },
        });
        frame("session.execution.started", {});
      },
    };
  };

  it("does not cut another wake", async () => {
    const { stopped } = await behind();
    const cuts = (ownWake: boolean) =>
      stopped.cuts(AGENT, { id: "evt_start" }, ownWake);
    expect(cuts(false), "the stop still follows the agent").toBe(true);
    // MUTANT: every start is cut while the stop follows.
    expect(cuts(true)).toBe(false);
  });

  // The report is in, and the stop did not see the run that it started. The
  // prompt would wait for that run's whole answer.
  it("interrupts the agent once before a prompt", async () => {
    const { stopped, interrupted, open } = await behind();
    let settled = false;
    const wait = settleFollowedStops(AGENT, new AbortController().signal).then(
      () => (settled = true),
    );
    await settleUntil(() => false);
    // MUTANT: only a run that the stop's read saw is interrupted.
    expect(interrupted).toEqual([`/api/session/${AGENT}/interrupt`]);
    // MUTANT: the prompt overtakes the interrupt, which then stops it.
    expect(settled).toBe(false);
    open.shift()!();
    await wait;
    releaseFollowedStops(AGENT);
    // MUTANT: the stop still cuts the agent's runs after the prompt.
    expect(stopped.cuts(AGENT, { id: "evt_start" }, false)).toBe(false);
  });

  // An interrupt that lands after the prompt silences it: the message then
  // gets no answer at all.
  it("leaves no interrupt on its way when its read catches up meanwhile", async () => {
    const { interrupted, open, catchUp } = await behind();
    let openAtPrompt = -1;
    const wait = settleFollowedStops(AGENT, new AbortController().signal).then(
      () => {
        releaseFollowedStops(AGENT);
        openAtPrompt = open.length;
      },
    );
    await settleUntil(() => interrupted.length > 0);
    expect(open.length, "the last interrupt is on its way").toBe(1);
    catchUp();
    await settleUntil(() => false);
    while (openAtPrompt < 0 && open.length > 0) {
      open.shift()!();
      await settleUntil(() => false);
    }
    await wait;
    // MUTANT: the prompt waits only for the interrupts that were on their way
    // when the last one went out.
    expect(openAtPrompt).toBe(0);
  });

  it("waits for an older interrupt that is answered after the last one", async () => {
    const { interrupted, open, catchUp } = await behind();
    catchUp();
    await settleUntil(() => interrupted.length > 0);
    let settled = false;
    const wait = settleFollowedStops(AGENT, new AbortController().signal).then(
      () => (settled = true),
    );
    await settleUntil(() => interrupted.length > 1);
    expect(open.length, "the older and the last are on their way").toBe(2);
    open.pop()!();
    await settleUntil(() => false);
    // MUTANT: the prompt waits only for the newest interrupt.
    expect(settled).toBe(false);
    open.shift()!();
    await wait;
  });

  // A second Stop takes the message back. The next one must not overtake the
  // interrupt that the first one sent.
  it("waits for the last interrupt also after a second Stop ended the wait", async () => {
    const { stopped, interrupted, open } = await behind();
    const secondStop = new AbortController();
    const first = settleFollowedStops(AGENT, secondStop.signal);
    await settleUntil(() => interrupted.length > 0);
    secondStop.abort();
    await first;
    expect(open.length, "the last interrupt has no answer").toBe(1);
    // No prompt went out, so the read between turns sees the run it silences.
    // MUTANT: the stop cuts nothing after its last interrupt.
    expect(stopped.cuts(AGENT, { id: "evt_start" }, false)).toBe(true);
    let settled = false;
    const next = settleFollowedStops(AGENT, new AbortController().signal).then(
      () => (settled = true),
    );
    await settleUntil(() => false);
    // MUTANT: only the wait that sent the last interrupt knows of it.
    expect(settled).toBe(false);
    open.shift()!();
    await next;
  });

  it("shows in a turn only the runs that other work woke", async () => {
    await behind();
    const runs = cutRunsOf(AGENT)!;
    const queued = (inboxID: string, metadata: object) =>
      runs.read("session.inbox.enqueued", {
        data: { inboxID, item: { type: "synthetic", payload: { metadata } } },
      });
    const start = (id: string) =>
      runs.read("session.execution.started", { id });
    queued("inb_1", { source: "subagent", childID: CHILD });
    expect(start("evt_1"), "a report's run is cut").toBe(true);
    queued("inb_2", { source: "shell", shellID: "shl_1" });
    // MUTANT: every start is cut while the stop follows.
    expect(start("evt_2")).toBe(false);
  });
});

// The child is idle and the grandchild works, after the agent's turn, on a
// clock that the test drives.
async function clocked() {
  const clock = drivenClock();
  const tree = subagentTree({
    session: AGENT,
    answer: async () => {
      tree.spawn(AGENT, CHILD);
      return "end";
    },
  });
  const fake = fakeOpenCode(tree.fake);
  tree.attach(fake.emit);
  cleanups.push(fake.restore);
  const lease = fakeSupervisor();
  const transport = new OpenCodeTransport({
    supervisor: lease.supervisor,
    cwd: FAKE_CWD,
    model: "provider/model",
    effort: "high",
    systemPrompt: "system",
    deadlineScheduler: clock.scheduler,
  });
  closing(tree, () => transport.close());
  const events: NormalizedEvent[] = [];
  await transport.send([{ type: "text", text: "go" }], (event) =>
    events.push(event),
  );
  await until(() => desk(events).at(-1) === CHILD);
  tree.spawn(CHILD, GRANDCHILD);
  await until(() => desk(events).at(-1) === `${CHILD},${GRANDCHILD}`);
  await until(
    () =>
      ends(events) > 0 &&
      fake.openStreams() > 0 &&
      tree.works(CHILD) &&
      tree.works(GRANDCHILD),
  );
  tree.finish(CHILD);
  await until(() => ends(events) > 1 && fake.openStreams() > 0);
  return { clock, tree, fake, lease, transport, events };
}

// The stream between turns breaks, and the pause before the next one passes.
// The pause runs on the driven clock: on real time, a slow machine can end
// the test's wait before it.
async function reopen({
  clock,
  fake,
}: Pick<Awaited<ReturnType<typeof clocked>>, "clock" | "fake">) {
  const arms = clock.arms();
  fake.failStreams();
  await until(() => clock.arms() > arms);
  clock.advance(1_000);
  await until(() => fake.openStreams() > 0);
  await settleUntil(() => false);
}

describe("a subagent that its own subagent wakes", () => {
  const IDLE = "the child is idle and the grandchild works";

  // The hold: the server waits with a replacement, and the subagent's office
  // calls have their authority (releaseChildHold).
  it("keeps the turn's hold and its place on the desk until its own end", async () => {
    const h = await nested(IDLE, "end");
    const ended = h.lease.turnsEnded();
    const before = h.events.length;
    const release = h.tree.holdStart(CHILD);
    h.tree.holdWoken(true);
    h.tree.finish(GRANDCHILD);
    await until(() => desk(h.events.slice(before)).length > 0, 300);
    await Bun.sleep(30);
    // Between the grandchild's end and the child's start.
    // MUTANT: the hold ends with the last subagent that runs.
    expect(h.lease.turnsEnded()).toBe(ended);
    expect(desk(h.events).at(-1)).toBe(CHILD);
    release();
    await until(() => h.tree.works(CHILD));
    await Bun.sleep(30);
    expect(h.tree.running(), "the child works").toEqual([CHILD]);
    expect(h.lease.turnsEnded()).toBe(ended);
    h.tree.finish(CHILD);
    await until(() => shown(h.events.slice(before)).at(-1) === "end:completed");
    // Its report wakes the agent, as any subagent's does.
    expect(shown(h.events.slice(before))).toEqual([
      "start",
      "text:WOKE",
      "end:completed",
    ]);
    // The list never empties in between: an empty one tells the agent
    // manager that the work ended.
    expect(desk(h.events.slice(before))).toEqual([CHILD, "none"]);
    await until(() => h.lease.turnsEnded() > ended);
    // MUTANT: the hold is never released.
    expect(h.lease.turnsEnded()).toBeGreaterThan(ended);
  });

  // The agent's turn ends between the grandchild's end and the child's start:
  // the read between turns opens and finds neither of them at work.
  it("keeps both when the agent's turn ends before it starts", async () => {
    const h = await nested(IDLE, "open");
    const ended = h.lease.turnsEnded();
    const release = h.tree.holdStart(CHILD);
    h.tree.holdWoken(true);
    h.tree.finish(GRANDCHILD);
    await until(() => desk(h.events).at(-1) === CHILD);
    const lists = h.fake.count("job.list");
    h.tree.finish(AGENT);
    await until(() => h.fake.count("job.list") > lists);
    await Bun.sleep(30);
    expect(h.tree.running(), "nothing works yet").toEqual([CHILD]);
    expect(h.tree.works(CHILD)).toBe(false);
    // MUTANT: the read of the running jobs drops the child that will wake.
    expect(desk(h.events).at(-1)).toBe(CHILD);
    expect(h.lease.turnsEnded()).toBe(ended);
    release();
    await until(() => h.tree.works(CHILD));
    h.tree.finish(CHILD);
    await until(() => h.lease.turnsEnded() > ended);
    expect(desk(h.events).at(-1)).toBe("none");
    expect(h.lease.turnsEnded()).toBeGreaterThan(ended);
  });

  // Its own shell can wake it too, while its subagent still works.
  it("reaches the member during a later turn: on the desk, with its question", async () => {
    const turn = Promise.withResolvers<void>();
    cleanups.push(turn.resolve);
    const h = await nested(IDLE, "end", undefined, () => turn.promise);
    h.tree.startShell("shl_child", CHILD);
    await until(() => desk(h.events).at(-1) === `${GRANDCHILD},shl_child`);
    await h.session.send("next");
    await until(() => h.tree.works(AGENT));
    h.tree.holdWoken(true);
    h.tree.endShell("shl_child");
    await until(() => h.tree.works(CHILD));
    h.tree.emitFor("permission.asked", {
      id: "per_child",
      sessionID: CHILD,
      action: "shell",
      resources: ["printf child > c.txt"],
      save: ["printf *"],
      source: { type: "tool", messageID: "msg_c", id: "call_c" },
    });
    // The safety check of the command comes first, and it is slow under load.
    await until(
      () => h.events.some((event) => event.kind === "approval_request"),
      3_000,
    );
    // MUTANT: a new turn forgets each subagent that does not run, also one
    // whose own subagent does.
    expect(desk(h.events).at(-1)).toBe(`${CHILD},${GRANDCHILD}`);
    expect(
      h.events.flatMap((event) =>
        event.kind === "approval_request" ? [event.approvalId] : [],
      ),
    ).toEqual(["per_child"]);
    expect(h.tree.works(AGENT), "the later turn still runs").toBe(true);
    await h.session.approve("per_child", { kind: "allow_once" });
    expect(h.fake.replies.map(({ session, id }) => ({ session, id }))).toEqual([
      { session: CHILD, id: "per_child" },
    ]);
  });

  // A child whose wake never comes must not hold the server for good.
  it("leaves the desk when the wake does not come in time", async () => {
    const { clock, tree, lease, events } = await clocked();
    const ended = lease.turnsEnded();
    cleanups.push(tree.holdStart(CHILD));
    tree.finish(GRANDCHILD);
    await until(() => desk(events).at(-1) === CHILD);
    expect(desk(events).at(-1), "the child's wake is awaited").toBe(CHILD);
    clock.advance(OPENCODE_WAKE_WAIT_MS - 1_000);
    await settleUntil(() => false);
    expect(desk(events).at(-1)).toBe(CHILD);
    expect(lease.turnsEnded()).toBe(ended);
    clock.advance(2_000);
    await until(() => desk(events).at(-1) === "none", 500);
    // MUTANT: no limit on the wait.
    expect(desk(events).at(-1)).toBe("none");
    expect(lease.turnsEnded()).toBeGreaterThan(ended);
  });

  // It runs with no job, so the list of running jobs does not name it.
  it("stays on the desk when the stream between turns is opened again", async () => {
    const h = await clocked();
    const { tree, fake, events } = h;
    tree.holdWoken(true);
    tree.finish(GRANDCHILD);
    await until(() => tree.works(CHILD) && desk(events).at(-1) === CHILD);
    await settleUntil(() => false);
    expect(tree.running(), "the condition").toEqual([CHILD]);
    expect(desk(events).at(-1)).toBe(CHILD);
    const lists = fake.count("job.list");
    const before = events.length;
    await reopen(h);
    expect(fake.count("job.list"), "the jobs were read again").toBe(lists + 1);
    // MUTANT: the read drops each subagent without a running job, or each one
    // that the desk already has.
    expect(desk(events.slice(before))).toEqual([]);
    tree.finish(CHILD);
    await until(() => desk(events).at(-1) === "none");
    expect(desk(events).at(-1)).toBe("none");
  });

  // The grandchild ended and the child started while no stream was open.
  it("stays on the desk past that limit when it works already", async () => {
    const { clock, tree, fake, lease, events } = await clocked();
    const ended = lease.turnsEnded();
    const lists = fake.count("job.list");
    tree.holdWoken(true);
    fake.failStreams();
    await until(() => fake.openStreams() === 0);
    tree.finish(GRANDCHILD);
    await until(() => tree.works(CHILD));
    await settleUntil(() => false);
    clock.advance(1_000);
    await until(() => fake.count("job.list") > lists);
    await until(() => desk(events).at(-1) === CHILD);
    expect(desk(events).at(-1)).toBe(CHILD);
    clock.advance(OPENCODE_WAKE_WAIT_MS + 1_000);
    await settleUntil(() => false);
    // MUTANT: the grandchild's end starts the wait for a wake that came.
    expect(desk(events).at(-1)).toBe(CHILD);
    expect(lease.turnsEnded()).toBe(ended);
  });
});

// 2.6.4 and later compress the event stream for a client that takes gzip, and
// Bun's fetch does. A server killed in the middle of a gzip stream ends it in
// another way than the drop handling was tested with.
it("asks for each event stream uncompressed", async () => {
  const h = await clocked();
  await reopen(h);
  h.transport.close();
  await quiet(h.tree);
  const asked = h.fake
    .calls("GET", /^\/api\/event$/)
    .map((request) => request.headers.get("accept-encoding"));
  // The turn's read, the read between turns, its new stream, the stop's read.
  expect(asked.length).toBeGreaterThanOrEqual(4);
  // MUTANT: one of the reads without the header.
  expect(asked).toEqual(asked.map(() => "identity"));
});
