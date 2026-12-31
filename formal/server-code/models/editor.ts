// The file editor of an agent's panel: the real routes of server/office-editor-routes.ts with their watches, the real handlers, executor, route
// table, guards and reach rules, the real check mayOpenFile (parts/editor.ts) and the real member records and packs. The TLA+ original is formal/terminals/Terminals.tla, the configuration EditorBase.
// By hand: the files of the hosts (a read, a save and a poll answer in steps of their own), the sessions and their sockets with the sweep of
// a closed socket's watches (office-front-door.ts), and the push filter of officeSend.
// More than in Terminals.tla: the check of a request and the end of its read or save are two steps, so the access can change between them.
import { emit } from "../../../server/events/emit.ts";
import { buildProductionGuardDeps } from "../../../server/identity/guard-deps.ts";
import { withMemberPack } from "../../../server/identity/member-pack.ts";
import { createEditorRoutes } from "../../../server/office-editor-routes.ts";
import {
  capabilitySet,
  warmCapabilities,
} from "../../../server/policy/capabilities.ts";
import { executeRoute } from "../../../server/routes/executor.ts";
import { API_ROUTES } from "../../../server/routes/table.ts";
import { createIdempotencyCache } from "../../../server/transport/idempotency.ts";
import {
  claimUser,
  getUserById,
  updateUserById,
} from "../../../server/users.ts";
import { pushAllowedForPack } from "../../../server/ws-push-area.ts";
import { createMayOpenFile } from "part:editor";
import { editorHost, stopWatch } from "../stand-ins/editor-host.ts";

// The configuration.
const CHANGES: string = "rooms";
const MAX_CHANGES: number = 2;
const MAX_CALLS: number = 2;
// noOrphanWatch also sees a watch that starts after its connection closed: it stays until its next event, and nobody gets the content.
const SEE_LATE_WATCH: boolean = false;

type Member = "mia" | "vera";
type AgentId = "a" | "b";
type Change =
  | "miaLosesR1"
  | "miaPackFiles"
  | "miaPackNoFiles"
  | "aMoves"
  | "aKilled"
  | "aToOlga"
  | "miaCloses"
  | "miaRevoked";
const FAMILY: Record<Change, string> = {
  miaLosesR1: "rooms",
  aMoves: "rooms",
  miaPackFiles: "pack",
  miaPackNoFiles: "pack",
  aKilled: "kill",
  aToOlga: "kill",
  miaCloses: "session",
  miaRevoked: "session",
};
const claim = (name: string, role: "owner" | "member") =>
  claimUser(name, { role, allowedRooms: ["r1", "r2"] } as never).id;
// Mia is a member, Vera a member with an own OS user. a is Mia's agent in r1, b is Vera's in r2.
const olga: string = claim("olga", "owner");
const idOf: Record<Member, string> = {
  mia: claim("mia", "member"),
  vera: claim("vera", "member"),
};
let agents: Record<AgentId, any> = {
  a: { id: "a", roomId: "r1", userId: idOf.mia, access: "standard" },
  b: { id: "b", roomId: "r2", userId: idOf.vera, access: "standard" },
};
let changes = 0;
let calls = 0;
let faults = { editor: false, watchPack: false, watch: false };
let seen = {
  saved: false,
  refused: false,
  pushed: false,
  ended: false,
};
// The reads of mia that waited when her connection closed, per agent. Each can still start a watch.
let late: Record<AgentId, number> = { a: 0, b: 0 };
const waitingReads = (agent: AgentId) =>
  editorHost.waiting.filter(
    (one) => one.kind === "open" && one.agent === agent && one.by === "mia",
  ).length;
const user = (name: Member) => getUserById(idOf[name])!;
const hasFiles = (name: Member, level: "read" | "write") =>
  !user(name).pack ||
  (user(name).pack!.areas as any).files === "write" ||
  (level === "read" && (user(name).pack!.areas as any).files === "read");
