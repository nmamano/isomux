import type { AgentSystemPromptPreviewReq } from "../../../shared/contract-shapes.ts";
import {
  AGENT_ACCESS_STOPS,
  FOLDER_NOT_ALLOWED,
  packNotAccepted,
  parseAgentAccessGrant,
  type AgentAccessGrant,
} from "../../../shared/agent-access.ts";
import {
  isFolderFailureCode,
  packSetAllowed,
  type FolderFailure,
} from "../../policy/folders.ts";
// Agent-lifecycle resource handlers. The agent
// spawn/kill/revive/abort/edit + move/swap-desks/topic mutation surface on the
// unified REST surface (every op caps `agent:manage`; spawn and kill also take
// `agent:spawn`, every agent's).
//
// Strangler EXPAND+CUT: 3a/3b declared these rows in table.ts but NEVER built a
// handler - the agent lifecycle stayed WS-only. These handlers replace the
// deleted WS cases.
//   - 7a: the FIRE-AND-FORGET mutations
//     (kill/abort/move/swapDesks/setTopic/regenerateTopic).
//   - 7b: the RESPONSE-DRIVEN trio (spawn/revive/update) + the
//     reviveLastRoomAccess precondition (enforced in the index seam).
//
// TOKEN LIFECYCLE IS CORE-OWNED: agent-manager mints on spawn/revive and revokes
// on kill / revive-rollback, so these handlers NEVER touch tokens - they
// delegate to the same cores the deleted WS cases called. The agent wire shape
// (AgentInfo) carries no token, so an { agent } response cannot leak it.
//
// COMPOUND effects (validateCwd / saveRecentCwd / spawn null-disambiguation)
// live in the injected AgentsDeps closures (the index seam), not here - the
// access/invites/rooms EMIT-IN-DEP pattern. These handlers stay contract-shaped:
// parse the body, call the dep, map the outcome to an envelope.
//
// ACL is the declared guards (table.ts): agentParam(:id) resolves an agent to
// its room and checks access, so a NON-EXISTENT or INACCESSIBLE agent both
// collapse to the guard's uniform 403 (no existence oracle) - matching the WS
// cases' silent agentVisibleForSession break. move requires BOTH source-agent
// and target-room access; swapDesks requires room access.
//
// LEAF over the executor + the injected AgentsDeps.

import {
  ok,
  created,
  noContent,
  fail,
  decisionRefusal,
  type RouteHandler,
} from "../executor.ts";
import {
  instructionsConflict,
  instructionsRes,
  parseInstructionsWrite,
  refuseOldFields,
} from "./instructions.ts";
import { identityHasCapability, type Identity } from "../../identity/index.ts";
import {
  childSpawnTree,
  SPAWN_EXCEEDS_AGENT,
  SPAWN_LIMIT,
} from "../../spawn-agent-limits.ts";
import { spawnerFullReach, type SpawnLimitAgent } from "../../policy/spawns.ts";
import type { AbortResult } from "../../internal-types.ts";
import {
  NEW_AGENT_PERMISSION_MODE,
  type AgentInfo,
} from "../../../shared/types.ts";
import {
  roomSlotCount,
  isValidDesk,
  hasBackRoom,
  BACK_ROOM_FULL_MESSAGE,
} from "../../../shared/desks.ts";

type DeskRoom = Pick<
  import("../../../shared/types.ts").RoomWire,
  "type" | "cwd"
>;

// A desk outside the room's grid names no slot to draw the agent at, so both
// spawn and revive reject it here rather than letting it reach the core. Spawn
// used to create a real but unrenderable agent that broke the
// office view for the whole room; revive reported it as an occupied desk).
const deskRangeMessage = (room?: DeskRoom) =>
  hasBackRoom(room)
    ? `desk must be a whole number from 0 to ${roomSlotCount(room) - 1}, or null for the back room`
    : `desk must be a whole number from 0 to ${roomSlotCount(room) - 1}`;

// The desk field of spawn, move and revive: absent, null (the back room) or a
// front desk number. Back seats are always assigned by the server, so a
// number outside the front grid - including a back seat number - is refused,
// and so is null for the lobby. An unknown room passes, so the core answers
// 404.
function deskField(
  value: unknown,
  room: DeskRoom | undefined,
): { ok: true; desk: number | null | undefined } | { ok: false } {
  if (value === undefined) return { ok: true, desk: undefined };
  if (value === null) {
    if (room?.type === "lobby") return { ok: false };
    return { ok: true, desk: null };
  }
  if (typeof value === "number" && isValidDesk(value, room))
    return { ok: true, desk: value };
  return { ok: false };
}

