// Telegram routes: outside messages through the real poll loop, inbound path and supervisor (server/telegram/), the agent's replies through
// the real reply route, the member's answers through the real ask routes on the real ask store, and the real route settings, with kills,
// moves, a member's removal, restarts, failed writes and a bot that is connected again during a download.
// The TLA+ original is formal/messaging/MessagingRoutes.tla with App = "tg" (its rules that name WhatsApp's bridge or Discord are not here).
// Different on purpose, as our server does it: a kill closes the agent's open drafts (server/office-event-fanout.ts).
// Left out: TypeOK (types), NoWireAfterChange with Limit inFlight (a documented limit: a Send that is on its way still arrives after a change of
// the route), an agent's edit of a message that it posted, and the pause of a member by company sign-in.
import { createAskStore } from "../../../server/asks.ts";
import { createAskFilePersistence } from "../../../server/ask-persistence.ts";
import { capabilitySet } from "../../../server/policy/capabilities.ts";
import { guardAllows } from "../../../server/policy/route-guard.ts";
import { askHandlers } from "../../../server/routes/handlers/asks.ts";
import { messagingHandlers } from "../../../server/routes/handlers/messaging.ts";
import { telegramHandlers } from "../../../server/routes/handlers/telegram.ts";
import {
  beginMemberRemoval,
  memberClosed,
  type MemberRemoval,
  reopenMember,
} from "../../../server/member-removal.ts";
import { createSentIds } from "../../../server/messaging/sent-ids.ts";
import { createMessagingReplies } from "../../../server/messaging/replies.ts";
import { createTelegramReplies } from "../../../server/telegram/replies.ts";
import { createTelegramRoutes } from "../../../server/telegram/routes.ts";
import { createTelegramSupervisor } from "../../../server/telegram/supervisor.ts";
import { TelegramApiError } from "../../../server/telegram/api.ts";
import {
  listBotMembers,
  openSeenRing,
  readBot,
  readOffset,
  writeBot,
  SENT_FILE,
} from "../../../server/telegram/store.ts";
import { ids } from "../stand-ins/crypto.ts";
import { broken, disk } from "../stand-ins/fs.ts";

// The configuration.
const OWNER: boolean = false; // the member m is an office owner too
const MAX_IN: number = 0; // outside messages
const MAX_REPLIES: number = 1;
const MAX_STEPS: number = 2; // changes of the office
const MAX_TRIES: number = 2; // sends per draft
const WITHDRAWS: boolean = true;
const UPDATES: boolean = true;
const REMOVES: boolean = true;
const STEP_ASKS: boolean = false;
const AGENT_CHANGES: string = "kill"; // kill (and revive), move, chat
const MEMBERS: boolean = false;
const IN_FLIGHT: boolean = false; // the office can change while a Send is on its way
const RESTARTS: number = 0;
const FAILED_WRITES: number = 0; // of sent.json
const CONNECTS: number = 0;

type Member = "m" | "o";
type Agent = "a1" | "a2";
type Kind = "send" | "dontSend" | "words" | "dismiss" | "postpone" | "rewrite";
type Who = "m" | "owner" | "token" | "agent" | "run" | "app";
type Changer = "memberSession" | "memberToken" | "memberStdAgent";
type Change = "a1" | "a2" | "bot" | "ask" | "read" | "p0" | "p1";
type Outcome = "ok" | "failed" | "unknownOut" | "unknownNot" | "okNotNoted";
// The arguments of the steps in this configuration: the search tries each combination in each state.
type TheAgent = "a1" | "a2";
type TheDraft = 0 | 1;
type TheKind = "send" | "dontSend";
type TheWho = "m";
type TheOutcome = "ok" | "failed" | "unknownOut" | "unknownNot";
type TheTakes = true; // false: the agent refuses the answer's text (a usage cap, a full queue)
type TheChanger = "memberSession";
type TheChange = "a1" | "a2" | "bot" | "ask" | "read" | "p1";
type TheProposal = "bot" | "p1";
type Flight = {
  ask: string;
  answer: (sent: unknown) => void;
  refuse: (error: unknown) => void;
};
type Poll = {
  bot: string;
  offset: number;
  signal: { aborted: boolean };
  answer: (updates: unknown) => void;
  refuse: (error: unknown) => void;
};

