// The retry-once rule of an OpenCode turn (GitHub #87): the real OpenCodeTransport (server/backends/opencode/transport.ts: send, its retry, the
// deadline of the stream, the health probe, the recovery, clearLostInput, steer and abort) and the real rule of a server for a turn
// (validateServerForTurn, markReplaceable and markUnresponsive of supervisor.ts), on a server in memory.
// The TLA+ original is formal/opencode-retry/RetryOnce.tla. Different on purpose: a server that is slow holds each new request and stream frame
// and runs on (SlowVerdict); the deadlines are timers of their own, so a verdict takes several steps.
// Left out: TypeOK (types); Termination (it needs fairness): `notStuck` says that an open turn always has something that can still happen.
import { OpenCodeTransport } from "../../../server/backends/opencode/transport.ts";
import { ServerForTurn } from "../../../server/backends/opencode/supervisor.ts";
import { OPENCODE_SAFETY_PLUGIN_ID } from "../../../server/backends/opencode/safety-plugin-tool.ts";
import { openCodeSafetyPluginDir } from "../../../server/backends/opencode/profile-paths.ts";
import { net } from "../stand-ins/net.ts";

// The configuration.
const OLD_LOST: boolean = false; // an earlier lost turn left a user message as the last one of the history
const OTHER_TURN: boolean = false; // another agent's turn runs on the first server
const DEATHS: boolean = true;
const STEERS: boolean = false;
const STOPS: boolean = false;
const STARTS: boolean = false; // the start of the replacement takes a step of its own
const RETURNS: boolean = false; // a slow server can answer again
const FAILURES: number = 1; // how many times a server freezes, turns slow or exits
const KILLS_FIRST: boolean = true; // A2: the lost server has exited before its replacement answers
const PERSISTS: boolean = true; // A5: the input is in the history before the run acts

type TheServer = "s1" | "s2";
type TheSilence = "frozen" | "slow";
type Name = "s1" | "s2";
type State = "off" | "up" | "slow" | "frozen" | "dead";
type Run =
  | "idle"
  | "sched"
  | "took"
  | "delivered"
  | "actedUnwritten"
  | "acted"
  | "done"
  | "stopped";
type Stream = {
  server: Name;
  queue: string[];
  read: {
    answer: (value: unknown) => void;
    refuse: (error: unknown) => void;
  } | null;
  closed: boolean;
};
type Held = {
  server: Name;
  answer: () => void;
  refuse: (error: unknown) => void;
};
type Timer = { at: number; run: () => void };

// The database outlives each server: the pending inputs, the history, and how many runs acted on the turn's text.
let rows: string[] = [];
let history: { id: string; type: "user" | "assistant" }[] = [
  { id: "msg_old1", type: "assistant" },
  ...(OLD_LOST ? [{ id: "msg_old2", type: "user" as const }] : []),
];
let acts = 0;
let tookFirst = false;
let state: Record<Name, State> = { s1: "up", s2: "off" };
let runs: Record<Name, Run> = { s1: "idle", s2: "idle" };
let took: Record<Name, string[]> = { s1: [], s2: [] };
let interrupted: Record<Name, boolean> = { s1: false, s2: false };
let frames: Record<Name, string[]> = { s1: [], s2: [] };
// A prompt that reached the server and is not queued yet.
let prompts: { server: Name; id: string; answer: () => void }[] = [];
let streams: Stream[] = [];
let held: Held[] = [];
let timers: Timer[] = [];
let failures = 0;
let starting: (() => void)[] = [];
// The turn.
let started = false;
let inputs: string[] = []; // the ids of the turn's prompts
let ends: string[] = [];
let begins = 0;
let lostTwice = false; // the turn failed on its second attempt, on a server that does not answer
let steered = false;
let stopped = false;
let seen = {
  retried: false,
  sameServer: false,
  taken: false,
  second: false,
  stopInWait: false,
};

const SESSION = "ses_1";
const PORT: Record<string, Name> = { "4001": "s1", "4002": "s2" };
const PID: Record<number, Name> = { 41: "s1", 42: "s2" };
const refusedError = () =>
  Object.assign(new TypeError("refused"), { code: "ECONNREFUSED" });
const bytes = (text: string) =>
  Uint8Array.from([...text].map((letter) => letter.charCodeAt(0)));
const json = (value: unknown, status = 200) => ({
  ok: status < 400,
  status,
  headers: {},
  json: async () => value,
  body: { getReader: () => null, cancel: async () => {} },
});
const nothing = () => ({
  ok: true,
  status: 204,
  headers: {},
  json: async () => null,
  body: null,
});

