// The room chats and the 1:1 chats between members: the real stores of server/members-chat.ts, room-chats.ts and member-dms.ts on their
// files, the real handlers, route executor, route table, guards and record rules, the real tokens of members and agents, the real emit
// with its registry, and the access, audience and wiring functions of server/isomux-office.ts and office-session-projection.ts (parts/chat.ts).
// The TLA+ original is formal/chat/Chat.tla.
// By hand: the steps of a member's removal and restore (server/office-users-routes.ts), a room close, and the last step of deliver().
// Not here: the export of the office. More than in Chat.tla: a read of a chat's file that fails once, and a restart.
import { createHash } from "../stand-ins/crypto.ts";
import { disk } from "../stand-ins/fs.ts";
import { modelClock } from "../stand-ins/clock.ts";
import {
  loadApiTokens,
  revokeApiTokensOfUser,
  setApiTokenStreamSinks,
} from "../../../server/api-tokens.ts";
import { authenticateAgain } from "../../../server/auth-middleware.ts";
import { companyStanding } from "../../../server/company-sign-in/accounts.ts";
import { STATE_ROOT } from "../../../server/config.ts";
import { emit } from "../../../server/events/emit.ts";
import { buildProductionGuardDeps } from "../../../server/identity/guard-deps.ts";
import { withMemberPack } from "../../../server/identity/member-pack.ts";
import {
  mintAgentToken,
  revokeAgentToken,
} from "../../../server/identity/tokens.ts";
import { createMembersChatStore } from "../../../server/members-chat.ts";
import { createMemberDms } from "../../../server/member-dms.ts";
import { createRoomChats } from "../../../server/room-chats.ts";
import {
  beginMemberRemoval,
  reopenMember,
} from "../../../server/member-removal.ts";
import {
  capabilitySet,
  warmCapabilities,
} from "../../../server/policy/capabilities.ts";
import {
  archiveRemovedMember,
  dropRemovedMember,
  getRemovedMember,
} from "../../../server/removed-members.ts";
import { executeRoute } from "../../../server/routes/executor.ts";
import { roomChatHandlers } from "../../../server/routes/handlers/members-chat.ts";
import { memberDmHandlers } from "../../../server/routes/handlers/member-dms.ts";
import { API_ROUTES } from "../../../server/routes/table.ts";
import { createIdempotencyCache } from "../../../server/transport/idempotency.ts";
import {
  claimUser,
  deleteUserById,
  getUserById,
  restoreUserRecord,
  setOnUserAccessChanged,
  updateUserById,
} from "../../../server/users.ts";
import { LOBBY_ROOM_ID } from "../../../shared/types.ts";
import { createChatOffice } from "part:chat";
const hashOf = (raw: string) => createHash("sha256").update(raw).digest("hex");

// The configuration.
const GROUP: string = "room"; // room or dm
const WHO: string = "olga mia vera miaToken veraToken a b"; // who calls
const ROOM_OPS: string = "page file post edit delete pin thumbsUp markRead";
const DM_OPS: string = "page file post edit delete thumbsUp";
const ROOMS: string = "lobby r1 r2";
const CHANGES: string = "rooms"; // the families of changes
const MAX_CHANGES: number = 2;
const MAX_WRITES: number = 1;
const FAILED_READS: number = 0;

type Member = "olga" | "mia" | "vera";
type Who = Member | "miaToken" | "veraToken" | "a" | "b";
type Room = "lobby" | "r1" | "r2";
type RoomOp =
  | "page"
  | "file"
  | "post"
  | "edit"
  | "delete"
  | "pin"
  | "thumbsUp"
  | "markRead";
