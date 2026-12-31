// One plain ask and its answers: the real routes of server/routes/handlers/asks*.ts on the real store of server/asks.ts, its real file,
// its audience rules and the route guard, with an answer on its way, a take-back, and a server stop.
// The TLA+ original is formal/asks/Asks.tla (the value requests are the sudo model's and the authority model's).
import { createAskStore } from "../../../server/asks.ts";
import { createAskFilePersistence } from "../../../server/ask-persistence.ts";
import {
  askShownToOwnerAsOther,
  askVisibleTo,
  type AskAudienceDeps,
} from "../../../server/ask-audience.ts";
import {
  capabilitySet,
  warmCapabilities,
} from "../../../server/policy/capabilities.ts";
import { guardAllows } from "../../../server/policy/route-guard.ts";
import { askHandlers } from "../../../server/routes/handlers/asks.ts";
import { disk } from "../stand-ins/fs.ts";
import type { AskEntry } from "../../../shared/types.ts";

warmCapabilities();

// The configuration.
const ROOM_ASK: boolean = false; // for the whole room, else for named members
const NAMED: string = "mgr";
const HIDES: string = ""; // the member who hides the room
const PEOPLE: string = "mgr own";
const KINDS: string = "reply dismiss replyAuto rewrite";
const QUIET: boolean = false; // no edit while an answer waits, and a tap only on the newest text
const MAX_EDITS: number = 1;
const MAX_TAPS: number = 2;
const TAKE_BACK: boolean = true;
const OFFICE_CHANGES: boolean = false;
const STOPS: number = 0;
const FAILED_WRITES: number = 0;

type Member = "mgr" | "mem" | "own";
type Kind = "reply" | "dismiss" | "postpone" | "rewrite" | "replyAuto";
type Slot = 0 | 1;
type Shown = { text: string; at: number };
type Message = {
  by: string;
  kind: Kind | "ruleDecline";
  n: number;
  seen: string;
  quoted: string;
  ref: any;
};
type Flight = { message: Message; answer: (result: unknown) => void };
const AGENT = "a";

let owners = ["own"];
let reach = ["mgr", "mem", "own"];
let lost = false;
let demoted = false;
let edits = 0;
let taps = 0;
let stops = 0;
let failed = 0;
let cards: Record<Member, Shown | null> = { mgr: null, mem: null, own: null };
let held: Record<Member, { kind: Kind; shown: Shown; n: number } | null> = {
  mgr: null,
  mem: null,
  own: null,
};
let posting: { by: string; kind: Kind; seen: string; n: number } | null = null;
let flights: Flight[] = [];
let queue: Message[] = [];
let read: Message[] = [];
// The history table: how the ask closed last.
let closed: { entry: AskEntry; closure: any } | null = null;
let withdrawn = false;
let answeredText = "";
let faults = {
  answerer: false,
  late: false,
  stale: false,
  newer: false,
  reopened: false,
};
let seen = {
  busy: false,
  changed: false,
  editBusy: false,
  deleteBusy: false,
  refused: false,
  kept: false,
  settled: false,
  dropped: false,
  markBusy: false,
};

const inRoom = (id: string) => reach.includes(id);
const audience: AskAudienceDeps = {
  isOfficeOwner: (id) => owners.includes(id),
  agentRoomId: () => "room",
  canSeeRoom: (id) => inRoom(id),
  roomHidden: (id) => HIDES === id,
  roomMemberIds: () => reach,
  agentManagerId: () => "mgr",
};
// As the task says it: a member that the ask names (of a room ask, each one who reaches and shows the room), or an owner; never an agent.
const mayAnswer = (id: string) =>
  inRoom(id) &&
  (ROOM_ASK
    ? HIDES !== id
    : NAMED.split(" ").includes(id) || owners.includes(id));

const history = {
  has: (id: string) => closed?.entry.id === id,
  record: (entry: AskEntry, closure: unknown) => {
    closed = { entry, closure };
  },
  reopen: () => {
    closed = null;
  },
  recordEvent: () => {},
  members: () => [],
  getById: (id: string) => (closed?.entry.id === id ? closed : null),
  get: (_agent: string, id: string) =>
    closed?.entry.id === id ? closed : null,
};
const createStore = () =>
  createAskStore({
    persistence: createAskFilePersistence("/asks.json"),
    now: () => 1,
    history: history as never,
  });
