// Whose an app is, and that it runs only for a member who may run apps: the real removal of a member (the whole of users.delete in
// server/office-users-routes.ts, with its waits and its gate, member-removal.ts), the real manager change on one host (server/isomux-office.ts),
// the real move of apps, the real stops after them (server/office-apps.ts), the real register, start and stop routes on the real supervisor
// router with its check of each start, the real member records, sessions and registry, and the real boot passes. A step of a member can come
// at each wait. formal/apps/Apps.tla has the same rules: RemovedOwnsNothing, KilledOrRemovedEnds, and OnlyWhoMayRun (there for public apps).
// App sessions, app calls and public apps are three other models: appsessions, appcalls, apppublic.
import { appRegistry } from "../../../server/app-registry.ts";
import { appTokens } from "../../../server/app-tokens.ts";
import {
  isSessionHashLive,
  loadAuthState,
  _testResetState,
} from "../../../server/auth.ts";
import { credentialHash } from "../../../server/device-pairing.ts";
import { createMemberCeiling } from "../../../server/member-ceiling.ts";
import { memberClosed, reopenMember } from "../../../server/member-removal.ts";
import {
  bootApps,
  keepAppOff,
  provisionAppToken,
  refuseAppThatMayNotRun,
  stopAppsThatMayNotRun,
} from "../../../server/office-apps.ts";
import { appSupervisor } from "../../../server/office-managers.ts";
import { capabilitySet } from "../../../server/policy/capabilities.ts";
import { appsHandlers } from "../../../server/routes/handlers/apps.ts";
import {
  claimUser,
  getUserById,
  updateUserById,
} from "../../../server/users.ts";
import { createAppMoves } from "part:app-moves";
import { createRemoval } from "part:member-removal";
import { broken, disk } from "../stand-ins/fs.ts";
import { modelClock } from "../stand-ins/clock.ts";
import { systemd } from "../stand-ins/systemd.ts";

// The configuration.
const MAX_STEPS: number = 6;
const START: string = "agent"; // who made the app at the start: agent, human or none
const REMOVES: string = "max vera";
const TROUBLES: string = "none stop write"; // what fails in the pass of the apps to the heir
const MOVES: string = "vera"; // the new managers of the agent
const CHANGES: string = "kill";
const PACKS: string = ""; // packs of Max, who is a member then
const REGISTERS: string = ""; // who registers an app: human, agent
const FOLDER_WAIT: boolean = false; // the folder checks take time: a member with an OS user of their own, whom no removal takes
const RESTARTS: number = 0;

type Member = "max" | "vera";
type Trouble = "none" | "stop" | "write";
type PackName = "none" | "work" | "read";
type Gate = "manager" | "unlink" | "secrets" | "folder";
type Change = "kill" | "start" | "stop" | "deleteApp";
const AREAS: Record<PackName, any> = {
  none: null,
  work: { areas: { apps: "write", tasks: "write" }, agentCeiling: "office" },
  read: { areas: { logs: "read" }, agentCeiling: "office" },
};

claimUser("olga", { role: "owner" });
const users = {
  max: claimUser("max", { role: PACKS === "" ? "owner" : "member" }),
  vera: claimUser("vera", { role: "member" }),
};
const hashOf = (who: string) => credentialHash(`session-${who}`);
const FAR = 1e12;
const seat = (who: string, id: string) => ({
  sessionIdHash: hashOf(who),
  sessionPrefix: who,
  userId: id,
  createdAt: 1,
  lastSeenAt: 1,
  expiresAt: FAR,
  absoluteExpiresAt: FAR,
  userAgent: null,
  source: "invite",
});
const SESSIONS = Object.keys(disk.files)
  .find((name) => name.endsWith("/users.json"))!
  .replace("users.json", "sessions.json");
disk.files = {
  ...disk.files,
  [SESSIONS]: JSON.stringify({
    [hashOf("olga")]: seat("olga", "00000001"),
    [hashOf("max")]: seat("max", users.max.id),
    [hashOf("vera")]: seat("vera", users.vera.id),
  }),
};
loadAuthState();