const give = (stream: Stream) => {
  if (!stream.read || stream.queue.length === 0) return;
  const { answer } = stream.read;
  stream.read = null;
  answer({ done: false, value: bytes(stream.queue.shift()!) });
};
const openStream = (server: Name, signal: any) => {
  const stream: Stream = {
    server,
    queue: [": connected\n\n"],
    read: null,
    closed: false,
  };
  streams = [...streams, stream];
  const close = (error: unknown) => {
    if (stream.closed) return;
    stream.closed = true;
    streams = streams.filter((other) => other !== stream);
    stream.read?.refuse(error);
    stream.read = null;
  };
  signal?.addEventListener("abort", () => close(new Error("aborted")));
  return {
    ok: true,
    status: 200,
    headers: {},
    json: async () => null,
    body: {
      getReader: () => ({
        read: () =>
          new Promise((answer, refuse) => {
            if (stream.closed) return refuse(new Error("closed"));
            stream.read = { answer, refuse };
            give(stream);
          }),
        cancel: async () => close(new Error("cancelled")),
      }),
      cancel: async () => close(new Error("cancelled")),
    },
  };
};
const PLUGIN = {
  id: OPENCODE_SAFETY_PLUGIN_ID,
  source: { type: "local", path: openCodeSafetyPluginDir("/profile") },
  state: { status: "active" },
};
const answerOf = (
  server: Name,
  method: string,
  path: string,
  body: any,
  signal: any,
): any => {
  if (path === "/api/info") return json({ version: "x" });
  if (path === "/api/event") return openStream(server, signal);
  if (path === "/api/model")
    return json({
      data: [
        {
          id: "model",
          modelID: "model",
          providerID: "provider",
          name: "model",
          variants: [],
          cost: [],
          status: "active",
          enabled: true,
          limit: { context: 1, output: 1 },
        },
      ],
    });
  if (path === "/api/provider")
    return json({
      data: [{ id: "provider", name: "Provider", activation: "enabled" }],
    });
  if (path === "/api/plugin") return json({ data: [PLUGIN] });
  if (path === "/api/config")
    return json([
      {
        type: "document",
        info: { agents: { "isomux-cron": { mode: "primary" } } },
      },
    ]);
  if (path === "/api/session/active")
    return json({
      data:
        runs[server] === "idle" ||
        runs[server] === "done" ||
        runs[server] === "stopped"
          ? {}
          : { [SESSION]: {} },
    });
  if (path === `/api/session/${SESSION}` && method === "GET")
    return json({ data: { id: SESSION, time: {} } });
  if (path.endsWith("/message"))
    return json({
      data: history.map((item) => ({
        ...item,
        time: { created: 1 },
        ...(item.type === "user" ? { text: "t" } : { content: [] }),
      })),
    });
  if (path.endsWith("/inbox"))
    return json({ data: rows.map((id) => ({ id })) });
  if (path.includes("/inbox/") && method === "DELETE") {
    rows = rows.filter(
      (id) => id !== decodeURIComponent(path.split("/").pop()!),
    );
    return nothing();
  }
  if (path.endsWith("/interrupt")) {
    interrupted = { ...interrupted, [server]: true };
    return nothing();
  }
  if (path.endsWith("/prompt") && body.delivery === "steer")
    return json({ data: { id: body.id } });
  if (method === "GET") return json({ data: [] });
  return nothing();
};
// A server that is up answers at once, but a prompt waits for its own step. A silent one holds the request, and one that is gone refuses it.
net.answer = (url: any, init: any) => {
  const server = PORT[url.port];
  const method = init.method ?? "GET";
  const body = init.body ? JSON.parse(init.body) : null;
  if (state[server] === "dead" || state[server] === "off")
    return Promise.reject(refusedError());
  return new Promise((answer, refuse) => {
    if (init.signal?.aborted) return refuse(new Error("aborted"));
    init.signal?.addEventListener("abort", () => {
      held = held.filter((one) => one.refuse !== refuse);
      refuse(new Error("aborted"));
    });
    if (url.pathname.endsWith("/prompt") && body.delivery !== "steer") {
      inputs = [...inputs, body.id];
      prompts = [
        ...prompts,
        {
          server,
          id: body.id,
          answer: () => answer(json({ data: { id: body.id } })),
        },
      ];
      return;
    }
    const now = () =>
      answer(answerOf(server, method, url.pathname, body, init.signal));
    if (state[server] === "up") now();
    else held = [...held, { server, answer: now, refuse }];
  });
};