type DmOp = "page" | "file" | "post" | "edit" | "delete" | "thumbsUp";
type Change =
  | "veraGetsR1"
  | "veraLosesR2"
  | "miaMember"
  | "miaOwner"
  | "veraPackRead"
  | "veraPackNoChat"
  | "veraPackNoDms"
  | "veraPackOff"
  | "closeR2"
  | "aMoves"
  | "bMoves"
  | "aToVera"
  | "aPrivileged"
  | "bStandard"
  | "bKilled"
  | "veraExpires"
  | "veraFrame"
  | "removeVera"
  | "removeMia"
  | "evict"
  | "restore";
const FAMILY: Record<Change, string> = {
  veraGetsR1: "rooms",
  veraLosesR2: "rooms",
  miaMember: "roles",
  miaOwner: "roles",
  veraPackRead: "pack",
  veraPackNoChat: "pack",
  veraPackNoDms: "pack",
  veraPackOff: "pack",
  closeR2: "close",
  aMoves: "agents",
  bMoves: "agents",
  aToVera: "agents",
  aPrivileged: "agents",
  bStandard: "agents",
  bKilled: "close",
  veraExpires: "expiry",
  veraFrame: "expiry",
  removeVera: "removal",
  removeMia: "removal",
  evict: "removal",
  restore: "removal",
};
const MEMBERS: Member[] = ["olga", "mia", "vera"];
const LOBBY = "lobby";
const LOBBY_ID: string = LOBBY_ROOM_ID;

const claim = (
  name: Member,
  role: "owner" | "member",
  allowedRooms: string[],
) => claimUser(name, { role, allowedRooms } as never).id;
const idOf: Record<Member, string> = {
  olga: claim("olga", "owner", []),
  mia: claim("mia", "owner", []),
  vera: claim("vera", "member", ["r2"]),
};
const nameOf = (id: string): Member =>
  MEMBERS.find((name) => idOf[name] === id)!;
type AgentRow = {
  id: string;
  roomId: string;
  userId: string;
  access: "standard" | "privileged";
};
let agents: Record<"a" | "b", AgentRow | null> = {
  a: { id: "a", roomId: "r1", userId: idOf.mia, access: "standard" },
  b: { id: "b", roomId: "r2", userId: idOf.vera, access: "privileged" },
};
let rooms: string[] = [LOBBY, "r1", "r2"];
let raws = {
  miaToken: "isomux_pat_mia",
  veraToken: "isomux_pat_vera",
  a: "",
  b: "",
};
const mint = (id: "a" | "b") => {
  const agent = agents[id]!;
  raws = {
    ...raws,
    [id]: mintAgentToken(id, agent.userId, { access: agent.access } as never),
  };
};
let sessions: Record<Member, "live" | "expired" | "none"> = {
  olga: "live",
  mia: "live",
  vera: "live",
};
const socketOf = (name: Member) => ({
  data: {
    kind: "office",
    session: { userId: idOf[name], role: getUserById(idOf[name])?.role },
  },
  name,
  close: () => {},
});
const browsers = new Set<any>(MEMBERS.map(socketOf));
modelClock.now = 1; // the clock stands still
let changes = 0;
let writes = 0;
let failedReads = 0;
let removing: Member | null = null; // the record is gone, the sockets are not closed yet
let removedOne: Member | null = null;
// The call that runs now.
let now: { who: Who; member: Member; dm: Member | null } | null = null;
let result: any = null;
let faults = {
  room: false,
  push: false,
  removed: false,
  author: false,
  pointer: false,
  gain: false,
  dmPair: false,
  dmLive: false,
  closed: false,
  deleted: false,
};
// What the last step did, for the states that must be reached.
let last: string[] = [];
const did = (what: string) => {
  if (!last.includes(what)) last = [...last, what].sort();
};

// The policy as the docs state it (PolRoom, PolPush, PolChange and the others of Chat.tla), from the live office.
const live = (name: Member) => getUserById(idOf[name]) !== undefined;
const isOwner = (name: Member) => getUserById(idOf[name])?.role === "owner";
const levelOf = (name: Member, area: "membersChat" | "directMessages") => {
  const user = getUserById(idOf[name]);
  return !user
    ? undefined
    : user.role === "owner" || !user.pack
      ? "write"
      : (user.pack.areas as any)[area];
};
const allows = (level: string | undefined, asked: "read" | "write") =>
  level === "write" || (level === "read" && asked === "read");
