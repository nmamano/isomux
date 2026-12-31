// Personal API tokens: the real store of server/api-tokens.ts with its lock and its log, the real bearer check of server/auth-middleware.ts,
// the real route executor (a request's body comes in a step of its own, and the token is read again after it), the real route table, guards,
// handlers and pack rules, the real member records with the gate of a removed member (server/member-removal.ts), the real token sockets, and the
// token functions of server/isomux-office.ts (parts/tokens.ts). The TLA+ original is formal/api-tokens/ApiTokens.tla; every rule of it is here.
// By hand: the order of the steps of a member's delete and restore (server/office-users-routes.ts), and the agent that takes a message.
// More than in ApiTokens.tla: toldTheTruth (a call that failed did nothing), a failed write of the log or of the store, and a restart.
import { modelClock } from "../stand-ins/clock.ts";
import { createHash } from "../stand-ins/crypto.ts";
import { disk } from "../stand-ins/fs.ts";
import { logDisk } from "../stand-ins/fs-log.ts";
import {
  _testResetApiTokens,
  apiTokenHeardFrom,
  drainApiTokenInbox,
  listApiTokens,
  loadApiTokens,
  mintApiToken,
  revokeApiToken,
  revokeApiTokensOfUser,
  setApiTokenStreamSinks,
} from "../../../server/api-tokens.ts";
import {
  apiTokenSockets,
  liveTokenSocket,
} from "../../../server/api-token-connections.ts";
import { authenticateAgain } from "../../../server/auth-middleware.ts";
import {
  beginMemberRemoval,
  type MemberRemoval,
  reopenMember,
} from "../../../server/member-removal.ts";
import {
  capabilitySet,
  warmCapabilities,
} from "../../../server/policy/capabilities.ts";
import { buildProductionGuardDeps } from "../../../server/identity/guard-deps.ts";
import { textIsPlain } from "../../../server/identity/agent-fit.ts";
import { withMemberPack } from "../../../server/identity/member-pack.ts";
import { executeRoute, fail, ok } from "../../../server/routes/executor.ts";
import { API_ROUTES } from "../../../server/routes/table.ts";
import { conversationHandlers } from "../../../server/routes/handlers/conversation.ts";
import { apiTokenHandlers } from "../../../server/routes/handlers/api-tokens.ts";
import { createIdempotencyCache } from "../../../server/transport/idempotency.ts";
import { STATE_ROOT } from "../../../server/config.ts";
import {
  claimUser,
  deleteUserById,
  getUserById,
  restoreUserRecord,
  updateUserById,
} from "../../../server/users.ts";
import { API_TOKEN_PRESETS } from "../../../shared/api-token-limits.ts";
import { MEMBER_PACK_PRESETS } from "../../../shared/pack-fit.ts";
import { isRepliesOnlyDevice } from "../../../shared/identity.ts";
import { createTokenOffice } from "part:tokens";
const hashOf = (raw: string) => createHash("sha256").update(raw).digest("hex");

// The configuration.
type TokenKind =
  "full" | "talkToAgents" | "repliesOnly" | "roomR1" | "repliesAll";
const FAMILIES: string = "rooms level manager"; // the changes of the office that a run makes
const KIND1: TokenKind = "roomR1";
const KIND2: TokenKind = "full";
const OWNER1: string = "ana";
const OWNER2: string = "olga";
const START2: boolean = true; // t2 exists at the start
const ACCESS1: "chat" | "office" | "standard" = "chat"; // of a1 at the start
const REQUESTS: number = 1;
const POSTS: number = 1;
const OPS: string = "a1 a2 owner drain"; // what a request asks
const POSTERS: string = "a1 a2";
const FAILED_WRITES: number = 0;
const RESTARTS: number = 0;
const MAX_STEPS: number = 2;

type Token = "t1" | "t2";
type Agent = "a1" | "a2";
type Op = "a1" | "a2" | "owner" | "drain";
type Change =
  | "roomsLost"
  | "a1Moves"
  | "packOn"
  | "packOff"
  | "olgaDemoted"
  | "a1Up"
  | "a2Down"
  | "a1Manager"
  | "a1Killed"
  | "expire1"
  | "expire2"
  | "revoke1"
  | "revoke2";