let steps = 0;
let phase: "live" | "passed" | "botGone" | "gone" = "live";
let removal: MemberRemoval | null = null;
let manager: Record<Agent, Member> = { a1: "m", a2: "o" };
let alive: Record<Agent, boolean> = { a1: true, a2: true };
let access: Record<Agent, "standard" | "chat"> = {
  a1: "standard",
  a2: "standard",
};
let routesMade = 0;
let unfit: string[] = []; // routes whose agent stopped fitting since their last update
// Telegram's side: one bot's updates, its open polls and downloads, and the messages on their way out.
let waiting: {
  bot: string;
  update: { update_id: number; message: unknown };
}[] = [];
let polls: Poll[] = [];
let downloads: (() => void)[] = [];
let timers: { run: () => void; ms: number }[] = [];
let flights: Flight[] = [];
let connecting: ((me: unknown) => void)[] = [];
let asked: string[] = []; // the tokens of those connects
let arrivals = 0;
let taken: string[] = []; // the outside messages that an agent took
// The drafts in the order they were made, and what the member's card shows of each.
let drafts: string[] = [];
let cards: Record<string, { text: string; at: number }> = {};
let replies = 0;
let tries: Record<string, number> = {};
let wentOut: Record<string, number> = {};
let closedUnsent: string[] = [];
let withdrawn: string[] = [];
let excused: string[] = [];
let told: Record<string, string> = {};
let restarts = 0;
let failedWrites = 0;
let connects = 0;
let stepAsk = "";
// The id counter goes back to here when an answer ends: its mark took an id, so each refused answer would make a new state.
let lastAskId = 0;
// What the call that runs now is.
let pressing: { who: Who; kind: Kind; ask: string; shown: string } | null =
  null;
let replying = false;
let takes = true;
let faults = {
  unmarked: false,
  wrongAgent: false,
  silentRevive: false,
  answeredByOther: false,
  noPress: false,
  deadRoute: false,
  directOnAsk: false,
  changedByOther: false,
  withdrawnSent: false,
};
let seen = { again: false, staysDead: false, refused: false };

disk.folders = [];
const isOwner = (id: string) =>
  id === "o" || (OWNER && id === "m" && phase !== "gone");
const isMember = (id: string) => id === "o" || phase !== "gone";
const agentOf = (id: string) =>
  id in alive && alive[id as Agent]
    ? {
        userId: manager[id as Agent],
        managerUserId: manager[id as Agent],
        roomId: "room",
        name: id,
        access: access[id as Agent],
      }
    : null;
const fits = (id: string) =>
  alive[id as Agent] &&
  (manager[id as Agent] === "m" || isOwner("m")) &&
  access[id as Agent] !== "chat";
const stored = () => routes.rows("m");
const live = () => stored()[0] ?? null;
// The truth, apart from the server's own checks: the route exists, its member is not past the disconnect, and its agent may take it.
const routeOk = (id: string) => {
  const row = stored().find((one) => one.id === id);
  return (
    row !== undefined &&
    (phase === "live" || phase === "passed") &&
    fits(row.agentId)
  );
};

