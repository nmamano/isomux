// Users resource handlers. The
// user-management surface on the unified REST surface (opIds users.{create,
// update,setAccess,delete,readPinned,setPinned}).
//
// users.update carries the record fields (name/role/avatar) via
// UserUpdateReq, and for a human owner caller also a member's pack and
// allowedRooms with the role, in ONE write (task 2c57281c: a demote to a pack
// is one save); users.setInstructions the member's instructions;
// users.setAccess carries allowedRooms and the pack of a member who stays a
// member. Both PRUNE-clamp the target's existing notif/default against the
// new accessible set in the same write. View prefs (notif/default) are
// SELF-only via view.* - owners do not set a member's personal prefs. That
// capability was removed rather than preserved through a wider SetAccessReq.
// claim_user's first-login pref migration becomes view.* PUTs.
//
// LEAF over the executor + shared types. The seam (isomux-office.ts) owns mutate→emit:
// the deps run updateUserById/deleteUser + emitUserUpdated/emitUsersList/
// presence (an access change re-projects through the users.ts access hook),
// mirroring the retired WS arms; these
// handlers stay pure REST mappers. The auth policy (selfOrOwner / officeOwner
// guards + the two delete preconditions) is enforced by the executor BEFORE the
// handler. create, restore and delete wait before their write, so their deps
// authorize the caller again right before it (stillAllowed).

import {
  created,
  decisionRefusal,
  fail,
  type HandlerErrorStatus,
  type HandlerResult,
  noContent,
  ok,
  type RouteHandler,
  type RouteHandlerContext,
} from "../executor.ts";
import type {
  MemberRestoreReq,
  MemberRestoreRes,
  PinnedRes,
  RemovedMemberWire,
  UserAdminWire,
  UserCreateReq,
  MemberOsUserWire,
  UserProfileWire,
  UserSelfWire,
  UserUpdateReq,
} from "../../../shared/contract-shapes.ts";
import {
  instructionsConflict,
  instructionsRes,
  parseInstructionsWrite,
  refuseOldFields,
} from "./instructions.ts";
import type { Identity } from "../../identity/index.ts";
import type { MemberOsUserRunResult } from "../../member-os-user-run.ts";
import { parsePinnedBody } from "./view.ts";
import { parseMemberPack, type MemberPack } from "../../../shared/pack-fit.ts";
import { userFieldsAllowed } from "../../policy/calls.ts";

const INVALID_PACK_MESSAGE =
  "pack must be {areas, agentCeiling}: known areas at read or write, and a ceiling of chat, office, folder or web";
const OWNER_HAS_NO_PACK_MESSAGE =
  "An office owner cannot have a permission pack.";
const AGENT_NAME_ONLY_MESSAGE = "An agent can change only a member's name.";

// users.update by a caller that is not a session: the body must be an
// object (422), call.userFields decides the 403, and a name must be in it
// (422), in that order.
export function nonSessionUpdateRefusal(
  identity: Identity,
  raw: unknown,
): HandlerResult | null {
  if (identity.scope === "user") return null;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return fail(422, "invalid_request", "name is required");
  const refused = decisionRefusal(
    userFieldsAllowed(identity, raw),
    "forbidden",
    AGENT_NAME_ONLY_MESSAGE,
  );
  if (refused) return refused;
  if (!("name" in raw)) return fail(422, "invalid_request", "name is required");
  return null;
}

// Outcome the seam shapes for a record edit / access change: ok → the updated
// record (UserSelfWire/UserAdminWire share the UserRecord shape; the audience
// distinction is the route guard's, not the type's), or a status-mapped failure.
type UserOutcome =
  | { ok: true; user: UserSelfWire }
  | {
      ok: false;
      status: HandlerErrorStatus;
      code: string;
      error: string;
      version?: string;
    };

type DeleteOutcome =
  | { ok: true }
  | { ok: false; status: HandlerErrorStatus; code: string; error: string };

// The record fields the update core writes, by their stored names: the wire
// fields of users.update, plus the member's instructions from
// users.setInstructions.
export type UserRecordChanges = UserUpdateReq & {
  memberPrompt?: string | null;
  memberPromptVersion?: string;
};