const TOKENS: Token[] = ["t1", "t2"];
const AGENTS: Agent[] = ["a1", "a2"];
const FAMILY: Record<Change, string> = {
  roomsLost: "rooms",
  a1Moves: "rooms",
  packOn: "pack",
  packOff: "pack",
  olgaDemoted: "roles",
  a1Up: "level",
  a2Down: "level",
  a1Manager: "manager",
  a1Killed: "kill",
  expire1: "tokens",
  expire2: "tokens",
  revoke1: "tokens",
  revoke2: "tokens",
};
const LIMITS: Record<TokenKind, any> = {
  full: undefined,
  talkToAgents: API_TOKEN_PRESETS.talkToAgents,
  repliesOnly: API_TOKEN_PRESETS.repliesOnly,
  roomR1: { areas: API_TOKEN_PRESETS.talkToAgents.areas, rooms: ["r1"] },
  repliesAll: { repliesOnly: true },
};
const KIND: Record<Token, TokenKind> = { t1: KIND1, t2: KIND2 };
const ID: Record<Token, string> = {
  t1: "0000000000000001",
  t2: "0000000000000002",
};

const olga: string = claimUser("olga", {
  role: "owner",
  allowedRooms: ["r1", "r2"],
} as never).id;
const ana: string = claimUser("ana", {
  role: "member",
  allowedRooms: ["r1", "r2"],
} as never).id;
const ownerOf = (token: Token) =>
  (token === "t1" ? OWNER1 : OWNER2) === "ana" ? ana : olga;

let ids: Record<Token, string> = { ...ID };
let raws: Record<Token, string> = {
  t1: "isomux_pat_t1",
  t2: START2 ? "isomux_pat_t2" : "",
};
let agents: Record<
  Agent,
  {
    id: string;
    name: string;
    roomId: string;
    userId: string;
    access: "chat" | "office" | "standard";
  } | null
> = {
  a1: { id: "a1", name: "a1", roomId: "r1", userId: ana, access: ACCESS1 },
  a2: { id: "a2", name: "a2", roomId: "r2", userId: olga, access: "standard" },
};
let steps = 0;
let revoked: Token[] = [];
let asked: Token[] = []; // for a revoke
let removals = 0;
let mintedAt: Record<Token, number> = { t1: 0, t2: 0 }; // the removals before the member asked for the token
let deleting:
  | "none"
  | "revoking"
  | "closed"
  | "removed"
  | "restoring"
  | "back"
  | "restored" = "none";
let anaRecord: any = null;
let removal: MemberRemoval | null = null;
let sessionEnded = false;
type Request_ = {
  token: Token | "session";
  op: Op | "mint";
  stage: "body" | "runs" | "done";
  end: () => void;
};
const none = () => {}; // a request that is over keeps nothing
let requests: Request_[] = [];
let waited: Request_[] = []; // came to the lock while another call held it
let posts = 0;
let failedWrites = 0;
let restarts = 0;
let taking: { token: Token; agent: Agent; accept: () => void } | null = null;
let wrote: string[] = [];
let told: string[] = []; // the token's message is with the agent
let entries = 0;
let sent = 0;
let faults = {
  deadCall: false,
  deadInbox: false,
  reach: false,
  mark: false,
  repliesOnly: false,
  address: false,
  inboxReach: false,
  inboxStop: false,
  removed: false,
  told: false,
};
let seen = {
  data: false,
  drain: false,
  mintRefused: false,
  drainRefused: false,
  refusedInLock: false,
  limitedAnswer: false,
  limitedFirst: false,
};

// What holds now, as the tables of ApiTokens.tla say it in words (RuleSend, RuleOwner, RuleInbox).
const isOver = (token: Token) =>
  modelClock.now >= (token === "t1" ? 100 : START2 ? 300 : 1e12);
