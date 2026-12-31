// An agent's terminal: the real terminal of server/terminal.ts and its gate (terminal-access.ts with the reach rules); the real manager change
// and terminal functions of server/agent-manager.ts, terminal frames, audience, push filter and terminal events (parts/terminal.ts); the real
// emit; and the real routes that read the screen, read a recording and propose a command. The TLA+ original is formal/terminals/Terminals.tla,
// the configurations TermBase and TermExpiry. Its files are not in this model, and its editor is in editor.ts.
// By hand: the PTY process (a stand-in on one of two hosts), hostFor, the sessions and their sockets, a member's removal, a kill, the panel
// (it types what commandInputBytes gives), and the last step of deliver().
// Not here: a move of an agent between two hosts.
import { emit } from "../../../server/events/emit.ts";
import { buildProductionGuardDeps } from "../../../server/identity/guard-deps.ts";
import { withMemberPack } from "../../../server/identity/member-pack.ts";
import {
  mintAgentToken,
  revokeAgentToken,
} from "../../../server/identity/tokens.ts";
import { authenticateAgain } from "../../../server/auth-middleware.ts";
import {
  capabilitySet,
  warmCapabilities,
} from "../../../server/policy/capabilities.ts";
import { newFlushState } from "../../../server/queue-flush.ts";
import { executeRoute, ok } from "../../../server/routes/executor.ts";
import { terminalReadHandlers } from "../../../server/routes/handlers/terminal.ts";
import { API_ROUTES } from "../../../server/routes/table.ts";
import { killSidecar } from "../../../server/terminal.ts";
import { createIdempotencyCache } from "../../../server/transport/idempotency.ts";
import {
  claimUser,
  deleteUserById,
  getUserById,
  updateUserById,
} from "../../../server/users.ts";
import { commandInputBytes } from "../../../ui/log-view/terminal-command.ts";
import {
  createManagerPart,
  createOfficePart,
  createProposalPart,
} from "part:terminal";

// The configuration.
const WHO: string = "olga mia vera"; // the members at a panel
const FRAMES: string = "open input close restart";
const READERS: string = "olga mia vera a b"; // who asks the routes
const CHANGES: string = "rooms"; // the families of changes
const MAX_CHANGES: number = 2;
const RECORDED: boolean = false; // terminals are recorded
const PROPOSALS: number = 0;
const MAX_FRAMES: number = 3;

type Member = "olga" | "mia" | "vera";
type AgentId = "a" | "b";
type Reader = Member | AgentId;
type Change =
  | "veraLosesR2"
  | "veraGetsR1"
  | "miaMember"
  | "miaPackLogs"
  | "miaPackOffice"
  | "miaPackOff"
  | "miaRemoved"
  | "aToOlga"
  | "aKilled"
  | "miaExpires"
  | "miaRevoked"
  | "miaCloses";
const FAMILY: Record<Change, string> = {
  veraLosesR2: "rooms",
  veraGetsR1: "rooms",
  miaMember: "roles",
  miaPackLogs: "pack",
  miaPackOffice: "pack",
  miaPackOff: "pack",
  miaRemoved: "removal",
  aToOlga: "manager",
  aKilled: "kill",
  miaExpires: "session",
  miaRevoked: "session",
  miaCloses: "session",
};
const MEMBERS: Member[] = ["olga", "mia", "vera"];
const claim = (name: Member, role: "owner" | "member") =>
  claimUser(name, { role, allowedRooms: ["r1", "r2"] } as never).id;
// Olga is the office owner, Mia an owner at the start, Vera a member with an own OS user.
const idOf: Record<Member, string> = {
  olga: claim("olga", "owner"),
  mia: claim("mia", "owner"),
  vera: claim("vera", "member"),
};
const nameOf = (id: string): Member =>
  MEMBERS.find((name) => idOf[name] === id)!;
const isolated = (id: string | null) => id === idOf.vera;

// The PTY process.
type Host = "office" | "vera";
type Sidecar = {
  host: Host;
  agent: AgentId;
  alive: boolean;
  typed: string[];
  say: (message: object) => void;
  proc: any;
};
let sidecars: Sidecar[] = [];
const hostOf = (userId: string | null): Host =>
  isolated(userId) ? "vera" : "office";
