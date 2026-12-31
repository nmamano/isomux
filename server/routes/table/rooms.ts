// Floors, rooms, a room's GitHub link, and each member's view of them.

import { resourceTargets, createdResource, selectedTargets } from "../audit.ts";
import type { RoomWire, GithubLinkWire } from "../../../shared/types.ts";
import type { GithubLinkInput } from "../../github-sync.ts";
import type {
  RoomCreateReq,
  RoomRenameReq,
  RoomSettingsRes,
  ViewOrderReq,
  ShownRoomsReq,
  TuckedRoomsReq,
  PinnedReq,
  InboxSeenReq,
  PushRoomsReq,
  NotifRoomsReq,
  MeRoomsRes,
  OwnRoomViewRes,
  FloorsListRes,
  FloorAddReq,
  FloorAddRes,
  FloorNameRes,
  InstructionsReq,
  InstructionsRes,
} from "../../../shared/contract-shapes.ts";
import {
  type RouteDef,
  defineRoute,
  agentSelf,
  cap,
  member,
  type NoContent,
} from "../route-def.ts";

export const ROOM_ROUTES: readonly RouteDef[] = [
  // Floors: the lobby elevator's links to other offices (shared/floors.ts).
  // Any member, with the same reach as rooms.create. floors.add probes the
  // other office's public card on the server before it saves anything.
  defineRoute<void, FloorsListRes>({
    opId: "floors.list",
    method: "GET",
    path: "/api/floors",
    auth: cap("office:read", "operationalAuthenticated"),
    tokenArea: { area: "office", level: "read" },
    emits: [],
  }),
  defineRoute<FloorAddReq, FloorAddRes>({
    opId: "floors.add",
    audit: { owner: "executor", targets: createdResource("floor") },
    method: "POST",
    path: "/api/floors",
    auth: cap("room:manage", "operationalAuthenticated"),
    tokenArea: { area: "rooms", level: "write" },
    emits: ["floors_updated"],
  }),
  defineRoute<void, FloorNameRes>({
    opId: "floors.name",
    method: "GET",
    path: "/api/floors/name",
    query: ["url"],
    auth: cap("room:manage", "operationalAuthenticated"),
    tokenArea: { area: "rooms", level: "write" },
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "floors.remove",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/floors/:id",
    auth: cap("room:manage", "operationalAuthenticated"),
    tokenArea: { area: "rooms", level: "write" },
    emits: ["floors_updated"],
  }),

  defineRoute<RoomCreateReq, { room: RoomWire }>({
    opId: "rooms.create",
    audit: { owner: "executor", targets: createdResource("room") },
    method: "POST",
    path: "/api/rooms",
    auth: cap("room:manage", "operationalAuthenticated"),
    tokenArea: { area: "rooms", level: "write" },
    emits: ["room_created"],
  }),
  defineRoute<void, NoContent>({
    opId: "rooms.close",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/rooms/:roomId",
    auth: cap("room:manage", "requiresRoomAccess(paramRoomId:roomId)"),
    // room_closed is the structure delta; closing also strips the dead roomId
    // from every user's allowedRooms/notifRooms, fanning out the representative
    // public user events (user_updated per touched record + users_list). Declared
    // for ACL/projection honesty (presence is out-of-band, never route-declared).
    tokenArea: { area: "rooms", level: "write" },
    emits: ["room_closed", "user_updated", "users_list"],
  }),
  // Partial update over the room's fields: the body carries `name`, `pet`,
  // `skin`, `decor`, `cwd`, or any mix, and each is applied only when present.
  // A `backRoom` key, the setting older clients send, is ignored. The opId
  // still reads "rooms.rename" because it namespaces idempotency keys and the
  // handler map; renaming it would be a rename across two test tables for a
  // cosmetic gain.
  defineRoute<RoomRenameReq, NoContent>({
    opId: "rooms.rename",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PATCH",
    path: "/api/rooms/:roomId",
    auth: cap("room:manage", "requiresRoomAccess(paramRoomId:roomId)"),
    tokenArea: { area: "rooms", level: "write" },
    emits: [
      "room_renamed",
      "room_pet_updated",
      "room_skin_updated",
      "room_decor_updated",
      "room_cwd_updated",
    ],
  }),
  // The room's look, for reading before a PATCH: same ACL as the PATCH.
  defineRoute<void, RoomSettingsRes>({
    opId: "rooms.getSettings",
    method: "GET",
    path: "/api/rooms/:roomId/settings",
    auth: cap("room:manage", "requiresRoomAccess(paramRoomId:roomId)"),
    tokenArea: { area: "rooms", level: "read" },
    emits: [],
  }),
  // A room's GitHub issue link (task 7fc83592): an office owner's reach, so
  // the owner's agents too. The handler 404s an unknown room.
  defineRoute<void, { link: GithubLinkWire | null }>({
    opId: "githubSync.get",
    method: "GET",
    path: "/api/rooms/:roomId/github-link",
    auth: cap("task:read", "integrationOfficeOwner"),
    tokenArea: { area: "tasks", level: "read" },
    emits: [],
  }),
  defineRoute<GithubLinkInput, { link: GithubLinkWire }>({
    opId: "githubSync.set",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PUT",
    path: "/api/rooms/:roomId/github-link",
    auth: member(cap("task:write", "integrationOfficeOwner")),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "githubSync.delete",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/rooms/:roomId/github-link",
    auth: cap("task:write", "integrationOfficeOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  // The room's instructions.
  defineRoute<void, InstructionsRes>({
    opId: "rooms.readInstructions",
    method: "GET",
    path: "/api/rooms/:roomId/instructions",
    auth: cap("room:manage", "requiresRoomAccess(paramRoomId:roomId)"),
    tokenArea: { area: "rooms", level: "read" },
    emits: [],
  }),
  defineRoute<InstructionsReq, InstructionsRes>({
    opId: "rooms.setInstructions",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PUT",
    path: "/api/rooms/:roomId/instructions",
    auth: cap("room:manage", "requiresRoomAccess(paramRoomId:roomId)"),
    tokenArea: { area: "rooms", level: "write" },
    emits: ["room_settings_updated"],
  }),
  // View preferences affect visibility only; they never grant or deny access.
  defineRoute<ViewOrderReq, NoContent>({
    opId: "view.setOrder",
    tokenArea: "always",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "PUT",
    path: "/api/me/view/order",
    auth: member(cap("view:manage", "userScope")),
    emits: ["full_state"],
  }),
  defineRoute<ShownRoomsReq, NoContent>({
    opId: "view.setShown",
    tokenArea: "always",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "PUT",
    path: "/api/me/view/shown",
    auth: member(cap("view:manage", "userScope")),
    // full_state for the hidden change; user_updated when the notifRooms
    // re-clamp (hiding a notified room) changes the record.
    emits: ["full_state", "user_updated"],
  }),
  defineRoute<NotifRoomsReq, NoContent>({
    opId: "view.setNotifRooms",
    tokenArea: "always",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "PUT",
    path: "/api/me/view/notif-rooms",
    auth: member(cap("view:manage", "userScope")),
    emits: ["user_updated"],
  }),
  defineRoute<TuckedRoomsReq, NoContent>({
    opId: "view.setTucked",
    tokenArea: "always",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "PUT",
    path: "/api/me/view/tucked",
    auth: member(cap("view:manage", "userScope")),
    // Tucked is a private record field, not in full_state.
    emits: ["user_admin_updated", "user_self_updated"],
  }),
  defineRoute<PinnedReq, NoContent>({
    opId: "view.setPinned",
    tokenArea: "always",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "PUT",
    path: "/api/me/view/pinned",
    auth: member(cap("view:manage", "userScope")),
    // The sidebar's pinned agents and members are a private record field,
    // like tucked.
    emits: ["user_admin_updated", "user_self_updated"],
  }),
  // The Inbox seen marks (task 64d3950a): a record field, so user:self, as
  // on prefs.update.
  defineRoute<InboxSeenReq, NoContent>({
    opId: "view.markInboxSeen",
    tokenArea: "always",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "POST",
    path: "/api/me/view/inbox-seen",
    auth: member(cap("user:self", "authenticated")),
    // A private record field, like tucked.
    emits: ["user_admin_updated", "user_self_updated"],
  }),
  defineRoute<PushRoomsReq, NoContent>({
    opId: "view.setPushRooms",
    tokenArea: "always",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "PUT",
    path: "/api/me/view/push-rooms",
    auth: member(cap("view:manage", "userScope")),
    // pushRooms is a private record field, like tucked.
    emits: ["user_admin_updated", "user_self_updated"],
  }),
  // Self-scoped accessible-rooms read: id+name for every room
  // the caller can ACCESS, hidden included - the read that makes re-show
  // possible for members (projected full_state excludes hidden rooms and
  // all_rooms_list is owner-only). Pure read, no emits.
  defineRoute<void, MeRoomsRes>({
    opId: "view.listRooms",
    tokenArea: "always",
    method: "GET",
    path: "/api/me/rooms",
    auth: member(cap("view:manage", "userScope")),
    emits: [],
  }),
  // An agent reads its manager's room lists, to know what a member-view ask
  // would change. A live agent's own token only, and it names no member: the
  // lists stay private to everyone else.
  defineRoute<void, OwnRoomViewRes>({
    opId: "view.getOwn",
    tokenArea: { area: "rooms", level: "read" },
    method: "GET",
    path: "/api/me/view",
    auth: agentSelf(cap("self:affordance", "agentTokenSender")),
    emits: [],
  }),
];