// Telegram's Bot API.
const answerPolls = () => {
  for (const poll of polls) {
    if (poll.signal.aborted) continue;
    const ready = waiting.filter(
      (one) => one.bot === poll.bot && one.update.update_id >= poll.offset,
    );
    if (ready.length === 0) continue;
    polls = polls.filter((other) => other !== poll);
    poll.answer(ready.map((one) => one.update));
  }
};
const api = (token: string) => ({
  getMe: () => new Promise((answer) => (connecting = [...connecting, answer])),
  getUpdates: (
    offset: number,
    _seconds: number,
    signal: { aborted: boolean },
  ) =>
    new Promise((answer, refuse) => {
      const bot = token.split(":")[0];
      // A higher offset confirms the older updates: Telegram forgets them.
      waiting = waiting.filter(
        (one) => one.bot !== bot || one.update.update_id >= offset,
      );
      polls = [
        ...polls.filter((one) => !one.signal.aborted),
        { bot, offset, signal, answer, refuse },
      ];
      answerPolls();
    }),
  getFile: async () => ({ file_path: "f" }),
  downloadFile: () =>
    new Promise(
      (answer) => (downloads = [...downloads, () => answer("bytes")]),
    ),
  sendMessage: (message: { chat: string; text: string }) =>
    new Promise((answer, refuse) => {
      left(message);
      flights = [...flights, { ask: pressing?.ask ?? "", answer, refuse }];
    }),
});
// A message leaves for Telegram: what holds now?
const left = (message: { chat: string; text: string }) => {
  if (replying) {
    const row = live();
    faults = {
      ...faults,
      directOnAsk: faults.directOnAsk || row.replyMode !== "bot",
      deadRoute: faults.deadRoute || !routeOk(row.id),
      silentRevive: faults.silentRevive || unfit.includes(row.id),
    };
    return;
  }
  const { who, kind, ask, shown } = pressing!;
  const entry = store.get(ask)!;
  const row = stored().find((one) => one.id === entry.messaging!.routeId);
  faults = {
    ...faults,
    // The card draws the ask's prompt, which quotes the draft: what leaves is what the member saw.
    noPress:
      faults.noPress ||
      who !== "m" ||
      phase === "gone" ||
      kind !== "send" ||
      !shown.endsWith(
        "\n\n> " + message.text.slice(row?.prefix ? row.prefix.length + 1 : 0),
      ),
    deadRoute:
      faults.deadRoute ||
      !row ||
      !routeOk(row.id) ||
      row.agentId !== entry.agentId ||
      row.replyMode === "read" ||
      message.chat !== "55",
  };
  tries = { ...tries, [ask]: (tries[ask] ?? 0) + 1 };
};
const clock = {
  now: () => 1,
  // The next poll starts at once; a wait after an error is a step of its own.
  setTimeout: (run: () => void, ms: number) => {
    const timer = { run, ms };
    if (ms > 0) timers = [...timers, timer];
    else void Promise.resolve().then(run);
    return timer;
  },
  clearTimeout: (timer: unknown) => {
    timers = timers.filter((other) => other !== timer);
  },
};

const createRoutes = () =>
  createTelegramRoutes({
    stateRoot: "",
    now: () => 1,
    newId: () => {
      routesMade = routesMade + 1;
      return "t_" + routesMade;
    },
    agent: (id: string) => agentOf(id),
    isOfficeOwner: (id: string) => isOwner(id),
    memberReachesAgentRoom: () => true,
    membersWithBots: () => listBotMembers(""),
    onChange: () => {},
  } as never);
let routes = createRoutes();
const createSupervisor = () =>
  createTelegramSupervisor({
    stateRoot: "",
    clock,
    api,
    memberExists: (id: string) => isMember(id),
    routes: (id: string) => routes.rows(id),
    check: (id: string, route: never) => routes.check(id, route),
    // agentManager.enqueueMessage: an agent that lives takes it.
    deliver: (
      _id: string,
      route: { id: string; agentId: string },
      text: string,
    ) => {
      if (!alive[route.agentId as Agent]) return false;
      const parts = text.split("messaging-data>");
      const name = "in" + ["1", "2"].find((one) => text.includes("in" + one));
      taken = [...taken, name];
      const row = stored().find((one) => one.id === route.id);
      faults = {
        ...faults,
        unmarked:
          faults.unmarked ||
          parts.length !== 3 ||
          !parts[1].includes(name) ||
          parts[0].includes(name) ||
          parts[2] !== "",
        wrongAgent:
          faults.wrongAgent ||
          !routeOk(route.id) ||
          row?.agentId !== route.agentId,
        silentRevive: faults.silentRevive || unfit.includes(route.id),
      };
      return true;
    },
    saveFile: () => null,
    moveChat: () => {},
    paused: () => false,
    now: () => 1,
  } as never);
let supervisor = createSupervisor();

const createStore = () =>
  createAskStore({
    persistence: createAskFilePersistence("/asks.json"),
    now: () => 1,
  });
let store = createStore();
const createSent = () =>
  createSentIds("telegram", (id: string) => openSeenRing("", id, SENT_FILE));
