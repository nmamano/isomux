// Test support: the sessions of one OpenCode server and what wakes them, for
// the tests of nested subagents (task d4f350f0). It plays the rules of 2.6.6
// that a scripted frame list cannot, because the next frame depends on what
// Isomux sends (source: core/src/session/execution.ts, run-coordinator.ts,
// execution/subagent-report.ts and job.ts; measured order:
// internal-docs/opencode-gate/evidence/2.6.6/nested-subagent.json):
//
// - An item in a session's inbox rings its doorbell. An idle session then
//   starts an execution; a running one takes the item into its run.
// - Each end of a subagent's execution, an interrupted one too, puts a report
//   in its parent's inbox.
// - An interrupt silences the doorbell, also of an idle session: an item that
//   came before it starts nothing. An item that comes while the run stops
//   starts the next execution.
// - A run takes new items between two model requests. So a prompt that joins a
//   run which a report woke is answered after the report, and a report that
//   comes during an answer gets one of its own after it.
// - A run that is cut while it writes ends its text first, with what it wrote.
// - GET /api/session/active lists a session from the moment an item rings it.
// - Cancelling a running job interrupts its session. Cancelling a job that
//   ended does nothing.
//
// Nothing here is product code.
import {
  framesOf,
  jobRow,
  jobUpdated,
  type FakeOptions,
  type Frame,
} from "./fake-opencode-v2.ts";

// What a woken run of the agent has written when it waits for its end: a text
// that still streams, or a whole step (reasoning, text) and the call of a tool.
export type Written = "a part of a text" | "a step and a tool's call";

type Item = { id: string; kind: "user" | "subagent" | "shell"; of?: string };

// One execution: what started it or joined it, and how it ended.
export interface TreeRun {
  session: string;
  inputs: Item["kind"][];
  end: "succeeded" | "interrupted" | null;
  // The agent's: it waits in a step that only finish() or a stop ends.
  open?: true;
  // Frames that close what it writes, when a stop cuts it.
  closing?: () => object[];
}

interface Node {
  id: string;
  parent: string | null;
  state: "idle" | "running" | "stopping";
  run: TreeRun | null;
  bell: boolean;
  starting: boolean;
  items: Item[];
  job: "running" | "ended" | null;
}

// A request that the client gives up fails for the client only.
const aborted = (signal?: AbortSignal | null) =>
  new Promise<never>((_, reject) =>
    signal?.addEventListener("abort", () =>
      reject(new DOMException("aborted", "AbortError")),
    ),
  );
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
let ids = 0;