const reaches = (name: Member, room: string) =>
  live(name) &&
  rooms.includes(room) &&
  (room === LOBBY ||
    isOwner(name) ||
    getUserById(idOf[name])!.allowedRooms.includes(room));
const memberOf = (who: Who): Member =>
  who === "miaToken"
    ? "mia"
    : who === "veraToken"
      ? "vera"
      : who === "a" || who === "b"
        ? nameOf(agents[who]!.userId)
        : who;
const roomBound = (who: Who) =>
  (who === "a" || who === "b") && agents[who]!.access !== "privileged";
const ownerReach = (who: Who) =>
  isOwner(memberOf(who)) && who !== "miaToken" && !roomBound(who); // Mia's token is limited to r1
const mayRoom = (who: Who, room: string, asked: "read" | "write") => {
  const name = memberOf(who);
  return (
    allows(levelOf(name, "membersChat"), asked) &&
    (roomBound(who)
      ? agents[who as "a"]!.roomId === room
      : who === "miaToken"
        ? room === LOBBY || room === "r1"
        : true) &&
    reaches(name, room)
  );
};
const mayDm = (who: Who, peer: Member, asked: "read" | "write") =>
  memberOf(who) !== peer &&
  !roomBound(who) &&
  allows(levelOf(memberOf(who), "directMessages"), asked);