let sent = createSent();
const createReplies = () => {
  const telegram = createTelegramReplies({
    routes,
    agent: (id: string) => agentOf(id),
    botLive: (id: string) => supervisor.canSend(id),
    supervisor,
    asks: store,
    sent,
    posted: { add: () => {}, byAsk: () => null },
    probeFile: async () => null,
    copyFile: async () => null,
    filePath: () => null,
    now: () => 1,
  } as never);
  return createMessagingReplies({
    telegram,
    routeApp: (agent: string, id: string) =>
      routes.rowMember(agent, id) ? "telegram" : null,
  } as never);
};
let messaging = createReplies();
const createHandlers = () => ({
  ...messagingHandlers({ replies: messaging }),
  ...telegramHandlers({ supervisor, routes }),
  ...askHandlers({
    store,
    history: {
      has: () => false,
      getById: () => null,
      get: () => null,
      members: () => [],
    },
    agent: (id: string) => agentOf(id),
    memberName: (id: string) => id,
    memberCanSeeRoom: (id: string) => isMember(id),
    memberRoomHidden: () => false,
    roomMemberIds: () => ["m", "o"],
    isOfficeOwner: (id: string) => isOwner(id),
    steps: {
      isStepDone: async () => false,
      check: async () => ({ ok: false }),
    },
    affordances: {},
    askAnswerReached: () => undefined,
    messaging,
    // The step's own route, dispatched as the caller.
    stepRuns: {
      routeOf: (step: { set: unknown }) => ({ ok: true, routes: [step.set] }),
      dispatch: async (identity: unknown, body: unknown) => {
        const result: any = await change(identity, body as never);
        return {
          status: result === null || result.kind === "error" ? 404 : 200,
          body: null,
        };
      },
    },
    // The answer's text goes to the agent's queue.
    deliver: async (
      _identity: unknown,
      entry: { id: string; agentId: string },
      text: string,
    ) => {
      if (!alive[entry.agentId as Agent])
        return { ok: false, status: 404, code: "not_found", message: "" };
      if (!takes)
        return { ok: false, status: 429, code: "usage_cap", message: "" };
      told = { ...told, [entry.id]: text.split(":")[0] };
      return { ok: true };
    },
  } as never),
});
let handlers = createHandlers();
// The front door answers 500 for a write that failed.
const call = async (route: string, context: unknown): Promise<any> => {
  try {
    return await handlers[route](context as never);
  } catch (error) {
    if ((error as { code?: string }).code !== "EIO") throw error;
    return { kind: "error", status: 500, code: "internal" };
  }
};

// Who acts: the identity that server/auth-middleware.ts makes.
// The sets are made when the model loads: 80 decisions each.
const SETS = [
  { kind: "user" },
  { kind: "api" },
  { kind: "agent", privileged: false },
  { kind: "cron-run" },
  { kind: "app", ownerAgent: false },
].map((holder) => ({
  key: JSON.stringify(holder),
  set: capabilitySet(holder as never),
}));
const caps = (holder: unknown) =>
  SETS.find((one) => one.key === JSON.stringify(holder))!.set;
const identityOf = (who: Who | Changer): unknown =>
  who === "m" || who === "memberSession"
    ? {
        scope: "user",
        userId: "m",
        role: OWNER ? "owner" : "member",
        capabilities: caps({ kind: "user" }),
      }
    : who === "owner"
      ? {
          scope: "user",
          userId: "o",
          role: "owner",
          capabilities: caps({ kind: "user" }),
        }
      : who === "token" || who === "memberToken"
        ? {
            scope: "api",
            userId: "m",
            role: "member",
            apiTokenId: "k",
            apiTokenName: "k",
            capabilities: caps({ kind: "api" }),
          }
        : who === "agent" || who === "memberStdAgent"
          ? {
              scope: "agent",
              userId: "m",
              agentId: "a1",
              role: "member",
              access: "standard",
              capabilities: caps({ kind: "agent", privileged: false }),
            }
          : who === "run"
            ? {
                scope: "cron-run",
                userId: "m",
                role: "member",
                cronjobId: "j",
                runId: "r",
                capabilities: caps({ kind: "cron-run" }),
              }
            : {
                scope: "app",
                userId: "m",
                role: "member",
                appName: "x",
                capabilities: caps({ kind: "app", ownerAgent: false }),
              };
const guardDeps = {
  isOfficeOwnerUserId: (id: string) => isOwner(id),
  hasRoomAccess: () => true,
  roomIdForAgent: () => "room",
} as never;
// The routes telegramRoutes.update and telegramRoutes.delete: their guard (server/routes/table/messaging-apps.ts), then the real handler.
const mayManage = (identity: any) =>
  identity.capabilities.includes("integration:manage") &&
  guardAllows("discordSelf", identity, {}, undefined, guardDeps);
