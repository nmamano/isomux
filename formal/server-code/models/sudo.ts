// Sudo requests: the real createSudoRequests of server/sudo-requests.ts on the real asks store and run rows,
// with a stop between any two writes. The TLA+ original is formal/sudo/SudoRequests.tla.
import { createAskStore } from "../../../server/asks.ts";
import { createAskFilePersistence } from "../../../server/ask-persistence.ts";
import {
  askVisibleTo,
  type AskAudienceDeps,
} from "../../../server/ask-audience.ts";
import {
  capabilitySet,
  warmCapabilities,
} from "../../../server/policy/capabilities.ts";
import {
  createSudoRequests,
  SUDO_WRONG_PASSWORD_MAX,
  type SudoOutcome,
} from "../../../server/sudo-requests.ts";
import { askHandlers } from "../../../server/routes/handlers/asks.ts";
import type { SudoRunResult, SudoStart } from "../../../server/sudo-runner.ts";
import { createSudoRunStore } from "../../../server/sudo-run-store.ts";
import { disk } from "../stand-ins/fs.ts";

warmCapabilities();

// The configuration.
const MAX_OPEN: number = 1;
const MAX_CLICKS: number = 2;
const MAX_STOPS: number = 1;
// A stop leaves the root command and a sudo that holds the password (an office not run by systemd).
const ROOT_OUTLIVES_STOP: boolean = false;
// sudo starts the command whatever the password.
const NO_PASSWORD_NEEDED: boolean = false;
// "wrong" keeps the right password out, for the lockout.
const PASSWORDS: string = "both";

// Two office owners, and a member who is no owner and knows the password.
type Member = "olga" | "pau" | "xavi";
type Command = "c1" | "c2";
type Slot = 0 | 1;
type Flight = {
  click: number;
  request: string;
  right: boolean;
  stage: "auth" | "live" | "run";
  answer: (start: SudoStart) => void;
  end: (result: SudoRunResult) => void;
};
const AGENT = "a";
const NOBODY = "";

let up = true;
let recovered = true;
let gone = false;
let opened = 0;
let clicks = 0;
let stops = 0;
let flights: Flight[] = [];
// A sudo that outlived a stop.
let orphans: { click: number; request: string; right: boolean }[] = [];
// The card each owner's browser shows, by request.
let shown: { olga: Record<string, string>; pau: Record<string, string> } = {
  olga: {},
  pau: {},
};
// The Run click in progress.
let clicking: {
  who: string;
  request: string;
  right: boolean;
  text: string;
} | null = null;

// What happened, per request.
let started: Record<string, number> = {};
let closed: Record<string, string> = {};
let told: Record<string, "end" | "unknown"> = {};
let wrongs: Record<string, number> = {};
let faults = {
  unapproved: false,
  agentRoot: false,
  otherText: false,
  twice: false,
  afterClose: false,
  rerun: false,
};

const isOwner = (id: string) => id === "olga" || id === "pau";
const audience: AskAudienceDeps = {
  isOfficeOwner: isOwner,
  agentRoomId: () => (gone ? null : "room"),
  canSeeRoom: () => true,
  roomHidden: () => false,
  roomMemberIds: () => ["olga", "pau", "xavi"],
};

// The server is dead from the write that fails: nothing it does later counts.
const isDead = () => disk.left === 0;

const rootStarts = (click: number, request: string) => {
  if (started[request] !== undefined && started[request] !== click)
    faults = { ...faults, twice: true };
  if (started[request] === click) faults = { ...faults, rerun: true };
  if (closed[request] !== undefined) faults = { ...faults, afterClose: true };
  started = { ...started, [request]: click };
};

const start = (options: { command: string }) =>
  new Promise<SudoStart>((answer) => {
    const click = clicking;
    // No Run stands behind this start.
    if (!click) {
      faults = { ...faults, rerun: true, unapproved: true };
      return;
    }
    const named = asks
      .listAll()
      .some(
        (entry) =>
          entry.sudo?.requestId === click.request &&
          entry.memberUserId === click.who,
      );
    if (!NO_PASSWORD_NEEDED && !click.right) {
      // sudo refuses it.
    } else {
      if (!named || !isOwner(click.who))
        faults = { ...faults, unapproved: true };
      if (click.who === NOBODY) faults = { ...faults, agentRoot: true };
      else if (click.text !== options.command)
        faults = { ...faults, otherText: true };
    }
    flights = [
      ...flights,
      {
        click: clicks,
        request: click.request,
        right: click.right || NO_PASSWORD_NEEDED,
        stage: "auth",
        answer,
        end: () => {},
      },
    ];
  });

