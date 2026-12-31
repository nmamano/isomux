// Production GuardDeps adapter. Wires the guard catalog's injected office-state
// seam (GuardDeps, server/identity/guards.ts) to TODAY's live predicates. See
// internal-docs/generic-runtime-refactor.md →
// Guard catalog + "Rule-based access".
//
// Does NOT import server/isomux-office.ts (no cycle, no boot side-effects): the live
// readers are INJECTED by the isomux-office.ts seam, which already holds them in scope.
// This keeps the adapter a small, unit-testable translation layer - the bit
// worth testing (agentId → GLOBAL room id resolution, unknown-agent → null,
// username/cronjob lookups) is exercised with tiny fakes, and an integration T1
// proves it agrees with the live rule-based ACL.
//
import type { ApiTokenRefusalCase } from "../api-tokens.ts";
import type { Identity } from "./index.ts";
import { roomAccess } from "../policy/rooms.ts";
import type { CeilingManager, GuardDeps } from "./guards.ts";
import { accessGrantOf, type AgentAccess } from "../../shared/agent-access.ts";
import { managerRoomsOf, type FitTarget } from "../../shared/pack-fit.ts";

// The minimal live readers the adapter needs, as structural shapes so the
// production managers' richer return types (AgentInfo / RoomWire / UserRecord /
// Cronjob) satisfy them and tests can pass trivial fakes.
export interface GuardDepsLiveReaders {
  // The lookups of room access (room.access use "guard", decided in
  // hasRoomAccess below): the live record of a user (its role and grants),
  // or null; and whether a room id is the lobby (isLobbyRoomId reads the
  // room's type).
  roomUser(
    userId: string,
  ): { role: "owner" | "member"; allowedRooms: readonly string[] } | null;
  isLobbyRoom(roomId: string): boolean;
  // The live agent roster. Guards read each agent's authoritative
  // roomId - the dense AgentInfo.room index has been removed from the wire.
  // `userId` is the agent's MANAGER (its spawning user) - used by the
  // agents.setPrivileged manager-match gate. The live AgentInfo carries it.
  // `spawnedByAgentId` gates agents.kill for an ordinary agent.
  // `access` and `privileged` give the pack rule its target.
  getAllAgents(): readonly {
    id: string;
    roomId: string;
    userId: string | null;
    spawnedByAgentId?: string;
    access?: AgentAccess;
    privileged?: boolean;
  }[];
  // One live agent by id, with no copy of the roster (task c7917a93).
  // Production gives it; a reader without it falls back to getAllAgents.
  getAgent?(agentId: string):
    | {
        id: string;
        roomId: string;
        userId: string | null;
        spawnedByAgentId?: string;
        access?: AgentAccess;
        privileged?: boolean;
      }
    | undefined;
  // The live global rooms list (dense, creation order); index → roomId.
  getRooms(): readonly { id: string }[];
  // The spawning userId recorded for a KILLED agent (history entry on disk, no
  // live-roster entry), or null for a live/unknown/user-less one.
  // agentManager.killedAgentManagerUserId, which owns the live-map exclusion -
  // it holds the authoritative map, so asking it avoids re-deriving "killed"
  // from a second snapshot here.
  killedAgentManagerUserId(agentId: string): string | null;
  // The room recorded for a KILLED agent, or null for a live/unknown one.
  // agentManager.killedAgentLastRoomId.
  killedAgentLastRoomId(agentId: string): string | null;
  // A cronjob run stream's visibility to an identity: its job's, read live.
  // The seam owns the stream -> run -> job lookup and the cronjob visibility
  // rule; any id that is not a known run's stream is false.
  cronRunVisibleTo(identity: Identity, streamId: string): boolean;
  // Whether member `userId` has their own OS user (agent-folder.ts
  // memberFolderHost) and is not an owner: the member reach rules apply.
  memberIsolated(userId: string): boolean;
  // Whether `a` and `b` run as one OS user (member-os-users.ts
  // sameMemberOsUser, task 12c796b2).
  sameMemberOsUser?(a: string, b: string): boolean;
  // Username → user record (or null). users.getUserByName.
  getUserByName(username: string): { id: string } | null;
  // The live ordinary rooms (lobby excluded) a member reaches, or [] for an
  // unknown member.
  memberRoomIds?(userId: string): readonly string[];
  // User id -> live role. The app-control guard asks about the agent or API
  // token's user through this seam rather than trusting identity.role.
  getUserById(userId: string): { role: "owner" | "member" } | null;
  // User id -> the live record the agent ceiling reads (users.getUserById).
  userRecordById?(userId: string): CeilingManager | null;
  // The live cronjob list; id → creator userId. cronjobManager.listCronjobs.
  listCronjobs(): readonly {
    id: string;
    userId?: string | null;
    createdByAgentId?: string;
  }[];
  // The registered apps; name → owner userId. appRegistry.list. A corrupt
  // registry THROWS here rather than reading as an empty list - see the
  // adapter below for why the guard lets that through.
  listApps(): readonly { name: string; userId?: string | null }[];
  // The registered webhooks; id -> owner userId and maker agent.
  // webhookRegistry.list. A corrupt registry throws here, like listApps.
  listWebhooks(): readonly {
    id: string;
    userId: string;
    createdByAgentId?: string;
  }[];
  resourceRoomId?(
    kind: "app" | "webhook" | "cronjob",
    id: string,
  ): string | null;
  apiTokenHeardFrom(tokenId: string, agentId: string): boolean;
  apiTokenRefusalCase?(tokenId: string, agentId: string): ApiTokenRefusalCase;
  // A killed agent's last stop and its grant (agentManager.killedAgentGrant).
  killedAgentGrant?(agentId: string): Omit<FitTarget, "roomId"> | null;
  // agentManager.agentHeardFrom.
  agentHeardFrom?(receiverId: string, writerId: string): boolean;
  // agentManager.memberHeardFrom.
  memberHeardFrom?(userId: string, agentId: string): boolean;
}