const change = async (
  identity: any,
  body: { replyMode?: string; prefix?: string; agentId?: string } | null,
) => {
  if (!mayManage(identity)) return null;
  const row = live();
  if (!row) return null;
  const context = { identity, params: { routeId: row.id }, body };
  const result: any = await handlers[
    body ? "telegramRoutes.update" : "telegramRoutes.delete"
  ](context as never);
  if (result.kind === "error") return result;
  if (body) unfit = unfit.filter((id) => id !== row.id);
  faults = {
    ...faults,
    changedByOther:
      faults.changedByOther ||
      identity.userId !== "m" ||
      identity.scope !== "user",
  };
  return result;
};
const addRoute = () =>
  routes.create("m", {
    chat: "55",
    name: "Ann",
    agentId: "a1",
    replyMode: "ask",
  });
const TOKENS: string[] = ["111:a", "222:b"];
const botOf = (token: string) => ({
  id: token.split(":")[0],
  username: "bot",
  name: "bot",
  token,
  addedAt: 1,
});
writeBot("", "m", botOf(TOKENS[0]));
addRoute();
if (MAX_IN > 0) supervisor.boot();

const quiet = () => IN_FLIGHT || flights.length === 0;
// The front door refuses each write of a member whose removal runs or is done (server/routes/executor.ts).
const isOpen = () => !memberClosed("m");

// An outside message with a file: Telegram gives it to the open poll, or keeps it for the next one.
export const arrive = () => {
  if (arrivals === MAX_IN) return;
  arrivals = arrivals + 1;
  const row = live();
  if (row && row.dead && fits(row.agentId)) seen = { ...seen, staysDead: true };
  const bot = readBot("", "m")?.id ?? "111";
  const id = (bot === "111" ? 100 : 0) + arrivals;
  const message = {
    message_id: id,
    date: 1,
    chat: { id: 55, type: "private" },
    from: { id: 7, is_bot: false, first_name: "Ann" },
    caption: "in" + arrivals,
    document: { file_id: "f" },
  };
  waiting = [...waiting, { bot, update: { update_id: id, message } }];
  answerPolls();
};
export const downloaded = (which: 0 | 1) => {
  const done = downloads[which];
  if (!done) return;
  downloads = downloads.filter((other) => other !== done);
  done();
};
// 25 seconds with no message, and the wait after an error.
export const pollEnds = () => {
  const poll = polls.find((one) => !one.signal.aborted);
  if (CONNECTS === 0 || !poll) return;
  polls = polls.filter((other) => other !== poll);
  poll.answer([]);
};
export const waitOver = () => {
  const timer = timers[0];
  if (!timer) return;
  timers = timers.slice(1);
  timer.run();
};