// Time stands still; the next timer comes when a step says so.
const scheduler = {
  setTimeout: (run: () => void, ms: number) => {
    const timer = { at: ms, run };
    timers = [...timers, timer];
    return timer;
  },
  clearTimeout: (timer: unknown) => {
    timers = timers.filter((other) => other !== timer);
  },
};
const exits = (server: Name) => {
  if (state[server] === "dead") return;
  state = { ...state, [server]: "dead" };
  for (const stream of streams.filter((one) => one.server === server)) {
    stream.closed = true;
    stream.read?.refuse(refusedError());
    stream.read = null;
  }
  streams = streams.filter((one) => one.server !== server);
  const waits = held.filter((one) => one.server === server);
  held = held.filter((one) => one.server !== server);
  for (const one of waits) one.refuse(refusedError());
};
const lease = new (ServerForTurn as any)(
  // The start helper: it stops a marked or an unreachable server first, and waits for its exit (start-server.ts).
  async function (this: any) {
    if (KILLS_FIRST) exits("s1");
    if (STARTS)
      await new Promise<void>((done) => (starting = [...starting, done]));
    if (state.s2 === "off") state = { ...state, s2: "up" };
    this.record = { pid: 42 };
  },
  async (record: { pid: number }) =>
    state[PID[record.pid]] === "dead"
      ? "unreachable"
      : state[PID[record.pid]] === "up"
        ? "healthy"
        : "busy",
  (pid: number) => state[PID[pid]] !== "dead",
);
lease.record = { pid: 41 };
const supervisor = {
  acquire: async () => ({
    get baseUrl() {
      return "http://127.0.0.1:" + (lease.record.pid === 41 ? "4001" : "4002");
    },
    authHeader: "x",
    profileDir: "/profile",
    get pid() {
      return lease.record.pid;
    },
    get serverKey() {
      return String(lease.record.pid);
    },
    replacementPending: false,
    hasLaunchVariable: () => false,
    mcpServers: [],
    settle: () => {},
    release: () => {},
    beginTurn: () => {
      begins = begins + 1;
      return lease.validateServerForTurn(OTHER_TURN);
    },
    recoverBeforePrompt: () => lease.validateServerForTurn(OTHER_TURN, true),
    endTurn: () => {},
    serverStopped: (pid: number) =>
      lease.record.pid !== pid || state[PID[pid]] === "dead",
    markUnresponsive: lease.marks.markUnresponsive,
  }),
};
const transport: any = new OpenCodeTransport({
  supervisor,
  cwd: "/w",
  model: "provider/model",
  systemPrompt: "system",
  sessionId: SESSION,
  eventStreamDeadlineMs: 1000,
  deadlineScheduler: scheduler,
  safeErrorSink: () => {},
  turnRetrySink: () => {
    seen = {
      ...seen,
      retried: true,
      sameServer: seen.sameServer || lease.record.pid === 41,
    };
  },
} as never);

export const send = () => {
  if (started) return;
  started = true;
  void transport.send(
    [{ type: "text", text: "go" }],
    (event: { kind: string; status: string; error?: string }) => {
      if (event.kind !== "turn_completed") return;
      ends = [...ends, event.status];
      lostTwice =
        lostTwice || (begins === 2 && state[PID[lease.record.pid]] !== "up");
      const isTaken =
        event.status === "failed" &&
        inputs.length === 1 &&
        history.some((item) => item.id === inputs[0]);
      seen = {
        ...seen,
        taken: seen.taken || isTaken,
        second:
          seen.second || (event.status === "failed" && inputs.length === 2),
      };
    },
  );
};
const works = (server: Name) =>
  state[server] === "up" || state[server] === "slow";
