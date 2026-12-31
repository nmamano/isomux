// Discord routes: outside messages through the real supervisor, bursts and catch-up (server/discord/), the agent's replies through the real
// reply route with its thread lookup, the member's answers through the real ask routes on the real ask store, and the real route settings,
// with kills, moves, a member's removal, restarts, a gateway that starts a fresh session, and failed writes.
// The TLA+ original is formal/messaging/MessagingRoutes.tla with App = "dc".
// Different on purpose, as our server does it: a kill closes the agent's open drafts (server/office-event-fanout.ts), the lookup of a thread is a
// step of its own, and a fresh session is two events, "ready" and then the server list (server/discord/gateway.ts).
// Left out: TypeOK (types), NoWireAfterChange with Limit inFlight (a documented limit: a Send that is on its way still arrives after a change of
// the route), an agent's edit of a message that it posted, threads that come back from the archive, and the pause of a member by company sign-in.
import { createAskStore } from "../../../server/asks.ts";
import { createAskFilePersistence } from "../../../server/ask-persistence.ts";
import { capabilitySet } from "../../../server/policy/capabilities.ts";
import { guardAllows } from "../../../server/policy/route-guard.ts";
import { askHandlers } from "../../../server/routes/handlers/asks.ts";
import { messagingHandlers } from "../../../server/routes/handlers/messaging.ts";
import { discordHandlers } from "../../../server/routes/handlers/discord.ts";
import {
  beginMemberRemoval,
  memberClosed,
  type MemberRemoval,
  reopenMember,
} from "../../../server/member-removal.ts";
import { createSentIds } from "../../../server/messaging/sent-ids.ts";
import { createMessagingReplies } from "../../../server/messaging/replies.ts";
import { createDiscordInbound } from "../../../server/discord/inbound.ts";
import { createDiscordReplies } from "../../../server/discord/replies.ts";
import { createDiscordRoutes } from "../../../server/discord/routes.ts";
import { createDiscordSupervisor } from "../../../server/discord/supervisor.ts";
import {
  listDiscordMembers,
  openDiscordSentRing,
  readBots,
  readCursors,
  writeBots,
  writeCursors,
} from "../../../server/discord/store.ts";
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
const DROPS: number = 0; // fresh sessions of the gateway
const SHADOWS: boolean = false; // a route of its own for the channel c1
const NONCE_ENDS: number = 0; // Discord forgets a nonce after some minutes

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
type ThePlace = "c1" | "c2"; // t1 is a thread of c1 that the gateway did not list
type TheProposal = "bot" | "p1";
type Flight = { ask: string; answer: (sent: unknown) => void };
type Gateway = { tell: (event: unknown) => void };
type Place = "c1" | "c2" | "t1";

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
// Discord's side: the gateway's process, what was posted, the reads and lookups over REST, the posts on their way, and the bursts that wait.
let gateway: Gateway | null = null;
let online = true;
let listed = false; // the server list of this session came

let notFound = false; // Discord did not know the thread of the last lookup
let posted: {
  name: string;
  place: "c1" | "c2";
  id: string;
  missed: boolean;
}[] = [];
let reads: { place: string; answer: (page: unknown) => void }[] = [];
let lookups: { id: string; answer: (info: unknown) => void }[] = [];
let flights: Flight[] = [];
let nonces: string[] = [];
let unsure: string[] = [];
let bursts: { run: () => void }[] = [];
let drops = 0;
let readFailed = false;
let nonceEnds = 0;
let arrivals = 0;
let taken: string[] = []; // the outside messages that an agent took
// The drafts in the order they were made, and what the member's card shows of each.
let drafts: string[] = [];
let cards: Record<string, { text: string; at: number }> = {};
let places: Record<string, Place> = {};
let replies = 0;
let tries: Record<string, number> = {};
let wentOut: Record<string, number> = {};
let closedUnsent: string[] = [];
let withdrawn: string[] = [];
let excused: string[] = [];
let told: Record<string, string> = {};
let restarts = 0;
let failedWrites = 0;
let stepAsk = "";
// The id counter goes back to here when an answer ends: its mark took an id, so each refused answer would make a new state.
let lastAskId = 0;
// What the call that runs now is.
let pressing: { who: Who; kind: Kind; ask: string; shown: string } | null =
  null;