const report = (_agentId: string, request: string, outcome: SudoOutcome) => {
  if (isDead()) return;
  if (outcome === "finished") told = { ...told, [request]: "end" };
  if (outcome === "restarted") told = { ...told, [request]: "unknown" };
  if (outcome === "locked_out") closed = { ...closed, [request]: "lockedOut" };
  if (outcome === "declined") closed = { ...closed, [request]: "declined" };
};

const createAsks = () =>
  createAskStore({
    persistence: createAskFilePersistence("/asks.json"),
    now: () => 1,
    history: {
      has: () => false,
      recordEvent: () => {},
      record: (
        entry: { sudo?: { requestId: string } },
        closure: { outcome: string },
      ) => {
        const request = entry.sudo!.requestId;
        if (
          closure.outcome === "withdrawn" ||
          closure.outcome === "agent_removed"
        )
          closed = { ...closed, [request]: closure.outcome };
      },
    } as never,
  });
let asks = createAsks();

const createRequests = () =>
  createSudoRequests({
    asks,
    audience,
    agentUserId: () => (gone ? undefined : "olga"),
    agentCwd: () => (gone ? null : "/w"),
    cwdState: async () => "ok" as const,
    ownOsUser: () => NO_PASSWORD_NEEDED,
    agentLimited: () => false,
    isOfficeOwner: isOwner,
    memberByName: (name) => ({ id: name, name }),
    memberName: (id) => id,
    probe: async () => "ok" as never,
    start,
    runs: createSudoRunStore("/sudo-runs.json"),
    report,
    now: () => 1,
  });
let requests = createRequests();
// The agent's own ask routes.
const createRoutes = () =>
  askHandlers({
    store: asks,
    memberName: (id: string) => id,
    sudoRunInProgress: (agentId: string, request: string) =>
      requests.runInProgress(agentId, request),
  } as never);
let routes = createRoutes();

// Ids count up: the first request is 1, the second one 3 (the asks take the others).
type Request = "1" | "3";
const requestAt = (slot: Slot) => asks.listAll()[slot]?.sudo?.requestId;
const commandOf = (request: string) =>
  asks.listAll().find((entry) => entry.sudo?.requestId === request)?.sudo
    ?.command;

export const open = async (command: Command, member: "olga" | "pau") => {
  if (!up || gone || opened === MAX_OPEN) return;
  // The names are alike: the first request is c1 for Olga.
  if (opened === 0 && (command !== "c1" || member !== "olga")) return;
  opened = opened + 1;
  await requests.open(AGENT, { command, reason: "r", member });
};

const callRoute = (
  name: "agents.deleteAsk" | "agents.editAsk",
  slot: Slot,
  body: unknown,
) => {
  const entry = asks.listAll()[slot];
  if (!up || gone || !entry) return;
  void routes[name]({
    params: { id: AGENT, askId: entry.id },
    body,
    query: {},
    identity: {},
  } as never);
};
export const withdraw = (slot: Slot) =>
  callRoute("agents.deleteAsk", slot, null);
export const edit = (slot: Slot) =>
  callRoute("agents.editAsk", slot, { prompt: "r2", command: "c2" });

// office-event-fanout.ts agent_removed.
export const removeAgent = () => {
  if (!up || gone) return;
  gone = true;
  requests.whenAnswered(AGENT, () => {
    asks.removeAgent(AGENT);
  });
};

// The browser reads the cards.
export const refresh = (member: "olga" | "pau") => {
  if (!up) return;
  const cards: Record<string, string> = {};
  for (const entry of asks.listAll())
    if (askVisibleTo(entry, member, audience))
      cards[entry.sudo!.requestId] = entry.sudo!.command;
  shown = { ...shown, [member]: cards };
};

const click = (
  who: string,
  member: string | null,
  request: string,
  right: boolean,
  text: string,
) => {
  clicks = clicks + 1;
  clicking = { who, request, right, text };
  void requests.run(member, AGENT, request, {
    password: right ? "right" : "wrong",
  });
  clicking = null;
  // A refused Run is no step.
  if (!flights.some((flight) => flight.click === clicks)) clicks = clicks - 1;
};

// A member clicks Run on a card their browser shows. Xavi sees no card and posts the request's id.
export const run = (who: Member, request: Request, right: boolean) => {
  if (!up || clicks === MAX_CLICKS) return;
  if (PASSWORDS === "wrong" && right) return;
  const text = who === "xavi" ? commandOf(request) : shown[who][request];
  if (text === undefined) return;
  click(who, who, request, right, text);
};