// The answer for a desk field deskField refused.
function deskFieldFailure(room: DeskRoom | undefined) {
  return fail(422, "invalid_desk", deskRangeMessage(room));
}
import { AGENT_TEMPLATES } from "../../../shared/agent-templates.ts";
import {
  AUTO_HANDOFF_TOKENS_MAX,
  AUTO_HANDOFF_TOKENS_MIN,
} from "../../../shared/auto-handoff.ts";
import {
  spawnedAgentMode,
  validateCodexSandbox,
  validatePermissionMode,
} from "../../agent-validators.ts";
import {
  isVoiceNameOf,
  isVoiceProvider,
  VOICE_NAMES,
  VOICE_PROVIDERS,
} from "../../../shared/voice.ts";
import type {
  SpawnReq,
  AgentEdit,
  EditAgentReq,
  ReviveReq,
} from "../../../shared/contract-shapes.ts";
import {
  AGENTS_CANNOT_MOVE_DOWN,
  PACK_SETS_NO_FOLDER,
} from "../../identity/agent-fit.ts";
import { resolveAgentCwd } from "../../agent-folder.ts";
import {
  isHostMoveRefusal,
  type ManagerTransferResult,
} from "../../agent-host-move.ts";
import { agentHostChanging } from "../../agent-host-work.ts";

// Discriminated results for the response-driven trio: the index closures own the
// compound logic (validateCwd / saveRecentCwd / spawn null-disambiguation) and
// return a `reason` the handler maps to a status + stable error code. spawn/edit
// codes drive the EditAgentDialog field routing (name_taken -> name field).
// A policy core failure of the folder rules carries its code
// (server/policy/folders.ts): the route answers a 500 with no message.
export interface AccessRefusal {
  refused:
    | "engine_below_standard"
    | typeof FOLDER_NOT_ALLOWED
    | FolderFailure["failure"];
  message: string;
}

export type SpawnResult =
  | { ok: true; agent: AgentInfo }
  | {
      ok: false;
      reason:
        | "invalid_cwd"
        | "name_taken"
        | "no_free_desk"
        | "back_room_full"
        | "room_not_found"
        | "invalid_model_family"
        | "invalid_effort"
        | typeof SPAWN_EXCEEDS_AGENT
        | typeof SPAWN_LIMIT
        | typeof FOLDER_NOT_ALLOWED
        | FolderFailure["failure"]
        | "engine_below_standard"
        | "spawn_failed";
      message: string;
      // With SPAWN_LIMIT: seconds until the tree may spawn again.
      retryAfterSec?: number;
    };
export type EditResult =
  | { ok: true; agent: AgentInfo }
  | {
      ok: false;
      reason:
        | "invalid_cwd"
        | "agent_not_found"
        | "invalid_model_family"
        | "invalid_effort"
        | "engine_below_standard"
        | typeof FOLDER_NOT_ALLOWED
        | FolderFailure["failure"]
        | "edit_failed";
      message: string;
    }
  // The customInstructions blob changed since the caller's read: carries the
  // CURRENT version so the caller can re-read and
  // retry. Mapped to 409 version_conflict.
  | { ok: false; reason: "version_conflict"; version: string }
  // A move to another host started while the edit's folder or engine was
  // checked: nothing changed. HTTP 409.
  | { ok: false; reason: "move_in_progress" };
// revive delegates to the core, which already returns this discriminated shape.
export type ReviveResult =
  | { ok: true; agent: AgentInfo }
  | {
      ok: false;
      error: string;
      field?:
        | "name"
        | "desk"
        | "room"
        | "back_room"
        | "room_full"
        | "ceiling"
        | "folder"
        | FolderFailure["failure"];
    };

export type KillResult = { ok: true };

export interface AgentsDeps {
  roomForDesks?(roomId: string): DeskRoom | undefined;
  // Despawns a live agent (core revokes its token). No-op safe: the agentParam
  // guard already gated existence + access, so a stale id is a harmless no-op.
  kill(agentId: string): Promise<KillResult>;
  // Stops whatever the agent is doing: cancels the in-flight turn, and denies
  // a permission prompt it is parked on. Returns the outcome rather than void:
  // an agent with no turn and no prompt has nothing to stop,
  // and reporting that as success told operators the opposite of the truth.
  // byAgent: an agent token asked, so the steer rate limit and the target's
  // stop notice apply.
  abort(agentId: string, opts: { byAgent: boolean }): Promise<AbortResult>;
  // Moves an agent to targetRoomId. Returns the moved AgentInfo (or, for a
  // same-room request, the unchanged agent - an idempotent no-op). A failure is
  // DISCRIMINATED so the handler maps it to the right status, never a false
  // not-found: the guards already proved the source agent and target room are
  // accessible, so a bare "did not apply" means a FULL target room (-> 409), an
  // ABSENT target room (reachable only by an owner, whose rule-based access
  // passes bodyRoom for any id -> 404 room_not_found), or a vanished agent
  // (post-guard race -> 404 agent_not_found).
  // desk: a front desk, null for a back seat, or omitted to keep the area.
  move(
    agentId: string,
    targetRoomId: string,
    desk?: number | null,
  ):
    | { ok: true; agent: AgentInfo }
    | {
        ok: false;
        reason:
          | "no_free_desk"
          | "back_room_full"
          | "desk_taken"
          | "room_not_found"
          | "agent_not_found"
          // The folder rules made no choice: a 500.
          | FolderFailure["failure"];
      }
    // The agent shares its room's folder with an agent at the folder or web
    // stop (server/agent-folder-rules.ts).
    | { ok: false; reason: typeof FOLDER_NOT_ALLOWED; message: string };
  swapDesks(roomId: string, deskA: number, deskB: number): void;
  setTopic(agentId: string, topic: string): void;
  // Fire-and-forget: regenerates the topic from the conversation.
  regenerateTopic(agentId: string): void;