const createHost = (host: Host, agent: AgentId): any => ({
  ptySidecarArgv: () => ["pty"],
  baseEnv: () => ({}),
  home: () => "/home/" + host,
  username: () => host,
  spawnPipe: () => {
    const waiting: ((chunk: any) => void)[] = [];
    let chunks: any[] = [];
    const give = (chunk: any) =>
      waiting.length > 0
        ? waiting.shift()!(chunk)
        : void (chunks = [...chunks, chunk]);
    let end = (_code: number) => {};
    const exited = new Promise<number>((resolve) => (end = resolve));
    const sidecar: Sidecar = {
      host,
      agent,
      alive: true,
      typed: [],
      say: (message) =>
        give({ done: false, value: JSON.stringify(message) + "\n" }),
      proc: null,
    };
    const dies = () => {
      if (!sidecar.alive) return;
      sidecar.alive = false;
      sidecars = sidecars.filter((one) => one !== sidecar);
      give({ done: true });
      end(0);
    };
    sidecar.proc = {
      pid: 1,
      stdin: {
        write: (line: string) => {
          const message = JSON.parse(line);
          if (!sidecar.alive) return 0;
          if (message.type === "input")
            sidecar.typed = [...sidecar.typed, message.data];
          else if (message.type === "kill") dies();
          else if (message.type === "status" || message.type === "spawn")
            sidecar.say({ type: "status", process: "sh", shell: true });
          return 0;
        },
        end: () => {},
      },
      stdout: {
        getReader: () => ({
          read: () =>
            new Promise((resolve) =>
              chunks.length > 0
                ? resolve(chunks.shift())
                : waiting.push(resolve),
            ),
        }),
      },
      exited,
      kill: dies,
    };
    sidecars = [...sidecars, sidecar];
    return sidecar.proc;
  },
});

const agentRow = (
  id: AgentId,
  roomId: string,
  owner: Member,
  access: string,
): any => ({
  info: {
    id,
    name: id,
    roomId,
    userId: idOf[owner],
    manager: owner,
    access,
    agentType: "claude",
    cwd: "/w",
    state: "idle",
  },
  ptySidecar: null,
  ptyBuffer: "",
  messageQueue: [],
  flush: newFlushState(),
  sessionManager: { sessionId: null, session: null, clearEnvStale: () => {} },
});
// a is Mia's agent in r1, b is Vera's in r2.
const agents = new Map<string, any>([
  ["a", agentRow("a", "r1", "mia", "standard")],
  ["b", agentRow("b", "r2", "vera", "privileged")],
]);
// As at a boot. Without it the order of the first callers would be in each state.
warmCapabilities();
let raws = {
  a: mintAgentToken("a", idOf.mia, { access: "standard" } as never),
  b: mintAgentToken("b", idOf.vera, { access: "privileged" } as never),
};
let sessions: Record<Member, "live" | "expired" | "none"> = {
  olga: "live",
  mia: "live",
  vera: "live",
};
let changes = 0;
let frames = 0;
let proposals: { agent: AgentId; command: string; seenBy: Member[] }[] = [];
let panels: string[] = []; // the members with an open panel, by agent
let told: string[] = []; // the members whose panel was told that an agent's terminal is recorded
let faults = {
  input: false,
  replay: false,
  output: false,
  read: false,
  recording: false,
  untold: false,
  removed: false,
  proposal: false,
};
let seen = { outputExpired: false, readWithPack: false };

// The policy as the docs state it, from the live office.
const live = (name: Member) => getUserById(idOf[name]) !== undefined;
const isOwner = (name: Member) => getUserById(idOf[name])?.role === "owner";
const packOf = (name: Member) =>
  isOwner(name) ? undefined : getUserById(idOf[name])?.pack;
const inRoom = (name: Member, agent: AgentId) =>
  live(name) &&
  agents.has(agent) &&
  (isOwner(name) ||
    getUserById(idOf[name])!.allowedRooms.includes(
      agents.get(agent).info.roomId,
    ));
const mayType = (name: Member, agent: AgentId) =>
  inRoom(name, agent) &&
  !packOf(name) &&
  (!isolated(idOf[name]) || agents.get(agent).info.userId === idOf[name]);

