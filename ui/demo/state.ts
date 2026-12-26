// What the areas of the demo share: the office, the members, who looks at it,
// and the shape of a route.
import { OfficeState, type OfficeEvent } from "../../shared/office-state.ts";
import { versionOf } from "../../shared/blob-version.ts";
import type { InstructionsReq } from "../../shared/contract-shapes.ts";
import type {
  LogEntry,
  SessionContext,
  UserRecord,
} from "../../shared/types.ts";
import { shimEmit } from "../ws.ts";
import { ApiError, type ApiMethod } from "../api.ts";

// Every instruction layer's read answer: the text and its version.
export function demoInstructions(text: string | null) {
  return { instructions: text, version: versionOf(text ?? "") };
}

// Every instruction layer's PUT, with the server's version rule. `write`
// stores the text (null clears) and returns what it stored.
export function demoInstructionsPut(
  body: unknown,
  current: string | null,
  write: (text: string | null) => string | null,
) {
  const b = (body ?? {}) as Partial<InstructionsReq>;
  if (typeof b.version !== "string" || b.version.length === 0)
    throw new ApiError(
      400,
      "invalid_version",
      "version is required (from a preceding GET of the instructions)",
    );
  if (b.instructions !== null && typeof b.instructions !== "string")
    throw new ApiError(
      422,
      "invalid_request",
      "instructions must be a string, or null to clear",
    );
  if (b.version !== versionOf(current ?? ""))
    throw new ApiError(
      409,
      "version_conflict",
      "the instructions changed since your read; re-read and retry",
      { version: versionOf(current ?? "") },
    );
  return demoInstructions(
    write(b.instructions && b.instructions.trim() ? b.instructions : null),
  );
}

export const state = new OfficeState();
export let embedMode = false;
// Another member's tokens, by lowercase username, for the owner's view.
export const DAY_MS = 24 * 60 * 60 * 1000;

// The demo's member (demo-entry signs in as them), an owner.
export const DEMO_USERNAME = "Maya";

export function setEmbedMode() {
  embedMode = true;
}

// The demo agent id for an agent name, as seedOffice makes it.
export function demoAgentIdOf(name: string): string {
  return `demo-${name.toLowerCase().replace(/\s+/g, "-")}`;
}

// An ask's agent is in the office: the embed seeds only the first room, so
// it drops the asks of the agents it leaves out.
export function demoAgentLive(entry: { agentId: string }): boolean {
  return state.getAgent(entry.agentId) !== undefined;
}

// Users: maintained as a plain in-memory map (not via OfficeState), same as
// cronjobs. The demo fakes auth - sendInitialState emits a session_context
// for Maya (owner), so the modal renders the same "real office" surfaces
// (owner account panes, Sign out, etc.) instead of the pre-auth picker.
export const users = new Map<string, UserRecord>();
export let sessionContext: SessionContext | null = null;
export function setSessionContext(context: SessionContext): void {
  sessionContext = context;
}

export function emitEvents(events: OfficeEvent[]) {
  for (const event of events) {
    switch (event.type) {
      case "agent_added":
        shimEmit({ type: "agent_added", agent: event.agent });
        // Send empty slash_commands so autocomplete initializes
        shimEmit({
          type: "slash_commands",
          agentId: event.agent.id,
          commands: [],
          skills: [],
        });
        break;
      case "agent_removed":
        shimEmit({
          type: "agent_removed",
          agentId: event.agentId,
          roomId: event.roomId,
        });
        break;
      case "agent_updated":
        shimEmit({
          type: "agent_updated",
          agentId: event.agentId,
          changes: event.changes,
        });
        break;
      case "room_created":
        shimEmit({ type: "room_created", room: event.room });
        break;
      case "room_renamed":
        shimEmit({
          type: "room_renamed",
          roomId: event.roomId,
          name: event.name,
        });
        break;
      case "room_pet_updated":
        shimEmit({
          type: "room_pet_updated",
          roomId: event.roomId,
          pet: event.pet,
        });
        break;
      case "room_skin_updated":
        shimEmit({
          type: "room_skin_updated",
          roomId: event.roomId,
          skin: event.skin,
        });
        break;
      case "room_decor_updated":
        shimEmit({
          type: "room_decor_updated",
          roomId: event.roomId,
          decor: event.decor,
        });
        break;
      case "room_cwd_updated":
        shimEmit({
          type: "room_cwd_updated",
          roomId: event.roomId,
          cwd: event.cwd,
        });
        break;
      case "room_closed":
        shimEmit({ type: "room_closed", roomId: event.roomId });
        break;
      case "room_settings_updated":
        shimEmit({
          type: "room_settings_updated",
          roomId: event.roomId,
          prompt: event.prompt,
        });
        break;
      case "office_settings_updated":
        // envFile is owner-only and never rides the all-audience event (3b.5).
        shimEmit({
          type: "office_settings_updated",
          prompt: event.prompt,
          name: event.name,
        });
        break;
      case "tasks_changed":
        // Delta, same as the live server, so the demo exercises the reducer
        // arms the office actually uses. The demo has one user with access to
        // everything, so every change is visible to it: an upsert unless the
        // task is gone.
        shimEmit(
          event.change.kind === "deleted"
            ? { type: "task_deleted", taskId: event.change.task.id }
            : { type: "task_upserted", task: event.change.task },
        );
        break;
    }
  }
}

export function makeLogEntry(
  agentId: string,
  kind: LogEntry["kind"],
  content: string,
  metadata?: Record<string, unknown>,
): LogEntry {
  return {
    id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    agentId,
    timestamp: Date.now(),
    kind,
    content,
    metadata,
  };
}

// One request to the demo's server: `route` is the method and the path
// without its query.
export interface DemoCall {
  method: ApiMethod;
  path: string;
  pathname: string;
  route: string;
  body: unknown;
}
// What a group of routes returns when the request is not one of its own. An
// arm's undefined is an answer: a route with no body.
export const NO_ROUTE = Symbol("no route");