const files = () => ({
  membersDir: STATE_ROOT + "/members-chat",
  roomsDir: STATE_ROOT + "/room-chats",
  dmDir: STATE_ROOT + "/member-dms",
});
const isLobby = (id: string) => id === LOBBY_ID;
const agentManager = {
  getAgent: (id: string) => agents[id as "a"] ?? null,
  getAgentDisplay: (id: string) =>
    agents[id as "a"]
      ? { name: id, roomName: agents[id as "a"]!.roomId }
      : null,
  getRooms: () => rooms.map((id) => ({ id: idOfRoom(id) })),
};
const guardDeps = buildProductionGuardDeps({
  roomUser: (id: string) => getUserById(id) ?? null,
  isLobbyRoom: isLobby,
  getAllAgents: () => Object.values(agents).filter((one) => one !== null),
  getAgent: (id: string) => agents[id as "a"] ?? undefined,
  getRooms: agentManager.getRooms,
  killedAgentManagerUserId: () => null,
  killedAgentLastRoomId: () => null,
  cronRunVisibleTo: () => false,
  memberIsolated: () => false,
  getUserByName: () => null,
  getUserById: (id: string) => getUserById(id) ?? null,
  userRecordById: (id: string) => getUserById(id) ?? null,
  listCronjobs: () => [],
  listApps: () => [],
  apiTokenHeardFrom: () => false,
} as never);
// deliver() of server/isomux-office.ts: each socket gets the event that its member's pack allows.
const receive = (socket: any, kind: string, payload: any) => {
  if (!office.wsPushAllowed(socket.data.session, kind)) return;
  const name: Member = socket.name;
  if (!live(name)) faults = { ...faults, removed: true };
  // The socket of an expired session gets events until its next frame.
  if (sessions[name] !== "live") did("pushExpired");
  if (kind.startsWith("dm_")) {
    const pair = [now!.member, now!.dm!];
    faults = {
      ...faults,
      dmPair:
        faults.dmPair ||
        !pair.includes(name) ||
        nameOf(payload.peerId) !== pair.find((one) => one !== name),
      push:
        faults.push ||
        !live(name) ||
        levelOf(name, "directMessages") === undefined,
    };
  } else {
    const room = rooms.find((id) => idOfRoom(id) === payload.roomId);
    faults = {
      ...faults,
      push:
        faults.push ||
        !room ||
        !reaches(name, room) ||
        levelOf(name, "membersChat") === undefined,
    };
  }
};
let office: ReturnType<typeof createChatOffice>;
let roomChats: ReturnType<typeof createRoomChats>;
let memberDms: ReturnType<typeof createMemberDms>;
let handlers = new Map<string, any>();
const start = () => {
  const { membersDir, roomsDir, dmDir } = files();
  roomChats = createRoomChats({
    dir: roomsDir,
    lobbyStore: createMembersChatStore(membersDir),
    isLobby,
  });
  memberDms = createMemberDms(dmDir);
  office = createChatOffice({
    agentManager,
    browsers,
    buildLiveGuardDeps: () => guardDeps,
    httpContentTypeForFilename: () => "text/plain",
    isLobbyRoom: isLobby,
    isLobbyRoomId: isLobby,
    liveEmit: (id: string, payload: any, ctx: any = {}) =>
      emit(id as never, payload as never, ctx, {
        ...office.audience,
        deliver: (recipients: any[], kind: string, body: any) =>
          recipients.forEach((socket) => receive(socket, kind, body)),
      } as never),
    memberDms,
    roomChats,
    untrustedFileHeaders: () => ({}),
    webPushDelivery: {
      onDirectMessage: ({ recipientId }: any) => {
        const to = nameOf(recipientId);
        did("notified");
        faults = {
          ...faults,
          dmPair: faults.dmPair || to !== now!.dm,
          push:
            faults.push ||
            !live(to) ||
            levelOf(to, "directMessages") === undefined,
          removed: faults.removed || !live(to),
        };
      },
    },
  });
  handlers = new Map(
    Object.entries({
      ...roomChatHandlers(office.roomDeps),
      ...memberDmHandlers(office.dmDeps),
    }).map(([op, handler]) => [
      op,
      async (ctx: any) => (result = await (handler as any)(ctx)),
    ]),
  );
};
const idOfRoom = (id: string) => (id === LOBBY ? LOBBY_ID : id);
start();
setApiTokenStreamSinks({ logEntry: () => {}, revoked: () => {} } as never);
setOnUserAccessChanged((id: string, changed: any) =>
  office.openNewRoomChatsRead(id, changed),
);
const tokenRow = (id: string, name: Member, raw: string, limits?: object) => ({
  id,
  userId: idOf[name],
  name,
  tokenPrefix: "isomux_pat_",
  tokenHash: hashOf(raw),
  createdAt: 1,
  expiresAt: null,
  lastUsedAt: 1,
  ...(limits ? { limits } : {}),
  lastSequence: 0,
  lastDrainedAt: null,
});
disk.files = {
  ...disk.files,
  [STATE_ROOT + "/api-tokens.json"]: JSON.stringify({
    "0000000000000001": tokenRow("0000000000000001", "mia", raws.miaToken, {
      rooms: ["r1"],
    }),
    "0000000000000002": tokenRow("0000000000000002", "vera", raws.veraToken),
  }),
};
loadApiTokens();
mint("a");
mint("b");
// As at a boot. Without it the order of the first callers would be in each state.
warmCapabilities();
companyStanding(idOf.olga); // reads its files once
// Each chat starts with one post that has a file: a's in r1, b's in r2, Vera's in the lobby; in the 1:1 chats Vera's to Mia, and Mia's to Olga.
type Post = {
  id: string;
  by: Member;
  agent: string;
  room: string;
  dm: string;
  file: string;
  gone: boolean;
};
let posts: Post[] = [];
const pairName = (one: Member, other: Member) => [one, other].sort().join("-");
const seed = (
  store: any,
  by: Member,
  agent: string,
  room: string,
  dm: string,
) => {
  const file = store.saveAttachment(room + dm + by, "text/plain", "f.txt");
  const post = store.post({
    kind: agent ? "agent" : "user",
    userId: idOf[by],
    ...(agent ? { agentId: agent } : {}),
    userName: by,
    content: "seed",
    attachments: [file],
  });
  // The store has read its files, so a first read changes nothing. readFails() starts with a store that has not.
  store.page();
  store.attachmentPath(file.filename);
  posts = [
    ...posts,
    { id: post.id, by, agent, room, dm, file: file.filename, gone: false },
  ];
};
if (GROUP === "room") {
  seed(roomChats.forRoom("r1"), "mia", "a", "r1", "");
  seed(roomChats.forRoom("r2"), "vera", "b", "r2", "");
  seed(roomChats.forRoom(LOBBY_ID), "vera", "", LOBBY, "");
} else {
  seed(
    memberDms.open(
      { id: idOf.vera, name: "vera" },
      { id: idOf.mia, name: "mia" },
    ),
    "vera",
    "",
    "",
    pairName("vera", "mia"),
  );
  seed(
    memberDms.open(
      { id: idOf.mia, name: "mia" },
      { id: idOf.olga, name: "olga" },
    ),
    "mia",
    "",
    "",
    pairName("mia", "olga"),
  );
}