const isLive = (token: Token) =>
  raws[token] !== "" &&
  !revoked.includes(token) &&
  !isOver(token) &&
  getUserById(ownerOf(token)) !== undefined;
const memberReaches = (id: string, room: string) => {
  const user = getUserById(id);
  return (
    user !== undefined &&
    (user.role === "owner" || user.allowedRooms.includes(room))
  );
};
const tokenHasRoom = (token: Token, room: string) =>
  KIND[token] !== "roomR1" || room === "r1";
const isReplies = (token: Token) =>
  KIND[token] === "repliesOnly" || KIND[token] === "repliesAll";
const hasPack = (id: string) =>
  getUserById(id)?.role === "member" && getUserById(id)?.pack !== undefined;
const fits = (token: Token, agent: Agent) =>
  (KIND[token] === "full" && !hasPack(ownerOf(token))) ||
  agents[agent]?.access === "chat";
const heard = (token: Token, agent: Agent) =>
  apiTokenHeardFrom(ids[token], agent);
const maySend = (token: Token, agent: Agent) => {
  const room = agents[agent]?.roomId;
  return (
    room !== undefined &&
    tokenHasRoom(token, room) &&
    memberReaches(ownerOf(token), room) &&
    (!isReplies(token) || heard(token, agent)) &&
    (fits(token, agent) || heard(token, agent))
  );
};
// An agent below Standard writes to a token that wrote to it, or to one limited to its room; at Chat to none.
const stopMayPost = (token: Token, agent: Agent) => {
  const access = agents[agent]?.access;
  return (
    access === "standard" ||
    (access === "office" &&
      (told.includes(token + agent) || KIND[token] === "roomR1"))
  );
};
const mayOwn = (token: Token) =>
  KIND[token] === "full" && getUserById(ownerOf(token))?.role === "owner";
// A token that Ana asked for before she was removed.
const isOld = (token: Token) =>
  ownerOf(token) === ana && mintedAt[token] < removals;
const acts = (token: Token) => {
  faults = {
    ...faults,
    deadCall: faults.deadCall || !isLive(token),
    removed: faults.removed || isOld(token),
  };
};

const agentManager = {
  getAgent: (id: string) => agents[id as Agent] ?? null,
  getAgentDisplay: (id: string) =>
    agents[id as Agent]
      ? { name: id, roomName: agents[id as Agent]!.roomId }
      : null,
};
// The agent takes the message at once; the answer comes in a step of its own, and the token store's lock is held until then.
const sendMemberMessage = (
  id: string,
  text: string,
  _by: string,
  device: string,
) =>
  new Promise((resolve) => {
    const token = text as Token;
    const agent = id as Agent;
    const plain = !isRepliesOnlyDevice(device);
    acts(token);
    faults = {
      ...faults,
      reach: faults.reach || !maySend(token, agent),
      mark: faults.mark || (plain && (!fits(token, agent) || isReplies(token))),
      repliesOnly:
        faults.repliesOnly ||
        (isReplies(token) && (plain || !wrote.includes(token + agent))),
    };
    if (!plain && isReplies(token)) seen = { ...seen, data: true };
    sent = sent + 1;
    taking = {
      token,
      agent,
      accept: () => {
        told = [...told, token + agent].filter(
          (one, at, all) => all.indexOf(one) === at,
        );
        resolve({ ok: true });
      },
    };
  });