const say = (
  server: Name,
  type: string,
  data: Record<string, unknown> = {},
) => {
  frames = {
    ...frames,
    [server]: [
      ...frames[server],
      `data: ${JSON.stringify({ type, created: 2, data: { sessionID: SESSION, ...data } })}\n\n`,
    ],
  };
};
// The prompt route: a row, a run that will start, and the answer.
export const enqueue = (server: TheServer) => {
  const prompt = prompts.find((one) => one.server === server);
  if (!prompt || !works(server)) return;
  prompts = prompts.filter((other) => other !== prompt);
  rows = [...rows, prompt.id];
  if (runs[server] === "idle") runs = { ...runs, [server]: "sched" };
  say(server, "session.inbox.enqueued", { inboxID: prompt.id });
  if (state[server] === "up") prompt.answer();
  else held = [...held, { server, answer: prompt.answer, refuse: () => {} }];
};
const writesUsers = (server: Name) => {
  history = [
    ...history,
    ...took[server].map((id) => ({ id, type: "user" as const })),
  ];
  for (const id of took[server])
    say(server, "session.inbox.delivered", { inboxID: id });
};
// The run takes each pending row with its prompt.
export const take = (server: TheServer) => {
  if (
    !works(server) ||
    runs[server] !== "sched" ||
    interrupted[server] ||
    rows.length === 0
  )
    return;
  took = { ...took, [server]: rows };
  tookFirst = tookFirst || rows.includes(inputs[0]);
  rows = [];
  if (PERSISTS) writesUsers(server);
  runs = { ...runs, [server]: PERSISTS ? "delivered" : "took" };
};
export const writeUser = (server: TheServer) => {
  if (
    PERSISTS ||
    !works(server) ||
    !["took", "actedUnwritten"].includes(runs[server])
  )
    return;
  writesUsers(server);
  runs = { ...runs, [server]: runs[server] === "took" ? "delivered" : "acted" };
};
// The run acts: its reply is written and its tool runs.
export const act = (server: TheServer) => {
  if (
    !works(server) ||
    interrupted[server] ||
    !(runs[server] === "delivered" || runs[server] === "took")
  )
    return;
  if (took[server].some((id) => inputs.includes(id))) acts = acts + 1;
  if (runs[server] === "took") {
    runs = { ...runs, [server]: "actedUnwritten" };
    return;
  }
  history = [...history, { id: "msg_reply_" + server, type: "assistant" }];
  runs = { ...runs, [server]: "acted" };
  say(server, "session.step.started", {
    assistantMessageID: "msg_reply_" + server,
    agent: "build",
  });
};
export const finish = (server: TheServer) => {
  if (
    !works(server) ||
    !(
      runs[server] === "acted" ||
      (interrupted[server] &&
        !["idle", "done", "stopped"].includes(runs[server]))
    )
  )
    return;
  const isDone = runs[server] === "acted";
  runs = { ...runs, [server]: isDone ? "done" : "stopped" };
  say(
    server,
    isDone ? "session.execution.succeeded" : "session.execution.interrupted",
    isDone ? {} : { reason: "user" },
  );
};
// The oldest frame leaves the server: to its open streams, or to nobody.
export const emit = (server: TheServer) => {
  if (state[server] !== "up" || frames[server].length === 0) return;
  const [first, ...rest] = frames[server];
  frames = { ...frames, [server]: rest };
  for (const stream of streams)
    if (stream.server === server) {
      stream.queue.push(first);
      give(stream);
    }
};
export const freeze = (server: TheServer, how: TheSilence) => {
  if (
    failures === FAILURES ||
    state[server] !== "up" ||
    (how as string) === "none"
  )
    return;
  failures = failures + 1;
  state = { ...state, [server]: how };
};
// A slow server is quick again: what it held is answered.
export const comeBack = (server: TheServer) => {
  if (!RETURNS || state[server] !== "slow") return;
  state = { ...state, [server]: "up" };
  const waits = held.filter((one) => one.server === server);
  held = held.filter((one) => one.server !== server);
  for (const one of waits) one.answer();
};
export const exit = (server: TheServer) => {
  if (
    !DEATHS ||
    failures === FAILURES ||
    !["up", "slow", "frozen"].includes(state[server])
  )
    return;
  failures = failures + 1;
  exits(server);
};
export const startDone = () => {
  const done = starting[0];
  if (!done) return;
  starting = starting.slice(1);
  done();
};
// Time passes to the next timer. A server that is up sends heartbeats and answers, so no deadline of it passes.
export const wait = () => {
  const now = lease.record ? state[PID[lease.record.pid]] : "up";
  if (now === "up" || timers.length === 0) return;
  const next = timers.reduce((first, one) => (one.at < first.at ? one : first));
  timers = timers
    .filter((one) => one !== next)
    .map((one) => ({ ...one, at: one.at - next.at }));
  next.run();
};
export const steer = () => {
  if (!STEERS || steered || stopped || !started || ends.length > 0) return;
  void transport.steer("more", "st1").then((isIn: boolean) => {
    if (isIn) steered = true;
  });
  if (transport.turn.effect) steered = true;
};
export const stop = () => {
  if (!STOPS || stopped || !started || ends.length > 0) return;
  stopped = true;
  if (transport.turn.retrying) seen = { ...seen, stopInWait: true };
  void transport.abort();
};

export const noDoubleAct = (): boolean => acts <= 1;
// The lost input and the retry's input are never both in the conversation.
export const noTextTwice = (): boolean =>
  history.filter((item) => inputs.includes(item.id)).length <= 1;
export const completesOnce = (): boolean => ends.length <= 1;
// A turn whose input no run took, with no steer and no stop, fails only when the retry's server is lost too.
export const retryWhenClean = (): boolean =>
  ends[0] !== "failed" || tookFirst || steered || stopped || lostTwice;
// An open turn has something that can still happen: a timer, a prompt, a frame, or a run.
export const notStuck = (): boolean =>
  !started ||
  ends.length > 0 ||
  timers.length > 0 ||
  starting.length > 0 ||
  prompts.length > 0 ||
  (["s1", "s2"] as Name[]).some(
    (one) =>
      works(one) &&
      (frames[one].length > 0 ||
        !["idle", "done", "stopped"].includes(runs[one])),
  );