// The policy as the docs state it. A member with an own OS user opens only their own agents' files.
const mayOpen = (name: Member, agent: AgentId, level: "read" | "write") =>
  agents[agent] !== null &&
  user(name).allowedRooms.includes(agents[agent].roomId) &&
  hasFiles(name, level) &&
  (name !== "vera" || agents[agent].userId === idOf.vera);
const sessionOf = (name: Member) => ({
  sessionIdHash: "hash-" + name,
  userId: idOf[name],
});
let sessions: Record<Member, boolean> = { mia: true, vera: true };
// As at a boot. Without it the order of the first callers would be in each state.
warmCapabilities();
const browsers = new Set<any>(
  (["mia", "vera"] as Member[]).map((name) => ({
    name,
    data: { kind: "office", connectionId: name, session: sessionOf(name) },
  })),
);
const watchers = new Map<string, Map<string, any>>();
const guardDeps = buildProductionGuardDeps({
  roomUser: (id: string) => getUserById(id) ?? null,
  isLobbyRoom: () => false,
  getAllAgents: () => Object.values(agents).filter((one) => one !== null),
  getAgent: (id: string) => agents[id as AgentId] ?? undefined,
  getRooms: () => [{ id: "r1" }, { id: "r2" }],
  killedAgentManagerUserId: () => null,
  killedAgentLastRoomId: () => null,
  cronRunVisibleTo: () => false,
  memberIsolated: (id: string) => id === idOf.vera,
  getUserByName: () => null,
  getUserById: (id: string) => getUserById(id) ?? null,
  userRecordById: (id: string) => getUserById(id) ?? null,
  listCronjobs: () => [],
  listApps: () => [],
  apiTokenHeardFrom: () => false,
} as never);
const identityFromSession = (session: any): any => ({
  scope: "user",
  userId: session.userId,
  role: session.role,
  capabilities: capabilitySet({ kind: "user" } as never),
});
const routeOf = (opId: string) =>
  API_ROUTES.find((route) => route.opId === opId)!;
editorHost.known = (agent: string) => agents[agent as AgentId] !== null;
const handlers = createEditorRoutes({
  browsers,
  editorWatchers: watchers,
  liveEmit: (id: string, payload: any, ctx: any) =>
    emit(id as never, payload as never, ctx, {
      sessionByConnectionId: (connection: string) =>
        [...browsers].find((one) => one.data.connectionId === connection) ??
        null,
      deliver: (to: any[], kind: string, body: any) => {
        for (const socket of to) {
          const name: Member = socket.name;
          // officeSend: the pack filter of a push.
          if (!pushAllowedForPack(user(name).pack, kind as never)) continue;
          seen = { ...seen, pushed: true };
          faults = {
            ...faults,
            watchPack: faults.watchPack || !hasFiles(name, "read"),
            watch:
              faults.watch ||
              !mayOpen(name, body.agentId, "read") ||
              !sessions[name],
          };
        }
      },
    } as never),
  mayOpenFile: createMayOpenFile({
    buildLiveGuardDeps: () => guardDeps,
    identityFromSession,
    isSessionHashLive: (hash: string) => sessions[hash.slice(5) as Member],
    openFileRoute: routeOf("agents.openFile"),
  }),
} as never);
const deps: any = {
  audit: { actor: () => ({}), write: () => {} },
  guardDeps,
  idempotency: createIdempotencyCache({ now: () => 1 }),
  handlers: { get: (op: string) => (handlers as any)[op] },
  preconditions: { get: () => () => null },
};
const settled = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
const call = async (who: Member, what: "open" | "save", agent: AgentId) => {
  if (
    calls === MAX_CALLS ||
    !sessions[who] ||
    ![...browsers].some((one) => one.name === who)
  )
    return;
  const identify = () =>
    sessions[who]
      ? withMemberPack(
          identityFromSession({ userId: idOf[who], role: user(who).role }),
          getUserById,
        )
      : null;
  const req: any = {
    method: what === "open" ? "GET" : "PUT",
    url: "https://office/api?path=/w/f",
    headers: {
      get: (name: string) =>
        name === "X-Isomux-Connection-Id"
          ? who
          : name === "content-type"
            ? "application/json"
            : null,
    },
    text: () =>
      Promise.resolve(
        JSON.stringify({ path: "/w/f", content: "new", expectedMtime: 1 }),
      ),
  };
  const before = editorHost.waiting.length;
  const allowed = mayOpen(who, agent, what === "open" ? "read" : "write");
  void executeRoute(
    {
      route: routeOf(what === "open" ? "agents.openFile" : "agents.saveFile"),
      params: { id: agent },
    } as never,
    req,
    identify()!,
    deps,
    { resolveAgain: identify, callerSessionIdHash: "hash-" + who },
  ).then((response) => {
    if (response.status < 300 && what === "save")
      seen = { ...seen, saved: true };
  });
  await settled();
  if (editorHost.waiting.length === before) {
    seen = { ...seen, refused: true };
    return;
  }
  calls = calls + 1;
  editorHost.waiting[before].by = who;
  if (!allowed) faults = { ...faults, editor: true };
};
export const openFile = (who: Member, agent: AgentId) =>
  call(who, "open", agent);