export interface UsersDeps {
  readMemberPrompt(username: string): { memberPrompt: string | null } | null;
  readMemberProfile(username: string): UserProfileWire | null;
  readMemberOsUser(username: string): Promise<MemberOsUserWire | null>;
  // The owner's Run on the Members page (server/member-os-user-run.ts); null
  // for an unknown member.
  runMemberOsUser(
    username: string,
    body: unknown,
  ): Promise<MemberOsUserRunResult | null>;
  // Owner creates a member (officeOwner already passed). Validates the name and
  // the room grants, creates the record with pendingSignIn, emits users_list.
  // stillAllowed: the caller authorized again now (RouteHandlerContext
  // authorizeAgain); the dep calls it right before its write, which waits in
  // the seat chain (task 14968e3e). false: the dep writes nothing, and the
  // handler answers with the refusal.
  create(
    input: Omit<UserCreateReq, "instructions"> & {
      memberPrompt?: string | null;
      stillAllowed: () => boolean;
    },
  ): Promise<
    | { ok: true; user: UserAdminWire }
    | { ok: false; status: HandlerErrorStatus; code: string; error: string }
  >;
  // Record edit (name/role/prompt/avatar). The route guard already passed. On
  // ok emits user_updated + users_list + presence.
  update(input: {
    username: string;
    changes: UserRecordChanges;
    identity: Identity;
  }): Promise<UserOutcome>;
  // Access grant (allowedRooms). officeOwner already passed. Prune-clamps the
  // target's existing notif/default against the new accessible set in one write;
  // on ok emits user_updated + users_list + full_state(target) + presence.
  setAccess(input: {
    username: string;
    allowedRooms: string[];
    // The member's permission pack: null clears it, absent keeps it.
    pack?: MemberPack | null;
  }): Promise<UserOutcome>;
  // Delete (selfOrOwner + the two delete preconditions already passed). Re-checks
  // the not-last-owner record rule and the owner-session lockout with the
  // record removal (TOCTOU), then deletes + evicts the target's sessions +
  // emits users_list. Missing target is an idempotent no-op.
  // actor: the caller's display name, for the chat line of each agent the
  // member managed (they pass to the oldest office owner).
  // stillAllowed: as for create, called in the auth mutex link of the
  // record removal.
  delete(input: {
    username: string;
    actor: string;
    stillAllowed: () => boolean;
  }): Promise<DeleteOutcome>;
  // The removed members, newest removal first (task 321e7b8e).
  removedList(): RemovedMemberWire[];
  // Restore a removed member by id; `agents` moves back what passed to the
  // heir and the heir still owns. Emits users_list and removed_members.
  // stillAllowed: as for create, called before the restore writes.
  restore(input: {
    id: string;
    agents: boolean;
    actor: string;
    stillAllowed: () => boolean;
  }): Promise<
    | { ok: true; result: MemberRestoreRes }
    | { ok: false; status: HandlerErrorStatus; code: string; error: string }
  >;
  // Delete now: the record and everything kept go. Emits removed_members.
  purge(input: { id: string }): Promise<DeleteOutcome>;
  attributionFor(identity: Identity): { createdBy: string };
  // A member's sidebar Pinned list (task 35596be5). null: no such member.
  readPinned(username: string): string[] | null;
  // Store `pinned` as the member's Pinned list through the store rules of
  // view.setPinned (server/sidebar-agents.ts pinnedAgentsToStore) and send
  // the private record events on a change. false: no such member.
  setPinned(username: string, pinned: string[]): boolean;
}

// Reject a present-but-wrong-typed optional field with 422 BEFORE the core (the
// slice-7/8 malformed-boundary pattern): a non-string name/avatar or a value
// that is neither string nor null for the instructions would otherwise corrupt
// the record. Absent fields (undefined) are tolerated - UserUpdateReq is a
// Partial.
function malformedUserUpdate(
  body: Partial<UserUpdateReq> & { instructions?: unknown },
): string | null {
  if (
    body.role !== undefined &&
    body.role !== "member" &&
    body.role !== "owner"
  )
    return "role must be member or owner";
  if (body.name !== undefined && typeof body.name !== "string") {
    return "name must be a string";
  }
  if (body.name !== undefined && body.name.trim().length === 0) {
    return "name cannot be empty";
  }
  if (
    body.instructions !== undefined &&
    body.instructions !== null &&
    typeof body.instructions !== "string"
  ) {
    return "instructions must be a string or null";
  }
  if (body.avatarColor !== undefined && typeof body.avatarColor !== "string") {
    return "avatarColor must be a string";
  }
  if (
    body.avatarVariant !== undefined &&
    typeof body.avatarVariant !== "string"
  ) {
    return "avatarVariant must be a string";
  }
  return null;
}

// The caller authorized again for a dep that waits before its write (task
// 14968e3e): `stillAllowed` for the dep, and the refusal it kept, which is
// the answer whatever the dep returned.
function authorizeAtWrite(ctx: RouteHandlerContext): {
  stillAllowed: () => boolean;
  refusal: () => HandlerResult | null;
} {
  let refusal: HandlerResult | null = null;
  return {
    stillAllowed: () => {
      const again = ctx.authorizeAgain
        ? ctx.authorizeAgain()
        : { refusal: fail(500, "internal") };
      if ("refusal" in again) {
        refusal = again.refusal;
        return false;
      }
      return true;
    },
    refusal: () => refusal,
  };
}

