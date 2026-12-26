// The office's identity and visibility policy: token attribution, the room
// access of an identity, spawn and folder refusals, and the cronjob, webhook
// and app visibility facts with their audience-change announcements. Moved
// out of server/isomux-office.ts, which creates it once at module load.
import type { ServerWebSocket } from "bun";
import {
  type AgentAccess,
  agentAccessOf,
  belowStandard,
  FOLDER_NOT_ALLOWED,
  stopHasFolder,
  stopIncludes,
} from "../shared/agent-access.ts";
import type { UserPublicWire } from "../shared/contract-shapes.ts";
import type {
  AgentInfo,
  AppListWire,
  AppRecord,
  AppWire,
  Cronjob,
  CronjobListWire,
  UserRecord,
  WebhookRecord,
  WebhookTarget,
  WebhookWire,
} from "../shared/types.ts";
import {
  confinedFolderRefusal,
  folderOverlapRefusal,
  roomFolderSharers,
  stateFolderRefusal,
  type FolderAnswer,
  type FolderRuleOpts,
  type FolderRuleState,
} from "./agent-folder-rules.ts";
import {
  folderRefusalOf,
  moveShareAnswer,
  roomChangeAnswer,
} from "./policy/folders.ts";
import { appOpenAllowed, loadAppOpenFacts } from "./policy/apps.ts";
import { createRuleHomes, type RuleHomes } from "./folder-rule-homes.ts";
import { createMemberRealPaths } from "./member-real-paths.ts";
import type { SpawnAccessRefusal } from "./agent-manager.ts";
import { resolveAgentEngineSettings } from "./agent-validators.ts";
import {
  accessibleRoomIdsForIdentity as accessibleRoomIdsForIdentityOf,
  boardRoomIdsForIdentity as boardRoomIdsForIdentityOf,
  type BoardRoomReaders,
  roomAccessUserFor as roomAccessUserForOf,
  runBoardRoomId as runBoardRoomIdOf,
} from "./board-rooms.ts";
import { appHostDomain, appPublicUrl } from "./app-domain.ts";
import { appRegistry } from "./app-registry.ts";
import { appShortUrl } from "./app-short-url.ts";
import { forOfficeOwner, shownRecord } from "./app-public.ts";
import { type AppRuntime, UNKNOWN_RUNTIME } from "./app-supervisor.ts";
import {
  type AppViewerFacts,
  type AppVisibilityFacts,
  viewerUserId,
} from "./app-visibility.ts";
import { recheckOpenAppConnections } from "./app-lifecycle.ts";
import { buildPublicOrigin, type SessionLookup } from "./auth.ts";
import {
  engineAccessRefusal,
  engineRunsAccessHere,
} from "./backends/access-here.ts";
import { STATE_ROOT } from "./config.ts";
import { resolveCwd } from "./cwd-utils.ts";
import type {
  ScheduleLimitAgent,
  ScheduleMakerLimits,
} from "./cron-agent-limits.ts";
import {
  cronjobFactsFor,
  type CronjobViewer,
  cronjobViewerForIdentity,
  type CronjobVisibilityFacts,
  projectCronjob,
} from "./cronjob-visibility.ts";
import { limitedClaudeFamiliesForUserId } from "./env-loader.ts";
import { webhookDeltaFor } from "./events/webhook-delta.ts";
import { type Identity, reachAgentId, tokenRooms } from "./identity/index.ts";
import type { EmitContext } from "./events/emit.ts";
import type { EventId, EventPayloads } from "./events/registry.ts";
import type { AppChange } from "./events/app-delta.ts";
import type { GuardDeps } from "./identity/guards.ts";
import type { OfficeWsData } from "./isomux-office.ts";
import {
  agentManager,
  appSupervisor,
  cronjobManager,
  extensionService,
} from "./office-managers.ts";
import { webhookToWire } from "./routes/handlers/webhooks.ts";
import { SPAWN_EXCEEDS_AGENT } from "./spawn-agent-limits.ts";
import { spawnLimitRefusal, type SpawnLimitAgent } from "./policy/spawns.ts";
import type { PolicyFailure } from "./policy/core.ts";
import { appListForm, type VisibilityMemo } from "./policy/visibility.ts";
import type { TaskViewer } from "./task-visibility.ts";
import { getUserById, listUsers } from "./users.ts";
import {
  type WebhookViewer,
  webhookViewerForIdentity,
  type WebhookVisibilityFacts,
  webhookVisibleTo,
} from "./webhook-visibility.ts";
import type { WebhookIngress } from "./webhooks/ingress.ts";
import { webhookRegistry } from "./webhooks/registry.ts";
import { type WsPushKind } from "./ws-push-area.ts";