const socketOf = (name: Member) => ({
  data: {
    kind: "office",
    connectionId: name,
    session: { userId: idOf[name], role: getUserById(idOf[name])!.role },
  },
  name,
  close: () => {},
});
const browsers = new Set<any>(MEMBERS.map(socketOf));
const agentManager: any = {
  getAgent: (id: string) => agents.get(id)?.info,
  liveAgentRoom: (agent: any) => ({ id: agent.roomId }),
  getAllAgents: () => [...agents.values()].map((one) => one.info),
};
const guardDeps = buildProductionGuardDeps({
  roomUser: (id: string) => getUserById(id) ?? null,
  isLobbyRoom: () => false,
  getAllAgents: agentManager.getAllAgents,
  getAgent: agentManager.getAgent,
  getRooms: () => [{ id: "r1" }, { id: "r2" }],
  killedAgentManagerUserId: () => null,
  killedAgentLastRoomId: () => null,
  cronRunVisibleTo: () => false,
  memberIsolated: (id: string) => isolated(id) && !isOwner(nameOf(id)),
  getUserByName: () => null,
  getUserById: (id: string) => getUserById(id) ?? null,
  userRecordById: (id: string) => getUserById(id) ?? null,
  listCronjobs: () => [],
  listApps: () => [],
  apiTokenHeardFrom: () => false,
} as never);
const nothing = () => {};
// What a socket gets, by the pack of its member (deliver() and officeSend of server/isomux-office.ts).
const receive = (socket: any, kind: string, payload: any) => {
  if (!office.wsPushAllowed(socket.data.session, kind)) return;
  const name: Member = socket.name;
  const agent: AgentId = payload.agentId ?? payload.entry?.agentId;
  if (kind === "log_entry") {
    proposals = proposals.map((one) =>
      one.agent === agent
        ? {
            ...one,
            seenBy: [
              ...one.seenBy.filter((other) => other !== name),
              name,
            ].sort(),
          }
        : one,
    );
    return;
  }
  if (!live(name)) faults = { ...faults, removed: true };
  if (kind === "terminal_status" && payload.recorded)
    told = [...told.filter((one) => one !== name + agent), name + agent].sort();
  if (kind === "terminal_exit")
    told = told.filter((one) => one !== name + agent);
  if (kind !== "terminal_output") return;
  if (payload.replay) {
    if (!mayType(name, agent)) faults = { ...faults, replay: true };
    return;
  }
  // The socket of an expired session gets output until its next frame.
  if (sessions[name] === "expired") seen = { ...seen, outputExpired: true };
  if (!inRoom(name, agent) || packOf(name) || sessions[name] === "none")
    faults = { ...faults, output: true };
};
const terminalDeps = {
  getAgent: (id: string) => agents.get(id),
  emit: (event: any) => office.emitAgentEvent(event),
  buildEnvForUserId: () => ({}),
  recordTerminals: () => RECORDED,
  host: null as any,
};
const manager = createManagerPart({
  agents,
  emit: (event: any) => office.emitAgentEvent(event),
  hostChangeAllowed: null,
  hostChangeNotes: () => [],
  newConversation: async () => {},
  addLogEntry: nothing,
  officeState: {
    updateAgent: (id: string, next: any) => (
      Object.assign(agents.get(id).info, next),
      []
    ),
  },
  refreshLimitedClaudeFamilies: nothing,
  resetSubscriptionUsage: nothing,
  sameAgentHost: (one: string, other: string) => hostOf(one) === hostOf(other),
  stampAgentSessions: nothing,
  tokenUserIdFor: (info: any) => info.userId,
  terminalDeps,
});
// terminal.ts asks hostFor(the manager) at an open. The model gives that host for the agent of the call.
const terminalDepsFor = (id: AgentId) =>
  createHost(hostOf(agents.get(id).info.userId), id);