let agent = { live: true, userId: users.max.id };
let steps = 0;
let restarts = 0;
let gates: { kind: Gate; go: () => void }[] = [];
let removing: string[] = []; // members whose removal runs
let registering: string | null = null; // the owner of an app whose register waits
let injected = false; // a stop or a write fails in the pass of an app
let trouble = 0; // that pass threw for the app of this registration: it may keep the removed owner, stopped
let seen = { threw: false, startRefused: false, registerRefused: false };

const pause = (kind: Gate) =>
  new Promise<void>((go) => {
    gates = [...gates, { kind, go }];
  });
const app = () => appRegistry.get("hello");
const gone = (id: string | null | undefined) =>
  id !== null && id !== undefined && getUserById(id) === undefined;
const packOf = (id: string): PackName => {
  const user = getUserById(id);
  return user?.role !== "member" || !user.pack
    ? "none"
    : user.pack.areas.apps
      ? "work"
      : "read";
};
// As the task says it: an owner, or a member with no pack or one that can write apps.
const mayRun = (id: string | null) =>
  id !== null && !gone(id) && packOf(id) !== "read";

const quiet = () => {};
const none = () => [];
const later = async () => {};
const oneHost = (
  _users: string[],
  _refused: unknown,
  work: () => Promise<unknown>,
) => work();
const agentManager = {
  getAgent: (id: string) =>
    id === "a" && agent.live
      ? {
          id: "a",
          name: "a",
          userId: agent.userId,
          roomId: "r1",
          access: "standard",
        }
      : null,
  getAllAgents: () => (agent.live ? [agentManager.getAgent("a")] : []),
  // The write is first; the end of the agent's old conversation takes its time (agent-manager.ts setManager).
  setManager: async (_id: string, to: string) => {
    if (memberClosed(to)) return "unknown_member";
    agent = { ...agent, userId: to };
    await pause("manager");
    return agent.live ? agentManager.getAgent("a") : { id: "a" };
  },
  moveAccessDown: async () => ({}),
  reassignKilledAgents: (from: string, to: { userId: string }) => {
    if (agent.live || agent.userId !== from) return [];
    agent = { ...agent, userId: to.userId };
    return ["a"];
  },
  releaseClaudeRoot: quiet,
  refreshLimitedClaudeFamilies: quiet,
} as any;
const cronjobManager = { listCronjobs: none };
const webhookRegistry = { list: none };
const secretStore = { releaseApp: none };
const nothing = () => new Map();
const { transferAgentManager, moveAppsBetween } = createAppMoves({
  agentManager,
  memberCeiling: createMemberCeiling({
    getUserById,
    getAllAgents: () => agentManager.getAllAgents(),
    engineRuns: () => true,
    folderRefusal: () => null,
    setAccess: async () => ({}),
  } as never),
  cronjobManager,
  webhookRegistry,
  secretStore,
  snapshotWebhookAudience: nothing,
  announceWebhookAudienceChanges: quiet,
  snapshotAppVisibility: nothing,
  announceAppAudienceChanges: quiet,
  turnOffSchedulesAbovePack: quiet,
  cronjobMadeBy: () => false,
  appSecrets: { syncNow: quiet },
  askNewManager: quiet,
  noteAuditTarget: quiet,
  agentHostMoving: () => false,
  sameAgentHost: () => true,
  leavesOfficeFolder: () => false,
  withNoMemberSwitch: oneHost,
  moveAgentWebhooks: none,
});
const { removal } = createRemoval({
  agentManager,
  appSupervisor,
  stopAppsThatMayNotRun,
  cronjobManager,
  webhookRegistry,
  transferAgentManager,
  moveApps: moveAppsBetween,
  snapshotAppVisibility: nothing,
  snapshotWebhookAudience: nothing,
  announceWebhookAudienceChanges: quiet,
  announceAppAudienceChanges: quiet,
  turnOffMemberRecords: quiet,
  passMemberRecordsToHeir: quiet,
  archiveRemovedMember: quiet,
  cancelOfficeMoveOf: quiet,
  archivedConnectionsOf: none,
  mcpSources: {
    secrets: { removeMember: quiet },
    servers: { removeMember: quiet },
  },
  dropOAuthTokensOfScope: quiet,
  removeManagedUserEnv: quiet,
  webPushStore: { removeMember: quiet },
  pagerSettings: { get: () => ({}) },
  pagerDelivery: { rescheduleMember: quiet },
  webPushDelivery: { rescheduleMember: quiet },
  whatsappSupervisor: { removeMember: () => pause("unlink") },
  discordSupervisor: { removeMember: later },
  telegramSupervisor: { disconnect: quiet },
  gmailSupervisor: { disconnect: quiet },
  removeMemberSkillFolders: quiet,
  providerAccounts: { signOutRemovedMember: later },
  signOutOpenCodeProfiles: later,
  personalProviderHome: quiet,
  revokeApiTokensOfUser: later,
  dropCompanyToken: quiet,
  noteStandings: quiet,
  extensionService: null,
  computerService: null,
  dropRemovedMember: quiet,
  emitUsersList: quiet,
  emitRemovedMembers: quiet,
  enterpriseSeats: () => ({ release: quiet }),
  secretsChanged: () => pause("secrets"),
  revokeInvitesForUser: async () => 0,
  emitInvitesList: quiet,
  removeMemberEmail: quiet,
  hasMemberOsUser: () => false,
  memberUserCallRunning: () => false,
  withNoMemberSwitch: oneHost,
  officeFolderTaken: () => null,
});