export function buildProductionGuardDeps(
  live: GuardDepsLiveReaders,
): GuardDeps {
  // One live agent by id: getAgent reads it with no roster copy (task
  // c7917a93); a reader without getAgent (test and model fakes) falls back.
  const agentById = (agentId: string) =>
    live.getAgent
      ? live.getAgent(agentId)
      : live.getAllAgents().find((a) => a.id === agentId);
  return {
    hasRoomAccess(identity: Identity, roomId: string): boolean {
      // A null userId (an identity with no owning user) has access to nothing.
      if (!identity.userId) return false;
      // room.access use "guard": a room-limited API token reaches a room
      // only while its member does too, in one decision.
      return roomAccess({
        use: "guard",
        user: live.roomUser(identity.userId),
        roomId,
        isLobby: (id) => live.isLobbyRoom(id),
        liveRoomIds: () => live.getRooms().map((r) => r.id),
        tokenRooms: identity.apiTokenLimits?.rooms ?? null,
      });
    },

    resourceRoomId(kind, id) {
      return live.resourceRoomId?.(kind, id) ?? null;
    },

    apiTokenHeardFrom(tokenId, agentId) {
      return live.apiTokenHeardFrom(tokenId, agentId);
    },

    apiTokenRefusalCase(tokenId, agentId) {
      return live.apiTokenRefusalCase?.(tokenId, agentId) ?? "otherManager";
    },

    agentFitTarget(agentId) {
      const agent = agentById(agentId);
      if (!agent) return null;
      const managerRooms = managerRoomsOf(
        agent.userId ? live.userRecordById?.(agent.userId) : null,
      );
      return {
        ...accessGrantOf(agent),
        roomId: agent.roomId,
        ...(managerRooms ? { managerRooms } : {}),
      };
    },

    killedAgentGrant(agentId) {
      return live.killedAgentGrant?.(agentId) ?? null;
    },

    agentManagerOf(agentId) {
      const userId = agentById(agentId)?.userId;
      return userId ? (live.userRecordById?.(userId) ?? null) : null;
    },

    userById(userId) {
      return live.userRecordById?.(userId) ?? null;
    },

    agentHeardFrom(receiverId, writerId) {
      return live.agentHeardFrom?.(receiverId, writerId) ?? false;
    },

    memberHeardFrom(userId, agentId) {
      return live.memberHeardFrom?.(userId, agentId) ?? false;
    },

    roomIdForAgent(agentId: string): string | null {
      const agent = agentById(agentId);
      if (!agent) return null; // unknown agent collapses with inaccessible
      // The agent's authoritative roomId IS the global room id - no
      // index hop. Validate it still names a live room so a dangling roomId
      // collapses to inaccessible (preserving the out-of-range → null
      // contract). Guards reason over global ids; the per-recipient room
      // projection is a wire concern, never an authz one.
      // The canonical room list includes the lobby.
      return live.getRooms().some((r) => r.id === agent.roomId)
        ? agent.roomId
        : null;
    },

    userIdForUsername(username: string): string | null {
      return live.getUserByName(username)?.id ?? null;
    },

    isOfficeOwnerUserId(userId: string): boolean {
      return live.getUserById(userId)?.role === "owner";
    },

    memberRoomIds(userId: string): readonly string[] {
      return live.memberRoomIds?.(userId) ?? [];
    },

    cronjobCreatorUserId(cronjobId: string): string | null {
      const job = live.listCronjobs().find((j) => j.id === cronjobId);
      return job?.userId ?? null;
    },

    cronjobCreatorAgentId(cronjobId: string): string | null {
      const job = live.listCronjobs().find((j) => j.id === cronjobId);
      return job?.createdByAgentId ?? null;
    },

    agentSpawnerAgentId(agentId: string): string | null {
      return agentById(agentId)?.spawnedByAgentId ?? null;
    },

    appOwnerUserId(name: string): string | null {
      // Deliberately NOT wrapped in a try/catch. A corrupt app registry must
      // not degrade into "no app has an owner", which would answer 403 for
      // every app including the caller's own; the throw propagates to the
      // executor, which answers 500 registry_corrupt with the registry's
      // recovery advice - a loud failure, which is the registry's whole
      // posture (see server/app-registry.ts).
      const app = live.listApps().find((a) => a.name === name);
      // Unknown app collapses with unowned into the same null (non-leak deny).
      return app?.userId ?? null;
    },

    webhookOwnerUserId(id: string): string | null {
      // Not caught, as appOwnerUserId: a corrupt registry answers 500
      // registry_corrupt.
      return live.listWebhooks().find((w) => w.id === id)?.userId ?? null;
    },

    webhookCreatorAgentId(id: string): string | null {
      return (
        live.listWebhooks().find((w) => w.id === id)?.createdByAgentId ?? null
      );
    },

    agentManagerUserId(agentId: string): string | null {
      const agent = agentById(agentId);
      // Unknown agent collapses with unowned into the same null (non-leak deny).
      return agent?.userId ?? null;
    },

    killedAgentManagerUserId(agentId: string): string | null {
      return live.killedAgentManagerUserId(agentId);
    },

    killedAgentLastRoomId(agentId: string): string | null {
      return live.killedAgentLastRoomId(agentId);
    },

    roomExists(roomId: string): boolean {
      return live.getRooms().some((r) => r.id === roomId);
    },

    cronRunVisibleTo(identity: Identity, streamId: string): boolean {
      return live.cronRunVisibleTo(identity, streamId);
    },

    memberIsolated(userId: string): boolean {
      return live.memberIsolated(userId);
    },

    sameMemberOsUser(a: string, b: string): boolean {
      return live.sameMemberOsUser?.(a, b) ?? false;
    },
  };
}