const pointersOf = (name: Member) =>
  JSON.stringify(
    Object.entries(disk.files)
      .filter(([path]) => path.endsWith("reads.json"))
      .map(([path, text]) => [path, JSON.parse(text)[idOf[name]] ?? ""])
      .filter(([, one]) => one !== ""),
  );
// One request, from its credential to its end.
const deps: any = {
  audit: { actor: () => ({}), write: () => {} },
  guardDeps,
  idempotency: createIdempotencyCache({ now: () => 1 }),
  handlers: { get: (op: string) => handlers.get(op) },
  preconditions: { get: () => () => null },
};
const routeOf = (opId: string) =>
  API_ROUTES.find((route) => route.opId === opId)!;
const call = async (
  who: Who,
  opId: string,
  params: Record<string, string>,
  body: object,
) => {
  const raw =
    who === "olga" || who === "mia" || who === "vera" ? "" : raws[who];
  const req: any = {
    method: opId.endsWith("page") || opId.endsWith("getFile") ? "GET" : "POST",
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
  // A session: the front door and the second check read the record live, and refuse one that expired or was ended.
  const identify = () => {
    if (raw) return authenticateAgain(req, who === "a" || who === "b");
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
  result = null;
  if (!identity) return 401;
  const response = await executeRoute(
    { route: routeOf(opId), params } as never,
    req,
    identity,
    deps,
    { resolveAgain: identify },
  );
  return response.status;
};
const exists = (who: Who) =>
  (who !== "a" && who !== "b") || agents[who] !== null;

const roomCall = async (who: Who, op: RoomOp, room: Room) => {
  if (
    GROUP !== "room" ||
    !WHO.split(" ").includes(who) ||
    !ROOM_OPS.split(" ").includes(op) ||
    !ROOMS.split(" ").includes(room) ||
    !exists(who)
  )
    return;
  const isWrite = op !== "page" && op !== "file";
  if (isWrite && writes === MAX_WRITES) return;
  const post = posts.find((one) => one.room === room)!; // the first post of the room
  const member = memberOf(who);
  now = { who, member, dm: null };
  const others = MEMBERS.filter(
    (name) => name !== member || roomBound(who) || op !== "markRead",
  ).map((name) => [name, pointersOf(name)]);
  const pinned =
    op === "pin" || op === "thumbsUp"
      ? !JSON.stringify(
          roomChats.forRoom(idOfRoom(room)).get(post.id),
        ).includes(op === "pin" ? "pinnedAt" : idOf[member])
      : true;
  const status = await call(
    who,
    "roomChat." + (op === "file" ? "getFile" : op),
    { roomId: idOfRoom(room), id: post.id, filename: post.file },
    op === "pin" || op === "thumbsUp"
      ? { active: pinned }
      : op === "markRead"
        ? { lastReadId: post.id }
        : { text: "new", userId: idOf.olga, agentId: "z" },
  );
  now = null;
  if (status >= 400) {
    if (op === "file" && status === 404 && post.gone) did("fileGone");
    return;
  }
  const allowed = mayRoom(who, room, isWrite ? "write" : "read");
  faults = {
    ...faults,
    closed: faults.closed || !rooms.includes(room),
    removed: faults.removed || !live(member),
    pointer:
      faults.pointer ||
      others.some(([name, before]) => pointersOf(name as Member) !== before),
    room: faults.room || !allowed,
  };
  if (isWrite) writes = writes + 1;
  else did("roomRead");
  const served =
    op === "file" ||
    (op === "page" &&
      result.body.messages.some((one: any) => one.id === post.id));
  if (served && post.gone) faults = { ...faults, deleted: true };
  if (op === "edit" || op === "delete") {
    const own = roomBound(who) ? post.agent === who : post.by === member;
    if (!own && !(op === "delete" && ownerReach(who)))
      faults = { ...faults, author: true };
  }
  if (op === "post") {
    const by = result.body;
    if (
      by.userId !== idOf[member] ||
      (by.agentId ?? "") !== (who === "a" || who === "b" ? who : "")
    )
      faults = { ...faults, author: true };
  }
  if (op === "delete")
    posts = posts.map((one) => (one === post ? { ...one, gone: true } : one));
};
const dmCall = async (who: Who, op: DmOp, peer: Member) => {
  if (
    GROUP !== "dm" ||
    !WHO.split(" ").includes(who) ||
    !DM_OPS.split(" ").includes(op) ||
    !exists(who)
  )
    return;
  const isWrite = op !== "page" && op !== "file";
  if (isWrite && writes === MAX_WRITES) return;
  const member = memberOf(who);
  if (member === peer) return;
  // The message that the caller names: the one of this pair, else one of another pair.
  const post =
    posts.find((one) => one.dm === pairName(member, peer)) ?? posts[0];
  const reacted = JSON.stringify(disk.files).includes("react");
  now = { who, member, dm: peer };
  const status = await call(
    who,
    "memberDms." + (op === "file" ? "getFile" : op),
    { username: idOf[peer], id: post.id, filename: post.file },
    op === "thumbsUp" ? { active: !reacted } : { text: "new" },
  );
  now = null;
  if (status >= 400) {
    if (op === "file" && status === 404 && post.gone) did("fileGone");
    return;
  }
  const inPair = post.dm === pairName(member, peer);
  const served =
    op === "file" ||
    (op === "page" &&
      result.body.messages.some((one: any) => one.id === post.id));
  faults = {
    ...faults,
    removed: faults.removed || !live(member),
    dmPair:
      faults.dmPair ||
      (served && !inPair) ||
      !mayDm(who, peer, isWrite ? "write" : "read"),
    author:
      faults.author ||
      ((op === "edit" || op === "delete") && post.by !== member) ||
      (op === "post" && result.body.userId !== idOf[member]),
    dmLive:
      faults.dmLive || ((op === "post" || op === "thumbsUp") && !live(peer)),
    deleted: faults.deleted || (served && post.gone),
  };
  if (isWrite) writes = writes + 1;
  else did("dmRead");
  if (op === "post" && levelOf(peer, "directMessages") === undefined)
    did("postToCutPeer");
  if (op === "delete")
    posts = posts.map((one) => (one === post ? { ...one, gone: true } : one));
};
const chatsOf = (name: Member) =>
  live(name) && levelOf(name, "membersChat") !== undefined
    ? rooms.filter((room) => reaches(name, room))
    : [];
const updated = (name: Member, step: () => void) => {
  const before = chatsOf(name);
  const others = MEMBERS.filter((one) => one !== name).map((one) => [
    one,
    pointersOf(one),
  ]);
  step();
  const gained = chatsOf(name).filter((room) => !before.includes(room));
  faults = {
    ...faults,
    gain:
      faults.gain ||
      gained.some(
        (room) => roomChats.forRoom(idOfRoom(room)).unreadCount(idOf[name]) > 0,
      ),
    pointer:
      faults.pointer ||
      others.some(([one, was]) => pointersOf(one as Member) !== was),
  };
};
const pack = (areas: object) => ({
  areas: { agents: "write", ...areas },
  agentCeiling: "standard",
});
const change = async (what: Change) => {
  if (changes === MAX_CHANGES || !CHANGES.split(" ").includes(FAMILY[what]))
    return;
  const { a, b } = agents;
  const vera = getUserById(idOf.vera);
  const mia = getUserById(idOf.mia);
  if (what === "veraGetsR1" || what === "veraLosesR2") {
    const next =
      what === "veraGetsR1"
        ? ["r1", "r2"]
        : vera?.allowedRooms.filter((room) => room !== "r2");
    if (!vera || JSON.stringify(vera.allowedRooms) === JSON.stringify(next))
      return;
    updated("vera", () =>
      updateUserById(vera.id, { allowedRooms: next } as never),
    );
  } else if (what === "miaMember" || what === "miaOwner") {
    const role = what === "miaMember" ? "member" : "owner";
    if (!mia || mia.role === role) return;
    updated("mia", () => updateUserById(mia.id, { role } as never));
  } else if (
    what === "veraPackRead" ||
    what === "veraPackNoChat" ||
    what === "veraPackNoDms" ||
    what === "veraPackOff"
  ) {
    const next =
      what === "veraPackRead"
        ? pack({ membersChat: "read", directMessages: "read" })
        : what === "veraPackNoChat"
          ? pack({ directMessages: "write" })
          : what === "veraPackNoDms"
            ? pack({ membersChat: "write" })
            : null;
    if (!vera || JSON.stringify(vera.pack ?? null) === JSON.stringify(next))
      return;
    updated("vera", () => updateUserById(vera.id, { pack: next } as never));
  } else if (what === "closeR2") {
    if (!rooms.includes("r2") || a?.roomId === "r2" || b?.roomId === "r2")
      return;
    rooms = rooms.filter((room) => room !== "r2");
    if (vera?.allowedRooms.includes("r2"))
      updated("vera", () =>
        updateUserById(vera.id, {
          allowedRooms: vera.allowedRooms.filter((room) => room !== "r2"),
        } as never),
      );
  } else if (what === "aMoves" || what === "bMoves") {
    const agent = what === "aMoves" ? a : b;
    const to = agent?.roomId === "r1" ? "r2" : "r1";
    if (!agent || !rooms.includes(to)) return;
    agents = { ...agents, [agent.id]: { ...agent, roomId: to } };
  } else if (what === "aToVera") {
    if (!a || !vera || a.userId === vera.id) return;
    agents = { ...agents, a: { ...a, userId: vera.id } };
    mint("a");
  } else if (what === "aPrivileged" || what === "bStandard") {
    const agent = what === "aPrivileged" ? a : b;
    const access = what === "aPrivileged" ? "privileged" : "standard";
    if (!agent || agent.access === access) return;
    agents = { ...agents, [agent.id]: { ...agent, access } };
    mint(agent.id as "a");
  } else if (what === "bKilled") {
    if (!b) return;
    agents = { ...agents, b: null };
    revokeAgentToken("b");
  } else if (what === "veraExpires") {
    if (sessions.vera !== "live") return;
    sessions = { ...sessions, vera: "expired" };
  } else if (what === "veraFrame") {
    if (sessions.vera !== "expired") return;
    closeSockets("vera");
  } else if (what === "removeVera" || what === "removeMia") {
    const name: Member = what === "removeVera" ? "vera" : "mia";
    if (!live(name) || removing || removedOne) return;
    // The tokens go, the agents pass to Olga, and the record goes.
    archiveRemovedMember(
      { user: getUserById(idOf[name])!, removedAt: 1 } as never,
      {} as never,
    );
    const begun = beginMemberRemoval(idOf[name], idOf.olga);
    if (!begun.ok) return;
    await revokeApiTokensOfUser(idOf[name]);
    for (const id of ["a", "b"] as const)
      if (agents[id]?.userId === idOf[name]) {
        agents = { ...agents, [id]: { ...agents[id]!, userId: idOf.olga } };
        mint(id);
      }
    deleteUserById(idOf[name]);
    begun.removal.removed();
    removing = name;
  } else if (what === "evict") {
    if (!removing) return;
    closeSockets(removing);
    removedOne = removing;
    removing = null;
  } else {
    if (!removedOne) return;
    restoreUserRecord(getRemovedMember(idOf[removedOne])!.user);
    reopenMember(idOf[removedOne]);
    dropRemovedMember(idOf[removedOne]);
    removedOne = null;
  }
  changes = changes + 1;
};
const closeSockets = (name: Member) => {
  sessions = { ...sessions, [name]: "none" };
  for (const socket of [...browsers])
    if (socket.name === name) browsers.delete(socket);
};
// The server starts again, or the first read of a chat's file after a start fails once.
export const readFails = async (what: "month" | "reads") => {
  if (failedReads === FAILED_READS) return;
  failedReads = failedReads + 1;
  last = [];
  start();
  const before = pointersOf("vera");
  const store = roomChats.forRoom("r1" as never);
  const newest = store.newestId()!;
  if (what === "month") start();
  disk.failRead = true;
  try {
    if (what === "month")
      roomChats.forRoom("r1" as never).attachmentPath("f.txt");
    else store.setReadPointer(idOf.mia, newest);
  } catch {
    // The request gets an error.
  }
  disk.failRead = false;
  if (pointersOf("vera") !== before) faults = { ...faults, pointer: true };
};

// The steps of a run, by their number in the list of what the configuration does: a step that it never does would cost time in each state.
type CallNo = 0;
type ChangeNo = 0;
const list = (text: string) => text.split(" ").filter(Boolean);
const CALLS: [string, string, string][] = list(WHO).flatMap((who) =>
  GROUP === "room"
    ? list(ROOM_OPS).flatMap((op) =>
        list(ROOMS).map((room): [string, string, string] => [who, op, room]),
      )
    : list(DM_OPS).flatMap((op) =>
        MEMBERS.map((peer): [string, string, string] => [who, op, peer]),
      ),
);
const EDITS: string[] = Object.keys(FAMILY).filter((what) =>
  list(CHANGES).includes(FAMILY[what as Change]),
);
export const request = async (n: CallNo) => {
  last = [];
  const one = CALLS[n];
  if (!one) return;
  if (GROUP === "room")
    await roomCall(one[0] as Who, one[1] as RoomOp, one[2] as Room);
  else await dmCall(one[0] as Who, one[1] as DmOp, one[2] as Member);
  result = null;
};
export const officeChange = (n: ChangeNo) => {
  last = [];
  const what = EDITS[n];
  if (what) return change(what as Change);
};

// Each rule compares what the server did with the policy above.
export const roomOnlyAccess = (): boolean => !faults.room;
export const pushOnlyAccess = (): boolean => !faults.push;
export const removedReadsNothing = (): boolean => !faults.removed;
// A post has the name of its caller, and only its author changes it. An owner deletes any post of a room.
export const onlyAuthorChanges = (): boolean => !faults.author;
export const pointerOnlyOwn = (): boolean => !faults.pointer;
export const gainOpensRead = (): boolean => !faults.gain;
export const dmOnlyPair = (): boolean => !faults.dmPair;
export const dmPostOnlyLive = (): boolean => !faults.dmLive;
export const closedAnswersNobody = (): boolean => !faults.closed;
export const deletedGone = (): boolean => !faults.deleted;