let store = createStore();
const createRoutes = () =>
  askHandlers({
    store,
    history,
    agent: () => ({ roomId: "room", managerUserId: "mgr" }),
    memberName: (id: string) => id,
    memberCanSeeRoom: (id: string) => inRoom(id),
    memberRoomHidden: (id: string) => HIDES === id,
    roomMemberIds: () => reach,
    isOfficeOwner: (id: string) => owners.includes(id),
    steps: {
      isStepDone: async () => false,
      check: async () => ({ ok: false }),
    },
    affordances: {},
    askAnswerReached: () => undefined,
    // The message to the agent, as server/office-session-projection.ts deliverAskAnswer makes it.
    deliver: (_identity: unknown, entry: AskEntry, _text: string, opts: any) =>
      new Promise((answer) => {
        const from = posting!;
        const kind =
          opts.ruleDeclined && opts.dismissed
            ? ("ruleDecline" as const)
            : from.kind;
        const ref = {
          id: entry.id,
          prompt: entry.prompt,
          ...(opts.dismissed ? { dismissed: true } : {}),
          ...(opts.simplify ? { simplify: true } : {}),
          ...(opts.postponed ? { postponed: true } : {}),
          ...(opts.automate !== undefined ? { automate: opts.automate } : {}),
          ...(opts.ruleDeclined ? { ruleDeclined: true } : {}),
          ...(opts.answerId !== undefined ? { answerId: opts.answerId } : {}),
        };
        faults = {
          ...faults,
          answerer: faults.answerer || !mayAnswer(from.by),
          late: faults.late || withdrawn,
        };
        flights = [
          ...flights,
          {
            message: {
              by: from.by,
              kind,
              n: from.n,
              seen: from.seen,
              quoted: entry.prompt,
              ref,
            },
            answer,
          },
        ];
      }),
  } as never);
let routes = createRoutes();
store.create({
  agentId: AGENT,
  prompt: "v0",
  ...(ROOM_ASK
    ? { room: true, memberUserId: "mgr" }
    : {
        memberUserId: NAMED.split(" ")[0],
        otherMemberUserIds: NAMED.split(" ").slice(1),
      }),
} as never);
const ID = store.listAll()[0].id;
const ask = () => store.get(ID);
const got = () => [...read, ...queue];
const busy = () => store.answering(ID);
// Each step first ends the failed write of the step before it, whose promises went on after its last line.
const begin = () => {
  disk.failWrite = false;
};

const visible = (id: string) => {
  const entry = ask();
  return entry !== null &&
    (askVisibleTo(entry, id, audience) ||
      askShownToOwnerAsOther(entry, id, audience))
    ? entry
    : null;
};
export const refresh = (who: Member) => {
  if (!PEOPLE.includes(who)) return;
  begin();
  const entry = visible(who);
  cards = {
    ...cards,
    [who]: entry && { text: entry.prompt, at: entry.updatedAt },
  };
};
// A tap on the card: the Inbox holds the answer for its Undo time.
export const tap = (who: Member, kind: Kind) => {
  const shown = cards[who];
  if (
    !shown ||
    held[who] ||
    taps === MAX_TAPS ||
    !KINDS.split(" ").includes(kind) ||
    (QUIET && shown.at !== ask()?.updatedAt)
  )
    return;
  begin();
  taps = taps + 1;
  held = { ...held, [who]: { kind, shown, n: taps } };
};
const post = (
  by: string,
  scope: "user" | "agent",
  kind: Kind,
  shown: Shown,
  n: number,
) => {
  const name = kind === "replyAuto" ? "reply" : kind;
  posting = { by: scope === "user" ? by : AGENT, kind, seen: shown.text, n };
  const body = {
    ...(name === "reply" || name === "rewrite" ? { text: "yes" } : {}),
    ...(kind === "replyAuto" ? { automate: "" } : {}),
    updatedAt: shown.at,
  };
  const before = flights.length;
  void (
    routes[`asks.${name}`]({
      params: { askId: ID },
      body,
      identity: { scope, userId: by },
    } as never) as Promise<any>
  ).then((result) => {
    if (result.code === "ask_busy" || result.code === "simplify_pending")
      seen = { ...seen, busy: true };
    if (result.code === "ask_changed") seen = { ...seen, changed: true };
  });
  posting = null;
  return flights.length > before;
};
// The held answer goes out, unless the browser saw the ask close.
export const send = (who: Member) => {
  const from = held[who];
  if (!from) return;
  begin();
  held = { ...held, [who]: null };
  if (!cards[who]) return;
  if (flights.length === 0 && busy()) seen = { ...seen, markBusy: true };
  post(who, "user", from.kind, from.shown, from.n);
};
// An agent posts on the member's route with its manager's id: the route guard (asks.reply in server/routes/table/asks.ts) stops it.
export const agentPosts = () => {
  const entry = ask();
  const identity = {
    scope: "agent",
    userId: "mgr",
    agentId: AGENT,
    role: "member",
    capabilities: capabilitySet({ kind: "agent" } as never),
  };
  if (
    !entry ||
    taps === MAX_TAPS ||
    !guardAllows("memberScope", identity as never, { id: AGENT }, undefined, {
      isOfficeOwnerUserId: (id: string) => owners.includes(id),
    } as never)
  )
    return;
  begin();
  if (
    post(
      "mgr",
      "agent",
      "reply",
      { text: entry.prompt, at: entry.updatedAt },
      taps + 1,
    )
  )
    taps = taps + 1;
};