const office = createTokenOffice({
  agentManager,
  memberHasRoomAccess: memberReaches,
  officePagers: { apiTokens: { close: () => {} } },
  sendMemberMessage,
});
const openSocket = (token: Token) => {
  const socket = {
    data: { kind: "api", tokenId: ids[token], userId: ownerOf(token) },
    token,
    close: () => {},
  };
  apiTokenSockets.add(socket as never);
};
const tokenOf = (id: string): Token => (id === ids.t1 ? "t1" : "t2");
// An agent's message lands in the log of a token.
const entryBy = (token: Token, by: string) => {
  const agent = agents[by as Agent];
  wrote = [...wrote, token + by].filter(
    (one, at, all) => all.indexOf(one) === at,
  );
  entries = entries + 1;
  if (agent?.access === "office")
    seen = {
      ...seen,
      limitedAnswer: seen.limitedAnswer || KIND[token] !== "roomR1",
      limitedFirst: seen.limitedFirst || !told.includes(token + by),
    };
  faults = {
    ...faults,
    deadInbox: faults.deadInbox || !isLive(token),
    removed: faults.removed || isOld(token),
    address:
      faults.address ||
      !agent ||
      agent.userId !== ownerOf(token) ||
      !tokenHasRoom(token, agent.roomId),
    inboxStop: faults.inboxStop || !stopMayPost(token, by as Agent),
    inboxReach:
      faults.inboxReach ||
      !agent ||
      !memberReaches(ownerOf(token), agent.roomId),
  };
};
setApiTokenStreamSinks({
  logEntry: (tokenId: string, entry: any) => {
    const token = tokenOf(tokenId);
    if (entry.direction === "from_agent") entryBy(token, entry.senderAgentId);
    // deliver() of server/isomux-office.ts.
    for (const socket of office.sockets.sessionsForApiToken(tokenId)) {
      if (!liveTokenSocket(socket)) continue;
      const to: Token = (socket as any).token;
      faults = {
        ...faults,
        deadInbox: faults.deadInbox || !isLive(to),
        address: faults.address || to !== token,
      };
    }
  },
  revoked: (tokenId: string, userId: string) => {
    revoked = [...revoked, tokenOf(tokenId)];
    office.onRevoked(tokenId, userId);
  },
} as never);
const guardDeps = buildProductionGuardDeps({
  roomUser: (id: string) => getUserById(id) ?? null,
  isLobbyRoom: () => false,
  getAllAgents: () =>
    AGENTS.map((id) => agents[id]).filter((one) => one !== null),
  getAgent: (id: string) => agents[id as Agent] ?? undefined,
  getRooms: () => [{ id: "r1" }, { id: "r2" }],
  killedAgentManagerUserId: () => null,
  killedAgentLastRoomId: () => null,
  cronRunVisibleTo: () => false,
  memberIsolated: () => false,
  getUserByName: () => null,
  getUserById: (id: string) => getUserById(id) ?? null,
  userRecordById: (id: string) => getUserById(id) ?? null,
  listCronjobs: () => [],
  listApps: () => [],
  apiTokenHeardFrom,
} as never);
const handlers = new Map<string, any>(
  Object.entries({
    ...conversationHandlers({
      ...office.routes,
      attributionFor: () => ({ username: "u" }),
      promptAnswerRefusal: () => null,
      textIsPlain: (identity: any, agentId: string) =>
        textIsPlain(identity, agentId, guardDeps),
    } as never),
    ...apiTokenHandlers({
      ...office.routes,
      mint: async (input: any) => {
        const made = await mintApiToken(input);
        ids = { ...ids, t2: made.apiToken.id };
        raws = { ...raws, t2: made.token };
        return made;
      },
      limitableRoomIds: () => new Set(["r1", "r2"]),
      drainInbox: async (tokenId: string, after?: number) => {
        const token = tokenOf(tokenId);
        // The store takes its jobs in turn. A revoke that waits behind this drain is no fault of the drain; one that waits before it must refuse it.
        const gone =
          !isLive(token) ||
          asked.includes(token) ||
          (ownerOf(token) === ana && deleting !== "none");
        const answer = await drainApiTokenInbox(tokenId, undefined, after);
        if (answer) {
          if (restarts > 0) seen = { ...seen, drain: true };
          const dead =
            gone || isOver(token) || getUserById(ownerOf(token)) === undefined;
          faults = {
            ...faults,
            deadCall: faults.deadCall || dead,
            deadInbox: faults.deadInbox || dead,
            removed: faults.removed || isOld(token),
          };
        } else seen = { ...seen, drainRefused: true };
        return answer;
      },
      inboxUnavailable: () => "",
      agentDisplay: agentManager.getAgentDisplay,
      agentManagerUserId: (id: string) => agents[id as Agent]?.userId ?? null,
      echoToAgent: () => {},
    } as never),
    "office.setInstructions": (ctx: any) => {
      const token = tokenOf(ctx.identity.apiTokenId);
      acts(token);
      faults = {
        ...faults,
        reach: faults.reach || !mayOwn(token),
        repliesOnly: faults.repliesOnly || isReplies(token),
      };
      return ok({});
    },
  }),
);
// The agent is there; no permission prompt waits, and no enterprise lock holds.
office.preconditions.set("messageRecipientExists", (ctx: any) =>
  agentManager.getAgent(ctx.params.id) ? null : fail(404, "not_found"),
);
office.preconditions.set("messagePendingPermissionBindsParam", () => null);
for (const one of [
  "officeNotEnterpriseLockedOrPermissionAnswer",
  "officeNotEnterpriseLocked",
])
  office.preconditions.set(one, () => null);
