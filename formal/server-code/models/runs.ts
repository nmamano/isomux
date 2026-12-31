// The runs of one schedule: the real manager of server/cronjob-manager.ts on its real files, its real run slots and boot check, the real
// limit checks at a run start (server/office-managers.ts, cron-agent-limits.ts) and the real send to a target agent
// (server/isomux-office.ts). The TLA+ original is formal/schedules/Runs.tla.
import { createCronjobManager } from "../../../server/cronjob-manager.ts";
import { cronFiles } from "part:cron-files";
import { createRunLimits } from "part:run-limits";
import { createRunTarget } from "part:run-target";
import { MEMBER_PACK_PRESETS } from "../../../shared/pack-fit.ts";
import { broken, disk } from "../stand-ins/fs.ts";
import { modelHost } from "../stand-ins/member-host.ts";

// The configuration.
const KIND: string = "session"; // what a run does: "session", "command" or "target" (a message to an agent)
const ISOLATED: boolean = false; // the owner has their own OS user
const TIMED: boolean = true;
const LAST: number = 6; // the last clock value; a slot comes every 2
const MAX_RUNS: number = 3;
const RESTARTS: number = 2;
const CHANGES: number = 0;
const FAMILIES: string = ""; // of "maker pack triggers wait edit"
const CRASH: boolean = true;
const FAILED_SAVES: number = 0;

const STEP = 150_000; // half of the shortest interval
const STOP_SHOWS = 1_000; // the wait of a run's end for a server stop (server/restart-wake.ts)
const GO_ON = 10_000; // the wait of a cut run after the boot
const PERIOD = 2;
type Slot = 0 | 1 | 2;
type Fault = "none" | "cronjobs.json" | "runs.json";
type Flight = {
  run: string;
  stage: "check" | "await" | "running";
  ended: boolean;
  go: (value?: any) => void;
};

let now = 1;
let changes = 0;
let restarts = 0;
let makerOk = true;
let packed = false;
let sendWorks = true;
let flights: Flight[] = [];
// The run whose wait ends in this step. What a step settles goes on after its last line, so the next step clears this.
let moving = "";
let passed: number[] = []; // the slots that the job moved past
let waitUntil = 0;
let turnedOnAt = 0;
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- a situation in runs.cases.ts reads it
let turnedOnLate = false;
let told: string[] = [];
let owed: string[] = [];
let failures = 0;
let faults = {
  start: false,
  waited: false,
  caughtUp: false,
  notice: false,
  again: false,
};
let seen = {
  waitOver: false,
  lateRefused: false,
  packEnds: false,
  caught: false,
  keptAtBoot: false,
  refused: false,
  webhook: false,
  cutTwice: false,
};
// The runs that a restart cut and that wait to go on, with the timer of each; and the runs that went on.
let cut: { run: string; start: () => void }[] = [];
let wentOn: string[] = [];
let goesOnNow: (() => void)[] = [];
let stopping = { on: false };
let server: any = null;
let tickNow: any = null;

const isDead = () => disk.left === 0;
const begin = (fault: Fault = "none", run = "") => {
  moving = run;
  broken.file = fault === "none" ? "" : fault;
  if (fault !== "none") failures = failures + 1;
};
const member = () => ({
  id: "m",
  name: "m",
  role: "member",
  ...(packed ? { pack: MEMBER_PACK_PRESETS.workWithAgents } : {}),
});
const maker = () => ({
  kind: "ordinary" as const,
  // A message to an agent runs in no folder: only a maker below Standard may not send it.
  maker: {
    name: "maker",
    userId: "m",
    agentType: "opencode",
    permissionMode: makerOk ? "bypassPermissions" : "default",
    cwd: "/w",
    access: makerOk || KIND !== "target" ? "standard" : "chat",
  },
});
const limits = createRunLimits(member as never, maker as never);
const allowed = () => makerOk && (!packed || KIND === "target");