Object.assign(agentManager, manager, {
  openTerminal: (id: AgentId, actor: any) =>
    withHost(id, () => manager.openTerminal(id, actor)),
  restartTerminal: (id: AgentId, actor: any) =>
    withHost(id, () => manager.restartTerminal(id, actor)),
});
const withHost = <T>(id: AgentId, step: () => T): T => {
  const row = agents.get(id);
  if (row) terminalDeps.host = terminalDepsFor(id);
  return step();
};
const office = createOfficePart({
  agentLive: () => true,
  agentManager,
  askStore: null,
  browsers,
  buildLiveGuardDeps: () => guardDeps,
  extensionService: null,
  forgetAgentLogs: nothing,
  instructionsChanged: nothing,
  isLobbyRoom: () => false,
  liveEmit: (id: string, payload: any, ctx: any = {}) =>
    emit(id as never, payload as never, ctx, {
      ...office.audience,
      deliver: (to: any[], kind: string, body: any) =>
        to.forEach((socket) => receive(socket, kind, body)),
    } as never),
  officeSend: (socket: any, kind: string, text: string) =>
    receive(socket, kind, JSON.parse(text)),
  restartLogReplays: nothing,
  routeAgentEvent: nothing,
  whenSudoAnswered: nothing,
});
const proposal = createProposalPart({
  agents,
  addLogEntry: (id: string, kind: string, command: string) => {
    proposals = [...proposals, { agent: id as AgentId, command, seenBy: [] }];
    office.emitAgentEvent({
      type: "log_entry",
      entry: { agentId: id, kind, content: command },
    });
  },
});
// The routes.
const deps: any = {
  audit: { actor: () => ({}), write: nothing },
  guardDeps,
  idempotency: createIdempotencyCache({ now: () => 1 }),
  handlers: new Map<string, any>(
    Object.entries({
      ...terminalReadHandlers({
        readTerminal: agentManager.readTerminal,
      } as never),
      "terminalRecordings.get": () => ok({}),
      "agents.terminalCommand": (ctx: any) => {
        const answer = proposal.emitAgentTerminalCommand(
          ctx.params.id,
          ctx.body.command,
          {},
        );
        return answer.ok
          ? ok({})
          : { kind: "error", status: 400, code: "refused", message: "" };
      },
    }),
  ),
  preconditions: { get: () => () => null },
};
const call = async (
  who: Reader,
  opId: string,
  params: Record<string, string>,
  body?: object,
) => {
  const raw = who === "a" || who === "b" ? raws[who] : "";
  const req: any = {
    method: body ? "POST" : "GET",
    url: "https://office/api",
    headers: {
      get: (name: string) =>
        name === "authorization"
          ? "Bearer " + raw
          : name === "content-type"
            ? "application/json"
            : null,
    },
    text: () => Promise.resolve(JSON.stringify(body)),
  };
  const identify = () => {
    if (raw) return authenticateAgain(req, true);
    const user = getUserById(idOf[who as Member]);
    return user && sessions[who as Member] === "live"
      ? withMemberPack(
          {
            scope: "user",
            userId: user.id,
            role: user.role,
            capabilities: capabilitySet({ kind: "user" } as never),
          } as never,
          getUserById,
        )
      : null;
  };
  const identity = identify();
  if (!identity) return 401;
  return (
    await executeRoute(
      {
        route: API_ROUTES.find((route) => route.opId === opId)!,
        params,
      } as never,
      req,
      identity,
      deps,
      { resolveAgain: identify },
    )
  ).status;
};