  // Token-derived attribution (createdBy/username from identity, NEVER the body),
  // so a spawning user can't be spoofed; spawn reads userId off the identity too.
  attributionFor(identity: Identity): {
    createdBy: string;
    username: string | undefined;
  };
  // Validates cwd (-> invalid_cwd) and modelFamily-vs-agentType fit
  // (-> invalid_model_family), saves the recent-cwd list, spawns (the core
  // MINTS the agent token), and disambiguates a null return (duplicate name ->
  // name_taken; unknown target room, reachable only by an owner whose
  // rule-based bodyRoom access passes any id -> room_not_found; else the
  // target room is full -> no_free_desk).
  spawn(input: {
    name: string;
    cwd: string;
    roomId: string;
    desk: number | null | undefined;
    permissionMode?: AgentInfo["permissionMode"];
    profileKey?: string;
    customInstructions?: string;
    outfit?: AgentInfo["outfit"];
    modelFamily?: string;
    model?: string;
    effort?: AgentInfo["effort"];
    agentType?: AgentInfo["agentType"];
    codexSandbox?: AgentInfo["codexSandbox"];
    // The new agent's stop below standard. Absent: standard.
    grant?: AgentAccessGrant;
    username: string | undefined;
    userId: string | null;
    // When an agent spawns: the new agent's spawn tree, whose spawn rate
    // is checked (-> spawn_limit), and for an agent without
    // agent:manage below full reach the spawner, whose mode and folder the
    // resolved child may not exceed (-> spawn_exceeds_agent).
    spawner?: {
      spawnedByAgentId: string;
      spawnRootAgentId: string;
      limits?: SpawnLimitAgent;
    };
  }): Promise<SpawnResult>;
  // Revives a killed agent (the core RE-MINTS its token; revokes on rollback).
  // The target-room + lastRoomId ACL is enforced upstream (bodyRoom guard +
  // reviveLastRoomAccess precondition), so this just delegates to the core.
  revive(
    agentId: string,
    roomId: string,
    desk: number | null | undefined,
  ): Promise<ReviveResult>;
  // Validates cwd when present (-> invalid_cwd) and a present modelFamily
  // against the agentType the edit lands on (-> invalid_model_family), applies
  // the edit, returns the updated agent. A no-op edit (no effective change)
  // still returns the current agent (200), never a failure.
  // changedBy: the caller's display name, for the agent's settings notice.
  edit(
    agentId: string,
    changes: AgentEdit,
    changedBy: string,
  ): Promise<EditResult>;
  // Toggles the agent's privileged flag: persists it, re-mints the bearer token
  // with the new capability set, and session-swaps a LIVE agent onto it (see
  // agent-manager.setPrivileged). Authorization (a USER with room access, never
  // an agent) is the route guard's job; this just applies the mutation. Returns
  // the updated agent, or null for a killed/unknown agent (the guard already
  // rejects those -> defensive 404). "below_standard": the agent is at a stop
  // below Standard, where only agents.setAccess moves it.
  setPrivileged(
    agentId: string,
    privileged: boolean,
  ): Promise<AgentInfo | null | "below_standard">;
  // Moves the agent to a stop on the access slider (agent-manager.setAccess).
  // Authorization is the route guard's job. Null for a killed or unknown
  // agent; a refusal (422) when its engine cannot run the stop yet or its
  // folder breaks the folder rules.
  setAccess(
    agentId: string,
    grant: AgentAccessGrant,
  ): Promise<AgentInfo | null | AccessRefusal>;
  // Gives the agent a new manager (task 6a9deaba): the agent's fields and
  // token, a fresh conversation, and the apps, schedules and webhooks it made.
  // Authorization (an office owner by cookie session) is the route guard's
  // job. changedBy: the caller's display name, for the chat line. Null for a
  // killed or unknown agent; "unknown_member" when no member has that id;
  // a refusal or failure of the move when the member's agents run as
  // another OS user (agent-host-move.ts).
  setManager(
    agentId: string,
    userId: string,
    changedBy: string,
  ): Promise<ManagerTransferResult>;
  // Live AgentInfo lookup for the instructions read. The
  // agentParam guard already gated existence + room access, so a miss here is
  // a post-guard race (-> defensive 404).
  getAgent(agentId: string): AgentInfo | undefined;
  // The caller decides whether the manager's special instructions and member
  // memory show (hidesManagerData).
  systemPrompt(agentId: string, caller: Identity): string | undefined;
  previewSystemPrompt(
    input: AgentSystemPromptPreviewReq,
    identity: {
      username: string | undefined;
      userId: string | null;
    },
    caller: Identity,
  ): string | undefined;
}

