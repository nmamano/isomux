// The agents on disk: the roster with its rooms, the manifest, the recent
// folders and the history of removed agents.
import type { RoomPet } from "../../shared/pets.ts";
import type { RoomSkin } from "../../shared/room-skins.ts";
import type { RoomDecor } from "../../shared/room-decor.ts";
import type { AgentAccess } from "../../shared/agent-access.ts";
import type { AgentVoiceNames } from "../../shared/voice.ts";
import { join } from "path";
import { readFileSync, existsSync } from "fs";
import type {
  AgentFailure,
  AgentInfo,
  BackgroundTask,
  EffortLevel,
  KilledAgentSummary,
} from "../../shared/types.ts";
import { familyFromLegacyModel, generateRoomId } from "../../shared/types.ts";
import {
  atomicWriteFileSync,
  ISOMUX_DIR,
  LOGS_DIR,
  quarantineCorruptFile,
} from "./base.ts";

const AGENTS_FILE = join(ISOMUX_DIR, "agents.json");
const AGENT_HISTORY_FILE = join(ISOMUX_DIR, "agent-history.json");

// Persisted agent config (subset of AgentInfo + session tracking)
export interface PersistedAgent {
  id: string;
  name: string;
  desk: number;
  cwd: string;
  outfit: AgentInfo["outfit"];
  permissionMode: AgentInfo["permissionMode"];
  // Backend-specific string. Claude: ModelFamily; Codex: GPT-5 family id.
  modelFamily?: string;
  effort?: EffortLevel;
  // Engine. Missing field defaults to "claude" on load (legacy agents spawned
  // before this field was added). Fixed at spawn.
  agentType?: AgentInfo["agentType"];
  // The agent's last failure (AgentInfo.failure). Absent = none.
  failure?: AgentFailure;
  // Codex-only sandbox setting.
  codexSandbox?: AgentInfo["codexSandbox"];
  // OpenCode only: AgentInfo.officeFreeModel. Absent on every agent the
  // office did not seed on a free model.
  officeFreeModel?: string;
  lastSessionId: string | null;
  topic: string | null;
  customInstructions: string | null;
  // Identity reference for per-user env at spawn/resume time. `userId` is
  // authoritative for env lookup (via buildEnvForUserId) and identifies
  // the agent's manager, shown in the system prompt user section. Set at
  // spawn; agents.setManager and a member deletion change it. `manager` is
  // the matching display snapshot of the manager's name; it can go stale
  // across renames. Old files store it as `username` (see MANAGER_ALIAS). Both
  // null on legacy unowned agents.
  userId?: string | null;
  manager?: string | null;
  // Stable room id (matches the container Room.id). Persisted agents
  // are explicitly room-id keyed. Physical nesting under rooms stays the source
  // of truth, so this is optional and backfilled from the container on load -
  // there is no structural flatten to {rooms, agents} (deferred/not
  // required).
  roomId?: string;
  // Privileged-token flag (default false). Stamped into the agent's bearer
  // token at mint time so it carries its spawning user's room-scoped operator
  // capabilities. Absent on agents persisted before this field landed; read
  // sites coerce a missing value with `?? false`, so there is NO migration
  // backfill (which keeps the saveAgents→loadAgents round-trip lossless - see
  // migratePersistedAgent).
  // Who spawned the agent and the root of its spawn tree (AgentInfo).
  spawnedByAgentId?: string;
  spawnRootAgentId?: string;
  privileged?: boolean;
  // The access slider stop (AgentInfo). Absent on agents saved before the
  // slider: privileged decides (agentAccessOf). A pack an older version saved
  // beside it is not read: the stop decides the token limits.
  access?: AgentAccess;
  // Automatic handoff switch. Written only when off; absent reads as true.
  autoHandoff?: boolean;
  // Its token trigger. Written only off the default; absent reads as
  // AUTO_HANDOFF_DEFAULT_TOKENS.
  autoHandoffTokens?: number;
  // The agent's own voice (AgentInfo.voiceNames). Written only with a name.
  voiceNames?: AgentVoiceNames;
  // The pending resume after a usage limit, epoch ms (server/limit-resume.ts).
  // Absent when none is pending.
  limitResumeAt?: number;
  // ManagedAgent.heardFrom. Absent when empty.
  heardFrom?: string[];
  // ManagedAgent.heardFromMembers (user ids). Absent when empty.
  heardFromMembers?: string[];
  // Background work the next wake must name as ended: the live list at the
  // last save, or the list a release, a backend's death or a restart ended.
  // Omitted when none.
  backgroundTasks?: BackgroundTask[];
  // If the process ends now, or ended just before this boot, the agent is
  // owed a wake for that list (server/restart-wake.ts). Absent for a list that
  // an idle release or a backend's death ended, and after a Stop.
  backgroundWakeOwed?: true;
  // ManagedAgent.restartWokenAt. Written only with backgroundWakeOwed.
  restartWokenAt?: number;
  // ManagedAgent.cutWork, or a cut that only the live process knows yet.
  // Absent = false.
  cutWork?: true;
  // The agent runs on the office sign-in because its member's own sign-in
  // reached its usage limit (server/provider-fallback.ts). Absent when not.
  officeFallback?: true;
}