// What the identity and visibility policy reads from server/isomux-office.ts.
export interface AccessPolicyDeps {
  accessibleRoomIdsFor: (
    user: UserRecord,
    allowedRoomsOverride?: readonly string[],
  ) => Set<string>;
  browsers: Set<ServerWebSocket<OfficeWsData>>;
  buildLiveGuardDeps: () => GuardDeps;
  canAccess: (user: UserRecord, roomId: string) => boolean;
  currentWebhookIngress: () => WebhookIngress;
  liveEmit: <K extends EventId>(
    id: K,
    payload: EventPayloads[K],
    ctx?: EmitContext,
  ) => void;
  officeSend: (
    ws: ServerWebSocket<OfficeWsData>,
    kind: WsPushKind,
    data: string,
  ) => void;
  pushAppDeltaToEachWs: (change: AppChange) => void;
  toPublicWire: (user: UserRecord) => UserPublicWire;
}

export function createAccessPolicy(deps: AccessPolicyDeps) {
  const {
    accessibleRoomIdsFor,
    browsers,
    buildLiveGuardDeps,
    canAccess,
    currentWebhookIngress,
    liveEmit,
    officeSend,
    pushAppDeltaToEachWs,
    toPublicWire,
  } = deps;

  // Fan out the whole roster: PUBLIC list to all, FULL admin list to owners. The
  // per-user self record is NOT sent here - it rides emitUserUpdated on a change
  // and the connect hydration. A bulk op that changes self-visible fields for
  // specific users should also emitUserUpdated() each touched user.
  function emitUsersList(): void {
    const all = listUsers();
    liveEmit("users_list", { users: all.map(toPublicWire) });
    liveEmit("users_admin_list", { users: all });
  }

  // The refusal of an agent's spawn: the child, with the mode and sandbox the
  // core will resolve, reaches more than its limited spawner. Else null. The
  // spawn rate of the tree is checked after it, in the spawn route. A
  // failure of the policy core (spawn.limit, server/policy/spawns.ts) is the
  // reason, and the spawn route answers 500.
  async function spawnRefusal(
    input: {
      agentType?: AgentInfo["agentType"];
      permissionMode?: AgentInfo["permissionMode"];
      codexSandbox?: AgentInfo["codexSandbox"];
      cwd: string;
      userId: string | null;
    },
    spawner: { limits?: SpawnLimitAgent },
    modelFamily: string | undefined,
  ): Promise<{
    ok: false;
    reason: "spawn_exceeds_agent" | PolicyFailure["failure"];
    message: string;
  } | null> {
    if (!spawner.limits) return null;
    const agentType = input.agentType ?? "claude";
    const resolved = resolveAgentEngineSettings(
      agentType,
      {
        permissionMode: input.permissionMode,
        modelFamily,
        codexSandbox: input.codexSandbox,
      },
      limitedClaudeFamiliesForUserId(input.userId),
    );
    // The folders resolve on the host of the spawner's manager, who is the
    // child's manager too.
    const reason = await spawnLimitRefusal(
      {
        agentType,
        permissionMode: resolved.permissionMode,
        codexSandbox: resolved.codexSandbox,
        cwd: input.cwd,
      },
      spawner.limits,
      input.userId,
    );
    if (reason === null) return null;
    if (typeof reason !== "string")
      return { ok: false, reason: reason.failure, message: reason.failure };
    return { ok: false, reason: SPAWN_EXCEEDS_AGENT, message: reason };
  }

  // Token-derived task/cron attribution. createdBy is the caller's
  // display identity (agent name, or the human's name on a user token); username
  // is the token's owning user. Never sourced from a request body.
  function attributionFor(identity: Identity): {
    createdBy: string;
    username: string | undefined;
  } {
    let createdBy = "unknown";
    let username: string | undefined = undefined;
    if (identity.userId) {
      const user = getUserById(identity.userId);
      if (user) {
        username = user.name;
        createdBy = user.name;
      }
    }
    if (identity.scope === "agent" && identity.agentId) {
      const display = agentManager.getAgentDisplay(identity.agentId);
      if (display) createdBy = display.name;
    }
    // An app acts as itself, never as its owner agent or the owning member, whose
    // name stays in `username` (ownership).
    if (identity.scope === "app" && identity.appName)
      createdBy = appActorName(identity.appName);
    // A cron run acts as the JOB, not as the human who created the job: its
    // userId is there for `username` (ownership), but a task the run files should
    // read as the job's, the way it did when the run passed createdBy itself on
    // the retired loopback /tasks route.
    if (identity.scope === "cron-run" && identity.cronjobId) {
      const job = cronjobManager
        .listCronjobs()
        .find((c) => c.id === identity.cronjobId);
      if (job) createdBy = job.name;
    }
    return { createdBy, username };
  }

  // How an app is named where a record keeps a display name for its author
  // (task createdBy, memory author, settings-change notices).
  function appActorName(appName: string): string {
    return `App "${appName}"`;
  }

  // The office's readers for server/board-rooms.ts.
  const boardRoomReaders: BoardRoomReaders = {
    userById: (userId) => getUserById(userId) ?? null,
    accessibleRoomIdsFor: (user) => accessibleRoomIdsFor(user),
    cronjobFacts: (jobId) => cronjobFactsById(jobId),
  };

  // server/board-rooms.ts accessibleRoomIdsForIdentity on the live office.
  function accessibleRoomIdsForIdentity(identity: Identity): Set<string> {
    return accessibleRoomIdsForIdentityOf(identity, boardRoomReaders);
  }

  // The office-owner rule for an identity's user: false for a room-limited API
  // token, which has no office-owner reach (hasOfficeOwnerReach).
  function identityUserIsOfficeOwner(
    identity: Identity,
    user: UserRecord | null | undefined,
  ): boolean {
    return user?.role === "owner" && tokenRooms(identity) === null;
  }

  function roomAccessUserFor(identity: Identity): UserRecord | null {
    return roomAccessUserForOf(identity, boardRoomReaders);
  }

  // The board's visibility rule (server/task-visibility.ts) for one user. A
  // closed room's tasks reach office owners only.
  function taskViewerForUser(user: UserRecord | null): TaskViewer {
    return {
      accessibleRoomIds: user ? accessibleRoomIdsFor(user) : new Set<string>(),
      liveRoomIds: new Set(agentManager.getRooms().map((room) => room.id)),
      seesClosedRooms: user?.role === "owner",
    };
  }

  function taskViewerForIdentity(identity: Identity): TaskViewer {
    if (identity.scope !== "cron-run") {
      const user = roomAccessUserFor(identity);
      return {
        accessibleRoomIds: accessibleRoomIdsForIdentity(identity),
        liveRoomIds: new Set(agentManager.getRooms().map((room) => room.id)),
        seesClosedRooms: identityUserIsOfficeOwner(identity, user),
      };
    }
    return {
      accessibleRoomIds: boardRoomIdsForIdentity(identity),
      liveRoomIds: new Set(agentManager.getRooms().map((room) => room.id)),
      seesClosedRooms: false,
    };
  }

  function boardRoomIdsForIdentity(identity: Identity): Set<string> {
    return boardRoomIdsForIdentityOf(identity, boardRoomReaders);
  }

  function runBoardRoomId(identity: Identity): string | null {
    return runBoardRoomIdOf(identity, boardRoomReaders);
  }

  // The live agent whose settings limit a schedule it made: an ordinary agent.
  // Null when it is gone or privileged (cron:manage wins), so the job is then
  // limited only as any member's job is (task c4233bfd).
  // Whether the agents of user `userId` keep their files in their room's
  // folder: a member with a permission pack (task 329974fe).
  function roomFolderOnlyFor(userId: string | null | undefined): boolean {
    const user = userId ? getUserById(userId) : undefined;
    return user?.role === "member" && !!user.pack;
  }

  // What confinedFolderRefusal needs to know of an agent's manager `userId`.
  function folderRuleOptsFor(
    userId: string | null | undefined,
  ): FolderRuleOpts {
    return { roomFolderOnly: roomFolderOnlyFor(userId), managerId: userId };
  }

  // The stop an agent counts at in the folder rules: under its manager's
  // pack, at most the pack's agent ceiling, where the clamp puts it
  // (member-ceiling.ts). So agents the clamp moves down at once are judged
  // against each other after the move.
  function ruleStopOf(agent: AgentInfo): AgentAccess {
    const access = agentAccessOf(agent);
    const user = agent.userId ? getUserById(agent.userId) : undefined;
    const ceiling =
      user?.role === "member" ? user.pack?.agentCeiling : undefined;
    return ceiling && !stopIncludes(ceiling, access) ? ceiling : access;
  }

  const ruleHomes = createRuleHomes();
  const memberRealPaths = createMemberRealPaths();

  // What the folder rules check against (agent-folder-rules.ts).
  function folderRuleState(): FolderRuleState & {
    agents: (AgentInfo & { access: AgentAccess })[];
  } {
    let folders: RuleHomes | null = null;
    const protectedFolders = () => (folders ??= ruleHomes.all());
    return {
      stateRoot: STATE_ROOT,
      // Read only for an agent at the folder or web stop.
      get homes() {
        return protectedFolders().homes;
      },
      get providerHomes() {
        return protectedFolders().engineHomes;
      },
      get homesComplete() {
        return protectedFolders().complete;
      },
      memberPathsOf: (managerId) => {
        const own = ruleHomes.ofOsUserOf(managerId);
        return (
          own && {
            own: [...own.homes, ...own.engineHomes],
            real: (paths) => memberRealPaths(managerId!, paths),
          }
        );
      },
      agents: agentManager
        .getAllAgents()
        .map((agent) => ({ ...agent, access: ruleStopOf(agent) })),
      roomCwd: (roomId) => {
        const cwd = agentManager.getRooms().find((r) => r.id === roomId)?.cwd;
        return cwd ? resolveCwd(cwd) : null;
      },
      schedules: cronjobManager
        .listCronjobs()
        .map((job) => ({ name: job.name, cwd: job.cwd })),
      apps: appRegistry.list().map((app) => ({ name: app.name, cwd: app.cwd })),
    };
  }

  // The refusal for a new agent `name` of engine `agentType` with `model` at
  // `access` in `cwd`: the engine and model, then the folder rules at folder
  // and web, else the overlap with the folder of an agent that keeps its files
  // there.
  function spawnAccessRefusal(
    name: string,
    agentType: string,
    model: string | null,
    access: AgentAccess,
    cwd: string,
    roomId: string,
    userId: string | null,
  ): SpawnAccessRefusal | null {
    if (!engineRunsAccessHere(agentType, access, model))
      return {
        refused: "engine_below_standard",
        message: engineAccessRefusal(agentType, access, model),
      };
    const state = folderRuleState();
    const message = stopHasFolder(access)
      ? confinedFolderRefusal(
          { id: "", name, roomId },
          cwd,
          state,
          folderRuleOptsFor(userId),
        )
      : folderOverlapRefusal(cwd, { id: "", roomId, access }, state);
    return message
      ? (folderRefusalOf(message, FOLDER_NOT_ALLOWED) as SpawnAccessRefusal)
      : null;
  }

  // The refusal agents.setAccess gives past its guards for moving `agent` to
  // `access`: the folder rules at a stop with the folder, then the engine and
  // model. An action ask checks it at create (server/step-asks-members.ts).
  function accessChangeRefusal(
    agent: AgentInfo,
    access: AgentAccess,
  ): SpawnAccessRefusal | null {
    if (stopHasFolder(access)) {
      const message = confinedFolderRefusal(
        agent,
        agent.cwd,
        folderRuleState(),
        folderRuleOptsFor(agent.userId),
      );
      if (message)
        return folderRefusalOf(
          message,
          FOLDER_NOT_ALLOWED,
        ) as SpawnAccessRefusal;
    } else if (!belowStandard(access)) {
      // A full agent may not work where agents below Standard share their
      // room's folder.
      const message = folderOverlapRefusal(
        agent.cwd,
        { id: agent.id, roomId: agent.roomId, access },
        folderRuleState(),
      );
      if (message)
        return folderRefusalOf(
          message,
          FOLDER_NOT_ALLOWED,
        ) as SpawnAccessRefusal;
    }
    return engineRunsAccessHere(
      agent.agentType,
      access,
      agent.modelFamily || null,
    )
      ? null
      : {
          refused: "engine_below_standard",
          message: engineAccessRefusal(
            agent.agentType,
            access,
            agent.modelFamily || null,
          ),
        };
  }

  // The refusal for `agent` to move to `cwd`, or to come back there at a
  // revive: the folder rules when it keeps its files in its folder, else the
  // overlap with such an agent's folder.
  function cwdFolderRefusal(
    agent: Pick<AgentInfo, "id" | "name" | "roomId" | "userId"> & {
      access?: AgentAccess;
      privileged?: boolean;
    },
    cwd: string,
  ): FolderAnswer {
    const inState = stateFolderRefusal(cwd, STATE_ROOT);
    if (inState) return inState;
    const state = folderRuleState();
    const access = agentAccessOf(agent);
    return stopHasFolder(access)
      ? confinedFolderRefusal(
          agent,
          cwd,
          state,
          folderRuleOptsFor(agent.userId),
        )
      : folderOverlapRefusal(
          cwd,
          { id: agent.id, roomId: agent.roomId, access },
          state,
        );
  }

  // The refusal for `agent` to start a session in folder `cwd` (its own by
  // default): no agent works inside the office state, and one at the folder
  // or web stop keeps the folder rules. The createSession gate and a resume
  // (agent-manager.ts).
  function sessionFolderRefusal(
    agent: AgentInfo,
    cwd: string = agent.cwd,
  ): FolderAnswer {
    const inState = stateFolderRefusal(cwd, STATE_ROOT);
    if (inState) return inState;
    if (!stopHasFolder(agentAccessOf(agent))) return null;
    return confinedFolderRefusal(
      agent,
      cwd,
      folderRuleState(),
      folderRuleOptsFor(agent.userId),
    );
  }

  // The refusal for `agent` to leave its room when it shares the room's
  // folder with an agent at the folder or web stop: it would stay in that
  // folder from another room, and the agents it leaves would get no session.
  // Cedar decides (folder.moveShare, server/policy/folders.ts).
  function moveShareRefusal(agent: AgentInfo): FolderAnswer {
    return moveShareAnswer(
      agent,
      roomFolderSharers(agent.roomId, folderRuleState()),
    );
  }

  // The refusal for room `roomId` to take folder `cwd` (null: none): a folder
  // inside the office state, or a change that would leave agents sharing the
  // old folder with an agent at the folder or web stop that the clamp does
  // not move (one whose manager has no pack).
  function roomCwdChangeRefusal(
    roomId: string,
    cwd: string | null,
  ): FolderAnswer {
    if (cwd !== null) {
      const inState = stateFolderRefusal(resolveCwd(cwd), STATE_ROOT);
      if (inState) return inState;
    }
    // Cedar decides the rest (folder.roomChange, server/policy/folders.ts).
    // The change is judged as written, as before.
    const state = folderRuleState();
    const old = state.roomCwd(roomId);
    const changes = old !== (cwd === null ? null : resolveCwd(cwd));
    return roomChangeAnswer(
      changes,
      changes
        ? roomFolderSharers(roomId, state).map((a) => ({
            ...a,
            pack: roomFolderOnlyFor(a.userId),
          }))
        : [],
    );
  }

  // What a run start of a schedule the agent made checks it against: the
  // live agent, else its settings when it was killed.
  function scheduleMakerLimits(agentId: string): ScheduleMakerLimits {
    const agent = agentManager.getAgent(agentId);
    if (agent)
      return agent.privileged
        ? { kind: "exempt" }
        : { kind: "ordinary", maker: agent };
    return (
      agentManager.killedAgentScheduleLimits(agentId) ?? { kind: "unknown" }
    );
  }

  // The settings of the agent whose reach the caller has, for the limits on
  // its own schedules.
  function ownScheduleLimitsFor(
    identity: Identity,
  ): (ScheduleLimitAgent & { roomId: string; userId: string | null }) | null {
    const agentId = reachAgentId(identity);
    const agent = agentId ? agentManager.getAgent(agentId) : undefined;
    if (!agent) return null;
    return {
      agentType: agent.agentType,
      permissionMode: agent.permissionMode,
      ...(agent.codexSandbox ? { codexSandbox: agent.codexSandbox } : {}),
      ...(agent.access ? { access: agent.access } : {}),
      cwd: agent.cwd,
      roomId: agent.roomId,
      userId: agent.userId,
    };
  }

  // The room a create with NO roomId in the body defaults to: an AGENT caller's
  // OWN room (an app's: its owner agent's current room), a CRON-RUN's board room
  // (its job's room, see runBoardRoomId), else undefined (office-global) for a
  // user or unknown identity. cronHandlers share this default; a run holds no
  // cron capability, so the cron-run arm does not reach them. The agent's room is used verbatim even if its
  // spawning user can't currently access it - "agent create → the agent's room" is
  // the authoritative rule; an explicit cross-room target is what the access guard
  // in the handler checks.
  function defaultCreateRoomIdForIdentity(
    identity: Identity,
  ): string | undefined {
    if (identity.scope === "cron-run")
      return runBoardRoomId(identity) ?? undefined;
    const agentId = reachAgentId(identity);
    if (agentId) {
      const agent = agentManager.getAgent(agentId);
      if (
        agent?.roomId &&
        agentManager.getOrdinaryRooms().some((room) => room.id === agent.roomId)
      )
        return agent.roomId;
    }
    return undefined;
  }

  function appVisibilityFacts(app: AppRecord): AppVisibilityFacts {
    if (!app.createdByAgentId) {
      return { ownerUserId: app.userId, creatorLive: false };
    }
    const creator = agentManager.getAgent(app.createdByAgentId);
    if (!creator) {
      return {
        ownerUserId: app.userId,
        createdByAgentId: app.createdByAgentId,
        creatorLive: false,
      };
    }
    const room = agentManager.liveAgentRoom(creator);
    return {
      ownerUserId: app.userId,
      createdByAgentId: app.createdByAgentId,
      creatorLive: room !== undefined,
      ...(room !== undefined ? { creatorRoomId: creator.roomId } : {}),
    };
  }

  function appViewerFacts(
    identity: Identity,
    visibility: AppVisibilityFacts,
  ): AppViewerFacts {
    const userId = viewerUserId(identity);
    const viewerUser = userId ? getUserById(userId) : null;
    const scopedIdentity = userId === null ? identity : { ...identity, userId };
    return {
      userId,
      isOfficeOwner: identityUserIsOfficeOwner(identity, viewerUser),
      ...(tokenRooms(identity) !== null ? { ownNeedsRoom: true } : {}),
      hasCreatorRoomAccess:
        userId !== null && visibility.creatorRoomId !== undefined
          ? buildLiveGuardDeps().hasRoomAccess(
              scopedIdentity,
              visibility.creatorRoomId,
            )
          : false,
    };
  }

  // Cronjob visibility: server/cronjob-visibility.ts holds the rule; these
  // helpers feed it live office state. A job's room counts only while it is a
  // live ordinary room, so a closed room leaves the job to its maker and office
  // owners (it keeps firing: the run never depended on the room).
  function cronjobFacts(
    job: Pick<Cronjob, "userId" | "roomId" | "createdByAgentId">,
  ): CronjobVisibilityFacts {
    return cronjobFactsFor(job, (roomId) =>
      agentManager.getOrdinaryRooms().some((r) => r.id === roomId),
    );
  }

  // A job that is gone has no maker record left: office owners only.
  const GONE_CRONJOB_FACTS: CronjobVisibilityFacts = {
    makerUserId: null,
    liveRoomId: null,
  };

  function cronjobFactsById(jobId: string): CronjobVisibilityFacts {
    const job = cronjobManager.listCronjobs().find((c) => c.id === jobId);
    return job ? cronjobFacts(job) : GONE_CRONJOB_FACTS;
  }

  function cronjobViewerFor(identity: Identity): CronjobViewer {
    const guardDeps = buildLiveGuardDeps();
    return cronjobViewerForIdentity(identity, (roomId) =>
      guardDeps.hasRoomAccess(identity, roomId),
    );
  }

  // A browser socket is a USER session. Role and room access are read live from
  // the user record, the way the task projection reads them; a socket whose user
  // is gone sees nothing.
  function cronjobViewerForSession(session: SessionLookup): CronjobViewer {
    const user = getUserById(session.userId);
    let accessible: Set<string> | null = null;
    return {
      userId: user ? user.id : null,
      isOfficeOwner: user?.role === "owner",
      canRead: user !== undefined,
      canManage: user !== undefined,
      hasRoomAccess: (roomId) => {
        if (!user) return false;
        accessible ??= accessibleRoomIdsFor(user);
        return accessible.has(roomId);
      },
    };
  }

  function projectCronjobFor(
    job: Cronjob,
    viewer: CronjobViewer,
    memo?: VisibilityMemo,
  ): CronjobListWire | null {
    return projectCronjob(job, cronjobFacts(job), viewer, memo);
  }

  // One list is one pass: one memo (server/policy/visibility.ts).
  function cronjobsFor(viewer: CronjobViewer): CronjobListWire[] {
    const out: CronjobListWire[] = [];
    const memo: VisibilityMemo = new Map();
    for (const job of cronjobManager.listCronjobs()) {
      const projected = projectCronjobFor(job, viewer, memo);
      if (projected) out.push(projected);
    }
    return out;
  }

  // Webhook visibility: server/webhook-visibility.ts holds the rule; these
  // helpers feed it live office state. A hook's room is its target's room, and
  // counts only while it is a live ordinary room: a killed target agent, a
  // deleted target cronjob or a closed room leaves the hook to its owner and
  // office owners.
  function webhookTargetRoomId(target: WebhookTarget): string | null {
    if (target.kind === "cronjob") {
      const job = cronjobManager
        .listCronjobs()
        .find((candidate) => candidate.id === target.cronjobId);
      return job ? cronjobFacts(job).liveRoomId : null;
    }
    const roomId = agentManager.getAgent(target.agentId)?.roomId;
    return roomId &&
      agentManager.getOrdinaryRooms().some((r) => r.id === roomId)
      ? roomId
      : null;
  }

  function webhookFacts(
    record: Pick<WebhookRecord, "userId" | "target">,
  ): WebhookVisibilityFacts {
    return {
      ownerUserId: record.userId,
      liveRoomId: webhookTargetRoomId(record.target),
    };
  }

  function webhookViewerFor(identity: Identity): WebhookViewer {
    const guardDeps = buildLiveGuardDeps();
    return webhookViewerForIdentity(
      identity,
      (userId) => getUserById(userId)?.role === "owner",
      (roomId) => guardDeps.hasRoomAccess(identity, roomId),
    );
  }

  // A browser socket is a USER session; role and room access are read live from
  // the user record, as for cronjobs.
  function webhookViewerForSession(session: SessionLookup): WebhookViewer {
    const user = getUserById(session.userId);
    return {
      userId: user ? user.id : null,
      participates: user !== undefined,
      officeWide: user?.role === "owner",
      hasRoomAccess: (roomId) => (user ? canAccess(user, roomId) : false),
    };
  }

  // The sockets that can see each hook a change may move, taken BEFORE the
  // change: closing a room also ends its members' access, so who saw a hook
  // cannot be judged afterwards. `factsBefore` overrides the live facts for a
  // change already applied whose viewers it cannot have moved (a cronjob
  // edit). Pair with announceWebhookAudienceChanges after the change commits.
  type WebhookAudience = Map<string, Set<ServerWebSocket<OfficeWsData>>>;

  function snapshotWebhookAudience(
    include: (record: WebhookRecord) => boolean,
    factsBefore?: (record: WebhookRecord) => WebhookVisibilityFacts,
  ): WebhookAudience {
    const audience: WebhookAudience = new Map();
    try {
      const records = webhookRegistry.list().filter(include);
      if (records.length === 0) return audience;
      const viewers = [...browsers].map(
        (ws) => [ws, webhookViewerForSession(ws.data.session)] as const,
      );
      const memo: VisibilityMemo = new Map();
      for (const record of records) {
        const facts = factsBefore ? factsBefore(record) : webhookFacts(record);
        const seenBy = new Set<ServerWebSocket<OfficeWsData>>();
        for (const [ws, viewer] of viewers) {
          if (webhookVisibleTo(facts, viewer, memo)) seenBy.add(ws);
        }
        audience.set(record.id, seenBy);
      }
    } catch (err) {
      console.error("[webhooks] could not snapshot an audience change:", err);
    }
    return audience;
  }

  function announceWebhookAudienceChanges(before: WebhookAudience): void {
    if (before.size === 0) return;
    try {
      const memo: VisibilityMemo = new Map();
      for (const record of webhookRegistry.list()) {
        const seenBy = before.get(record.id);
        if (!seenBy) continue;
        const webhook = webhookWire(record);
        const facts = webhookFacts(record);
        for (const ws of browsers) {
          const delta = webhookDeltaFor(
            {
              kind: "audience_changed",
              webhook,
              facts,
              wasVisible: seenBy.has(ws),
            },
            webhookViewerForSession(ws.data.session),
            memo,
          );
          if (delta) officeSend(ws, delta.type, JSON.stringify(delta));
        }
      }
    } catch (err) {
      console.error("[webhooks] could not announce an audience change:", err);
    }
  }

  const webhookTargetsAgent = (agentId: string) => (record: WebhookRecord) =>
    record.target.kind === "agent" && record.target.agentId === agentId;

  // A cronjob changed room or was deleted after the fact: its hooks were in
  // `roomBefore` and are now wherever the job's live state puts them.
  function announceCronjobHookAudience(
    cronjobId: string,
    roomBefore: string | null,
  ): void {
    const before = snapshotWebhookAudience(
      (record) =>
        record.target.kind === "cronjob" &&
        record.target.cronjobId === cronjobId,
      (record) => ({ ownerUserId: record.userId, liveRoomId: roomBefore }),
    );
    announceWebhookAudienceChanges(before);
  }

  const webhookWire = (record: WebhookRecord): WebhookWire =>
    webhookToWire(
      {
        registry: webhookRegistry,
        publicOrigin: () => buildPublicOrigin().origin,
        counters: (id) => currentWebhookIngress().counters(id),
      },
      record,
    );

  // A member whose permission pack has no apps area opens no app; the pack
  // binds every identity of the member, its agents included.
  function packHasNoApps(user: UserRecord | null | undefined): boolean {
    return !!user?.pack && user.role === "member" && !user.pack.areas.apps;
  }

  // Whether this agent may open the app on its host (the preview capture's
  // grant, asked again on every request the capture makes): only while it is
  // alive, and not when its manager's pack has no apps area (app.open,
  // server/policy/apps.ts).
  function agentMayOpenApp(
    identity: Identity,
    agentId: string,
    app: AppRecord,
  ): boolean {
    const alive = agentManager.getAgent(agentId) !== undefined;
    const userId = viewerUserId(identity);
    const manager = alive && userId ? getUserById(userId) : null;
    const visibility = appVisibilityFacts(app);
    return (
      appOpenAllowed(
        loadAppOpenFacts(
          {
            kind: "agent",
            known: alive,
            packNoApps: packHasNoApps(manager),
            isOfficeOwner:
              alive && identityUserIsOfficeOwner(identity, manager),
            userId,
          },
          visibility,
          () =>
            userId !== null &&
            visibility.creatorRoomId !== undefined &&
            buildLiveGuardDeps().hasRoomAccess(
              { ...identity, userId },
              visibility.creatorRoomId,
            ),
        ),
      ) === true
    );
  }

  // `identity`: the caller, when a route asks. A room-limited API token sees an
  // app by its own rooms, not its member's (app.open, server/policy/apps.ts).
  function canUserAccessApp(
    app: AppRecord,
    userId: string,
    identity?: Identity,
  ): boolean {
    const user = getUserById(userId);
    const token = identity !== undefined && tokenRooms(identity) !== null;
    const viewerId = token ? viewerUserId(identity) : userId;
    const visibility = appVisibilityFacts(app);
    return (
      appOpenAllowed(
        loadAppOpenFacts(
          {
            kind: token ? "token" : "member",
            known: user !== undefined,
            packNoApps: packHasNoApps(user),
            isOfficeOwner: token
              ? identityUserIsOfficeOwner(identity, user)
              : user?.role === "owner",
            userId: viewerId,
          },
          visibility,
          () =>
            viewerId !== null &&
            visibility.creatorRoomId !== undefined &&
            buildLiveGuardDeps().hasRoomAccess(
              token
                ? { ...identity, userId: viewerId }
                : { scope: "user", userId, role: user!.role, capabilities: [] },
              visibility.creatorRoomId,
            ),
        ),
      ) === true
    );
  }

  function viewerAppWire(app: AppWire): AppListWire | null {
    if (!app.createdByAgentId) return null;
    const creator = agentManager.getAgent(app.createdByAgentId);
    if (!creator || !agentManager.liveAgentRoom(creator)) return null;
    return {
      name: app.name,
      port: app.port,
      ...(app.description !== undefined
        ? { description: app.description }
        : {}),
      userId: app.userId,
      username: app.username,
      createdByAgentId: app.createdByAgentId,
      createdAt: app.createdAt,
      // Do not expose messageTargetAgentId here. createdByAgentId is the creator
      // whose room grants this viewer access; the message target can be in a room
      // the viewer cannot see.
      state: app.state,
      restartCount: app.restartCount,
      // shortUrl before url, as in toWire (server/routes/handlers/apps.ts).
      ...(app.shortUrl !== undefined ? { shortUrl: app.shortUrl } : {}),
      ...(app.url !== undefined ? { url: app.url } : {}),
      ...(app.thumbnailUpdatedAt !== undefined
        ? { thumbnailUpdatedAt: app.thumbnailUpdatedAt }
        : {}),
      ...(app.archived === true ? { archived: true } : {}),
      ...(app.public === true ? { public: true as const } : {}),
      ...(app.reloadRequestedAt !== undefined
        ? { reloadRequestedAt: app.reloadRequestedAt }
        : {}),
      canManage: false,
    };
  }

  function appWireForDependency(
    app: AppRecord,
    runtime: AppRuntime | undefined,
  ): AppWire {
    const current = runtime ?? UNKNOWN_RUNTIME;
    const url = appPublicUrl(app.hostLabel, appHostDomain());
    const shortUrl = appShortUrl(app, url, buildPublicOrigin().origin);
    return {
      ...shownRecord(app),
      state: current.state,
      restartCount: current.restartCount,
      ...(current.startError ? { startError: current.startError } : {}),
      ...(current.memoryLimitHit
        ? { memoryLimitHit: current.memoryLimitHit }
        : {}),
      // shortUrl before url, as in toWire (server/routes/handlers/apps.ts).
      ...(shortUrl !== null ? { shortUrl } : {}),
      ...(url !== null ? { url } : {}),
    };
  }

  // app.see (server/policy/visibility.ts): "see", then "owner" for the owner's
  // form with canManage.
  function projectAppForList(
    identity: Identity,
    record: AppRecord,
    ownerWire: AppWire,
    memo?: VisibilityMemo,
  ): AppListWire | null {
    const visibility = appVisibilityFacts(record);
    const viewer = appViewerFacts(identity, visibility);
    const form = appListForm(visibility, viewer, memo);
    if (form === null) return null;
    if (form === "viewer") return viewerAppWire(ownerWire);
    const wire = { ...ownerWire, canManage: true as const };
    return viewer.isOfficeOwner ? forOfficeOwner(wire) : wire;
  }

  // Tells who sees the app how it stands now, for a change outside its routes.
  function announceApp(app: AppRecord): void {
    try {
      const wire = appWireForDependency(
        app,
        appSupervisor.states([app.name]).get(app.name),
      );
      pushAppDeltaToEachWs({
        kind: "upserted",
        ownerApp: { ...wire, canManage: true },
        viewerApp: viewerAppWire(wire),
        visibility: appVisibilityFacts(app),
      });
    } catch (err) {
      console.error("[apps] could not announce a change:", err);
    }
  }

  function snapshotAppVisibility(
    include: (app: AppRecord) => boolean,
  ): Map<string, AppVisibilityFacts> {
    try {
      return new Map(
        appRegistry
          .list()
          .filter(include)
          .map((app) => [app.name, appVisibilityFacts(app)]),
      );
    } catch (err) {
      console.error("[apps] could not snapshot a dependency change:", err);
      return new Map();
    }
  }

  function announceAppAudienceChanges(
    before: ReadonlyMap<string, AppVisibilityFacts>,
  ): void {
    try {
      const records = appRegistry.list().filter((app) => before.has(app.name));
      const runtimes = appSupervisor.states(records.map((app) => app.name));
      for (const app of records) {
        const prior = before.get(app.name);
        if (!prior) continue;
        const after = appVisibilityFacts(app);
        const ownerWire = appWireForDependency(app, runtimes.get(app.name));
        pushAppDeltaToEachWs({
          kind: "audience_changed",
          name: app.name,
          ownerApp: { ...ownerWire, canManage: true },
          viewerApp: viewerAppWire(ownerWire),
          before: prior,
          after,
        });
      }
    } catch (err) {
      console.error("[apps] could not announce a dependency change:", err);
    }
    recheckOpenAppConnections();
    extensionService?.revalidate();
  }

  return {
    accessChangeRefusal,
    accessibleRoomIdsForIdentity,
    agentMayOpenApp,
    announceApp,
    announceAppAudienceChanges,
    announceCronjobHookAudience,
    announceWebhookAudienceChanges,
    appViewerFacts,
    appVisibilityFacts,
    attributionFor,
    boardRoomIdsForIdentity,
    canUserAccessApp,
    cronjobFacts,
    cronjobFactsById,
    cronjobViewerFor,
    cronjobViewerForSession,
    cronjobsFor,
    cwdFolderRefusal,
    defaultCreateRoomIdForIdentity,
    emitUsersList,
    folderRuleState,
    identityUserIsOfficeOwner,
    moveShareRefusal,
    scheduleMakerLimits,
    ownScheduleLimitsFor,
    projectCronjobFor,
    projectAppForList,
    roomCwdChangeRefusal,
    roomFolderOnlyFor,
    sessionFolderRefusal,
    snapshotAppVisibility,
    snapshotWebhookAudience,
    spawnAccessRefusal,
    spawnRefusal,
    taskViewerForIdentity,
    taskViewerForUser,
    viewerAppWire,
    webhookFacts,
    webhookTargetRoomId,
    webhookTargetsAgent,
    webhookViewerFor,
    webhookViewerForSession,
    webhookWire,
  };
}
