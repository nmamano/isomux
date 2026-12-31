// WhatsApp rows: outside messages through the real supervisor and bursts (server/whatsapp/), the agent's replies through the real reply
// route, the member's answers through the real ask routes on the real ask store, the real send of the bridge (cut out of its process), and
// the real row settings, with kills, moves, a member's removal, restarts of the office and of the bridge, and failed writes.
// The TLA+ original is formal/messaging/MessagingRoutes.tla with App = "wa".
// Different on purpose, as our server does it: a kill closes the agent's open drafts (server/office-event-fanout.ts). A Send with no answer in
// 15 seconds is a step of its own (late), and WhatsApp can still take the message after it.
// Left out: TypeOK (types), NoWireAfterChange with Limit inFlight (a documented limit: a Send that is on its way still arrives after a change of
// the row), the link itself (QR and pairing code; the member is linked from the start), and the pause of a member by company sign-in.
import { createAskStore } from "../../../server/asks.ts";
import { createAskFilePersistence } from "../../../server/ask-persistence.ts";
import { capabilitySet } from "../../../server/policy/capabilities.ts";
import { guardAllows } from "../../../server/policy/route-guard.ts";
import { askHandlers } from "../../../server/routes/handlers/asks.ts";
import { messagingHandlers } from "../../../server/routes/handlers/messaging.ts";
import { whatsappHandlers } from "../../../server/routes/handlers/whatsapp.ts";
import {
  beginMemberRemoval,
  memberClosed,
  type MemberRemoval,
  reopenMember,
} from "../../../server/member-removal.ts";
import { createSentIds } from "../../../server/messaging/sent-ids.ts";
import { createMessagingReplies } from "../../../server/messaging/replies.ts";
import { createWhatsAppInbound } from "../../../server/whatsapp/inbound.ts";
import { createWhatsAppReplies } from "../../../server/whatsapp/replies.ts";
import { createWhatsAppRoutes } from "../../../server/whatsapp/routes.ts";
import { openIdRing } from "../../../server/whatsapp/routes-store.ts";
import { openChatLog } from "../../../server/whatsapp/chat-log.ts";
import { createWhatsAppSupervisor } from "../../../server/whatsapp/supervisor.ts";
import {
  listMemberDirs,
  readLink,
  writeLink,
} from "../../../server/whatsapp/store.ts";
import { createBridgeSends } from "part:whatsapp-sends";
import { ids } from "../stand-ins/crypto.ts";
import { broken, disk } from "../stand-ins/fs.ts";

// The configuration.
const OWNER: boolean = false; // the member m is an office owner too
const MAX_IN: number = 0; // outside messages
const MAX_REPLIES: number = 1;
const MAX_STEPS: number = 2; // changes of the office
const MAX_TRIES: number = 2; // times that the member presses Send, per draft
const WITHDRAWS: boolean = true;
const UPDATES: boolean = true;
const REMOVES: boolean = true;
const STEP_ASKS: boolean = false;
const AGENT_CHANGES: string = "kill"; // kill (and revive), move, chat
const MEMBERS: boolean = false;
const LATE: boolean = true; // a Send can wait longer than 15 seconds
const IN_FLIGHT: boolean = false; // the office can change while a Send is on its way
const RESTARTS: number = 0;
const FAILED_WRITES: number = 0; // of sent.json
const BRIDGE_CUTS: number = 0; // the bridge alone ends and starts again

type Member = "m" | "o";
type Agent = "a1" | "a2";
type Kind = "send" | "dontSend" | "words" | "dismiss" | "postpone" | "rewrite";
type Who = "m" | "owner" | "token" | "agent" | "run" | "app";
type Changer = "memberSession" | "memberToken" | "memberStdAgent";
type Change = "a1" | "a2" | "bot" | "ask" | "read" | "p0" | "p1";
type Outcome = "ok" | "failed" | "okNotNoted";
// The arguments of the steps in this configuration: the search tries each combination in each state.
type TheAgent = "a1" | "a2";
type TheDraft = 0 | 1;
type TheKind = "send" | "dontSend";
type TheWho = "m";
type TheOutcome = "ok" | "failed";
type TheTakes = true; // false: the agent refuses the answer's text (a usage cap, a full queue)
type TheChanger = "memberSession";
type TheChange = "a1" | "a2" | "bot" | "ask" | "read" | "p1";