let takes = true;
let sending: string | null = null;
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
  refusedGood: false,
};
let seen = { again: false, refused: false };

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
const live = () => stored().find((row) => row.scope === "category") ?? null;
const ID: Record<string, string> = { c1: "1301", c2: "1302", t1: "1309" };
const NOW = 1420243201000; // two days after Discord's first id
const idAt = (count: number) => String((NOW - 1420070400000) * 4194304 + count);
// The truth, apart from the server's own checks: the route exists and takes this place now, its member is not past the end of the bot, and
// its agent may take it. A route of the channel itself goes before the category's.
const routeOk = (id: string, place: string) => {
  const row = stored().find((one) => one.id === id);
  const own = stored().find((one) => one.scope === "channel" && !one.dead);
  const isOwn = own !== undefined && place !== "c2";
  return (
    row !== undefined &&
    (row.scope === "channel" ? place !== "c2" : !isOwn) &&
    (phase === "live" || phase === "passed") &&
    fits(row.agentId)
  );
};

// Discord's REST API.
const rest = {
  me: async () => ({ ok: true, id: "11", name: "bot", bot: true }),
  messages: (_token: string, asked: { channelId: string }) =>
    new Promise(
      (answer) =>
        (reads = [
          ...reads,
          { place: asked.channelId === ID.c1 ? "c1" : "c2", answer },
        ]),
    ),
  channel: (_token: string, id: string) =>
    new Promise((answer) => (lookups = [...lookups, { id, answer }])),
  addReaction: async () => ({ ok: true }),
  postMessage: (_token: string, channelId: string, post: { content: string }) =>
    new Promise((answer) => {
      left({
        place: Object.keys(ID).find((one) => ID[one] === channelId)!,
        text: post.content,
      });
      flights = [...flights, { ask: sending ?? "", answer }];
    }),
};
const event = (message: { name: string; place: string; id: string }) => ({
  ev: "message",
  id: message.id,
  guildId: "12",
  channelId: ID[message.place],
  type: 0,
  author: { id: "7", name: "Ann", bot: false },
  content: message.name,
  attachments: [],
  mentionsBot: false,
  replyToBot: false,
});
// A fresh session, as server/discord/gateway.ts reports it: "ready" comes first, and the server list is an event of its own after it.
const sayReady = () => {
  listed = false;
  gateway!.tell({
    ev: "ready",
    user: { id: "11", name: "bot" },
    guildIds: ["12"],
  });
};
const sayList = () => {
  listed = true;
  gateway!.tell({
    ev: "guild",
    guild: {
      id: "12",
      name: "g",
      channels: [
        { id: "1300", name: "k", kind: "category", parentId: null },
        { id: ID.c1, name: "c1", kind: "text", parentId: "1300" },
        { id: ID.c2, name: "c2", kind: "text", parentId: "1300" },
      ],
    },
    botRoleIds: [],
    threads: [],
  });
};
const spawner = () => {
  let told: (event: unknown) => void = () => {};
  let ended: (code: number | null) => void = () => {};
  return {
    pid: 1,
    send: (command: { op: string }) => {
      if (command.op === "start") gateway = { tell: (event) => told(event) };
      else {
        gateway = null;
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
// A message leaves for Discord: what holds now? (`sending`: the draft whose Send this is; a lookup of its thread can come first.)
const left = (message: { place: string; text: string }) => {
  if (sending === null) {
    const row = live()!;
    faults = {
      ...faults,
      directOnAsk: faults.directOnAsk || row.replyMode !== "bot",
      deadRoute: faults.deadRoute || !routeOk(row.id, message.place),
      silentRevive: faults.silentRevive || unfit.includes(row.id),
    };
    return;
  }
  const { who, kind, ask, shown } = pressing!;
  const entry = store.get(ask);
  if (!entry) {
    faults = { ...faults, withdrawnSent: true };
    return;
  }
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
      !routeOk(row.id, places[ask]) ||
      row.agentId !== entry.agentId ||
      row.replyMode === "read" ||
      message.place !== places[ask],
  };
  tries = { ...tries, [ask]: (tries[ask] ?? 0) + 1 };
};
const clock = {
  now: () => NOW,
  // 5 seconds: a quiet burst, or the wait for a gateway that ends. The others: a memory check, and the longest wait of a burst.
  setTimeout: (run: () => void, ms: number) => {
    const timer = { run };
    if (ms === 5000) bursts = [...bursts, timer];
    return timer;
  },
  clearTimeout: (timer: unknown) => {
    bursts = bursts.filter((other) => other !== timer);
  },
};

const createRoutes = () =>
  createDiscordRoutes({
    stateRoot: "",
    now: () => NOW,
    newId: () => {
      routesMade = routesMade + 1;
      return "d_" + routesMade;
    },
    agent: (id: string) => agentOf(id),
    isOfficeOwner: (id: string) => isOwner(id),
    memberReachesAgentRoom: () => true,
    botIds: (id: string) => readBots("", id).map((bot) => bot.id),
    guilds: (bot: string) => supervisor.guildsOfBot(bot),
    guildAwaited: (bot: string, guild: string) =>
      supervisor.guildAwaited(bot, guild),
    membersWithBots: () =>
      listDiscordMembers("").filter((id) => readBots("", id).length > 0),
    onChange: () => {},
  } as never);
let routes = createRoutes();
const createInbound = () =>
  createDiscordInbound({
    clock,
    rest,
    bot: (id: string, bot: string) => supervisor.view(id, bot),
    forPlace: (id: string, place: never) => routes.forPlace(id, place),
    forBot: (id: string, bot: string) => routes.forBot(id, bot),
    check: (id: string, route: never) => routes.check(id, route),
    readCursors: (id: string, bot: string) => readCursors("", id, bot),
    writeCursors: (id: string, bot: string, cursors: Record<string, string>) =>
      writeCursors("", id, bot, cursors),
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
          names.some(
            (name) =>
              !routeOk(
                route.id,
                posted.find((one) => one.name === name)!.place,
              ),
          ) ||
          row?.agentId !== route.agentId,
        silentRevive: faults.silentRevive || unfit.includes(route.id),
      };
      return true;
    },
  } as never);
let inbound = createInbound();
const createSupervisor = () =>
  createDiscordSupervisor({
    stateRoot: "",
    gatewayEntry: "/gateway.ts",
    bunPath: "bun",
    baseEnv: {},
    spawner,
    clock,
    readRss: () => null,
    rest,
    gatewayUrl: "",
    emitStatus: () => {},
    paused: () => false,
    hooks: {
      onMessage: (id: string, bot: string, message: never) =>
        inbound.onMessage(id, bot, message),
      onReady: (id: string, bot: string) => inbound.onReady(id, bot),
      onGuild: (id: string, bot: string, guild: string) =>
        void inbound.onGuild(id, bot, guild),
      onThread: () => {},
      onBotRemoved: (id: string, bot: string) => {
        inbound.dropBot(id, bot);
        routes.removeBot(id, bot);
      },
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
const createSent = () =>
  createSentIds("discord", (id: string) => openDiscordSentRing("", id));
let sent = createSent();
const createReplies = () => {
  const discord = createDiscordReplies({
    routes,
    agent: (id: string) => agentOf(id),
    bot: (id: string, bot: string) => supervisor.view(id, bot),
    rest,
    asks: store,
    sent,
    posted: { add: () => {}, byAsk: () => null },
    tokenRefused: () => {},
    probeFile: async () => null,
    copyFile: async () => null,
    filePath: () => null,
    now: () => NOW,
    newNonce: () => "n",
  } as never);
  return createMessagingReplies({
    discord,
    routeApp: (agent: string, id: string) =>
      routes.rowMember(agent, id) ? "discord" : null,
  } as never);
};
let messaging = createReplies();
const createHandlers = () => ({
  ...messagingHandlers({ replies: messaging }),
  ...discordHandlers({ supervisor, routes } as never),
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
// The routes discordRoutes.update and discordRoutes.delete: their guard (server/routes/table/messaging-apps.ts), then the real handler.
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
  const context = {
    identity,
    memberId: identity.userId,
    params: { routeId: row.id },
    body,
  };
  const result: any = await handlers[
    body ? "discordRoutes.update" : "discordRoutes.delete"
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
    botId: "11",
    guildId: "12",
    scope: "category",
    targetId: "1300",
    name: "Ann",
    agentId: "a1",
    trigger: "all",
    replyMode: "ask",
  });

writeBots("", "m", [{ id: "11", name: "bot", token: "tok", addedAt: 1 }]);
void supervisor.boot();
sayReady();
sayList();
addRoute();

const quiet = () => IN_FLIGHT || (flights.length === 0 && lookups.length === 0);
// The front door refuses each write of a member whose removal runs or is done (server/routes/executor.ts).
const isOpen = () => !memberClosed("m");

// A post in a channel: the gateway passes it on, or it waits for the catch-up of the next session.
export const arrive = (place: "c1" | "c2") => {
  if (arrivals === MAX_IN || !gateway) return;
  arrivals = arrivals + 1;
  const message = {
    name: "in" + arrivals,
    place,
    id: idAt(arrivals),
    missed: !online || !listed,
  };
  posted = [...posted, message];
  if (online) gateway.tell(event(message));
};
export const flush = () => {
  const burst = bursts[0];
  if (!burst) return;
  bursts = bursts.slice(1);
  burst.run();
};
export const drop = () => {
  if (drops === DROPS || !gateway || !online) return;
  drops = drops + 1;
  online = false;
};
export const comeBack = () => {
  if (online || !gateway) return;
  online = true;
  sayReady();
};
export const listCome = () => {
  if (!online || listed || !gateway) return;
  sayList();
};
export const readDone = (ok: boolean) => {
  const read = reads[0];
  if (!read) return;
  reads = reads.slice(1);
  const messages = posted
    .filter((one) => one.place === read.place)
    .map(event)
    .reverse();
  readFailed = readFailed || !ok;
  read.answer(
    ok ? { ok: true, messages } : { ok: false, reason: "failed", error: "" },
  );
};
// Discord answers a lookup: of the thread t1, or of a channel that is not in the list yet.
export const lookedUp = (found: boolean) => {
  const lookup = lookups[0];
  if (!lookup) return;
  lookups = lookups.slice(1);
  notFound = !found;
  const isThread = lookup.id === ID.t1;
  lookup.answer(
    found
      ? {
          ok: true,
          channel: {
            id: lookup.id,
            guildId: "12",
            parentId: isThread ? ID.c1 : "1300",
            isThread,
          },
        }
      : { ok: false, reason: "missing", error: "" },
  );
};
// The member gives the channel c1 a route of its own.
export const shadow = () => {
  if (
    !SHADOWS ||
    !starts() ||
    stored().some((row) => row.scope === "channel") ||
    !gateway ||
    phase !== "live"
  )
    return;
  const made: any = routes.create("m", {
    botId: "11",
    guildId: "12",
    scope: "channel",
    targetId: ID.c1,
    name: "Own",
    agentId: "a1",
    replyMode: "ask",
  });
  if (!made.ok) return;
  steps = steps + 1;
};

export const reply = (agent: TheAgent, place: ThePlace) => {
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
  const marked = row.dead;
  void call("messaging.reply", {
    identity,
    agentId: agent,
    params: { routeId: row.id },
    body: { text: "x" + (replies + 1), channelId: ID[place as Place] },
  }).then(() => {
    note(place as Place);
  });
  note(place as Place);
  if (
    store
      .listAll()
      .some(
        (entry) =>
          entry.messaging &&
          drafts.includes(entry.id) &&
          drafts.indexOf(entry.id) === replies,
      ) ||
    flights.some((one) => one.ask === "") ||
    lookups.length > 0 ||
    (marked === undefined && live()?.dead)
  )
    replies = replies + 1;
};
// A new draft shows on the member's card.
const note = (place: Place) => {
  const made = store
    .listAll()
    .find((entry) => entry.messaging && !drafts.includes(entry.id));
  if (!made) return;
  lastAskId = ids.last;
  drafts = [...drafts, made.id];
  places = { ...places, [made.id]: place };
  cards = { ...cards, [made.id]: { text: made.prompt, at: made.updatedAt } };
};
// The end of a reply that went out at once. The rules look at its start only.
export const directEnds = () => {
  const flight = flights.find((one) => one.ask === "");
  if (!flight) return;
  flights = flights.filter((other) => other !== flight);
  flight.answer({ ok: true, id: "1" });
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
    (kind === "send" && (tries[id] ?? 0) === MAX_TRIES)
  )
    return;
  const text =
    kind === "send" ? "Send" : kind === "dontSend" ? "Don't send" : "later";
  const before = told[id];
  const routeId = store.get(id)!.messaging!.routeId as string;
  const isOut = sent.of("m").has("ask:" + id);
  // A press while another answer is on its way: the lock refuses it, and the first one goes on.
  const isBusy = store.answering(id);
  if (!isBusy) pressing = { who, kind, ask: id, shown: cards[id].text };
  takes = agentTakes;
  if (!isBusy) sending = id;
  void call(ROUTE_OF[kind], {
    identity: identityOf(who),
    params: { askId: id },
    body: { text, updatedAt: cards[id].at },
  }).then((result) => {
    takes = true;
    if (!isBusy) {
      sending = null;
      pressing = null;
    }
    ids.last = lastAskId;
    if (result.kind === "error" && result.code === "messaging_route_gone") {
      seen = { ...seen, refused: true };
      const row = stored().find((one) => one.id === routeId);
      const isGood =
        row !== undefined &&
        routeOk(routeId, places[id]) &&
        row.agentId === "a1" &&
        !row.dead &&
        row.replyMode !== "read" &&
        !notFound;
      faults = { ...faults, refusedGood: faults.refusedGood || isGood };
    }
    if (store.get(id)) return;
    if (told[id] === before) return;
    if (who !== "m") faults = { ...faults, answeredByOther: true };
    if ((tries[id] ?? 0) === 0) closedUnsent = [...closedUnsent, id];
    if (kind === "send" && isOut) seen = { ...seen, again: true };
  });
};
// The end of a Send at Discord, which posts a nonce once.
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
  if (isOut && !nonces.includes(id)) {
    wentOut = { ...wentOut, [id]: (wentOut[id] ?? 0) + 1 };
    faults = {
      ...faults,
      withdrawnSent: faults.withdrawnSent || withdrawn.includes(id),
    };
  }
  if (isOut && !nonces.includes(id)) nonces = [...nonces, id];
  if (outcome === "unknownOut" || outcome === "unknownNot") {
    if (!unsure.includes(id)) unsure = [...unsure, id];
  } else if (isOk || !nonces.includes(id))
    unsure = unsure.filter((other) => other !== id);
  if (outcome === "okNotNoted") {
    failedWrites = failedWrites + 1;
    broken.file = "sent.json";
  }
  takes = agentTakes;
  flight.answer(
    isOk
      ? { ok: true, id: "1" }
      : {
          ok: false,
          reason: outcome === "failed" ? "failed" : "unknown",
          error: "",
        },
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
    if (wentOutFirst && !nonces.includes(flight.ask)) {
      wentOut = { ...wentOut, [flight.ask]: (wentOut[flight.ask] ?? 0) + 1 };
      nonces = [...nonces, flight.ask];
    }
    if (!unsure.includes(flight.ask)) unsure = [...unsure, flight.ask];
  }
  // The ids whose write failed were in memory only.
  if (failedWrites > 0)
    excused = [...new Set([...excused, ...Object.keys(wentOut)])].sort();
  flights = [];
  reads = [];
  lookups = [];
  bursts = [];
  sending = null;
  pressing = null;
  gateway = null;
  online = true;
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
  if (gateway) sayReady();
};
export const forgetNonce = (which: TheDraft) => {
  const id = drafts[which] ?? "";
  if (nonceEnds === NONCE_ENDS || !nonces.includes(id) || flights.length > 0)
    return;
  nonceEnds = nonceEnds + 1;
  nonces = nonces.filter((other) => other !== id);
  if (unsure.includes(id) && !excused.includes(id)) excused = [...excused, id];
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
    routesMade >= 2 ||
    !gateway ||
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
      routeId: live()!.id,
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

// The removal of m, in the order of server/office-users-routes.ts: m is closed and the agents go, then the bots and their folder, then the record.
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
  void supervisor.removeMember("m");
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
// Not in the TLA+ model: a message reaches an agent once, and one that was missed is read before a later one moves the cursor above it.
export const takenOnce = (): boolean => new Set(taken).size === taken.length;
export const missedIsRead = (): boolean =>
  // After a read that Discord refused, the next delivery says that messages are missing.
  steps > 0 ||
  readFailed ||
  !online ||
  !listed ||
  reads.length > 0 ||
  bursts.length > 0 ||
  posted.every((one) => !one.missed || taken.includes(one.name));
// A Send is refused as "no longer goes to that route" only when that is so.
export const refusedForCause = (): boolean => !faults.refusedGood;
