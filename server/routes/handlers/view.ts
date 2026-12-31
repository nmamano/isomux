// View-preference resource handlers. The per-user visibility
// surface (opIds view.{setOrder,setShown,setNotifRooms,setTucked,setPushRooms,
// setPinned, markInboxSeen, listRooms, getOwn}) on the
// unified REST surface. SELF-scoped: the route table gates every op but getOwn
// with view:manage + userScope, and each handler acts on the CALLER's own
// userId. getOwn is an agent's read of its manager's lists.
//
// The UI reads view prefs from full_state. view.get and view.setDefaultRoom stay
// retired: reload view-restore reopens the last room, and the initial room falls
// back to the first visible one.
// Keep the shown/hidden record machinery intact: clampViewFields, projection
// filtering, and the change.shown clamp branch all support view.setShown.
//
// view.listRooms is the read that makes re-SHOW possible for
// members: the projected full_state rooms exclude hidden rooms, and members
// don't receive the owner-only all_rooms_list, so without this a member who
// hid a room could never see its name again to un-hide it. It returns id+name
// for every room the CALLER can access (no leak - access is the gate the
// projection itself uses; hidden is a view preference, not a restriction).
//
// The write ops delegate to the SAME core (applyViewChange in the index seam),
// so the view invariants - order deduped + filtered to accessible; hidden =
// accessible minus shown; notifRooms and pushRooms within effective shown and
// off tucked rooms, push within notifRooms - live in exactly one place. The handler NEVER emits; the core fans out (projected full_state
// for shown, room_order_updated for order, user_updated for notifRooms, the private
// record for tucked and pushRooms, notifications they move included).
//
// NO-ORACLE (Isomuxer3 Q2): handlers reject malformed body SHAPES (a non-array
// where room ids are expected), but NEVER an unknown / inaccessible /
// accessible-but-hidden room id - the core silently filters/clamps those, so a
// write is not an existence oracle.
//
// LEAF over the executor + the injected ViewDeps.

import {
  fail,
  type HandlerResult,
  memberIdOf,
  noContent,
  ok,
  type RouteHandler,
} from "../executor.ts";
import {
  INBOX_DISMISSED_KEY_MAX,
  INBOX_SEEN_MAX,
  type AccessibleRoomWire,
  type OwnRoomViewWire,
} from "../../../shared/contract-shapes.ts";
import type { Identity } from "../../identity/index.ts";
import { PINNED_AGENTS_MAX } from "../../sidebar-agents.ts";

export interface ViewChangeInput {
  order?: string[];
  shown?: string[];
  notifRooms?: string[];
  tucked?: string[];
  pushRooms?: string[];
}

export interface ViewDeps {
  // Applies + clamps + persists + fans out. Returns false only if the target
  // user record vanished (rendered as 404 here).
  applyView(userId: string, change: ViewChangeInput): boolean;
  // Every room the user can ACCESS (hidden ones included), in office order.
  // null only if the user record vanished (rendered as 404 here).
  listAccessibleRooms(userId: string): AccessibleRoomWire[] | null;
  // The open rooms this agent reaches, in office order, with its manager's
  // four lists. null only if the manager's record vanished (rendered as 404).
  ownRoomView(identity: Identity): OwnRoomViewWire[] | null;
  // view.setPinned (task 5dac6b9b): stores the sidebar's pinned agent ids and
  // member:<userId> keys (server/sidebar-agents.ts pinnedAgentsToStore) and
  // fans out the private record. false only if the user record vanished.
  applyPinned(userId: string, pinned: string[]): boolean;
  // view.markInboxSeen (task 64d3950a): adds the keys to the member's Inbox
  // seen marks and fans out the private record on a change. false only if
  // the user record vanished.
  markInboxSeen(userId: string, keys: string[]): boolean;
}

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");

// A Pinned list body (PinnedReq), for view.setPinned and users.setPinned
// (task 35596be5). Unknown entries drop silently in the store, as unknown
// rooms do; only the shape and the bound are refused.
export function parsePinnedBody(
  body: unknown,
): { ok: true; pinned: string[] } | { ok: false; result: HandlerResult } {
  const pinned = ((body ?? {}) as Record<string, unknown>).pinned;
  if (!isStringArray(pinned)) {
    return {
      ok: false,
      result: fail(
        422,
        "invalid_pinned",
        "pinned must be an array of agent ids and member:<userId> keys",
      ),
    };
  }
  if (pinned.length > PINNED_AGENTS_MAX) {
    return {
      ok: false,
      result: fail(
        422,
        "too_many_pinned",
        `pinned holds at most ${PINNED_AGENTS_MAX} entries`,
      ),
    };
  }
  return { ok: true, pinned };
}

export function viewHandlers(deps: ViewDeps): Record<string, RouteHandler> {
  // Set one view field from a string[] body field. Rejects only a malformed
  // SHAPE; the core silently filters unknown/inaccessible/hidden ids.
  const setIdList =
    (
      field: "order" | "shown" | "notifRooms" | "tucked" | "pushRooms",
      code: string,
    ): RouteHandler =>
    (ctx) => {
      const userId = memberIdOf(ctx);
      const body = (ctx.body ?? {}) as Record<string, unknown>;
      const value = body[field];
      if (!isStringArray(value)) {
        return fail(422, code, `${field} must be an array of room ids`);
      }
      if (!deps.applyView(userId, { [field]: value })) {
        return fail(404, "user_not_found");
      }
      return noContent();
    };

  return {
    "view.setOrder": setIdList("order", "invalid_order"),
    "view.setShown": setIdList("shown", "invalid_shown"),
    "view.setNotifRooms": setIdList("notifRooms", "invalid_notif_rooms"),
    "view.setTucked": setIdList("tucked", "invalid_tucked"),
    "view.setPushRooms": setIdList("pushRooms", "invalid_push_rooms"),

    // The sidebar's pinned agents and members (tasks 5dac6b9b, b2889127).
    "view.setPinned": (ctx) => {
      const userId = memberIdOf(ctx);
      const body = parsePinnedBody(ctx.body);
      if (!body.ok) return body.result;
      if (!deps.applyPinned(userId, body.pinned)) {
        return fail(404, "user_not_found");
      }
      return noContent();
    },

    // The Inbox seen marks (task 64d3950a): only the shape and the bounds
    // are refused.
    "view.markInboxSeen": (ctx) => {
      const userId = memberIdOf(ctx);
      const keys = ((ctx.body ?? {}) as Record<string, unknown>).keys;
      if (
        !isStringArray(keys) ||
        keys.length > INBOX_SEEN_MAX ||
        !keys.every((k) => k !== "" && k.length <= INBOX_DISMISSED_KEY_MAX)
      ) {
        return fail(
          422,
          "invalid_inbox_seen",
          `keys must be a list of at most ${INBOX_SEEN_MAX} keys of 1 to ${INBOX_DISMISSED_KEY_MAX} characters`,
        );
      }
      if (keys.length > 0 && !deps.markInboxSeen(userId, keys)) {
        return fail(404, "user_not_found");
      }
      return noContent();
    },

    "view.listRooms": (ctx) => {
      const userId = memberIdOf(ctx);
      const rooms = deps.listAccessibleRooms(userId);
      if (rooms === null) return fail(404, "user_not_found");
      return ok({ rooms });
    },

    "view.getOwn": (ctx) => {
      const rooms = deps.ownRoomView(ctx.identity);
      if (rooms === null) return fail(404, "user_not_found");
      return ok({ rooms });
    },
  };
}