const JOB = () => server.listCronjobs()[0];
const saved = (): any => cronFiles.loadCronjobs()[0];
const jobId = () => saved().id;
const rows = (): any[] => cronFiles.loadRuns(jobId());
const lastRow = () => rows()[rows().length - 1]?.id ?? "";
const rowOf = (run: string) => rows().find((row) => row.id === run);
const families = (name: string) => FAMILIES.includes(name);

const wait = (run: string, stage: "check" | "await") =>
  new Promise<any>((go) => {
    if (isDead()) return;
    flights = [
      ...flights.filter((flight) => flight.run !== run),
      { run, stage, ended: false, go },
    ];
  });
// A session, a command or a message to the target begins.
const begins = (run: string, go: (value?: any) => void) => {
  if (isDead()) return;
  const mine = flights.find((flight) => flight.run === run);
  if (cut.some((one) => one.run === run)) {
    if (wentOn.includes(run) || KIND !== "session")
      faults = { ...faults, again: true };
    wentOn = [...wentOn, run];
    cut = cut.filter((one) => one.run !== run);
  }
  if (!allowed() || mine?.ended || rowOf(run)?.status === "failed")
    faults = { ...faults, start: true };
  flights = [
    ...flights.filter((flight) => flight.run !== run),
    { run, stage: "running", ended: false, go },
  ];
};
const thisRun = () => moving || lastRow();

// A session names itself first, as the engines do; a resumed one has its name.
const openSession = (options: { agentId: string }, resumed: boolean) => {
  const run = options.agentId.slice("cronrun-".length);
  let answer: (events: any[]) => void = () => {};
  const turn = new Promise<any[]>((go) => {
    answer = go;
  });
  let close: () => void = () => {};
  const closed = new Promise<void>((go) => {
    close = go;
  });
  let at = 0;
  begins(run, answer);
  let named = resumed;
  return {
    stream: () => ({
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          if (!named) {
            named = true;
            return {
              value: { kind: "system_init", sessionId: `s-${run}` },
              done: false,
            };
          }
          const events = await turn;
          const value = events[at];
          at = at + 1;
          return value
            ? { value, done: false }
            : { value: undefined, done: true };
        },
      }),
    }),
    send: async () => {},
    close,
    processEnded: () => closed,
    canAbortInPlace: () => false,
  };
};

// The streak that the run ends: the failed unattended rows since the last completed one.
const unattended = (row: any) => row.trigger !== "manual";
const streak = () => {
  const all = rows();
  const from = all.map((row) => row.status).lastIndexOf("completed") + 1;
  return all
    .slice(from)
    .filter((row) => row.status === "failed" && unattended(row)).length;
};
const onEvent = (event: any) => {
  if (
    isDead() ||
    event.type !== "cronjob_run_updated" ||
    event.run.status === "running" ||
    event.run.status === "skipped"
  )
    return;
  const { id } = event.run;
  flights = flights
    .filter(
      (flight) =>
        flight.run !== id || (flight.stage !== "running" && id !== moving),
    )
    .map((flight) => (flight.run === id ? { ...flight, ended: true } : flight));
  if (
    event.run.status === "failed" &&
    unattended(event.run) &&
    streak() === 1 &&
    rowOf(id)?.status === "failed"
  )
    owed = [...owed, id];
};
const reportFailure = (_job: unknown, notice: { agentBody: string }) => {
  if (isDead()) return;
  const run = notice.agentBody.split(" ")[1];
  const k = streak();
  if (told.includes(run) || k === 0 || (k - 1) % 5 !== 0)
    faults = { ...faults, notice: true };
  told = [...told, run];
};