// Reject a present-but-wrong-typed optional agent field at the boundary, so
// malformed input is a 422 contract error rather than a 500 from a string path
// (trim / resolveCwd) or wire corruption from a non-string stored verbatim. null
// and undefined are tolerated (falsy: the cores' `if (changes.x)` guards skip
// them, and EditAgentReq permits null for instructions). Shared by spawn +
// update (the two write paths carrying these fields).
function malformedAgentFields(b: Record<string, unknown>): boolean {
  const badStr = (v: unknown) =>
    v !== undefined && v !== null && typeof v !== "string";
  if (
    badStr(b.name) ||
    badStr(b.cwd) ||
    badStr(b.instructions) ||
    badStr(b.instructionsVersion) ||
    badStr(b.modelFamily) ||
    badStr(b.model) ||
    badStr(b.effort) ||
    badStr(b.permissionMode) ||
    badStr(b.codexSandbox) ||
    badStr(b.agentType) ||
    (b.autoHandoff !== undefined &&
      b.autoHandoff !== null &&
      typeof b.autoHandoff !== "boolean") ||
    (b.autoHandoffTokens !== undefined &&
      b.autoHandoffTokens !== null &&
      !(
        Number.isInteger(b.autoHandoffTokens) &&
        (b.autoHandoffTokens as number) >= AUTO_HANDOFF_TOKENS_MIN &&
        (b.autoHandoffTokens as number) <= AUTO_HANDOFF_TOKENS_MAX
      ))
  ) {
    return true;
  }
  // outfit is an AgentOutfit object; tolerate its inner shape but reject a
  // non-object (number / string / array) the core would store verbatim.
  return (
    b.outfit !== undefined &&
    b.outfit !== null &&
    (typeof b.outfit !== "object" || Array.isArray(b.outfit))
  );
}

// The refusal of an edit's voiceNames, or null when each provider's value is
// null or one of its names.
function agentVoiceRefusal(value: unknown) {
  if (value === undefined) return null;
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return fail(
      422,
      "invalid_request",
      "voiceNames must be an object with a voice, or null, for each provider to change",
    );
  const names = Object.entries(value);
  const unknown = names.find(([provider]) => !isVoiceProvider(provider));
  if (unknown)
    return fail(
      422,
      "invalid_request",
      `voiceNames takes these providers: ${VOICE_PROVIDERS.join(", ")}`,
    );
  for (const [provider, name] of names)
    if (
      isVoiceProvider(provider) &&
      name !== null &&
      !isVoiceNameOf(provider, name)
    )
      return fail(
        422,
        "invalid_voice",
        `voiceNames.${provider} must be null or one of: ${VOICE_NAMES[provider].join(", ")}`,
      );
  return null;
}

// The fields of an edit that go to the core under their wire names.
const EDIT_FIELDS = Object.keys({
  name: true,
  cwd: true,
  outfit: true,
  modelFamily: true,
  permissionMode: true,
  codexSandbox: true,
  autoHandoff: true,
  autoHandoffTokens: true,
  voiceNames: true,
  agentType: true,
  effort: true,
  model: true,
} satisfies Record<
  Exclude<keyof EditAgentReq, "instructions" | "instructionsVersion">,
  true
>);

const NO_FOLDER_MESSAGE =
  "Your permission pack does not let you set a folder. Your agents work in their room's folder.";

// While the agent moves to another OS user, by its own move or with its
// manager (agent-host-work.ts), what would change the files or the setup the
// move planned is refused.
function movingRefusal(deps: Pick<AgentsDeps, "getAgent">, agentId: string) {
  return agentHostChanging(agentId, deps.getAgent(agentId)?.userId)
    ? movingFailure()
    : null;
}

function movingFailure() {
  return fail(
    409,
    "move_in_progress",
    "This agent is getting a new manager or OS user. Try again when that has ended.",
  );
}

