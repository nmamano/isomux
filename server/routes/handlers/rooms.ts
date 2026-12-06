// Room resource handlers. The room-structure
// mutation surface (opIds rooms.{create,close,rename,setInstructions}) on the
// unified REST surface, plus rooms.getSettings (the room's look) and
// rooms.readInstructions. The route table gates create with room:manage +
// authenticated, and the others with room:manage + requiresRoomAccess(:roomId).
//
// Strangler EXPAND+CUT in one slice: 3a/3b declared these routes in the table
// but never landed a handler (the rooms surface stayed WS-only). This slice
// builds the handlers AND deletes the WS cases (create_room / close_room /
// rename_room / update_room_settings) in the same change. The COMPOUND effects
// live in the injected RoomsDeps closures (in the index seam), not here - create
// applies the rule-based creator grant + projected full_state + presence; close
// strips the dead roomId from every user record + fans out user_updated/
// users_list + presence. That matches the access/invites EMIT-IN-DEP pattern and
// keeps these handlers contract-shaped, not office-runtime-shaped.
//
// NO-ORACLE / owner-diagnostic (Follow-up #6): close/rename/setSettings return
// false from the core when the room does not exist (getSettings returns null),
// which the handler renders as
// 404 "Room not found". Under rule-based access an OWNER passes the
// requiresRoomAccess guard even for an unknown id (canAccess(owner, anyId) is
// true), so the owner reaches this 404; a MEMBER without access is denied at the
// guard (403) BEFORE existence is disclosed. That owner-vs-member distinction is
// intentional and pinned by tests.
//
// LEAF over the executor + the injected RoomsDeps.

import {
  ok,
  created,
  noContent,
  fail,
  type RouteHandler,
} from "../executor.ts";
import type { RoomWire } from "../../../shared/types.ts";
import { FOLDER_NOT_ALLOWED } from "../../../shared/agent-access.ts";
import { isFolderFailure, type FolderAnswer } from "../../policy/folders.ts";
import {
  PACK_CREATES_NO_ROOM,
  PACK_SETS_NO_FOLDER,
} from "../../identity/agent-fit.ts";
import { parseRoomPet, type RoomPet } from "../../../shared/pets.ts";
import { parseRoomSkin, type RoomSkin } from "../../../shared/room-skins.ts";
import {
  parseRoomDecorPatch,
  type RoomDecor,
  type RoomDecorPatch,
} from "../../../shared/room-decor.ts";
import {
  instructionsConflict,
  instructionsRes,
  parseInstructionsWrite,
} from "./instructions.ts";
import { isAbsolute } from "path";

export interface RoomsDeps {
  // Creates a room, applies the rule-based creator grant (a member creator
  // self-grants + receives a projected full_state; owners reach it by rule),
  // refreshes presence, and returns the created room's wire shape. `name` absent
  // defaults the room name in the core.
  create(input: {
    name?: string;
    skin?: RoomSkin | null;
    creatorUserId: string | null;
  }): {
    room: RoomWire;
  };
  // Closes a room, strips the dead roomId from every user's allowedRooms/
  // notifRooms (user_updated per touched + users_list), and refreshes presence.
  // Returns false if the room does not exist (→ 404).
  close(roomId: string): boolean;
  // Renames a room. Returns false if the room does not exist (→ 404).
  rename(roomId: string, name: string): boolean;
  // Sets a room's pet; null clears it back to the default. Returns false if the
  // room does not exist (→ 404).
  setPet(roomId: string, pet: RoomPet | null): boolean;
  // Whether the room at this id takes a skin at all. Read BEFORE any value is
  // validated, so the lobby answers the same way whatever the body carries; an
  // unknown room answers "unknown" and the request runs its normal course, so
  // this never becomes an existence oracle.
  takesSkin(roomId: string): "yes" | "no" | "unknown";
  // Sets a room's skin; null clears it back to the office look. Reports which
  // of the two refusals happened, because they are different answers: an
  // unknown room is a 404, and the lobby - which draws its own scene and takes
  // no skin - is a 422.
  setSkin(
    roomId: string,
    skin: RoomSkin | null,
  ): "ok" | "room_not_found" | "skin_not_supported";
  // Applies a decor patch (null clears every choice). Same answers as setSkin:
  // decor sits on top of the skin, so the lobby takes neither.
  setDecor(
    roomId: string,
    patch: RoomDecorPatch | null,
  ): "ok" | "room_not_found" | "skin_not_supported";
  // Why a folder cannot be a working folder (missing, not a directory, no
  // access), or null when it can. The same check a spawn runs.
  cwdProblem(cwd: string): string | null;
  // The refusal when an agent in the room whose manager has their own OS
  // user cannot use the folder, checked through that member's host; it
  // names the agent, never the member's error. Null when every such agent
  // can.
  memberCwdProblem(roomId: string, cwd: string): Promise<string | null>;
  // Sets the folder new agents in the room start in; null clears it. Returns
  // false if the room does not exist (-> 404).
  setCwd(roomId: string, cwd: string | null): boolean;
  // The folder rules' refusal for room `roomId` to take folder `cwd` (null:
  // none): a folder inside the office state, or a change that would leave
  // agents sharing the old folder (server/agent-folder-rules.ts); else null.
  cwdChangeRefusal(roomId: string, cwd: string | null): FolderAnswer;
  // Reads a room's prompt (null means none set) plus the prompt's
  // optimistic-concurrency version, and the room's look so an agent can read
  // it before changing it. The version covers the prompt only. Returns null if
  // the room does not exist (→ 404).
  getSettings(roomId: string): {
    prompt: string | null;
    version: string;
    skin: RoomSkin | null;
    pet: RoomPet | null;
    decor: RoomDecor | null;
    cwd: string | null;
  } | null;
  // Sets a room's prompt (null clears), guarded by the version from a preceding
  // getSettings - a mismatch writes nothing and reports the current version
  // (→ 409), mirroring the memory read-before-replace contract.
  setSettings(
    roomId: string,
    prompt: string | null,
    expectedVersion: string,
  ):
    | { ok: true }
    | { ok: false; reason: "room_not_found" }
    | { ok: false; reason: "version_conflict"; version: string };
}