// The route's capability is user:admin (server/routes/table/asks.ts sudoRequests.run); its handler answers as the agent's manager.
export const agentRun = (slot: Slot) => {
  const request = requestAt(slot);
  if (!up || gone || !request || clicks === MAX_CLICKS || !NO_PASSWORD_NEEDED)
    return;
  if (!capabilitySet({ kind: "agent" }).includes("user:admin")) return;
  click(NOBODY, "olga", request, false, "");
};

export const decline = (member: "olga" | "pau", request: Request) => {
  if (!up || shown[member][request] === undefined) return;
  requests.decline(member, AGENT, request);
};

const dropFlight = (flight: Flight) => {
  flights = flights.filter((other) => other.click !== flight.click);
};

// sudo checks the password: it starts the command, or it refuses and the server handles that.
export const auth = (slot: Slot) => {
  const flight = flights[slot];
  if (!up || !flight || flight.stage !== "auth") return;
  if (flight.right) {
    rootStarts(flight.click, flight.request);
    flights = flights.map((other) =>
      other.click === flight.click
        ? { ...flight, stage: "live" as const }
        : other,
    );
    return;
  }
  wrongs = { ...wrongs, [flight.request]: (wrongs[flight.request] ?? 0) + 1 };
  dropFlight(flight);
  flight.answer({ kind: "auth_failed", reason: "" });
};

// The server reads the start marker.
export const marker = (slot: Slot) => {
  const flight = flights[slot];
  if (!up || !flight || flight.stage !== "live") return;
  let end: Flight["end"] = () => {};
  const done = new Promise<SudoRunResult>((resolve) => {
    end = resolve;
  });
  flights = flights.map((other) =>
    other.click === flight.click
      ? { ...flight, stage: "run" as const, end }
      : other,
  );
  flight.answer({ kind: "started", done });
};

export const finish = (slot: Slot) => {
  const flight = flights[slot];
  if (!up || !flight || flight.stage !== "run") return;
  dropFlight(flight);
  flight.end({
    exitCode: 0,
    signal: null,
    timedOut: false,
    output: "",
    durationMs: 1,
  } as SudoRunResult);
};

const stopNow = () => {
  stops = stops + 1;
  up = false;
  if (ROOT_OUTLIVES_STOP)
    orphans = flights
      .filter((flight) => flight.stage === "auth")
      .map(({ click, request, right }) => ({ click, request, right }));
  flights = [];
};

export const stop = () => {
  if (up && stops < MAX_STOPS) stopNow();
};

// The server dies after `writes` more writes of a step: the start marker, sudo's refusal, or recover().
export const stopInside = (
  step: "marker" | "refusal" | "recover",
  writes: 0 | 1,
) => {
  const flight = flights[0];
  if (!up || stops === MAX_STOPS) return;
  if (step === "marker" && flight?.stage !== "live") return;
  if (step === "refusal" && (flight?.stage !== "auth" || flight.right)) return;
  if (step === "recover" && recovered) return;
  disk.left = writes;
  if (step === "marker") marker(0);
  if (step === "refusal") auth(0);
  if (step === "recover") requests.recover();
  stopNow();
};

export const boot = () => {
  if (up) return;
  disk.left = -1;
  asks = createAsks();
  requests = createRequests();
  routes = createRoutes();
  up = true;
  recovered = false;
};

export const recover = () => {
  if (!up || recovered) return;
  recovered = true;
  requests.recover();
};

export const orphanAuth = () => {
  const orphan = orphans[0];
  if (!orphan) return;
  orphans = orphans.slice(1);
  if (orphan.right) rootStarts(orphan.click, orphan.request);
};

export const rootOnlyApproved = (): boolean => !faults.unapproved;
export const noAgentRoot = (): boolean => !faults.agentRoot;
export const runsShownText = (): boolean => !faults.otherText;
export const atMostOnce = (): boolean => !faults.twice;
export const noRunAfterClose = (): boolean => !faults.afterClose;
export const restartNoRerun = (): boolean => !faults.rerun;
// The known gap refusalsReset: a restart forgets the count.
export const lockoutBound = (): boolean =>
  stops > 0 ||
  Object.values(wrongs).every((count) => count <= SUDO_WRONG_PASSWORD_MAX);
export const startTold = (): boolean =>
  !up ||
  Object.keys(started).every(
    (request) =>
      told[request] !== undefined ||
      (disk.files["/sudo-runs.json"] ?? "").includes(
        `"requestId":"${request}"`,
      ) ||
      flights.some((flight) => flight.request === request),
  );
export const unknownOnlyCut = (): boolean =>
  flights.every((flight) => told[flight.request] !== "unknown");