const drop = (name: Member) => {
  for (const socket of [...browsers])
    if (socket.name === name) browsers.delete(socket);
  told = told.filter((one) => !one.startsWith(name));
  panels = panels.filter((one) => !one.startsWith(name));
};
const recheckSession = (name: Member) => {
  if (sessions[name] === "live") return true;
  // The front door reads the session again at each frame, and closes the socket of one that is over.
  drop(name);
  sessions = { ...sessions, [name]: "none" };
  return false;
};
const sendFrame = async (name: Member, cmd: any) => {
  const socket = [...browsers].find((one) => one.name === name);
  if (!socket || !recheckSession(name)) return;
  const agent: AgentId = cmd.agentId;
  const before = JSON.stringify([
    sidecars.map((one) => [one.alive, one.typed]),
    agents.get(agent)?.ptySidecar !== null,
  ]);
  const allowed = sessions[name] === "live" && mayType(name, agent);
  const row = agents.get(agent);
  const wasRecorded = row?.ptySidecar && RECORDED;
  if (cmd.type === "terminal_open" && allowed)
    panels = [
      ...panels.filter((one) => one !== name + agent),
      name + agent,
    ].sort();
  office.handleFrame(cmd, socket);
  await settled();
  const did =
    JSON.stringify([
      sidecars.map((one) => [one.alive, one.typed]),
      agents.get(agent)?.ptySidecar !== null,
    ]) !== before;
  if (did && !allowed) faults = { ...faults, input: true };
  if (did && cmd.type === "terminal_input") {
    if (
      wasRecorded &&
      panels.includes(name + agent) &&
      !told.includes(name + agent)
    )
      faults = { ...faults, untold: true };
  }
  if (cmd.type === "terminal_close" || cmd.type === "terminal_restart")
    told = agents.get(agent)?.ptySidecar
      ? told
      : told.filter((one) => !one.endsWith(agent));
};
const settled = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

export const frame = async (
  who: Member,
  what: "open" | "input" | "close" | "restart",
  agent: AgentId,
) => {
  if (
    !WHO.split(" ").includes(who) ||
    !FRAMES.split(" ").includes(what) ||
    frames === MAX_FRAMES
  )
    return;
  const state = () =>
    JSON.stringify([
      sidecars.map((one) => [one.host, one.agent, one.alive, one.typed]),
      told,
      seen,
      faults,
      sessions,
    ]);
  const before = state();
  if (
    what === "input" &&
    agents.get(agent)?.ptySidecar &&
    sidecars.some((one) => one.alive && one.typed.length > 0)
  )
    return; // one key is enough
  await sendFrame(who, { type: "terminal_" + what, agentId: agent, data: "x" });
  if (state() !== before) frames = frames + 1;
};
export const output = async (agent: AgentId) => {
  const sidecar = sidecars.find((one) => one.alive && one.agent === agent);
  if (!sidecar || agents.get(agent)?.ptyBuffer) return;
  sidecar.say({ type: "output", data: "$" });
  await settled();
};
export const readScreen = async (who: Reader, agent: AgentId) => {
  if (
    !READERS.split(" ").includes(who) ||
    ((who === "a" || who === "b") && !agents.has(who))
  )
    return;
  if ((await call(who, "agents.terminal", { id: agent })) >= 400) return;
  const name =
    who === "a" || who === "b" ? nameOf(agents.get(who).info.userId) : who;
  const areas = packOf(name)?.areas as any;
  if (areas) seen = { ...seen, readWithPack: true };
  if (
    who !== agent &&
    !(inRoom(name, agent) && (!areas || areas.logs !== undefined))
  )
    faults = { ...faults, read: true };
};
export const readRecording = async (who: Reader) => {
  if (
    !RECORDED ||
    !READERS.split(" ").includes(who) ||
    ((who === "a" || who === "b") && !agents.has(who))
  )
    return;
  if ((await call(who, "terminalRecordings.get", { id: "recording" })) >= 400)
    return;
  const name =
    who === "a" || who === "b" ? nameOf(agents.get(who).info.userId) : who;
  if (
    !isOwner(name) ||
    ((who === "a" || who === "b") &&
      agents.get(who).info.access !== "privileged")
  )
    faults = { ...faults, recording: true };
};
// An agent proposes a command: one that is fine, or one with a key that runs it at once (Ctrl+O).
export const propose = async (
  from: AgentId,
  on: AgentId,
  command: "ls" | "ctrlO",
) => {
  if (proposals.length === PROPOSALS || !agents.has(from) || !agents.has(on))
    return;
  const status = await call(
    from,
    "agents.terminalCommand",
    { id: on },
    { command: command === "ls" ? "ls" : "ls\x0f" },
  );
  if (status >= 400) return;
  if (from !== on) faults = { ...faults, proposal: true };
};
// A member taps the card: their panel types it at the agent's prompt, with no Enter.
export const typeProposal = async (who: Member) => {
  const card = proposals[0];
  if (
    !card ||
    !card.seenBy.includes(who) ||
    !agents.get(card.agent)?.ptySidecar ||
    sidecars.some((one) => one.typed.length > 0)
  )
    return;
  await sendFrame(who, {
    type: "terminal_input",
    agentId: card.agent,
    data: commandInputBytes(card.command),
  });
  const typed = sidecars.filter((one) => one.typed.length > 0);
  if (
    typed.some(
      (one) =>
        one.agent !== card.agent ||
        // eslint-disable-next-line no-control-regex -- the keys that run a line
        one.typed.some((data) => /[\r\n\x0f]/.test(data)),
    )
  )
    faults = { ...faults, proposal: true };
};