export interface PersistedUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
  costUSD: number;
}

// MANAGER_ALIAS: before task f41c93e9 the manager snapshot was stored as
// `username`, and the releases up to task 744fa64a wrote both keys. On load a
// present `manager` key wins, even when null; otherwise `username` is used.
// The loaded record carries `manager` only. Returns false when neither key was
// present (the record is stamped manager:null).
function resolveManagerAlias(record: {
  manager?: string | null;
  username?: string | null;
}): boolean {
  const known = "manager" in record || "username" in record;
  if (!("manager" in record)) record.manager = record.username ?? null;
  delete record.username;
  return known;
}

// Migrate a persisted agent that may have the legacy `model: "claude-opus-4-6"`
// field to the current `modelFamily: "opus"` shape. Mutates in place.
function migratePersistedAgent(
  agent: PersistedAgent & { model?: string },
): void {
  // NOTE: `privileged` needs no backfill here. It's an optional field and every
  // read site coerces a missing value with `?? false`, so a legacy agent (no
  // field) already behaves as not-privileged - and NOT rewriting it keeps the
  // saveAgents->loadAgents round-trip lossless.
  if (agent.modelFamily) return;
  if (typeof agent.model === "string") {
    agent.modelFamily = familyFromLegacyModel(agent.model);
    delete agent.model;
  }
}

export interface Room {
  type?: "office" | "lobby";
  // Bootstrap retry marker, removed after the default lobby agent is present.
  defaultAgentPending?: true;
  id: string; // stable 8-char hex
  name: string; // display name
  prompt: string | null; // room-level prompt
  // The room's chosen pet, or absent/null for the default. Optional because
  // every agents.json written before the picker existed has no such key, and
  // this repo has self-hosters whose files must load unchanged.
  pet?: RoomPet | null;
  // The look the room is drawn in, or absent/null for the office look. Optional
  // for the same reason as `pet`: every agents.json written before skins
  // existed has no such key, and this repo has self-hosters whose files must
  // load unchanged.
  skin?: RoomSkin | null;
  // The decor choices on top of the skin, or absent/null for none. Optional
  // for the same reason as `skin`.
  decor?: RoomDecor | null;
  // Older releases also wrote `backRoom`, the back room setting. Load ignores
  // it: every room but the lobby has a back room (task e2fb9fa0).
  // The folder new agents in the room start in, or absent/null for "~".
  // Optional for the same reason as `pet`.
  cwd?: string | null;
  agents: PersistedAgent[];
}