const settles = (message: Message) => {
  const entry = ask();
  if (
    entry &&
    entry.prompt !== message.quoted &&
    (store.answering(ID) || entry.answering === undefined)
  )
    faults = { ...faults, newer: true };
  if (message.kind === "replyAuto") answeredText = message.seen;
};
const takeIn = (flight: Flight) => {
  flights = flights.filter((other) => other !== flight);
  queue = [...queue, flight.message];
  faults = {
    ...faults,
    stale: faults.stale || flight.message.quoted !== flight.message.seen,
    late: faults.late || withdrawn,
  };
};
// The agent's queue has the message, and the server closes or marks the ask (`write`), or that write fails.
export const accept = (which: Slot, write: boolean) => {
  const flight = flights[which];
  if (!flight || (!write && failed === FAILED_WRITES)) return;
  begin();
  takeIn(flight);
  if (write) settles(flight.message);
  else {
    failed = failed + 1;
    disk.failWrite = true;
  }
  flight.answer({ ok: true });
};
export const refuse = (which: Slot) => {
  const flight = flights[which];
  if (!flight) return;
  begin();
  flights = flights.filter((other) => other !== flight);
  seen = { ...seen, refused: true };
  flight.answer({ ok: false, status: 409, code: "agent_stopped", message: "" });
};

const quiet = () =>
  flights.length === 0 && Object.values(held).every((one) => one === null);
export const edit = () => {
  const entry = ask();
  if (!entry || edits === MAX_EDITS || (QUIET && !quiet())) return;
  begin();
  if (busy()) seen = { ...seen, editBusy: true };
  void (
    routes["agents.editAsk"]({
      params: { id: AGENT, askId: ID },
      body: { text: "v1" },
      identity: {},
    } as never) as Promise<any>
  ).then((result) => {
    if (result.kind !== "error") edits = edits + 1;
  });
};
export const withdraw = () => {
  if (!ask() || (QUIET && flights.length > 0)) return;
  begin();
  if (busy()) seen = { ...seen, deleteBusy: true };
  void (
    routes["agents.deleteAsk"]({
      params: { id: AGENT, askId: ID },
      body: null,
      identity: {},
    } as never) as Promise<any>
  ).then((result) => {
    if (result.kind !== "error") withdrawn = true;
  });
};
export const readNext = () => {
  if (queue.length === 0) return;
  begin();
  read = [...read, queue[0]];
  queue = queue.slice(1);
};
// The member takes the queued answer back (server/isomux-office.ts askAnswerTakenBack).
export const takeBack = (which: Slot) => {
  const message = queue[which];
  if (!TAKE_BACK || !message || message.by === AGENT) return;
  begin();
  queue = queue.filter((other) => other !== message);
  const wasClosed = ask() === null;
  store.takeBackAnswer(ID, message.ref, message.by);
  if (withdrawn && wasClosed && ask()) faults = { ...faults, reopened: true };
  if (withdrawn && wasClosed && !ask()) seen = { ...seen, kept: true };
};

const boots = () => {
  begin();
  stops = stops + 1;
  flights = [];
  store = createStore();
  routes = createRoutes();
  const entry = ask();
  const mark = entry?.answering?.id;
  const message = got().find(
    (one) => one.ref.answerId !== undefined && one.ref.answerId === mark,
  );
  if (message) settles(message);
  store.settleAtBoot((one) =>
    got().some(
      (other) =>
        other.ref.id === one.id && other.ref.answerId === one.answering?.id,
    ),
  );
  if (mark)
    seen = {
      ...seen,
      settled: seen.settled || message !== undefined,
      dropped: seen.dropped || message === undefined,
    };
};
// A stop and the boot, or a stop right after the agent's queue took the answer and before the ask closed.
export const stop = () => {
  if (stops < STOPS) boots();
};
export const acceptThenStop = (which: Slot) => {
  if (stops === STOPS || !flights[which]) return;
  takeIn(flights[which]);
  boots();
};
export const loseRoom = () => {
  if (!OFFICE_CHANGES || lost) return;
  begin();
  lost = true;
  reach = reach.filter((id) => id !== "mem");
};
export const demote = () => {
  if (!OFFICE_CHANGES || demoted) return;
  begin();
  demoted = true;
  owners = [];
};

export const onlyNamed = (): boolean => !faults.answerer;
export const answerOnce = (): boolean =>
  got().filter((message) =>
    ["reply", "dismiss", "postpone", "replyAuto"].includes(message.kind),
  ).length <= 1;
export const noStaleQuote = (): boolean => !faults.stale;
export const noCloseNewer = (): boolean => !faults.newer;
export const ruleOnAnswered = (): boolean => {
  const entry = ask();
  return !entry?.automateRequest?.answer || entry.prompt === answeredText;
};
export const deletedTakesNone = (): boolean => !faults.late;
export const noWithdrawnReopen = (): boolean => !faults.reopened;