export const reply = (agent: TheAgent) => {
  const row = live();
  if (replies === MAX_REPLIES || !row || !alive[agent] || !quiet()) return;
  const identity = {
    ...(identityOf("agent") as object),
    userId: manager[agent],
    agentId: agent,
    access: access[agent],
  };
  if (
    !guardAllows(
      "agentTokenSender",
      identity as never,
      {},
      undefined,
      guardDeps,
    )
  )
    return;
  const known = store.listAll().map((entry) => entry.id);
  const marked = row.dead;
  replying = true;
  void call("messaging.reply", {
    identity,
    agentId: agent,
    params: { routeId: row.id },
    body: { text: "x" + (replies + 1) },
  });
  replying = false;
  const made = store.listAll().find((entry) => !known.includes(entry.id));
  if (made) {
    lastAskId = ids.last;
    drafts = [...drafts, made.id];
    cards = { ...cards, [made.id]: { text: made.prompt, at: made.updatedAt } };
  }
  if (
    made ||
    (flights.length > 0 && flights[flights.length - 1].ask === "") ||
    (marked === undefined && live()?.dead)
  )
    replies = replies + 1;
};
// The end of a reply that went out at once. The rules look at its start only.
export const directEnds = () => {
  const flight = flights.find((one) => one.ask === "");
  if (!flight) return;
  flights = flights.filter((other) => other !== flight);
  flight.answer({ messageId: 1, messageIds: [1] });
};
const ROUTE_OF: Record<Kind, string> = {
  send: "asks.reply",
  dontSend: "asks.reply",
  words: "asks.reply",
  dismiss: "asks.dismiss",
  postpone: "asks.postpone",
  rewrite: "asks.rewrite",
};
export const answer = (
  which: TheDraft,
  by: TheWho,
  how: TheKind,
  agentTakes: TheTakes,
) => {
  const [who, kind] = [by as Who, how as Kind];
  const id = drafts[which] ?? "";
  if (!store.get(id)) return;
  if (
    (who === "m" && !isOpen()) ||
    (kind === "send" && (tries[id] ?? 0) === MAX_TRIES)
  )
    return;
  const text =
    kind === "send" ? "Send" : kind === "dontSend" ? "Don't send" : "later";
  const before = told[id];
  const isOut = sent.of("m").has("ask:" + id);
  pressing = { who, kind, ask: id, shown: cards[id].text };
  takes = agentTakes;
  void call(ROUTE_OF[kind], {
    identity: identityOf(who),
    params: { askId: id },
    body: { text, updatedAt: cards[id].at },
  }).then((result) => {
    takes = true;
    ids.last = lastAskId;
    if (result.kind === "error" && result.code === "messaging_route_gone")
      seen = { ...seen, refused: true };
    if (store.get(id)) return;
    if (told[id] === before) return;
    if (who !== "m") faults = { ...faults, answeredByOther: true };
    if ((tries[id] ?? 0) === 0) closedUnsent = [...closedUnsent, id];
    if (kind === "send" && isOut) seen = { ...seen, again: true };
  });
  pressing = null;
};
// The end of a Send at Telegram.
export const wire = (
  which: TheDraft,
  end: TheOutcome,
  agentTakes: TheTakes,
) => {
  const outcome = end as Outcome;
  const id = drafts[which] ?? "";
  const flight = flights.find((one) => one.ask === id);
  if (!flight || (outcome === "okNotNoted" && failedWrites === FAILED_WRITES))
    return;
  const isOk = outcome === "ok" || outcome === "okNotNoted";
  if (!agentTakes && !isOk) return;
  flights = flights.filter((other) => other !== flight);
  const isOut = outcome !== "failed" && outcome !== "unknownNot";
  if (isOut) {
    wentOut = { ...wentOut, [id]: (wentOut[id] ?? 0) + 1 };
    faults = {
      ...faults,
      withdrawnSent: faults.withdrawnSent || withdrawn.includes(id),
    };
  }
  if (
    (outcome === "unknownOut" || outcome === "unknownNot") &&
    !excused.includes(id)
  )
    excused = [...excused, id];
  if (outcome === "okNotNoted") {
    failedWrites = failedWrites + 1;
    broken.file = "sent.json";
  }
  takes = agentTakes;
  if (isOk) flight.answer({ messageId: 1, messageIds: [1] });
  else
    flight.refuse(
      new TelegramApiError(outcome === "failed" ? "server" : "network", ""),
    );
  // The answer's code has run to its end after these turns.
  void settled(12).then(() => {
    takes = true;
    broken.file = "";
  });
};
const settled = async (turns: number) => {
  for (let turn = 0; turn < turns; turn++) await null;
};
export const withdraw = (which: TheDraft) => {
  const id = drafts[which] ?? "";
  const entry = store.get(id);
  if (!WITHDRAWS || !entry || !alive[entry.agentId as Agent]) return;
  const unsent = (tries[id] ?? 0) === 0;
  void call("agents.deleteAsk", {
    identity: identityOf("agent"),
    params: { id: entry.agentId, askId: id },
    body: null,
  });
  if (store.get(id)) return;
  withdrawn = [...withdrawn, id];
  if (unsent) closedUnsent = [...closedUnsent, id];
};