type TheProposal = "bot" | "p1";
type Flight = {
  ask: string;
  late: boolean;
  answer: (sent: unknown) => void;
  refuse: (error: unknown) => void;
};
type Bridge = {
  sends: (command: unknown) => void;
  allow: Set<string> | null;
  tell: (event: unknown) => void;
  exit: () => void;
};

let steps = 0;
let phase: "live" | "passed" | "linkGone" | "gone" = "live";
let removal: MemberRemoval | null = null;
let manager: Record<Agent, Member> = { a1: "m", a2: "o" };
let alive: Record<Agent, boolean> = { a1: true, a2: true };
let access: Record<Agent, "standard" | "chat"> = {
  a1: "standard",
  a2: "standard",
};
let routesMade = 0;
let unfit: string[] = []; // routes whose agent stopped fitting since their last update
// WhatsApp's side: the bridge's process, the messages on their way out, the 15 seconds of each Send, and the bursts that wait.
let bridge: Bridge | null = null;
let flights: Flight[] = [];
let sendTimers: { ask: string; run: () => void }[] = [];
let bursts: { run: () => void }[] = [];
let respawns: { run: () => void }[] = [];
let unsure: string[] = []; // drafts whose last Send had no answer
let arrivals = 0;
let taken: string[] = []; // the outside messages that an agent took
// The drafts in the order they were made, and what the member's card shows of each.
let drafts: string[] = [];
let cards: Record<string, { text: string; at: number }> = {};
let replies = 0;
let presses: Record<string, number> = {};
let tries: Record<string, number> = {}; // sends that left for WhatsApp
let wentOut: Record<string, number> = {};
let closedUnsent: string[] = [];
let withdrawn: string[] = [];
let excused: string[] = [];
let told: Record<string, string> = {};
let restarts = 0;
let failedWrites = 0;
let bridgeCuts = 0;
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
let seen = { again: false, refused: false, outLate: false };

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