const deps: any = {
  audit: { actor: () => ({}), write: () => {} },
  guardDeps,
  idempotency: createIdempotencyCache({ now: () => 1 }),
  handlers,
  preconditions: office.preconditions,
};
const routeOf = (opId: string) =>
  API_ROUTES.find((route) => route.opId === opId)!;
const requestOf = (raw: string, text: Promise<string>): any => ({
  method: "POST",
  url: "https://office/api",
  headers: {
    get: (name: string) =>
      name === "authorization"
        ? raw
          ? "Bearer " + raw
          : null
        : name === "content-type"
          ? "application/json"
          : null,
  },
  text: () => text,
});

// The store as an office finds it at its start.
const createdAt = 1;
const record = (token: Token) => ({
  id: ID[token],
  userId: ownerOf(token),
  name: token,
  tokenPrefix: "isomux_pat_",
  tokenHash: hashOf(raws[token]),
  createdAt,
  expiresAt: token === "t1" ? 100 : 300,
  lastUsedAt: 1,
  ...(LIMITS[KIND[token]] ? { limits: LIMITS[KIND[token]] } : {}),
  lastSequence: 0,
  lastDrainedAt: null,
});
disk.files = {
  ...disk.files,
  [STATE_ROOT + "/api-tokens.json"]: JSON.stringify({
    [ID.t1]: record("t1"),
    ...(START2 ? { [ID.t2]: record("t2") } : {}),
  }),
};
loadApiTokens(); // as at a boot
// As at a boot. Without it the order of the first callers would be in each state.
warmCapabilities();
openSocket("t1");
if (START2) openSocket("t2");