export function subagentTree(options: {
  session: string;
  // The agent's answer to its n-th prompt (1-based): emits its frames.
  // "open" leaves the run going.
  answer: (n: number) => Promise<"end" | "open">;
  // How long a run lasts that only reports woke. The agent's says "WOKE".
  wokenMs?: number;
  // How long a run takes to stop after its interrupt was answered.
  stopMs?: number;
}) {
  const wokenMs = options.wokenMs ?? 60;
  let emit: (...frames: object[]) => void = () => {};
  const nodes = new Map<string, Node>();
  const shells = new Map<string, { owner: string; running: boolean }>();
  const runs: TreeRun[] = [];
  let prompts = 0;
  // Woken subagents run until finish() while this is set.
  let holdWoken = false;
  // What a woken run of the agent writes before it waits (writeWoken).
  let written: Written | null = null;
  // What waits for the test: a session's next start, or an interrupt.
  const startGates = new Map<string, Promise<void>>();
  const interruptGates = new Map<string, Promise<void>>();
  let modelGate: Promise<void> | null = null;

  const add = (id: string, parent: string | null) =>
    nodes.set(id, {
      id,
      parent,
      state: "idle",
      run: null,
      bell: false,
      starting: false,
      items: [],
      job: parent ? "running" : null,
    });
  add(options.session, null);
  const node = (id: string): Node => {
    const found = nodes.get(id);
    if (!found) throw new Error(`No session ${id} in the tree.`);
    return found;
  };
  const frame = (type: string, data: Record<string, unknown>): Frame => ({
    id: `evt_tree_${++ids}`,
    created: 70_000 + ids,
    type,
    data,
  });
  const job = (child: Node, status: "running" | "completed" | "cancelled") =>
    jobRow(`job_${child.id}`, child.parent!, status, {
      kind: "subagent",
      childSessionID: child.id,
      description: child.id,
    });
  const shellJob = (id: string, status: "running" | "completed") =>
    jobRow(`job_${id}`, shells.get(id)!.owner, status, {
      kind: "shell",
      shellID: id,
      command: id,
    });

  const ring = (session: string, item: Item): void => {
    const target = node(session);
    emit(
      frame("session.inbox.enqueued", {
        sessionID: session,
        inboxID: item.id,
        item:
          item.kind === "user"
            ? { type: "user", delivery: "steer" }
            : {
                type: "synthetic",
                delivery: "steer",
                payload: {
                  text: "<background-result>",
                  metadata:
                    item.kind === "subagent"
                      ? { source: "subagent", childID: item.of }
                      : { source: "shell", shellID: item.of },
                },
              },
      }),
    );
    target.items.push(item);
    target.bell = true;
    if (target.state === "idle") void start(target);
    else if (target.state === "running") void join(target);
  };

  const start = async (target: Node): Promise<void> => {
    if (target.starting) return;
    target.starting = true;
    await tick();
    await startGates.get(target.id);
    target.starting = false;
    if (!target.bell || target.state !== "idle") return;
    target.bell = false;
    target.state = "running";
    target.run = { session: target.id, inputs: [], end: null };
    runs.push(target.run);
    emit(frame("session.execution.started", { sessionID: target.id }));
    take(target, true);
  };
  // A running session takes what came at its next step.
  const join = async (target: Node): Promise<void> => {
    const { run } = target;
    await Bun.sleep(5);
    if (target.run !== run || target.state !== "running" || !target.bell)
      return;
    // The agent takes it itself between two steps.
    if (!target.parent && !run!.open) return;
    target.bell = false;
    take(target, false);
  };
  const take = (target: Node, first: boolean): void => {
    const user = deliver(target);
    if (target.parent) void work(target, target.run!, user, first);
    else if (first) void steps(target, target.run!, user);
  };
  // Whether a prompt is among the items.
  const deliver = (target: Node): boolean => {
    const items = target.items.splice(0);
    const run = target.run!;
    for (const item of items) {
      run.inputs.push(item.kind);
      emit(
        frame("session.inbox.delivered", {
          sessionID: target.id,
          inboxID: item.id,
        }),
      );
    }
    return items.some((item) => item.kind === "user");
  };
  const live = (target: Node, run: TreeRun) =>
    target.run === run && target.state === "running";
  const work = async (
    target: Node,
    run: TreeRun,
    user: boolean,
    first: boolean,
  ): Promise<void> => {
    // A subagent's own task runs until finish().
    if (user || !first || holdWoken) return;
    await Bun.sleep(wokenMs);
    if (live(target, run)) end(target, "succeeded");
  };
  // The agent's run: one step for the items it took, and the next one for
  // what came meanwhile.
  const steps = async (
    target: Node,
    run: TreeRun,
    user: boolean,
  ): Promise<void> => {
    for (;;) {
      if (!user) await answerReports(target, run);
      else if ((await options.answer(++prompts)) === "open") run.open = true;
      if (!live(target, run)) return;
      if (run.open) return void join(target);
      if (!target.bell) return end(target, "succeeded");
      target.bell = false;
      user = deliver(target);
    }
  };
  const answerReports = async (target: Node, run: TreeRun): Promise<void> => {
    if (!written) {
      await Bun.sleep(wokenMs);
      if (live(target, run)) say(`msg_woke_${++ids}`, "WOKE");
      return;
    }
    const f = framesOf(options.session);
    const message = `msg_woke_${++ids}`;
    const failed = f.stepFailed(message);
    emit(f.stepStarted(message));
    if (written === "a part of a text") {
      emit(f.textDelta(message, "WOKE"));
      run.closing = () => [f.textEnded(message, "WOKE"), failed];
    } else {
      emit(
        ...f.reasoning(message, "WOKE"),
        f.textEnded(message, "WOKE"),
        ...f.toolCalled(message, `call_${message}`, "read", {}),
      );
      run.closing = () => [
        f.toolFailed(message, `call_${message}`, "WOKE"),
        failed,
      ];
    }
    await new Promise<never>(() => {});
  };
  const end = (target: Node, outcome: "succeeded" | "interrupted"): void => {
    const run = target.run!;
    run.end = outcome;
    if (outcome === "interrupted" && run.closing) emit(...run.closing());
    target.run = null;
    target.state = "idle";
    emit(
      frame(`session.execution.${outcome}`, {
        sessionID: target.id,
        ...(outcome === "interrupted" ? { reason: "user" } : {}),
      }),
    );
    if (target.parent) {
      ring(target.parent, {
        id: `inb_${++ids}`,
        kind: "subagent",
        of: target.id,
      });
      if (target.job === "running") {
        target.job = "ended";
        emit(jobUpdated(job(target, "completed")));
      }
    }
    if (target.bell) void start(target);
  };
  const interrupt = (session: string): void => {
    const target = node(session);
    target.bell = false;
    if (target.state !== "running") return;
    target.state = "stopping";
    setTimeout(() => end(target, "interrupted"), options.stopMs ?? 5);
  };

  // The agent's own turn stops at once; the gate is for the runs that reports
  // woke, and for its subagents.
  const land = async (target: Node): Promise<void> => {
    const gate = interruptGates.get(target.id);
    if (gate && (target.parent || !target.run?.inputs.includes("user")))
      await gate;
    interrupt(target.id);
  };

  const say = (message: string, text: string): void => {
    const f = framesOf(options.session);
    emit(
      f.stepStarted(message),
      f.textDelta(message, text),
      f.textEnded(message, text),
      f.stepEnded(message),
    );
  };

  const fake: FakeOptions = {
    sessionId: options.session,
    jobs: () => [
      ...[...nodes.values()].flatMap((entry) =>
        entry.job === "running" ? [job(entry, "running")] : [],
      ),
      ...[...shells].flatMap(([id, shell]) =>
        shell.running ? [shellJob(id, "running")] : [],
      ),
    ],
    active: () =>
      Object.fromEntries(
        [...nodes.values()].flatMap((entry) =>
          entry.state === "idle" && !entry.starting
            ? []
            : [[entry.id, { type: "running" }]],
        ),
      ),
    sessionsById: {},
    override: (route, { url, init }) => {
      const id = decodeURIComponent(url.pathname.split("/").at(-2) ?? "");
      if (route === "prompt") {
        const input = (JSON.parse(init?.body as string) as { id: string }).id;
        ring(id, { id: input, kind: "user" });
        return Response.json({
          data: {
            id: input,
            sessionID: id,
            time: { created: 1 },
            type: "user",
            payload: {},
            delivery: "steer",
          },
        });
      }
      if (route === "interrupt")
        return (async () => {
          await Promise.race([land(node(id)), aborted(init?.signal)]);
          return Response.json({ interrupted: true });
        })();
      if (route === "model.select" && modelGate)
        return modelGate.then(() => new Response(null, { status: 204 }));
      if (route === "job.cancel") {
        const target = nodes.get(id.replace(/^job_/, ""));
        if (target?.job === "running") {
          target.job = "ended";
          emit(jobUpdated(job(target, "cancelled")));
          void land(target);
        }
        return new Response(null, { status: 204 });
      }
      return undefined;
    },
  };

  return {
    // Options for fakeOpenCode(), whose emit attach() takes.
    fake,
    attach: (send: typeof emit) => void (emit = send),
    runs,
    say,
    // Starts a subagent of `parent`. The agent's own call shows its tool.
    spawn: (parent: string, child: string): void => {
      add(child, parent);
      fake.sessionsById![child] = { parentID: parent };
      const f = framesOf(parent);
      const message = `msg_call_${child}`;
      const call = `call_${child}`;
      emit(
        f.stepStarted(message),
        ...f.toolCalled(message, call, "subagent", {
          agent: "general",
          description: child,
          prompt: "work",
        }),
        f.created(child, child),
        jobUpdated(job(node(child), "running")),
        f.toolProgress(message, call, { sessionID: child }),
        f.toolSuccess(message, call, "The subagent works in the background."),
        f.stepEnded(message),
      );
      ring(child, { id: `inb_${++ids}`, kind: "user" });
    },
    // `parent` calls its subagent again by its sessionID: the same session
    // and the same job id, and no session.created (tool/plugin/subagent.ts).
    resume: (parent: string, child: string): void => {
      const f = framesOf(parent);
      const message = `msg_again_${child}`;
      const call = `call_again_${child}`;
      node(child).job = "running";
      emit(
        f.stepStarted(message),
        ...f.toolCalled(message, call, "subagent", {
          agent: "general",
          description: child,
          prompt: "go on",
          sessionID: child,
        }),
        f.toolProgress(message, call, { sessionID: child }),
      );
      ring(child, { id: `inb_${++ids}`, kind: "user" });
      emit(
        jobUpdated(job(node(child), "running")),
        f.toolSuccess(message, call, "The subagent works in the background."),
        f.stepEnded(message),
      );
    },
    startShell: (id: string, owner = options.session): void => {
      shells.set(id, { owner, running: true });
      emit(jobUpdated(shellJob(id, "running")));
    },
    endShell: (id: string): void => {
      const { owner } = shells.get(id)!;
      shells.set(id, { owner, running: false });
      emit(jobUpdated(shellJob(id, "completed")));
      ring(owner, { id: `inb_${++ids}`, kind: "shell", of: id });
    },
    // A subagent's run ends by itself.
    finish: (session: string) => end(node(session), "succeeded"),
    emitFor: (type: string, data: Record<string, unknown>) =>
      emit(frame(type, data)),
    // While on, a woken subagent runs until finish().
    holdWoken: (on: boolean) => void (holdWoken = on),
    // The agent's next woken runs write this, and end only by a stop.
    writeWoken: (what: Written) => void (written = what),
    // The session's next start, or the interrupt of its run (land), waits for
    // the returned call.
    holdStart: (session: string): (() => void) => {
      const gate = Promise.withResolvers<void>();
      startGates.set(session, gate.promise);
      return () => {
        startGates.delete(session);
        gate.resolve();
      };
    },
    holdInterrupt: (session: string): (() => void) => {
      const gate = Promise.withResolvers<void>();
      interruptGates.set(session, gate.promise);
      return () => {
        interruptGates.delete(session);
        gate.resolve();
      };
    },
    // A turn's choice of the model waits: its stream is open, and its prompt
    // is not out.
    holdModel: (): (() => void) => {
      const gate = Promise.withResolvers<void>();
      modelGate = gate.promise;
      return () => {
        modelGate = null;
        gate.resolve();
      };
    },
    has: (session: string) => nodes.has(session),
    // A session with an execution, not one that is about to start.
    works: (session: string) => node(session).state !== "idle",
    // Items that wait in a session's inbox.
    waiting: (session: string) => node(session).items.map((item) => item.kind),
    running: () =>
      [...nodes.values()].flatMap((entry) =>
        entry.state === "idle" && !entry.starting ? [] : [entry.id],
      ),
  };
}