export function agentsHandlers(deps: AgentsDeps): Record<string, RouteHandler> {
  return {
    "agents.kill": async (ctx) => {
      const moving = movingRefusal(deps, ctx.params.id);
      if (moving) return moving;
      await deps.kill(ctx.params.id);
      return noContent();
    },

    "agents.abort": async (ctx) => {
      const r = await deps.abort(ctx.params.id, {
        byAgent: ctx.identity.scope === "agent",
      });
      if (!r.ok) return fail(r.status, r.code, r.message);
      return noContent();
    },

    // Sanctioned read of the agent's instructions + version token: the read
    // half of the read-then-write flow the version guard expects.
    // Authorization is the route's `authenticated` + agentParam guard (every
    // agent with room access may read - see table.ts); this just projects the
    // text off the live agent.
    "agents.readInstructions": (ctx) => {
      const agent = deps.getAgent(ctx.params.id);
      // agentParam proved the agent existed; a miss here is a post-guard race.
      if (!agent) return fail(404, "agent_not_found", "Agent not found");
      return ok(instructionsRes(agent.customInstructions));
    },

    // The write half: the same edit core as agents.update, with the text alone.
    // The core skips an undefined text, so a clear goes in as "".
    "agents.setInstructions": async (ctx) => {
      const input = parseInstructionsWrite(ctx.body);
      if (!input.ok) return input.result;
      const r = await deps.edit(
        ctx.params.id,
        {
          customInstructions: input.instructions ?? "",
          customInstructionsVersion: input.version,
        },
        deps.attributionFor(ctx.identity).createdBy,
      );
      if (r.ok) return ok(instructionsRes(r.agent.customInstructions));
      if (r.reason === "version_conflict")
        return instructionsConflict(r.version);
      if (r.reason === "move_in_progress") return movingFailure();
      return fail(
        r.reason === "agent_not_found" ? 404 : 400,
        r.reason,
        r.message,
      );
    },

    "agents.readSystemPrompt": (ctx) => {
      const prompt = deps.systemPrompt(ctx.params.id, ctx.identity);
      if (prompt === undefined)
        return fail(404, "agent_not_found", "Agent not found");
      return ok({ prompt });
    },

    "agents.previewSystemPrompt": (ctx) => {
      const old = refuseOldFields(ctx.body, {
        customInstructions: "instructions",
      });
      if (old) return old;
      const b = (ctx.body ?? {}) as Partial<AgentSystemPromptPreviewReq>;
      if (
        typeof b.roomId !== "string" ||
        !b.roomId ||
        typeof b.name !== "string" ||
        !b.name.trim() ||
        typeof b.instructions !== "string" ||
        typeof b.privileged !== "boolean" ||
        (b.access !== undefined &&
          !(AGENT_ACCESS_STOPS as readonly unknown[]).includes(b.access)) ||
        !["claude", "codex", "opencode"].includes(b.agentType ?? "") ||
        (b.agentId !== undefined && typeof b.agentId !== "string") ||
        (b.memory !== undefined && typeof b.memory !== "string") ||
        // A mode or sandbox the engine does not have.
        (b.permissionMode !== undefined &&
          validatePermissionMode(b.agentType!, b.permissionMode) !==
            b.permissionMode) ||
        (b.codexSandbox !== undefined &&
          validateCodexSandbox(b.codexSandbox) !== b.codexSandbox)
      ) {
        return fail(422, "invalid_request", "Malformed prompt preview");
      }
      // The room guard grants access to roomId. An existing agent must belong
      // to that same room; an arbitrary id must never expose another room's prompt.
      if (b.agentId !== undefined) {
        const agent = deps.getAgent(b.agentId);
        if (!agent || agent.roomId !== b.roomId)
          return fail(403, "forbidden", "Agent is not in this room");
      }
      const { username } = deps.attributionFor(ctx.identity);
      const prompt = deps.previewSystemPrompt(
        b as AgentSystemPromptPreviewReq,
        {
          username,
          userId: ctx.identity.userId,
        },
        ctx.identity,
      );
      return prompt === undefined
        ? fail(404, "room_not_found", "Room not found")
        : ok({ prompt });
    },

    "agents.move": (ctx) => {
      // The bodyRoom("targetRoomId") guard already resolved targetRoomId to an
      // accessible room (for an owner, accessible-by-rule even if absent), so it
      // is a present non-empty string here.
      const b = (ctx.body ?? {}) as {
        targetRoomId?: unknown;
        desk?: unknown;
      };
      const targetRoomId =
        typeof b.targetRoomId === "string" ? b.targetRoomId : "";
      const room = deps.roomForDesks?.(targetRoomId);
      const desk = deskField(b.desk, room);
      if (!desk.ok) return deskFieldFailure(room);
      const r = deps.move(ctx.params.id, targetRoomId, desk.desk);
      if (r.ok) return ok({ agent: r.agent }); // includes the same-place no-op
      if (r.reason === "no_free_desk") {
        return fail(409, "no_free_desk", "The target room has no free desks.");
      }
      if (r.reason === "back_room_full") {
        return fail(409, "back_room_full", BACK_ROOM_FULL_MESSAGE);
      }
      if (r.reason === "desk_taken") {
        return fail(409, "desk_taken", "That desk is not free.");
      }
      if (r.reason === "room_not_found") {
        return fail(404, "room_not_found", "Room not found");
      }
      if (r.reason === FOLDER_NOT_ALLOWED)
        return fail(422, FOLDER_NOT_ALLOWED, r.message);
      if (isFolderFailureCode(r.reason)) return fail(500, r.reason);
      return fail(404, "agent_not_found", "Agent not found");
    },

    "rooms.swapDesks": (ctx) => {
      // No guard validates the desk indices (roomParam only gates the room), so
      // the handler shape-checks them; the cores clamp/no-op an out-of-range or
      // occupied desk the same way the WS path did.
      const b = (ctx.body ?? {}) as { deskA?: unknown; deskB?: unknown };
      if (typeof b.deskA !== "number" || typeof b.deskB !== "number") {
        return fail(422, "invalid_desks", "deskA and deskB are required");
      }
      const room = deps.roomForDesks?.(ctx.params.roomId);
      if (!isValidDesk(b.deskA, room) || !isValidDesk(b.deskB, room))
        return fail(422, "invalid_desks", deskRangeMessage(room));
      deps.swapDesks(ctx.params.roomId, b.deskA, b.deskB);
      return noContent();
    },

    "agents.setTopic": (ctx) => {
      // A missing / non-string topic is a malformed body -> reject it. A blank
      // string clears the topic (agentManager.setTopic).
      const b = (ctx.body ?? {}) as { topic?: unknown };
      if (typeof b.topic !== "string") {
        return fail(422, "invalid_topic", "topic is required");
      }
      deps.setTopic(ctx.params.id, b.topic);
      return noContent();
    },

    "agents.regenerateTopic": (ctx) => {
      deps.regenerateTopic(ctx.params.id);
      return noContent();
    },

    "agents.spawn": async (ctx) => {
      const old = refuseOldFields(ctx.body, {
        customInstructions: "instructions",
      });
      if (old) return old;
      const b = (ctx.body ?? {}) as Partial<SpawnReq>;
      if (typeof b.name !== "string" || b.name.trim().length === 0) {
        return fail(422, "invalid_name", "name is required");
      }
      // No cwd starts the agent in the room's folder, or in "~" where the room
      // has none. A cwd that is present has to be a usable one.
      if (
        b.cwd !== undefined &&
        (typeof b.cwd !== "string" || b.cwd.length === 0)
      ) {
        return fail(422, "invalid_cwd", "cwd must be a non-empty string");
      }
      if (typeof b.roomId !== "string" || b.roomId.length === 0) {
        return fail(422, "invalid_request", "roomId is required");
      }
      // A stop below standard at spawn. Privileged keeps its own user-only
      // route. A pack is refused, not dropped: the stop alone sets the
      // token limits.
      if ("pack" in b)
        return fail(400, "invalid_request", packNotAccepted("pack"));
      let grant: AgentAccessGrant | undefined;
      if (b.access !== undefined) {
        const parsed = parseAgentAccessGrant({ access: b.access });
        if (!parsed || parsed.access === "privileged")
          return fail(
            400,
            "invalid_request",
            "access must be chat, office, folder, web or standard",
          );
        grant = parsed;
      }
      // No desk puts the agent in the back room: an agent that spawns
      // workers without a desk choice keeps the front for the agents people
      // talk to. The lobby takes its one front desk.
      const spawnRoom = deps.roomForDesks?.(b.roomId);
      const roomFolder = spawnRoom?.cwd ?? "~";
      // A member with a permission pack sets no folder: the agent works in
      // the room's folder, as stored (task 329974fe). The room folder itself,
      // as written, passes.
      // Cedar decides (folder.packSet, server/policy/folders.ts).
      const packFolder = decisionRefusal(
        packSetAllowed(!!ctx.identity.memberPack, b.cwd !== undefined, () =>
          sameAgentFolder(b.cwd as string, roomFolder, ctx.identity.userId),
        ),
        PACK_SETS_NO_FOLDER,
        NO_FOLDER_MESSAGE,
      );
      if (packFolder) return packFolder;
      const cwd = ctx.identity.memberPack ? roomFolder : (b.cwd ?? roomFolder);
      const spawnDesk = deskField(b.desk, spawnRoom);
      if (!spawnDesk.ok) return deskFieldFailure(spawnRoom);
      if (malformedAgentFields(b)) {
        return fail(422, "invalid_request", "malformed agent field");
      }
      if (
        b.profileKey !== undefined &&
        (typeof b.profileKey !== "string" ||
          !AGENT_TEMPLATES.some((profile) => profile.key === b.profileKey))
      )
        return fail(422, "invalid_request", "malformed agent field");
      // An agent that spawns an agent without naming a mode gives it the
      // new-agent mode, and a Codex child of a Codex agent in never its sandbox
      // (tasks a7bdd069, f49289bd). A mode in the request wins, and
      // a codexSandbox in the request wins over the inherited one.
      // An agent without agent:manage below full reach is limited to its own
      // reach (task eb98cff1): its child of the same engine inherits its own
      // mode and sandbox, and one of another engine gets no default, so the
      // limit refuses it until the request names a mode.
      let permissionMode = b.permissionMode;
      let codexSandbox = b.codexSandbox;
      const childType = b.agentType ?? "claude";
      const spawner =
        ctx.identity.scope === "agent" && ctx.identity.agentId
          ? deps.getAgent(ctx.identity.agentId)
          : undefined;
      const manages = identityHasCapability(ctx.identity, "agent:manage");
      // Fail closed: an agent without agent:manage spawns only from its own
      // live record, which its limits and its spawn tree come from.
      if (ctx.identity.scope === "agent" && !manages && !spawner)
        return fail(403, "forbidden");
      // spawn.limit "reach" (server/policy/spawns.ts); a failure of the
      // policy core answers 500, and nothing spawns.
      const fullReach =
        spawner !== undefined && !manages ? spawnerFullReach(spawner) : true;
      if (typeof fullReach === "object") return fail(500, fullReach.failure);
      const limited = !fullReach;
      if (
        (permissionMode === undefined || permissionMode === null) &&
        spawner &&
        Object.hasOwn(NEW_AGENT_PERMISSION_MODE, childType)
      ) {
        if (!limited) {
          const inherited = spawnedAgentMode(spawner, childType);
          permissionMode = inherited.permissionMode;
          codexSandbox = codexSandbox ?? inherited.codexSandbox;
        } else if (spawner.agentType === childType) {
          permissionMode = spawner.permissionMode;
          codexSandbox = codexSandbox ?? spawner.codexSandbox;
        }
      }
      const { username } = deps.attributionFor(ctx.identity);
      const r = await deps.spawn({
        name: b.name,
        cwd,
        roomId: b.roomId,
        // No desk is a back seat in every room but the lobby, where it is
        // its one desk.
        desk:
          spawnDesk.desk === undefined && hasBackRoom(spawnRoom)
            ? null
            : spawnDesk.desk,
        permissionMode,
        profileKey: b.profileKey,
        customInstructions: b.instructions,
        outfit: b.outfit,
        modelFamily: b.modelFamily,
        model: b.model,
        effort: b.effort,
        agentType: b.agentType,
        codexSandbox,
        ...(grant ? { grant } : {}),
        username,
        userId: ctx.identity.userId,
        ...(spawner
          ? {
              spawner: {
                ...childSpawnTree(spawner),
                ...(limited ? { limits: spawner } : {}),
              },
            }
          : {}),
      });
      if (r.ok) return created({ agent: r.agent });
      if (isFolderFailureCode(r.reason)) return fail(500, r.reason);
      const status =
        r.reason === SPAWN_EXCEEDS_AGENT
          ? 403
          : r.reason === SPAWN_LIMIT
            ? 429
            : r.reason === "invalid_cwd"
              ? 400
              : r.reason === "spawn_failed"
                ? 500
                : r.reason === "room_not_found"
                  ? 404
                  : r.reason === "invalid_model_family" ||
                      r.reason === "invalid_effort" ||
                      r.reason === FOLDER_NOT_ALLOWED ||
                      r.reason === "engine_below_standard"
                    ? 422
                    : 409;
      return fail(
        status,
        r.reason,
        r.message,
        r.retryAfterSec === undefined
          ? undefined
          : { retryAfterSec: r.retryAfterSec },
      );
    },

    "agents.revive": async (ctx) => {
      // bodyRoom("roomId") + reviveLastRoomAccess already gated room access; desk
      // is unguarded, so shape-check it.
      const b = (ctx.body ?? {}) as Partial<ReviveReq>;
      if (typeof b.roomId !== "string") {
        return fail(422, "invalid_request", "roomId is required");
      }
      // Same range check as spawn: without it an off-grid desk reached the core
      // and came back as 409 desk_taken, telling the member a desk was occupied
      // when it doesn't exist. No desk revives into the back room, or to the
      // first free front desk where the room has none.
      const reviveRoom = deps.roomForDesks?.(b.roomId);
      const reviveDesk = deskField(b.desk, reviveRoom);
      if (!reviveDesk.ok) return deskFieldFailure(reviveRoom);
      const r = await deps.revive(ctx.params.id, b.roomId, reviveDesk.desk);
      if (r.ok) return ok({ agent: r.agent });
      if (r.field !== undefined && isFolderFailureCode(r.field))
        return fail(500, r.field);
      // The revive dialog surfaces e.message; the code mirrors the field hint.
      const code =
        r.field === "name"
          ? "name_taken"
          : r.field === "desk"
            ? "desk_taken"
            : r.field === "back_room"
              ? "back_room_full"
              : r.field === "room_full"
                ? "no_free_desk"
                : r.field === "room"
                  ? "room_not_found"
                  : r.field === "ceiling"
                    ? AGENTS_CANNOT_MOVE_DOWN
                    : r.field === "folder"
                      ? FOLDER_NOT_ALLOWED
                      : "revive_failed";
      const status =
        r.field === "room" ? 404 : r.field === "folder" ? 422 : 409;
      return fail(status, code, r.error);
    },

    "agents.update": async (ctx) => {
      const old = refuseOldFields(ctx.body, {
        customInstructions: "instructions",
        customInstructionsVersion: "instructionsVersion",
      });
      if (old) return old;
      const b = (ctx.body ?? {}) as Record<string, unknown>;
      if (malformedAgentFields(b)) {
        return fail(422, "invalid_request", "malformed agent field");
      }
      const voice = agentVoiceRefusal(b.voiceNames);
      if (voice) return voice;
      // Blob-bearing writes are version-guarded: a PATCH that carries
      // instructions must echo the agent's customInstructionsVersion as
      // instructionsVersion - read off full_state / agent_updated (UI) or
      // GET /api/agents/:id/instructions (agents.readInstructions, the
      // agent-facing read). Scalar-only edits skip this entirely - no version,
      // no friction.
      if (
        b.instructions !== undefined &&
        (typeof b.instructionsVersion !== "string" ||
          b.instructionsVersion.length === 0)
      ) {
        return fail(
          400,
          "invalid_version",
          "instructionsVersion is required when instructions is present (read it via GET /api/agents/:id/instructions first)",
        );
      }
      // The core takes the stored names. No other name of the body reaches
      // it.
      const { instructions, instructionsVersion } = b as EditAgentReq;
      const changes: AgentEdit = Object.fromEntries(
        EDIT_FIELDS.filter((name) => Object.hasOwn(b, name)).map((name) => [
          name,
          b[name],
        ]),
      );
      if (changes.cwd !== undefined || changes.agentType !== undefined) {
        const moving = movingRefusal(deps, ctx.params.id);
        if (moving) return moving;
      }
      // A member with a permission pack changes no agent's folder.
      // Cedar decides (folder.packSet); an agent that is gone is not
      // compared, as before.
      const cwdChange = changes.cwd;
      const packFolder = decisionRefusal(
        packSetAllowed(
          !!ctx.identity.memberPack,
          typeof cwdChange === "string",
          () => {
            const current = deps.getAgent(ctx.params.id);
            return (
              !current ||
              sameAgentFolder(cwdChange as string, current.cwd, current.userId)
            );
          },
        ),
        PACK_SETS_NO_FOLDER,
        NO_FOLDER_MESSAGE,
      );
      if (packFolder) return packFolder;
      if (instructions !== undefined) {
        changes.customInstructions = instructions;
        changes.customInstructionsVersion = instructionsVersion;
      }
      const r = await deps.edit(
        ctx.params.id,
        changes,
        deps.attributionFor(ctx.identity).createdBy,
      );
      if (!r.ok) {
        if (r.reason === "version_conflict") {
          return fail(
            409,
            "version_conflict",
            "the agent's custom instructions changed since your read; re-read and retry",
            { version: r.version },
          );
        }
        if (r.reason === "move_in_progress") return movingFailure();
        if (isFolderFailureCode(r.reason)) return fail(500, r.reason);
        const status =
          r.reason === "invalid_cwd"
            ? 400
            : r.reason === "agent_not_found"
              ? 404
              : r.reason === "invalid_model_family" ||
                  r.reason === "invalid_effort" ||
                  r.reason === "engine_below_standard" ||
                  r.reason === FOLDER_NOT_ALLOWED
                ? 422
                : 400;
        return fail(status, r.reason, r.message);
      }
      return ok({ agent: r.agent });
    },

    "agents.setManager": async (ctx) => {
      // Gated to an office owner's reach; the heavy lifting (fields,
      // token, fresh conversation, what the agent made) is the office's.
      const b = (ctx.body ?? {}) as { userId?: unknown };
      if (typeof b.userId !== "string" || b.userId.length === 0) {
        return fail(422, "invalid_request", "userId (string) is required");
      }
      const r = await deps.setManager(
        ctx.params.id,
        b.userId,
        deps.attributionFor(ctx.identity).createdBy,
      );
      if (r === "unknown_member")
        return fail(422, "unknown_member", "No member has this id");
      if (r === "cannot_move_down")
        return fail(
          409,
          AGENTS_CANNOT_MOVE_DOWN,
          `${deps.getAgent(ctx.params.id)?.name ?? "This agent"} cannot run at the highest agent level of this member's permission pack with its engine and model. Change its engine or model first.`,
        );
      if (isHostMoveRefusal(r)) return fail(r.status, r.code, r.reason);
      if (!r) return fail(404, "agent_not_found", "Agent not found");
      return ok({ agent: r });
    },

    "agents.setPrivileged": async (ctx) => {
      const moving = movingRefusal(deps, ctx.params.id);
      if (moving) return moving;
      // The route is double-gated (agent:privilege cap + userScope guard), so by
      // here the caller is a USER with access to :id. Shape-check the body and
      // apply the toggle; the heavy lifting (re-mint + session-swap) is the core's.
      const b = (ctx.body ?? {}) as { privileged?: unknown };
      if (typeof b.privileged !== "boolean") {
        return fail(422, "invalid_request", "privileged (boolean) is required");
      }
      const agent = await deps.setPrivileged(ctx.params.id, b.privileged);
      if (!agent) return fail(404, "agent_not_found", "Agent not found");
      if (agent === "below_standard")
        return fail(
          409,
          "below_standard",
          "This agent is below Standard. Move it with PUT /api/agents/:id/access.",
        );
      return ok({ agent });
    },

    "agents.setAccess": async (ctx) => {
      // Double-gated like agents.setPrivileged. The body is {access}; a pack
      // is refused, not dropped: the stop alone sets the token limits.
      const moving = movingRefusal(deps, ctx.params.id);
      if (moving) return moving;
      const body = ctx.body;
      if (typeof body === "object" && body !== null && "pack" in body)
        return fail(422, "invalid_request", packNotAccepted("pack"));
      const grant = parseAgentAccessGrant(body);
      if (!grant)
        return fail(
          422,
          "invalid_request",
          "access must be a stop (chat, office, folder, web, standard, privileged)",
        );
      const agent = await deps.setAccess(ctx.params.id, grant);
      if (!agent) return fail(404, "agent_not_found", "Agent not found");
      if ("refused" in agent)
        return isFolderFailureCode(agent.refused)
          ? fail(500, agent.refused)
          : fail(422, agent.refused, agent.message);
      return ok({ agent });
    },
  };
}

// Whether two folders of an agent managed by `userId` are the same folder,
// each resolved for that manager (agent-folder.ts). A folder that cannot be
// resolved (a member whose OS user is not ready) compares as written; the
// spawn or edit refuses it later.
function sameAgentFolder(
  a: string,
  b: string,
  userId: string | null | undefined,
): boolean {
  try {
    return resolveAgentCwd(a, userId) === resolveAgentCwd(b, userId);
  } catch {
    return a === b;
  }
}