const settled = async () => {
  for (let i = 0; i < 60; i++) await Promise.resolve();
};
export const ask = (token: Token, op: Op) => {
  if (
    requests.length === REQUESTS ||
    raws[token] === "" ||
    !OPS.split(" ").includes(op)
  )
    return;
  let end = () => {};
  const text =
    op === "owner"
      ? '{"text":"x"}'
      : op === "drain"
        ? "{}"
        : JSON.stringify({ text: token });
  const req = requestOf(
    raws[token],
    new Promise((resolve) => (end = () => resolve(text))),
  );
  const identity = authenticateAgain(req, false);
  if (!identity) return;
  const request: Request_ = { token, op, stage: "body", end };
  requests = [...requests, request];
  const [opId, params] =
    op === "owner"
      ? ["office.setInstructions", {}]
      : op === "drain"
        ? ["apiTokenInbox.drain", {}]
        : ["agents.sendMessage", { id: op }];
  const before = sent;
  void executeRoute(
    { route: routeOf(opId as string), params } as never,
    req,
    identity,
    deps,
    { resolveAgain: () => authenticateAgain(req, false) },
  ).then((response) => {
    request.end = none;
    if (
      waited.includes(request) &&
      response.status >= 400 &&
      response.status < 500
    )
      seen = { ...seen, refusedInLock: true };
    request.stage = "done";
    if (
      opId === "agents.sendMessage" &&
      response.status === 500 &&
      sent > before
    )
      faults = { ...faults, told: true };
  });
};
export const endBody = (slot: 0 | 1 | 2) => {
  const request = requests[slot];
  if (!request || request.stage !== "body") return;
  request.stage = "runs";
  if (taking) waited = [...waited, request];
  request.end();
};
// Ana mints t2 from her browser.
export const askMint = () => {
  if (
    !FAMILIES.includes("mint") ||
    START2 ||
    requests.length === REQUESTS ||
    requests.some((one) => one.op === "mint") ||
    !getUserById(ana) ||
    sessionEnded
  )
    return;
  let end = () => {};
  const req = requestOf(
    "",
    new Promise(
      (resolve) =>
        (end = () =>
          resolve(
            JSON.stringify({
              name: "t2",
              expiresInDays: 30,
              ...(LIMITS[KIND2] ? { limits: LIMITS[KIND2] } : {}),
            }),
          )),
    ),
  );
  const session = () => {
    const user = getUserById(ana);
    return !sessionEnded && user
      ? withMemberPack(
          {
            scope: "user",
            userId: ana,
            role: user.role,
            capabilities: capabilitySet({ kind: "user" } as never),
          } as never,
          getUserById,
        )
      : null;
  };
  mintedAt = { ...mintedAt, t2: removals };
  const request: Request_ = {
    token: "session",
    op: "mint",
    stage: "body",
    end,
  };
  requests = [...requests, request];
  void executeRoute(
    { route: routeOf("apiTokens.mint"), params: {} } as never,
    req,
    session()!,
    deps,
    { resolveAgain: session },
  ).then((response) => {
    request.end = none;
    request.stage = "done";
    if (response.status === 401) seen = { ...seen, mintRefused: true };
  });
};
type Writes = "work" | "logFails" | "saveFails";
const withWrites = async (writes: Writes, step: () => void) => {
  if (writes !== "work") failedWrites = failedWrites + 1;
  logDisk.fail = writes === "logFails";
  disk.failWrite = writes === "saveFails";
  step();
  if (writes === "work") return;
  await settled();
  logDisk.fail = false;
  disk.failWrite = false;
};
// The message is with the agent, and its queue answers. The server then writes its line in the log.
export const agentAccepts = (writes: Writes) => {
  const now = taking;
  if (!now || (writes !== "work" && failedWrites === FAILED_WRITES)) return;
  taking = null;
  return withWrites(writes, now.accept);
};
export const post = (agent: Agent, token: Token, writes: Writes) => {
  const from = agents[agent];
  if (
    posts === POSTS ||
    !from ||
    raws[token] === "" ||
    !POSTERS.split(" ").includes(agent) ||
    (writes !== "work" && (failedWrites === FAILED_WRITES || taking !== null))
  )
    return;
  posts = posts + 1;
  const identity = withMemberPack(
    {
      scope: "agent",
      agentId: agent,
      userId: from.userId,
      role: "member",
      capabilities: capabilitySet({ kind: "agent" } as never),
      agentAccess: from.access,
    } as never,
    getUserById,
  );
  const before = entries;
  return withWrites(
    writes,
    () =>
      void executeRoute(
        {
          route: routeOf("apiTokenInbox.send"),
          params: { tokenId: ids[token] },
        } as never,
        requestOf("", Promise.resolve('{"text":"m"}')),
        identity,
        deps,
        { resolveAgain: () => identity },
      ).then((response) => {
        if (response.status === 500 && entries > before)
          faults = { ...faults, told: true };
      }),
  );
};
export const change = (what: Change) => {
  if (steps === MAX_STEPS || !FAMILIES.split(" ").includes(FAMILY[what]))
    return;
  const { a1, a2 } = agents;
  const user = getUserById(ana);
  if (what === "roomsLost") {
    if (!user || user.allowedRooms.length === 0) return;
    updateUserById(ana, { allowedRooms: [] } as never);
  } else if (what === "a1Moves") {
    if (!a1) return;
    agents = {
      ...agents,
      a1: { ...a1, roomId: a1.roomId === "r1" ? "r2" : "r1" },
    };
  } else if (what === "packOn" || what === "packOff") {
    if (!user || (what === "packOn") === (user.pack !== undefined)) return;
    updateUserById(ana, {
      pack: what === "packOn" ? MEMBER_PACK_PRESETS.workWithAgents : null,
    } as never);
  } else if (what === "olgaDemoted") {
    if (getUserById(olga)?.role !== "owner") return;
    updateUserById(olga, { role: "member" } as never);
  } else if (what === "a1Up") {
    if (!a1 || a1.access === "standard") return;
    agents = { ...agents, a1: { ...a1, access: "standard" } };
  } else if (what === "a2Down") {
    if (!a2 || a2.access === "chat") return;
    agents = { ...agents, a2: { ...a2, access: "chat" } };
  } else if (what === "a1Manager") {
    if (!a1 || a1.userId === olga) return;
    agents = { ...agents, a1: { ...a1, userId: olga } };
  } else if (what === "a1Killed") {
    if (!a1) return;
    agents = { ...agents, a1: null };
  } else if (what === "expire1" || what === "expire2") {
    const now = what === "expire1" ? 200 : 400; // the second one ends later, so the first one is over then too
    if (modelClock.now >= now) return;
    modelClock.now = now;
  } else {
    const token = what === "revoke1" ? "t1" : "t2";
    if (raws[token] === "" || asked.includes(token)) return;
    asked = [...asked, token];
    void revokeApiToken(ownerOf(token), ids[token]);
  }
  steps = steps + 1;
};
// Ana's delete and restore, with the steps of server/office-users-routes.ts in their order.
export const removeAna = (step: "revoke" | "record" | "restore" | "back") => {
  if (!FAMILIES.includes("delete")) return;
  if (step === "revoke" && deleting === "none") {
    const begun = beginMemberRemoval(ana, olga);
    if (!begun.ok) return;
    removal = begun.removal;
    deleting = "revoking";
    void revokeApiTokensOfUser(ana).then(() => (deleting = "closed"));
  } else if (step === "record" && deleting === "closed") {
    anaRecord = getUserById(ana);
    deleteUserById(ana);
    removal!.removed();
    removals = removals + 1;
    sessionEnded = true;
    deleting = "removed";
  } else if (step === "restore" && deleting === "removed") {
    deleting = "restoring";
    void revokeApiTokensOfUser(ana).then(() => (deleting = "back"));
  } else if (step === "back" && deleting === "back") {
    restoreUserRecord(anaRecord);
    reopenMember(ana);
    deleting = "restored";
  }
};
// The server starts again, with nothing under way.
export const restart = () => {
  if (
    restarts === RESTARTS ||
    taking ||
    requests.some((one) => one.stage === "runs")
  )
    return;
  restarts = restarts + 1;
  requests = requests.map((one) => ({ ...one, stage: "done", end: none }));
  apiTokenSockets.clear();
  _testResetApiTokens();
  loadApiTokens();
};

export const noDeadCall = (): boolean => !faults.deadCall;
export const noDeadInbox = (): boolean => !faults.deadInbox;
export const withinReach = (): boolean => !faults.reach;
export const markedText = (): boolean => !faults.mark;
export const repliesOnlyReplies = (): boolean => !faults.repliesOnly;
export const heardHonest = (): boolean =>
  TOKENS.every(
    (token) =>
      raws[token] === "" ||
      AGENTS.every(
        (agent) => !heard(token, agent) || wrote.includes(token + agent),
      ),
  );
export const inboxToAddressee = (): boolean => !faults.address;
export const inboxWithinReach = (): boolean => !faults.inboxReach;
export const inboxByStop = (): boolean => !faults.inboxStop;
export const noRemovedToken = (): boolean => !faults.removed;
export const noTokenOfRemoved = (): boolean =>
  getUserById(ana) !== undefined || listApiTokens(ana).length === 0;
export const toldTheTruth = (): boolean => !faults.told;