const agents = {
  prepareEnqueue: () =>
    KIND === "target" ? wait(thisRun(), "await") : Promise.resolve(),
  enqueueMessage: () => {
    if (KIND === "target") begins(thisRun(), () => {});
    return sendWorks
      ? { ok: true, messageId: "q" }
      : { ok: false, error: "agent_stopped" };
  },
  getAgent: () => ({ name: "t" }),
};
const runningRows = (): string[] =>
  (cronFiles.loadCronjobs().length === 0 ? [] : rows())
    .filter((row) => row.status === "running")
    .map((row) => row.id);
const boot = () => {
  goesOnNow = [];
  const mine = { on: false };
  stopping = mine;
  if (ISOLATED)
    modelHost.host = {
      member: "m",
      home: () => "/w",
      agentRoot: () => "/w",
      baseEnv: () => ({}),
      fs: {
        // A command waits here after its check; a session before it.
        stat: async () => {
          await wait(thisRun(), KIND === "session" ? "check" : "await");
          return { type: "dir" };
        },
        enter: async () => {},
        realpath: async (path: string) => path,
        rm: async () => {},
      },
    };
  const target = createRunTarget(
    {
      listCronjobs: () => server.listCronjobs(),
      turnOffCronjob: (id: string, why: any) => server.turnOffCronjob(id, why),
    },
    agents,
    () => "ok",
    member as never,
  );
  server = createCronjobManager({
    resolveBackend: () => ({
      createSession: (options: any) => openSession(options, false),
      resumeSession: (_id: string, options: any) => openSession(options, true),
      checkSessionResumable: () => null,
    }),
    resolveEnv: () => ({}),
    resolveEnvironmentKey: () => "key",
    resolveEnvironmentRevision: () => "1",
    resolveUser: () => undefined,
    persistence: cronFiles,
    clock: { now: () => now * STEP },
    scheduler: {
      setTimeout: (run: () => void, ms: number) => {
        if (ms === STOP_SHOWS) setImmediate(run);
        if (ms === GO_ON) goesOnNow = [...goesOnNow, run];
        return 0;
      },
      clearTimeout: () => {},
      setInterval: (tick: () => void) => {
        tickNow = tick;
        return 0;
      },
      clearInterval: () => {},
    },
    eventSink: onEvent,
    limitRefusal: limits.limitRefusal,
    memberLimitCheck: async (job: any) => {
      if (KIND === "command") await wait(thisRun(), "check");
      return limits.memberLimitCheck(job);
    },
    prepareSkillFolder: async () => {
      await wait(thisRun(), "await");
      return true;
    },
    runCommand: async () => ({
      done: new Promise((go) => {
        begins(thisRun(), go);
      }),
    }),
    deliverToAgent: target.deliverCronjobToAgent,
    reportFailure,
    isStopping: () => mine.on,
  } as never);
  const open = runningRows();
  server.startCronjobScheduler();
  // The boot goes on with the oldest first; the other cut rows it ended.
  cut = open
    .filter((run) => rowOf(run)?.status === "running")
    .map((run, i) => ({ run, start: goesOnNow[i] }));
  if (open.some((run) => wentOn.includes(run)))
    seen = { ...seen, cutTwice: true };
  return target;
};
disk.files = { "/w/file": "" };
let office = boot();
server.addCronjob({
  name: "job",
  schedule: TIMED ? { type: "interval", minutes: 5 } : { type: "none" },
  prompt: "p",
  cwd: "/w",
  agentType: "opencode",
  username: "m",
  userId: "m",
  createdByAgentId: "maker",
  ...(KIND === "session" ? {} : { target: { kind: "agent", agentId: "t" } }),
  ...(KIND === "command" ? { command: "true" } : {}),
});

const free = () => rows().length < MAX_RUNS;
const slotOf = (job: any) =>
  job.nextFireAt === null ? 0 : job.nextFireAt / STEP;
const isDue = () =>
  JOB().enabled && slotOf(JOB()) !== 0 && now >= slotOf(JOB());