const CHAT = "447700900123@s.whatsapp.net";
// The bridge's process, with WhatsApp behind it.
const spawner = () => {
  let told: (event: unknown) => void = () => {};
  let ended: (code: number | null) => void = () => {};
  const outside: { allow: Set<string> | null } = { allow: null };
  const socket = {
    sendMessage: (chat: string, content: unknown) =>
      new Promise((answer, refuse) => {
        left({ chat, text: (content as { text: string }).text });
        flights = [
          ...flights,
          { ask: pressing?.ask ?? "", late: false, answer, refuse },
        ];
      }),
  };
  const sends = createBridgeSends(
    socket as never,
    (event) => told(event),
    outside,
  ) as (command: unknown) => void;
  const self: Bridge = {
    sends,
    allow: null,
    tell: (event) => told(event),
    exit: () => ended(null),
  };
  bridge = self;
  return {
    pid: 1,
    send: (command: { op: string; chats?: string[] }) => {
      if (command.op === "routes") {
        outside.allow = new Set(command.chats);
        self.allow = outside.allow;
      } else if (command.op === "send") sends(command);
      else {
        bridge = null;
        ended(0);
      }
    },
    kill: () => {},
    onEvent: (listener: (event: unknown) => void) => {
      told = listener;
    },
    onExit: (listener: (code: number | null) => void) => {
      ended = listener;
    },
  };
};
// A message leaves for WhatsApp: what holds now?
const left = (message: { chat: string; text: string }) => {
  if (replying) {
    const row = live();
    faults = {
      ...faults,
      directOnAsk: faults.directOnAsk || row.sendDirect !== true,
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
      row.readOnly === true ||
      message.chat !== CHAT,
  };
  tries = { ...tries, [ask]: (tries[ask] ?? 0) + 1 };
};
// 30 seconds: a memory check, and the longest wait of a burst, which runs the same flush as the quiet one. 15 seconds: a Send. 5 seconds: a
// quiet burst, and the wait for a bridge that ends. Less: the restart of a bridge that ended.
const clock = {
  now: () => 1,
  setTimeout: (run: () => void, ms: number) => {
    const timer = { ask: pressing?.ask ?? "", run };
    if (ms === 15000) sendTimers = [...sendTimers, timer];
    else if (ms === 5000) bursts = [...bursts, timer];
    else if (ms < 5000) respawns = [...respawns, timer];
    return timer;
  },
  clearTimeout: (timer: unknown) => {
    sendTimers = sendTimers.filter((other) => other !== timer);
    bursts = bursts.filter((other) => other !== timer);
    respawns = respawns.filter((other) => other !== timer);
  },
};

const createRoutes = () =>
  createWhatsAppRoutes({
    stateRoot: "",
    now: () => 1,
    newId: () => {
      routesMade = routesMade + 1;
      return "r_" + routesMade;
    },
    agent: (id: string) => agentOf(id),
    isOfficeOwner: (id: string) => isOwner(id),
    memberReachesAgentRoom: () => true,
    linkedPhone: (id: string) => readLink("", id)?.phone ?? null,
    linkedMembers: () =>
      listMemberDirs("")
        .filter((one) => one.hasLink)
        .map((one) => one.userId),
    onChange: (id: string) => supervisor.setRoutes(id),
  } as never);
let routes = createRoutes();
const createSent = () =>
  createSentIds("whatsapp", (id: string) => openIdRing("", id, "sent"));
let sent = createSent();
const createInbound = () =>
  createWhatsAppInbound({
    clock,
    route: (id: string, chat: string) => routes.forChat(id, chat),
    linkedAt: (id: string) => readLink("", id)?.linkedAt ?? null,
    seen: (id: string) => openIdRing("", id, "seen"),
    sent: (id: string) => sent.of(id),
    paused: () => false,
    chatLog: (id: string, chat: string) => openChatLog("", id, chat),
    check: (id: string, route: never) => routes.check(id, route),
    memberName: (id: string) => id,
    // agentManager.enqueueMessage: an agent that lives takes it.
    deliver: (
      _id: string,
      route: { id: string; agentId: string },
      text: string,
    ) => {
      if (!alive[route.agentId as Agent]) return false;
      const parts = text.split("messaging-data>");
      const names = ["in1", "in2"].filter((one) => text.includes(one));
      taken = [...taken, ...names];
      const row = stored().find((one) => one.id === route.id);
      faults = {
        ...faults,
        unmarked:
          faults.unmarked ||
          parts.length !== 3 ||
          names.length === 0 ||
          names.some(
            (name) => !parts[1].includes(name) || parts[0].includes(name),
          ) ||
          parts[2] !== "",
        wrongAgent:
          faults.wrongAgent ||
          !routeOk(route.id) ||
          row?.agentId !== route.agentId,
        silentRevive: faults.silentRevive || unfit.includes(route.id),
      };
      return true;
    },
  } as never);
let inbound = createInbound();
const createSupervisor = () =>
  createWhatsAppSupervisor({
    stateRoot: "",
    bridgeEntry: "/bridge.ts",
    bunPath: "bun",
    baseEnv: {},
    spawner,
    installer: {
      ensure: async () => ({ ok: true, runtimeDir: "/runtime" }),
      stop: async () => {},
    },
    clock,
    readRss: () => null,
    pager: { raise: () => {} },
    paused: () => false,
    renderQr: () => "",
    emitStatus: () => {},
    hooks: {
      allowlist: (id: string) => routes.allowlist(id),
      onMessage: (id: string, message: never) => inbound.onMessage(id, message),
      onLinked: (id: string, phone: string) => routes.onLinked(id, phone),
      onUnlinked: (id: string) => inbound.dropMember(id),
      onShutdown: () => inbound.flushAll(),
    },
  } as never);
let supervisor = createSupervisor();

const createStore = () =>
  createAskStore({
    persistence: createAskFilePersistence("/asks.json"),
    now: () => 1,
  });
let store = createStore();
const createReplies = () => {
  const whatsapp = createWhatsAppReplies({
    routes,
    agent: (id: string) => agentOf(id),
    asks: store,
    supervisor,
    sent,
    chatLog: (id: string, chat: string) => openChatLog("", id, chat),
    memberName: (id: string) => id,
    probeFile: async () => null,
    copyFile: async () => null,
    filePath: () => null,
    now: () => 1,
  } as never);
  return createMessagingReplies({
    whatsapp: {
      reply: (
        agent: string,
        id: string,
        body: { text: unknown; files: unknown },
      ) => whatsapp.reply(agent, id, body.text, body.files),
      answer: whatsapp.answer,
    },
    routeApp: (agent: string, id: string) =>
      routes.rowMember(agent, id) ? "whatsapp" : null,
  } as never);
};
let messaging = createReplies();
const createHandlers = () => ({
  ...messagingHandlers({ replies: messaging }),
  ...whatsappHandlers({ supervisor, routes } as never),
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
// The routes whatsappRoutes.update and whatsappRoutes.delete: their guard (server/routes/table/messaging-apps.ts), then the real handler.
const mayManage = (identity: any) =>
  identity.capabilities.includes("user:self") &&
  guardAllows("authenticated", identity, {}, undefined, guardDeps);
const change = async (
  identity: any,
  body: {
    sendDirect?: boolean;
    readOnly?: boolean;
    prefix?: string;
    agentId?: string;
  } | null,
) => {
  if (!mayManage(identity)) return null;
  const row = live();
  if (!row) return null;
  const context = {
    identity,
    memberId: identity.userId,
    params: { routeId: row.id },
    body,
  };
  const result: any = await handlers[
    body ? "whatsappRoutes.update" : "whatsappRoutes.delete"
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
    chat: CHAT,
    name: "Ann",
    agentId: "a1",
    readOnly: false,
  });

writeLink("", "m", { phone: "447700900111", linkedAt: 1 });
addRoute();
void supervisor.boot();

const quiet = () => IN_FLIGHT || flights.every((one) => one.late);
// The front door refuses each write of a member whose removal runs or is done (server/routes/executor.ts).
const isOpen = () => !memberClosed("m");

// An outside message: the bridge passes on those of the routed chats.
export const arrive = () => {
  if (arrivals === MAX_IN || !bridge) return;
  arrivals = arrivals + 1;
  if (!bridge.allow?.has(CHAT)) return;
  const id = "in" + arrivals;
  bridge.tell({
    ev: "message",
    id,
    chat: CHAT,
    group: false,
    ts: 1,
    fromMe: false,
    sender: "x",
    senderName: null,
    senderPhone: null,
    text: id,
    mentionsMe: false,
    quotedId: null,
  });
};
// The quiet time of a burst is over.
export const flush = () => {
  const burst = bursts[0];
  if (!burst) return;
  bursts = bursts.slice(1);
  burst.run();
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
  flight.answer({ key: { id: "d" } });
  ids.last = lastAskId;
};
export const render = (which: TheDraft) => {
  const entry = store.get(drafts[which] ?? "");
  if (!entry || entry.updatedAt === cards[entry.id].at) return;
  cards = { ...cards, [entry.id]: { text: entry.prompt, at: entry.updatedAt } };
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
    (kind === "send" && (presses[id] ?? 0) === MAX_TRIES)
  )
    return;
  const text =
    kind === "send" ? "Send" : kind === "dontSend" ? "Don't send" : "later";
  const before = told[id];
  const isOut = sent.of("m").has("ask:" + id);
  if (kind === "send") presses = { ...presses, [id]: (presses[id] ?? 0) + 1 };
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
// 15 seconds with no answer: the Send ends, and WhatsApp can take the message later.
export const late = (which: TheDraft) => {
  const id = drafts[which] ?? "";
  const timer = sendTimers.find((one) => one.ask === id);
  if (!LATE || !timer) return;
  sendTimers = sendTimers.filter((other) => other !== timer);
  flights = flights.map((one) =>
    one.ask === id ? { ...one, late: true } : one,
  );
  if (!unsure.includes(id)) unsure = [...unsure, id];
  timer.run();
};
// WhatsApp takes the message, or refuses it.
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
  if (!agentTakes && outcome === "failed") return;
  flights = flights.filter((other) => other !== flight);
  if (outcome !== "failed") {
    wentOut = { ...wentOut, [id]: (wentOut[id] ?? 0) + 1 };
    // After its 15 seconds a Send is over for the office: the agent may withdraw the draft, and the message still goes.
    faults = {
      ...faults,
      withdrawnSent:
        faults.withdrawnSent || (withdrawn.includes(id) && !flight.late),
    };
    if (flight.late) seen = { ...seen, outLate: true };
  }
  if (outcome === "okNotNoted") {
    failedWrites = failedWrites + 1;
    broken.file = "sent.json";
  }
  takes = agentTakes;
  if (outcome === "failed") flight.refuse(new Error("refused"));
  else flight.answer({ key: { id: "w" + id } });
  // The answer's code has run to its end after these turns.
  void settled(24).then(() => {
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
  cutSends(wentOutFirst);
  // The ids whose write failed were in memory only.
  if (failedWrites > 0)
    excused = [...new Set([...excused, ...Object.keys(wentOut)])].sort();
  bridge = null;
  sendTimers = [];
  bursts = [];
  respawns = [];
  store = createStore();
  sent = createSent();
  routes = createRoutes();
  inbound = createInbound();
  supervisor = createSupervisor();
  messaging = createReplies();
  handlers = createHandlers();
  store.settleAtBoot(() => false);
  routes.checkAll();
  void supervisor.boot();
};
// The bridge forgets its sends when it ends: one that is on its way, or that had no answer, can go twice (README, limit restart).
const cutSends = (wentOutFirst: boolean) => {
  for (const flight of flights) {
    if (flight.ask === "") continue;
    if (wentOutFirst)
      wentOut = { ...wentOut, [flight.ask]: (wentOut[flight.ask] ?? 0) + 1 };
    if (!excused.includes(flight.ask)) excused = [...excused, flight.ask];
  }
  for (const id of unsure)
    if (!excused.includes(id)) excused = [...excused, id];
  flights = [];
};
export const bridgeCut = (wentOutFirst: boolean) => {
  if (
    bridgeCuts === BRIDGE_CUTS ||
    !bridge ||
    (flights.length === 0 && wentOutFirst)
  )
    return;
  bridgeCuts = bridgeCuts + 1;
  cutSends(wentOutFirst);
  const old = bridge;
  bridge = null;
  old.exit();
};
export const bridgeBack = () => {
  const respawn = respawns[0];
  if (!respawn) return;
  respawns = [];
  respawn.run();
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
          : what === "ask"
            ? { sendDirect: false, readOnly: false }
            : what === "bot"
              ? { sendDirect: true }
              : { readOnly: true };
  if (
    what === row.agentId ||
    what === (row.readOnly ? "read" : row.sendDirect ? "bot" : "ask") ||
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
    !readLink("", "m") ||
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
      set: what === "bot" ? { sendDirect: true } : { prefix: "P" },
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

// The removal of m, in the order of server/office-users-routes.ts: m is closed and the agents go, then the link and its folder, then the record.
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
export const dropLink = () => {
  if (!starts() || phase !== "passed") return;
  steps = steps + 1;
  phase = "linkGone";
  void supervisor.removeMember("m");
};
export const dropRecord = () => {
  if (!starts() || phase !== "linkGone") return;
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
// Not in the TLA+ model: a message reaches an agent once.
export const takenOnce = (): boolean => new Set(taken).size === taken.length;