const handlers = appsHandlers({
  appHostingUnsupportedReason: () => null,
  get: (name: string) => appRegistry.get(name),
  update: (name: string, change: object) => appRegistry.update(name, change),
  register: (input: object) => appRegistry.register(input as never),
  remove: (name: string) => appRegistry.remove(name),
  serverResources: () => ({ memoryMb: 1024, cpus: 2 }),
  attributionFor: () => ({ createdBy: "x", username: "x" }),
  validateCwd: async (cwd: string) => {
    if (FOLDER_WAIT) await pause("folder");
    return { ok: true, resolved: cwd };
  },
  provisionToken: provisionAppToken,
  install: (record: any) => appSupervisor.install(record),
  start: (name: string) => {
    refuseAppThatMayNotRun(name);
    appSupervisor.start(name);
  },
  stop: (name: string) => {
    appSupervisor.stop(name);
    keepAppOff(name);
  },
  keepOff: (name: string) => keepAppOff(name),
  teardown: (name: string) => appSupervisor.teardown(name),
  retireRegistration: quiet,
  invalidateRegistration: quiet,
  revokeToken: (name: string) => appTokens.revoke(name),
  registrationGeneration: () => 1,
  limiter: { forget: quiet },
  thumbnails: { removeRegistration: quiet },
  states: (names: string[]) => appSupervisor.states(names),
  publicUrl: () => null,
  shortUrl: () => null,
  announce: quiet,
  announceRemoved: quiet,
} as never);
if (START !== "none") {
  const record = appRegistry.register({
    name: "hello",
    command: "serve",
    cwd: "/work",
    userId: users.max.id,
    username: "max",
    createdBy: "x",
    ...(START === "agent" ? { createdByAgentId: "a" } : {}),
  });
  provisionAppToken(record);
  appSupervisor.install(record);
}

const step = (allowed: boolean, make: () => unknown) => {
  if (steps === MAX_STEPS || !allowed) return;
  if (make() !== false) steps = steps + 1;
};
const idOf = (who: Member) => users[who].id;

export const remove = (who: Member, fails: Trouble) =>
  step(
    REMOVES.includes(who) &&
      TROUBLES.includes(fails) &&
      !gone(idOf(who)) &&
      !removing.includes(idOf(who)) &&
      (fails === "none" ||
        (removing.length === 0 && app()?.userId === idOf(who))),
    () => {
      const id = idOf(who);
      removing = [...removing, id];
      if (fails !== "none") injected = true;
      if (fails === "stop") systemd.failingStops = 1;
      if (fails === "write") broken.file = "apps.json";
      void removal
        .delete({
          username: who,
          actor: "olga",
          identity: { scope: "user", userId: "00000001" },
          stillAllowed: () => true,
        })
        .then(() => {
          removing = removing.filter((other) => other !== id);
        });
    },
  );
export const setManager = (to: Member | "olga") =>
  step(
    MOVES.includes(to) &&
      agent.live &&
      !gates.some((gate) => gate.kind === "manager") &&
      agent.userId !== (to === "olga" ? "00000001" : idOf(to)) &&
      (to === "olga" || !gone(idOf(to))),
    () => {
      void transferAgentManager(
        "a",
        to === "olga" ? "00000001" : idOf(to),
        "olga",
      );
    },
  );