const takeSlot = () => {
  const slot = slotOf(JOB());
  const due = isDue();
  const before = rows().length;
  tickNow();
  if (!due) return;
  if (slotOf(JOB()) !== slot && !passed.includes(slot))
    passed = [...passed, slot];
  const row = rows()[before];
  if (!row) return;
  if (turnedOnAt !== 0 && slot <= turnedOnAt)
    faults = { ...faults, caughtUp: true };
  if (row.status === "skipped") return;
  if (seen.keptAtBoot) seen = { ...seen, caught: true, keptAtBoot: false };
  if (row.status === "failed") seen = { ...seen, refused: true };
  if (now < waitUntil) faults = { ...faults, waited: true };
  else if (waitUntil !== 0) seen = { ...seen, waitOver: true };
  waitUntil = 0;
};
const withFault = (fault: Fault, step: () => void) => {
  if (!server || (fault !== "none" && failures === FAILED_SAVES)) return;
  begin(fault);
  step();
  broken.file = "";
};
export const tick = (fault: Fault) =>
  withFault(fault, () => {
    if (isDue() ? free() : FAILED_SAVES > 0) takeSlot();
  });
const goesDown = () => {
  begin();
  restarts = restarts + 1;
  cut = [];
  goesOnNow = [];
  server = null;
  tickNow = null;
  flights = [];
};
// The server dies between the row of a run and the save of the job's next slot.
export const tickAndCrash = () => {
  if (!server || !CRASH || restarts === RESTARTS || !isDue() || !free()) return;
  begin();
  disk.left = 1;
  takeSlot();
  disk.left = -1;
  goesDown();
};
export const crash = () => {
  if (server && CRASH && restarts < RESTARTS) goesDown();
};
// The server stops: its hook runs, and the engines and commands get the signal too.
export const stop = () => {
  if (!server || restarts === RESTARTS) return;
  begin();
  stopping.on = true;
  server.serverStops();
  for (const flight of flights)
    if (flight.stage === "running")
      flight.go(
        KIND === "command"
          ? {
              exitCode: 143,
              signal: null,
              timedOut: false,
              durationMs: 0,
              output: "",
            }
          : [{ kind: "error", message: "terminated by signal SIGTERM" }],
      );
  goesDown();
};
// A run that a restart cut goes on.
export const goOn = (which: Slot) => {
  const one = cut[which];
  if (
    !server ||
    !one?.start ||
    flights.some((flight) => flight.run === one.run)
  )
    return;
  begin("none", one.run);
  const { start } = one;
  cut = cut.map((other) =>
    other === one ? { ...other, start: undefined as never } : other,
  );
  start();
};
export const start = (fault: Fault) => {
  if (server || (fault !== "none" && failures === FAILED_SAVES)) return;
  const old = saved();
  const slot = slotOf(old);
  begin(fault);
  office = boot();
  broken.file = "";
  const overdue = old.enabled && slot !== 0 && slot <= now;
  if (overdue && slotOf(JOB()) !== slot && !passed.includes(slot))
    passed = [...passed, slot];
  seen = { ...seen, keptAtBoot: overdue && isDue() };
};
export const advance = () => {
  if (now === LAST || (server && isDue() && free())) return;
  begin();
  now = now + 1;
};

export const runNow = () => {
  if (!server || !families("triggers") || !free()) return;
  begin();
  server.runCronjobNow(JOB().id, "m");
};
export const webhookRun = () => {
  if (!server || !families("triggers") || !free()) return;
  begin();
  server.runCronjobFromWebhook(JOB().id, { id: "h", deliveryId: "d" }, "data");
  if (
    flights.some(
      (flight) => flight.stage === "running" && flight.run === lastRow(),
    )
  )
    seen = { ...seen, webhook: true };
};