export function loadAgents(): Room[] {
  const defaultRoom = (): Room => ({
    id: generateRoomId(),
    name: "Room 1",
    prompt: null,
    agents: [],
  });
  let rooms: (Room & { envFile?: string })[];
  try {
    if (!existsSync(AGENTS_FILE)) return [defaultRoom()];
    const content = readFileSync(AGENTS_FILE, "utf-8");
    const parsed = JSON.parse(content) as unknown;
    if (!Array.isArray(parsed)) throw new Error("not an array");
    if (parsed.length === 0) return [defaultRoom()];

    const first: unknown = parsed[0];

    if (
      first &&
      typeof first === "object" &&
      "name" in first &&
      "agents" in first
    ) {
      rooms = parsed as (Room & { envFile?: string })[];
    } else if (Array.isArray(first)) {
      rooms = (parsed as PersistedAgent[][]).map((agents, i) => ({
        id: generateRoomId(),
        name: `Room ${i + 1}`,
        prompt: null,
        agents,
      }));
    } else {
      rooms = [
        {
          id: generateRoomId(),
          name: "Room 1",
          prompt: null,
          agents: parsed as PersistedAgent[],
        },
      ];
    }
  } catch (err) {
    // The boot runs on the default room and its first save replaces the
    // file, so move the unreadable bytes aside first.
    quarantineCorruptFile(AGENTS_FILE, err);
    return [defaultRoom()];
  }

  // Migrate each room: fill in missing id / prompt; drop legacy envFile.
  const existingIds: string[] = rooms
    .map((r) => r.id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  let strippedRoomEnv = 0;
  let migratedAgents = 0;
  let backfilledRoomIds = 0;
  for (const room of rooms) {
    if (typeof room.id !== "string" || room.id.length === 0) {
      room.id = generateRoomId(existingIds);
      existingIds.push(room.id);
    }
    if (typeof room.prompt !== "string") room.prompt = null;
    if (typeof room.envFile === "string" && room.envFile) {
      console.log(
        `[migration] room "${room.name}" had envFile=${room.envFile} (now removed; add its variables on the Integrations page if you still want them applied)`,
      );
      strippedRoomEnv++;
    }
    delete room.envFile;
    for (const agent of room.agents) {
      migratePersistedAgent(agent);
      // Stamp the stable roomId from the container room so each
      // persisted agent is explicitly room-id keyed. Physical nesting stays the
      // source of truth: backfill when missing, and on the (defensive) mismatch
      // case prefer the container and log.
      if (typeof agent.roomId !== "string" || agent.roomId.length === 0) {
        agent.roomId = room.id;
        backfilledRoomIds++;
      } else if (agent.roomId !== room.id) {
        console.log(
          `[migration] agent ${agent.id} roomId ${agent.roomId} != container room ${room.id}; using container`,
        );
        agent.roomId = room.id;
        backfilledRoomIds++;
      }
      // Stamp manager: null on legacy agents that pre-date the user/device split.
      if (!resolveManagerAlias(agent)) migratedAgents++;
      // userId resolution from the legacy manager snapshot lives in
      // agent-manager.ts (which can statically import users.ts without
      // creating a cycle with persistence.ts). loadAgents() leaves the
      // field unset; restoreAgents() (server/agent-restore.ts) fills it.
    }
  }
  if (migratedAgents > 0) {
    console.log(
      `[migration] migrated ${migratedAgents} agents to unowned (manager:null); spawn new agents to apply per-user env`,
    );
  }
  if (strippedRoomEnv > 0) {
    console.log(
      `[migration] stripped envFile from ${strippedRoomEnv} room(s); env is now per-user`,
    );
  }
  if (backfilledRoomIds > 0) {
    console.log(
      `[migration] stamped roomId on ${backfilledRoomIds} persisted agent(s) from their container room`,
    );
  }
  return rooms;
}

// False when the write failed (logged).
export function saveAgents(rooms: Room[]): boolean {
  try {
    atomicWriteFileSync(AGENTS_FILE, JSON.stringify(rooms, null, 2));
    return true;
  } catch (err) {
    console.error("Failed to save agents:", err);
    return false;
  }
}

// Agent manifest for discovery by other agents. The same manifest is served
// over HTTP as GET /agents (see server/isomux-office.ts); buildManifest is the single
// source of the entry shape so the file and the endpoint can't drift.
const MANIFEST_FILE = join(ISOMUX_DIR, "agents-summary.json");

export interface ManifestAgentInput {
  id: string;
  name: string;
  desk: number;
  // 0-based ordinary room index, or null for a lobby agent (roomName is
  // "Lobby").
  room: number | null;
  roomName: string;
  // Stable room id - the value memory scopeIds and room-targeting routes
  // expect (the 1-based `room` number is display-only).
  roomId: string;
  topic: string | null;
  cwd: string;
  modelFamily: string;
  model: string;
  effort: EffortLevel;
  permissionMode: AgentInfo["permissionMode"];
  sandbox: AgentInfo["codexSandbox"] | null;
  manager: string | null;
}

export function buildManifest(agents: ManifestAgentInput[]) {
  return agents.map((a) => ({
    id: a.id,
    name: a.name,
    desk: a.desk,
    room: a.room === null ? null : a.room + 1, // 1-based for human readability
    roomName: a.roomName,
    roomId: a.roomId,
    topic: a.topic,
    cwd: a.cwd,
    modelFamily: a.modelFamily,
    model: a.model,
    effort: a.effort,
    permissionMode: a.permissionMode,
    sandbox: a.sandbox,
    manager: a.manager,
    logDir: join(LOGS_DIR, a.id),
  }));
}

// The killed-roster analogue, served as GET /agents?killed=1.
// Never written to a file - a killed agent is not something a file-based reader
// polls - but it lives here so `logDir` is derived in exactly one place. The
// KilledAgentSummary fields pass through untouched; logDir is the addition that
// makes the id actionable (it is where the transcripts the log route serves are).
export function buildKilledManifest(killed: readonly KilledAgentSummary[]) {
  return killed.map((k) => ({ ...k, logDir: join(LOGS_DIR, k.id) }));
}

export function writeManifest(agents: ManifestAgentInput[]) {
  try {
    atomicWriteFileSync(
      MANIFEST_FILE,
      JSON.stringify(buildManifest(agents), null, 2),
    );
  } catch (err) {
    console.error("Failed to write manifest:", err);
  }
}

const RECENT_CWDS_FILE = join(ISOMUX_DIR, "recent-cwds.json");
const MAX_RECENT_CWDS = 20;

export function loadRecentCwds(): string[] {
  try {
    if (!existsSync(RECENT_CWDS_FILE)) return [];
    return JSON.parse(readFileSync(RECENT_CWDS_FILE, "utf-8")) as string[];
  } catch {
    return [];
  }
}

export function saveRecentCwd(cwd: string) {
  try {
    const recent = loadRecentCwds().filter((c) => c !== cwd);
    recent.unshift(cwd);
    atomicWriteFileSync(
      RECENT_CWDS_FILE,
      JSON.stringify(recent.slice(0, MAX_RECENT_CWDS), null, 2),
    );
  } catch (err) {
    console.error("Failed to save recent cwd:", err);
  }
}

// Per-agent last-known snapshot. Entries are never removed.
// Consumers: /isomux-usage (attribution) and the spawn menu's revive chips
// (config rehydration). `killedAt: null` means currently-alive (or legacy
// pre-revive entry); revive-payload fields are optional for backward
// compat with the existing on-disk file.
export interface AgentHistoryEntry {
  name: string;
  lastRoomId: string;
  lastRoomName: string;
  killedAt?: number | null;
  cwd?: string;
  outfit?: AgentInfo["outfit"];
  permissionMode?: AgentInfo["permissionMode"];
  modelFamily?: string;
  effort?: EffortLevel;
  agentType?: AgentInfo["agentType"];
  codexSandbox?: AgentInfo["codexSandbox"];
  // AgentInfo.officeFreeModel, so a revived agent keeps it.
  officeFreeModel?: string;
  lastSessionId?: string | null;
  topic?: string | null;
  customInstructions?: string | null;
  userId?: string | null;
  // Old files store it as `username` (MANAGER_ALIAS).
  manager?: string | null;
  // Privileged-token flag, snapshotted so a killed agent revives with the
  // same privilege it had. Absent ⇒ false (legacy/normal agents).
  privileged?: boolean;
  // The access slider stop, snapshotted like privileged.
  access?: AgentAccess;
  // AgentInfo's spawn-tree fields, snapshotted so a revived agent keeps them.
  spawnedByAgentId?: string;
  spawnRootAgentId?: string;
  // Automatic handoff switch, snapshotted like privileged. Absent ⇒ on.
  autoHandoff?: boolean;
  // Its token trigger, snapshotted the same way. Absent ⇒ the default.
  autoHandoffTokens?: number;
  // AgentInfo.voiceNames, so a revived agent keeps its voice.
  voiceNames?: AgentVoiceNames;
  // Resume-after-usage-limit switch, snapshotted like autoHandoff. Absent ⇒ on.
  limitResume?: boolean;
}
export type AgentHistory = Record<string, AgentHistoryEntry>;

export function loadAgentHistory(): AgentHistory {
  try {
    if (!existsSync(AGENT_HISTORY_FILE)) return {};
    const history = JSON.parse(
      readFileSync(AGENT_HISTORY_FILE, "utf-8"),
    ) as AgentHistory;
    for (const entry of Object.values(history)) resolveManagerAlias(entry);
    return history;
  } catch {
    return {};
  }
}

export function saveAgentHistory(history: AgentHistory) {
  try {
    atomicWriteFileSync(AGENT_HISTORY_FILE, JSON.stringify(history, null, 2));
  } catch (err) {
    console.error("Failed to save agent history:", err);
  }
}