// The server stops with a Send on its way, which went out or not, and starts again.
export const restart = (wentOutFirst: boolean) => {
  if (restarts === RESTARTS || (flights.length === 0 && wentOutFirst)) return;
  restarts = restarts + 1;
  for (const flight of flights) {
    if (flight.ask === "") continue;
    if (wentOutFirst)
      wentOut = { ...wentOut, [flight.ask]: (wentOut[flight.ask] ?? 0) + 1 };
    if (!excused.includes(flight.ask)) excused = [...excused, flight.ask];
  }
  // The ids whose write failed were in memory only.
  if (failedWrites > 0)
    excused = [...new Set([...excused, ...Object.keys(wentOut)])].sort();
  flights = [];
  polls = [];
  downloads = [];
  timers = [];
  connecting = [];
  store = createStore();
  sent = createSent();
  routes = createRoutes();
  supervisor = createSupervisor();
  messaging = createReplies();
  handlers = createHandlers();
  store.settleAtBoot(() => false);
  routes.checkAll();
  if (MAX_IN > 0) supervisor.boot();
};

const starts = () => steps < MAX_STEPS && quiet();
export const update = (who: TheChanger, to: TheChange) => {
  const what = to as Change;
  const row = live();
  if (!UPDATES || !starts() || !row || !isOpen()) return;
  const body =
    what === "a1" || what === "a2"
      ? { agentId: what }
      : what === "p0"
        ? { prefix: "" }
        : what === "p1"
          ? { prefix: "P" }
          : { replyMode: what };
  if (
    what === row.agentId ||
    what === row.replyMode ||
    (what === "p0" && !row.prefix) ||
    (what === "p1" && row.prefix)
  )
    return;
  const before = JSON.stringify(stored());
  void change(identityOf(who), body);
  if (JSON.stringify(stored()) !== before) steps = steps + 1;
};
export const removeRoute = (who: TheChanger) => {
  if (!REMOVES || !starts() || !live() || !isOpen()) return;
  void change(identityOf(who), null);
  if (!live()) steps = steps + 1;
};
export const addAgain = () => {
  if (
    !REMOVES ||
    !starts() ||
    live() ||
    routesMade === 2 ||
    !readBot("", "m") ||
    phase !== "live"
  )
    return;
  addRoute();
  if (live()) steps = steps + 1;
};
// A step ask that changes the route (messaging-route): any agent proposes, the member applies.
export const propose = (what: TheProposal) => {
  if (!STEP_ASKS || stepAsk !== "" || !starts() || !live()) return;
  steps = steps + 1;
  const made: any = store.create({
    agentId: "a1",
    memberUserId: "m",
    prompt: "change",
    step: {
      kind: "messaging-route",
      routeId: live().id,
      set: what === "bot" ? { replyMode: "bot" } : { prefix: "P" },
    },
  } as never);
  stepAsk = made.entry.id;
  lastAskId = ids.last;
};
export const apply = (who: TheWho) => {
  if (stepAsk === "" || !quiet() || !live() || !isOpen()) return;
  const before = JSON.stringify(stored());
  void call("asks.runAction", {
    identity: identityOf(who),
    params: { askId: stepAsk },
    body: null,
  }).then(() => {
    if (JSON.stringify(stored()) === before) return;
    // The change is made, so its ask closes (reconcile).
    store.remove(stepAsk, { outcome: "done" });
    stepAsk = "";
  });
};

// The office tells the routes that an agent changed (onAgentFitChanged in server/office-managers.ts).
const agentChanged = (agent: Agent) => {
  for (const row of stored())
    if (row.agentId === agent && !fits(agent) && !unfit.includes(row.id))
      unfit = [...unfit, row.id];
  routes.checkAgent(agent);
};
export const kill = (agent: TheAgent) => {
  if (!AGENT_CHANGES.includes("kill") || !starts() || !alive[agent]) return;
  steps = steps + 1;
  alive = { ...alive, [agent]: false };
  agentChanged(agent);
  // server/office-event-fanout.ts, agent_removed.
  for (const entry of store.listForAgent(agent))
    if ((tries[entry.id] ?? 0) === 0)
      closedUnsent = [...closedUnsent, entry.id];
  store.removeAgent(agent);
  if (store.get(stepAsk) === null) stepAsk = "";
};
export const revive = (agent: TheAgent) => {
  if (!starts() || alive[agent]) return;
  steps = steps + 1;
  alive = { ...alive, [agent]: true };
};
export const transfer = (agent: TheAgent, to: Member) => {
  if (
    !AGENT_CHANGES.includes("move") ||
    !starts() ||
    !alive[agent] ||
    manager[agent] === to ||
    (to === "m" && phase !== "live")
  )
    return;
  steps = steps + 1;
  manager = { ...manager, [agent]: to };
  agentChanged(agent);
};
export const setAccess = (agent: TheAgent, to: "standard" | "chat") => {
  if (
    !AGENT_CHANGES.includes("chat") ||
    !starts() ||
    !alive[agent] ||
    access[agent] === to
  )
    return;
  steps = steps + 1;
  access = { ...access, [agent]: to };
  agentChanged(agent);
};