// An await of a run's start ends.
export const proceed = (which: Slot, sent: boolean) => {
  const flight = flights[which];
  if (
    !server ||
    !flight ||
    flight.stage === "running" ||
    (!sent && KIND !== "target")
  )
    return;
  if (flight.ended) flights = flights.filter((other) => other !== flight);
  else if (flight.stage === "await" && !allowed())
    seen = { ...seen, lateRefused: true };
  begin("none", flight.run);
  sendWorks = sent;
  flight.go();
};
// A run ends by itself; `limit`: a usage limit stopped it, with its reset one or two steps later.
export const end = (
  which: Slot,
  how: "completed" | "failed" | "limit",
  reset: 0 | 1 | 2,
  fault: Fault,
) => {
  const flight = flights[which];
  if (
    !server ||
    !flight ||
    flight.stage !== "running" ||
    KIND === "target" ||
    (fault !== "none" && failures === FAILED_SAVES)
  )
    return;
  if (
    (how === "limit") !== (reset !== 0) ||
    (how === "limit" && (KIND !== "session" || !families("wait")))
  )
    return;
  if (how === "limit" && TIMED && rowOf(flight.run))
    waitUntil = Math.max(waitUntil, now + reset);
  begin(fault, flight.run);
  sendWorks = how === "completed";
  if (KIND === "command")
    flight.go({
      exitCode: how === "completed" ? 0 : 1,
      signal: null,
      timedOut: false,
      durationMs: 0,
      output: how === "completed" ? "" : "x",
    });
  else
    flight.go([
      ...(how === "limit"
        ? [{ kind: "usage_limit_stop", resetsAtMs: (now + reset) * STEP }]
        : []),
      how === "completed"
        ? { kind: "turn_completed", status: "completed" }
        : { kind: "turn_completed", status: "failed", error: "e" },
    ]);
};

const change = (family: string, make: () => boolean | void) => {
  if (!server || changes === CHANGES || !families(family)) return;
  begin();
  if (make() !== false) changes = changes + 1;
};
export const changeMaker = () =>
  change("maker", () => {
    makerOk = !makerOk;
  });
export const changePack = () =>
  change("pack", () => {
    if (KIND === "target") return false;
    packed = !packed;
    const live = flights.filter((flight) => !flight.ended).length;
    if (packed) office.turnOffSchedulesAbovePack(() => true);
    if (flights.filter((flight) => !flight.ended).length < live)
      seen = { ...seen, packEnds: true };
  });
export const editSchedule = () =>
  change("edit", () => {
    server.updateCronjob(JOB().id, { schedule: JOB().schedule });
    waitUntil = 0;
  });
export const turnOnOrOff = () =>
  change("edit", () => {
    const on = !JOB().enabled;
    if (on) {
      turnedOnAt = now;
      turnedOnLate = isDueWhenOn();
      waitUntil = 0;
    }
    server.updateCronjob(JOB().id, { enabled: on });
  });
const isDueWhenOn = () => slotOf(JOB()) !== 0 && slotOf(JOB()) <= now;

const scheduled = () => rows().filter((row) => row.trigger === "scheduled");
export const oneRunPerSlot = (): boolean =>
  new Set(scheduled().map((row) => row.slotAt)).size === scheduled().length;
export const spaced = () => {
  const fires = scheduled()
    .filter((row) => row.status !== "skipped")
    .map((row) => row.startedAt / STEP);
  return fires.every((at, i) => i === 0 || at - fires[i - 1] >= PERIOD);
};
export const noSlotLost = (): boolean =>
  passed.every((slot) => scheduled().some((row) => row.slotAt === slot * STEP));
export const makerLimitsAtStart = (): boolean => !faults.start;
export const waitHolds = (): boolean => !faults.waited;
export const noCatchUpAfterOn = (): boolean => !faults.caughtUp;
export const noticeRule = (): boolean =>
  !faults.notice && owed.every((run) => told.includes(run));
export const noOverlap = (): boolean =>
  KIND === "target" ||
  flights.filter(
    (flight) => !flight.ended && rowOf(flight.run)?.trigger === "scheduled",
  ).length <= 1;
export const goOnOnce = (): boolean => !faults.again;