export function roomsHandlers(deps: RoomsDeps): Record<string, RouteHandler> {
  return {
    "rooms.create": (ctx) => {
      if (ctx.identity.memberPack)
        return fail(
          403,
          PACK_CREATES_NO_ROOM,
          "Your permission pack does not let you create rooms.",
        );
      const b = (ctx.body ?? {}) as { name?: unknown; skin?: unknown };
      const name = typeof b.name === "string" ? b.name : undefined;
      // Absent and null both create the room in the office look, so the new
      // room's record carries no skin key - the same shape every room written
      // before skins existed has.
      const parsedSkin = parseRoomSkin(b.skin);
      if (!parsedSkin.ok) return fail(422, "invalid_skin", parsedSkin.reason);
      const { room } = deps.create({
        name,
        skin: parsedSkin.skin,
        creatorUserId: ctx.identity.userId,
      });
      return created({ room });
    },

    // A room that exists but stays (the lobby, a room with agents, the only
    // room of an office with no lobby yet) is a 409, not a missing room.
    "rooms.close": (ctx) => {
      if (deps.close(ctx.params.roomId)) return noContent();
      return deps.takesSkin(ctx.params.roomId) === "unknown"
        ? fail(404, "room_not_found", "Room not found")
        : fail(
            409,
            "room_not_closable",
            "Only an empty room other than the lobby can be closed.",
          );
    },

    // PATCH is a PARTIAL update over three independent fields, so the old
    // `if (!name) 422` guard could not simply grow a pet branch: a body of
    // {"pet":...} is legal and carries no name, and running the rename with an
    // absent name would have renamed the room to nothing. Each field is applied
    // only when the body actually carries it.
    "rooms.rename": async (ctx) => {
      const b = (ctx.body ?? {}) as {
        name?: unknown;
        pet?: unknown;
        skin?: unknown;
        decor?: unknown;
        backRoom?: unknown;
        cwd?: unknown;
      };
      // The tests differ on purpose and all are right over JSON: a name is
      // absent or a string, but `pet` and `skin` carry meaning when they are
      // present AND null - that is how a client clears them - so presence is
      // the question, not the value.
      const hasName = b.name !== undefined;
      const hasPet = "pet" in b;
      const hasSkin = "skin" in b;
      const hasDecor = "decor" in b;
      const hasCwd = "cwd" in b;
      // Shape checks only (never an existence oracle): a malformed body is not
      // a comment on whether the room exists.
      if (!hasName && !hasPet && !hasSkin && !hasDecor && !hasCwd) {
        // `backRoom` was the back room setting. Every room but the lobby has
        // one now, so the key is ignored, whatever its value, and an older
        // client that still sends it alone gets a no-op, not an error.
        if ("backRoom" in b) {
          return deps.takesSkin(ctx.params.roomId) === "unknown"
            ? fail(404, "room_not_found", "Room not found")
            : noContent();
        }
        return fail(
          422,
          "invalid_request",
          "name, pet, skin, decor or cwd is required",
        );
      }
      // The lobby's refusal is decided before any value is looked at (Nil via
      // Isomux PM, 2026-09-12), so PATCHing the lobby answers the same way
      // whatever is in the body. An unknown room falls through to the normal
      // flow and still ends at the 404 below.
      if ((hasSkin || hasDecor) && deps.takesSkin(ctx.params.roomId) === "no") {
        return fail(
          422,
          "skin_not_supported",
          hasSkin
            ? "the lobby does not take a skin"
            : "the lobby does not take decor",
        );
      }
      let name = "";
      if (hasName) {
        name = typeof b.name === "string" ? b.name.trim() : "";
        if (!name) return fail(422, "invalid_name", "name is required");
      }
      let pet: RoomPet | null = null;
      if (hasPet) {
        const parsed = parseRoomPet(b.pet);
        if (!parsed.ok) return fail(422, "invalid_pet", parsed.reason);
        pet = parsed.pet;
      }
      let skin: RoomSkin | null = null;
      if (hasSkin) {
        const parsed = parseRoomSkin(b.skin);
        if (!parsed.ok) return fail(422, "invalid_skin", parsed.reason);
        skin = parsed.skin;
      }
      let decor: RoomDecorPatch | null = null;
      if (hasDecor) {
        const parsed = parseRoomDecorPatch(b.decor);
        if (!parsed.ok) return fail(422, "invalid_decor", parsed.reason);
        decor = parsed.patch;
      }
      // The folder is checked in full before any write, so a refused folder
      // leaves the rest of the body unwritten. It is resolved again at every
      // spawn, so a relative path would depend on the server's own working
      // directory: only an absolute or "~"-rooted one is taken.
      let cwd: string | null = null;
      if (hasCwd) {
        // A member with a permission pack sets no folder: their agents work
        // in their room's folder (task 329974fe).
        if (ctx.identity.memberPack)
          return fail(
            403,
            PACK_SETS_NO_FOLDER,
            "Your permission pack does not let you set a folder.",
          );
        if (b.cwd !== null && typeof b.cwd !== "string") {
          return fail(422, "invalid_cwd", "cwd must be a string or null");
        }
        cwd = typeof b.cwd === "string" && b.cwd.trim() ? b.cwd.trim() : null;
        if (cwd !== null) {
          if (cwd !== "~" && !cwd.startsWith("~/") && !isAbsolute(cwd)) {
            return fail(
              400,
              "invalid_cwd",
              'cwd must be an absolute path or start with "~"',
            );
          }
          const problem =
            deps.cwdProblem(cwd) ??
            (await deps.memberCwdProblem(ctx.params.roomId, cwd));
          if (problem) return fail(400, "invalid_cwd", problem);
        }
        const refusal = deps.cwdChangeRefusal(ctx.params.roomId, cwd);
        if (isFolderFailure(refusal)) return fail(500, refusal.failure);
        if (refusal) return fail(422, FOLDER_NOT_ALLOWED, refusal);
      }
      // One 404 for the whole request: every write hits the same room, so the
      // first miss answers for all of them and none has run.
      if (hasName && !deps.rename(ctx.params.roomId, name)) {
        return fail(404, "room_not_found", "Room not found");
      }
      if (hasPet && !deps.setPet(ctx.params.roomId, pet)) {
        return fail(404, "room_not_found", "Room not found");
      }
      if (hasSkin) {
        const result = deps.setSkin(ctx.params.roomId, skin);
        // Kept behind the early check above: OfficeState refuses the lobby on
        // its own, and its refusal has to surface as what it is rather than as
        // a misleading 404 if it is ever reached another way.
        if (result === "skin_not_supported") {
          return fail(
            422,
            "skin_not_supported",
            "the lobby does not take a skin",
          );
        }
        if (result !== "ok") {
          return fail(404, "room_not_found", "Room not found");
        }
      }
      // After the skin: a body that picks a preset and clears or sets slots in
      // the same request means "this preset, with these choices".
      if (hasDecor) {
        const result = deps.setDecor(ctx.params.roomId, decor);
        if (result === "skin_not_supported") {
          return fail(
            422,
            "skin_not_supported",
            "the lobby does not take decor",
          );
        }
        if (result !== "ok") {
          return fail(404, "room_not_found", "Room not found");
        }
      }
      if (hasCwd && !deps.setCwd(ctx.params.roomId, cwd)) {
        return fail(404, "room_not_found", "Room not found");
      }
      return noContent();
    },

    // The room's instructions: the prompt of the settings cores.
    "rooms.readInstructions": (ctx) => {
      const settings = deps.getSettings(ctx.params.roomId);
      return settings
        ? ok(instructionsRes(settings.prompt))
        : fail(404, "room_not_found", "Room not found");
    },

    "rooms.setInstructions": (ctx) => {
      const input = parseInstructionsWrite(ctx.body);
      if (!input.ok) return input.result;
      const r = deps.setSettings(
        ctx.params.roomId,
        input.instructions,
        input.version,
      );
      if (!r.ok)
        return r.reason === "version_conflict"
          ? instructionsConflict(r.version)
          : fail(404, "room_not_found", "Room not found");
      const settings = deps.getSettings(ctx.params.roomId);
      return settings
        ? ok(instructionsRes(settings.prompt))
        : fail(404, "room_not_found", "Room not found");
    },

    // The room's look; the instructions are at rooms.readInstructions.
    "rooms.getSettings": (ctx) => {
      const settings = deps.getSettings(ctx.params.roomId);
      if (!settings) return fail(404, "room_not_found", "Room not found");
      const { prompt: _prompt, version: _version, ...look } = settings;
      return ok(look);
    },
  };
}