// The removal of m, in the order of server/office-users-routes.ts: m is closed and the agents go, then the bot and its folder, then the
// record. A connect that waited since before can end between them.
export const passAgents = () => {
  if (!MEMBERS || !starts() || phase !== "live") return;
  steps = steps + 1;
  phase = "passed";
  const begun = beginMemberRemoval("m", "o");
  removal = begun.ok ? begun.removal : null;
  for (const agent of ["a1", "a2"] as Agent[])
    if (manager[agent] === "m") {
      manager = { ...manager, [agent]: "o" };
      if (alive[agent]) agentChanged(agent);
    }
};
export const dropBot = () => {
  if (!starts() || phase !== "passed") return;
  steps = steps + 1;
  phase = "botGone";
  supervisor.disconnect("m");
};
export const dropRecord = () => {
  if (!starts() || phase !== "botGone") return;
  steps = steps + 1;
  phase = "gone";
  removal!.removed();
  removal = null;
};
export const restore = () => {
  if (!starts() || phase !== "gone") return;
  steps = steps + 1;
  phase = "live";
  reopenMember("m");
  if (manager.a1 === "o") manager = { ...manager, a1: "m" };
};

// The member connects a bot, the same one with a new token or another one; Telegram checks the token first.
export const connect = (bot: "same" | "other") => {
  if (connects === CONNECTS || !isOpen()) return;
  connects = connects + 1;
  const token = bot === "same" ? "111:c" : TOKENS[1];
  void supervisor.connect("m", token).then(
    () => {},
    () => {},
  );
  asked = [...asked, token];
};
export const checked = () => {
  const answerMe = connecting[0];
  if (!answerMe) return;
  connecting = connecting.slice(1);
  const bot = asked[0].split(":")[0];
  asked = asked.slice(1);
  answerMe({
    id: Number(bot),
    is_bot: true,
    first_name: "bot",
    username: "bot",
  });
};
export const disconnect = () => {
  if (CONNECTS === 0 || MEMBERS || !starts() || !readBot("", "m")) return;
  steps = steps + 1;
  supervisor.disconnect("m");
};

export const outsideMarked = (): boolean => !faults.unmarked;
export const onlyRoutedAgent = (): boolean => !faults.wrongAgent;
export const noSilentRevive = (): boolean => !faults.silentRevive;
export const onlyMemberAnswers = (): boolean => !faults.answeredByOther;
export const sendAfterPress = (): boolean => !faults.noPress;
export const sendOnLiveRoute = (): boolean => !faults.deadRoute;
export const sendOnce = (): boolean =>
  Object.keys(wentOut).every((id) => wentOut[id] <= 1 || excused.includes(id));
export const closedSendsNothing = (): boolean =>
  !faults.withdrawnSent && closedUnsent.every((id) => (wentOut[id] ?? 0) === 0);
export const directOnlyWhenOff = (): boolean => !faults.directOnAsk;
export const onlyMemberChanges = (): boolean => !faults.changedByOther;
export const agentToldTruth = (): boolean =>
  Object.keys(told).every(
    (id) => told[id] !== "Not sent" || (wentOut[id] ?? 0) === 0,
  );
export const wentToldTruth = (): boolean =>
  Object.keys(told).every(
    (id) => !["Went out", "Sent"].includes(told[id]) || (wentOut[id] ?? 0) > 0,
  );
// Not in the TLA+ model: an update reaches an agent once, a bot asks for no update that it has not seen, and no token stays without a member.
export const takenOnce = (): boolean => new Set(taken).size === taken.length;
export const offsetOfOwnBot = (): boolean =>
  readBot("", "m")?.id !== "222" || readOffset("", "m") <= 100;
export const noTokenOfRemoved = (): boolean =>
  phase !== "gone" || readBot("", "m") === null;