export const change = async (what: Change) => {
  if (changes === MAX_CHANGES || !CHANGES.split(" ").includes(FAMILY[what]))
    return;
  const a = agents.get("a")?.info;
  const mia = getUserById(idOf.mia);
  const vera = getUserById(idOf.vera)!;
  if (what === "veraLosesR2" || what === "veraGetsR1") {
    const next = what === "veraLosesR2" ? ["r1"] : ["r1", "r2"];
    if (JSON.stringify(vera.allowedRooms) === JSON.stringify(next)) return;
    updateUserById(vera.id, { allowedRooms: next } as never);
  } else if (what === "miaMember") {
    if (mia?.role !== "owner") return;
    updateUserById(mia.id, {
      role: "member",
      allowedRooms: ["r1", "r2"],
    } as never);
  } else if (
    what === "miaPackLogs" ||
    what === "miaPackOffice" ||
    what === "miaPackOff"
  ) {
    const pack =
      what === "miaPackOff"
        ? null
        : {
            areas: {
              office: "read",
              ...(what === "miaPackLogs" ? { logs: "read" } : {}),
            },
            agentCeiling: "standard",
          };
    if (
      !mia ||
      mia.role === "owner" ||
      JSON.stringify(mia.pack ?? null) === JSON.stringify(pack)
    )
      return;
    updateUserById(mia.id, { pack } as never);
  } else if (what === "miaRemoved") {
    if (!mia) return;
    if (a?.userId === mia.id)
      await manager.setManager("a", idOf.olga, "olga", "olga");
    deleteUserById(mia.id);
    endSession("mia");
  } else if (what === "aToOlga") {
    if (!a || hostOf(a.userId) !== "office" || a.userId === idOf.olga) return;
    await manager.setManager("a", idOf.olga, "olga", "olga");
  } else if (what === "aKilled") {
    if (!a) return;
    killTerminal("a");
    agents.delete("a");
    revokeAgentToken("a");
    office.emitAgentEvent({ type: "agent_removed", agentId: "a" });
  } else if (what === "miaExpires") {
    if (sessions.mia !== "live") return;
    sessions = { ...sessions, mia: "expired" };
  } else if (what === "miaRevoked") {
    if (sessions.mia !== "live") return;
    endSession("mia");
  } else {
    if (![...browsers].some((one) => one.name === "mia")) return;
    drop("mia");
  }
  changes = changes + 1;
  raws = { a: raws.a, b: raws.b };
};
const killTerminal = (id: AgentId) => killSidecar(agents.get(id));
// A revoke, and the end of a removed member's sessions: the session is over and its sockets close.
const endSession = (name: Member) => {
  sessions = { ...sessions, [name]: "none" };
  drop(name);
};

export const termInputOnlyAllowed = (): boolean => !faults.input;
export const replayOnlyAllowed = (): boolean => !faults.replay;
export const termOutputOnlyRoom = (): boolean => !faults.output;
export const termReadOnlyAllowed = (): boolean => !faults.read;
export const recordingOnlyAuditReaders = (): boolean => !faults.recording;
export const recordedNotice = (): boolean => !faults.untold;
export const removedNoTerminal = (): boolean =>
  !faults.removed &&
  MEMBERS.every(
    (name) =>
      live(name) ||
      (sessions[name] === "none" &&
        ![...browsers].some((one) => one.name === name)),
  );
export const termOnManagerHost = (): boolean =>
  sidecars.every(
    (one) =>
      !one.alive ||
      (agents.get(one.agent)?.ptySidecar === one.proc &&
        one.host === hostOf(agents.get(one.agent).info.userId)),
  );
export const proposalOwnPty = (): boolean => !faults.proposal;