export function usersHandlers(deps: UsersDeps): Record<string, RouteHandler> {
  return {
    "users.create": async (ctx) => {
      const old = refuseOldFields(ctx.body, { memberPrompt: "instructions" });
      if (old) return old;
      const body = (ctx.body ?? {}) as Partial<UserCreateReq>;
      if (typeof body.name !== "string" || body.name.trim().length === 0)
        return fail(422, "invalid_request", "name must be a non-empty string");
      if (body.role !== "member" && body.role !== "owner")
        return fail(422, "invalid_request", "role must be member or owner");
      const malformed = malformedUserUpdate(body);
      if (malformed) return fail(422, "invalid_request", malformed);
      if (
        body.allowedRooms !== undefined &&
        (!Array.isArray(body.allowedRooms) ||
          !body.allowedRooms.every((x) => typeof x === "string"))
      )
        return fail(
          422,
          "invalid_request",
          "allowedRooms must be an array of room ids",
        );
      if (
        body.showToolCalls !== undefined &&
        typeof body.showToolCalls !== "boolean"
      )
        return fail(
          422,
          "invalid_request",
          "showToolCalls must be true or false",
        );
      if (
        body.showAgentMessages !== undefined &&
        typeof body.showAgentMessages !== "boolean"
      )
        return fail(
          422,
          "invalid_request",
          "showAgentMessages must be true or false",
        );
      // A permission pack, in the same write as the member.
      const pack =
        body.pack === undefined || body.pack === null
          ? undefined
          : parseMemberPack(body.pack);
      if (pack === null) return fail(400, "invalid_pack", INVALID_PACK_MESSAGE);
      if (pack && body.role === "owner")
        return fail(400, "owner_has_no_pack", OWNER_HAS_NO_PACK_MESSAGE);
      const atWrite = authorizeAtWrite(ctx);
      const r = await deps.create({
        stillAllowed: atWrite.stillAllowed,
        name: body.name,
        role: body.role,
        memberPrompt: body.instructions,
        avatarColor: body.avatarColor,
        avatarVariant: body.avatarVariant,
        allowedRooms: body.allowedRooms,
        ...(pack ? { pack } : {}),
        ...(body.showToolCalls ? { showToolCalls: true } : {}),
        ...(body.showAgentMessages ? { showAgentMessages: true } : {}),
      });
      const refused = atWrite.refusal();
      if (refused) return refused;
      return r.ok ? created({ user: r.user }) : fail(r.status, r.code, r.error);
    },

    // The member's instructions. The write passes ONLY the text and its
    // version to the core, never the body: the route has no body-key check,
    // and a proxy agent's role check would read its owner's role.
    "users.read": (ctx) => {
      const user = deps.readMemberProfile(ctx.params.username);
      return user ? ok({ user }) : fail(404, "not_found", "Member not found.");
    },

    "users.osUser.get": async (ctx) => {
      const view = await deps.readMemberOsUser(ctx.params.username);
      return view ? ok(view) : fail(404, "not_found", "Member not found.");
    },

    // The answer is the start; the page reads the end through the GET. No
    // answer, error or log line carries the body.
    "users.osUser.run": async (ctx) => {
      const result = await deps.runMemberOsUser(ctx.params.username, ctx.body);
      if (!result) return fail(404, "not_found", "Member not found.");
      return result.ok
        ? ok({ action: result.action }, 202)
        : fail(result.status, result.code, result.message, result.detail);
    },

    "users.readInstructions": (ctx) => {
      const prompt = deps.readMemberPrompt(ctx.params.username);
      return prompt
        ? ok(instructionsRes(prompt.memberPrompt))
        : fail(404, "not_found", "Member not found.");
    },

    "users.setInstructions": async (ctx) => {
      const input = parseInstructionsWrite(ctx.body);
      if (!input.ok) return input.result;
      const r = await deps.update({
        username: ctx.params.username,
        changes: {
          memberPrompt: input.instructions,
          memberPromptVersion: input.version,
        },
        identity: ctx.identity,
      });
      if (!r.ok)
        return r.status === 409 && r.version !== undefined
          ? instructionsConflict(r.version)
          : fail(r.status, r.code, r.error);
      return ok(instructionsRes(r.user.memberPrompt));
    },

    // Any member's sidebar Pinned list, for an office owner's reach (task
    // 35596be5). The PUT takes view.setPinned's body.
    "users.readPinned": (ctx) => {
      const pinned = deps.readPinned(ctx.params.username);
      return pinned
        ? ok({ pinned } satisfies PinnedRes)
        : fail(404, "user_not_found");
    },

    "users.setPinned": (ctx) => {
      const body = parsePinnedBody(ctx.body);
      if (!body.ok) return body.result;
      return deps.setPinned(ctx.params.username, body.pinned)
        ? noContent()
        : fail(404, "user_not_found");
    },

    "users.update": async (ctx) => {
      const old = refuseOldFields(ctx.body, {
        memberPrompt: "instructions to PUT /api/users/:username/instructions",
        memberPromptVersion: "version to PUT /api/users/:username/instructions",
      });
      if (old) return old;
      // A caller that is not a human (a privileged agent, or an app with one
      // as its owner) changes only the name. By key, so a null or empty
      // field is refused too: the core's role check reads the manager's role.
      const notSession = nonSessionUpdateRefusal(ctx.identity, ctx.body);
      if (notSession) return notSession;
      const body = (ctx.body ?? {}) as Partial<UserUpdateReq> & {
        pack?: unknown;
        allowedRooms?: unknown;
      };
      const malformed = malformedUserUpdate(body);
      if (malformed) return fail(422, "invalid_request", malformed);
      // A member's pack and room grants, with the role in one write (task
      // 2c57281c). null clears the pack, absent keeps it.
      const pack =
        body.pack === undefined || body.pack === null
          ? body.pack
          : parseMemberPack(body.pack);
      if (pack === null && body.pack !== null)
        return fail(422, "invalid_pack", INVALID_PACK_MESSAGE);
      if (
        body.allowedRooms !== undefined &&
        (!Array.isArray(body.allowedRooms) ||
          !body.allowedRooms.every((x) => typeof x === "string"))
      )
        return fail(
          422,
          "invalid_request",
          "allowedRooms must be an array of room ids",
        );
      const r = await deps.update({
        username: ctx.params.username,
        changes: {
          role: body.role,
          name: body.name,
          avatarColor: body.avatarColor,
          avatarVariant: body.avatarVariant,
          ...(pack !== undefined ? { pack } : {}),
          ...(body.allowedRooms !== undefined
            ? { allowedRooms: body.allowedRooms }
            : {}),
        },
        identity: ctx.identity,
      });
      if (!r.ok)
        return fail(
          r.status,
          r.code,
          r.error,
          r.version === undefined ? undefined : { version: r.version },
        );
      return ok({ user: r.user });
    },

    "users.setAccess": async (ctx) => {
      const body = (ctx.body ?? {}) as {
        allowedRooms?: unknown;
        pack?: unknown;
      };
      const pack =
        body.pack === undefined || body.pack === null
          ? body.pack
          : parseMemberPack(body.pack);
      if (pack === null && body.pack !== null)
        return fail(422, "invalid_pack", INVALID_PACK_MESSAGE);
      if (
        !Array.isArray(body.allowedRooms) ||
        !body.allowedRooms.every((x) => typeof x === "string")
      ) {
        return fail(
          422,
          "invalid_request",
          "allowedRooms must be an array of room ids",
        );
      }
      const r = await deps.setAccess({
        username: ctx.params.username,
        allowedRooms: body.allowedRooms,
        ...(pack !== undefined ? { pack } : {}),
      });
      return r.ok ? ok({ user: r.user }) : fail(r.status, r.code, r.error);
    },

    "users.delete": async (ctx) => {
      const atWrite = authorizeAtWrite(ctx);
      const r = await deps.delete({
        username: ctx.params.username,
        actor: deps.attributionFor(ctx.identity).createdBy,
        stillAllowed: atWrite.stillAllowed,
      });
      const refused = atWrite.refusal();
      if (refused) return refused;
      return r.ok ? noContent() : fail(r.status, r.code, r.error);
    },

    "users.removedList": () => ok({ members: deps.removedList() }),

    "users.restore": async (ctx) => {
      const body = (ctx.body ?? {}) as Partial<MemberRestoreReq>;
      if (body.agents !== undefined && typeof body.agents !== "boolean")
        return fail(422, "invalid_request", "agents must be a boolean");
      const atWrite = authorizeAtWrite(ctx);
      const r = await deps.restore({
        id: ctx.params.id,
        agents: body.agents ?? true,
        actor: deps.attributionFor(ctx.identity).createdBy,
        stillAllowed: atWrite.stillAllowed,
      });
      const refused = atWrite.refusal();
      if (refused) return refused;
      return r.ok ? ok(r.result) : fail(r.status, r.code, r.error);
    },

    "users.purge": async (ctx) => {
      const r = await deps.purge({ id: ctx.params.id });
      return r.ok ? noContent() : fail(r.status, r.code, r.error);
    },
  };
}