// A wait ends: the first of its kind.
export const goOn = (kind: Gate) => {
  const gate = gates.find((one) => one.kind === kind);
  step(gate !== undefined, () => {
    gates = gates.filter((one) => one !== gate);
    if (kind === "unlink") {
      if (injected && removing.includes(app()?.userId ?? "")) {
        trouble = app()!.createdAt;
        seen = { ...seen, threw: true };
      }
      injected = false;
      systemd.failingStops = 0;
      broken.file = "";
    }
    gate!.go();
  });
};
export const change = (kind: Change) =>
  step(
    CHANGES.includes(kind) &&
      ((kind === "kill" && agent.live) ||
        (kind === "start" && app() !== null && systemd.process === "none") ||
        (kind === "stop" && systemd.process !== "none") ||
        (kind === "deleteApp" && app() !== null)),
    () => {
      if (kind === "kill") {
        agent = { ...agent, live: false };
        return;
      }
      const route =
        kind === "start"
          ? "apps.start"
          : kind === "stop"
            ? "apps.stop"
            : "apps.delete";
      const result: any = handlers[route]({
        params: { name: "hello" },
        body: null,
        identity: {},
      } as never);
      if (result.kind === "error" && kind === "start")
        seen = { ...seen, startRefused: true };
    },
  );
export const register = (by: "human" | "agent") =>
  step(
    REGISTERS.includes(by) &&
      app() === null &&
      registering === null &&
      !gone(idOf("max")) &&
      packOf(idOf("max")) !== "read" &&
      (by === "human"
        ? isSessionHashLive(hashOf("max"))
        : agent.live && agent.userId === idOf("max")),
    () => {
      modelClock.now = modelClock.now + 1;
      registering = idOf("max");
      const identity = {
        scope: by === "human" ? "user" : "agent",
        userId: idOf("max"),
        role: "member",
        capabilities: capabilitySet({
          kind: by === "human" ? "user" : "agent",
        }),
        ...(by === "agent" ? { agentId: "a" } : {}),
      };
      const done = () => {
        registering = null;
      };
      void (
        handlers["apps.register"]({
          params: {},
          body: {
            name: "hello",
            command: "serve",
            cwd: "/work",
            memoryMb: 128,
            cpus: 1,
          },
          identity,
        } as never) as Promise<unknown>
      ).then(done, () => {
        seen = { ...seen, registerRefused: true }; // the executor makes a 409 of it
        done();
      });
    },
  );
// The pack is saved, and Max's apps stop when it cannot write apps (afterMemberPackSaved in server/isomux-office.ts).
export const pack = (name: PackName) =>
  step(
    PACKS.includes(name) && !gone(idOf("max")) && packOf(idOf("max")) !== name,
    () => {
      updateUserById(idOf("max"), { pack: AREAS[name] });
      stopAppsThatMayNotRun((one) => one.userId === idOf("max"));
    },
  );
export const restart = () =>
  step(restarts < RESTARTS, () => {
    restarts = restarts + 1;
    gates = [];
    for (const id of [users.max.id, users.vera.id]) reopenMember(id);
    removing = [];
    registering = null;
    injected = false;
    broken.file = "";
    systemd.failingStops = 0;
    _testResetState();
    loadAuthState();
    void bootApps({
      step: ((_name: string, run: () => unknown) => run()) as never,
      appSecrets: { sync: later, syncNow: quiet } as never,
    });
  });

const people = () => [idOf("max"), idOf("vera")].filter(gone);
export const removedOwnsNothing = (): boolean =>
  people().every((id) => app()?.userId !== id || app()?.createdAt === trouble);
export const removedEnds = (): boolean =>
  (["max", "vera"] as Member[]).every(
    (who) =>
      !gone(idOf(who)) ||
      (!isSessionHashLive(hashOf(who)) &&
        !(app()?.userId === idOf(who) && systemd.process !== "none")),
  );
export const onlyWhoMayRun = (): boolean =>
  systemd.process === "none" || app() === null || mayRun(app()!.userId);