export const saveFile = (who: Member, agent: AgentId) =>
  call(who, "save", agent);
// The host answers the oldest read or save.
export const hostAnswers = async () => {
  const [first, ...rest] = editorHost.waiting;
  if (!first) return;
  editorHost.waiting = rest;
  first.answer();
  await settled();
};
// A poll sees that the file changed on the disk.
export const fileChanges = async () => {
  if (editorHost.watches.length === 0) return;
  const before = editorHost.watches.length;
  for (const watch of [...editorHost.watches])
    watch.onEvent({ kind: "changed", mtime: 3, rev: 3 });
  await settled();
  if (editorHost.watches.length < before) seen = { ...seen, ended: true };
};
export const change = (what: Change) => {
  if (changes === MAX_CHANGES || !CHANGES.split(" ").includes(FAMILY[what]))
    return;
  const { a } = agents;
  if (what === "miaLosesR1") {
    if (!user("mia").allowedRooms.includes("r1")) return;
    updateUserById(idOf.mia, { allowedRooms: ["r2"] } as never);
  } else if (what === "miaPackFiles" || what === "miaPackNoFiles") {
    const pack = {
      areas: {
        office: "read",
        ...(what === "miaPackFiles" ? { files: "write", agents: "write" } : {}),
      },
      agentCeiling: "standard",
    };
    if (JSON.stringify(user("mia").pack) === JSON.stringify(pack)) return;
    updateUserById(idOf.mia, { pack } as never);
  } else if (what === "aMoves") {
    if (!a) return;
    agents = {
      ...agents,
      a: { ...a, roomId: a.roomId === "r1" ? "r2" : "r1" },
    };
  } else if (what === "aKilled") {
    if (!a) return;
    agents = { ...agents, a: null };
  } else if (what === "aToOlga") {
    if (!a || a.userId === olga) return;
    agents = { ...agents, a: { ...a, userId: olga } };
  } else {
    if (
      what === "miaRevoked"
        ? !sessions.mia
        : ![...browsers].some((one) => one.name === "mia")
    )
      return;
    if (what === "miaRevoked") sessions = { ...sessions, mia: false };
    late = { a: waitingReads("a"), b: waitingReads("b") };
    // The close of the socket stops its watches.
    for (const socket of [...browsers])
      if (socket.name === "mia") browsers.delete(socket);
    for (const watch of watchers.get("mia")?.values() ?? []) stopWatch(watch);
    watchers.delete("mia");
  }
  changes = changes + 1;
};

export const editorOnlyAccess = (): boolean => !faults.editor && !faults.watch;
export const watchOnlyFilesPack = (): boolean => !faults.watchPack;
export const noOrphanWatch = (): boolean =>
  [...watchers].every(
    ([connection, watches]) =>
      [...browsers].some((one) => one.data.connectionId === connection) ||
      (!SEE_LATE_WATCH &&
        (["a", "b"] as const).every(
          (agent) =>
            ![...watches.keys()].some((key) => key.startsWith(agent)) ||
            waitingReads(agent) < late[agent],
        )),
  );
