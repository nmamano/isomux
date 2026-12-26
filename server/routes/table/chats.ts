// Chat files, the members chat, room chats and member DMs.

import { resourceTargets, selectedTargets } from "../audit.ts";
import type { Attachment, MembersChatMessage } from "../../../shared/types.ts";
import type {
  MembersChatPageRes,
  MemberDmPageRes,
  MemberDmListRes,
  MembersChatPostReq,
  MembersChatEditReq,
  MembersChatThumbsUpReq,
  MembersChatPinReq,
  MembersChatReadReq,
  MembersChatReadRes,
} from "../../../shared/contract-shapes.ts";
import {
  type RouteDef,
  defineRoute,
  cap,
  authn,
  member,
  type NoContent,
  type UploadForm,
} from "../route-def.ts";

export const CHAT_ROUTES: readonly RouteDef[] = [
  // Chat attachments, the paths the chat UI links. App and API tokens stay
  // out (`authenticated`); opening them is a separate decision.
  defineRoute<UploadForm, { attachments: Attachment[] }>({
    opId: "chatFiles.upload",
    audit: { owner: "store" },
    method: "POST",
    path: "/api/upload/:id",
    auth: authn("and(authenticated,agentFilesUpload)"),
    tokenArea: { area: "agents", level: "write" },
    emits: [],
  }),
  defineRoute<void, unknown>({
    opId: "chatFiles.get",
    method: "GET",
    path: "/api/files/:id/:filename",
    query: ["download"],
    auth: authn("and(authenticated,agentFilesRead)"),
    tokenArea: { area: "logs", level: "read" },
    emits: [],
  }),
  // Older transcripts link images here.
  defineRoute<void, unknown>({
    opId: "chatFiles.getImage",
    method: "GET",
    path: "/api/images/:id/:filename",
    query: ["download"],
    auth: authn("and(authenticated,agentFilesRead)"),
    tokenArea: { area: "logs", level: "read" },
    emits: [],
  }),

  // Room chats (server/room-chats.ts): one group chat per room. The lobby's
  // chat is the old members chat, and the nine /api/members-chat routes stay
  // as aliases of it (same handlers, roomId = the lobby). chat:room is held by
  // people, API tokens and every agent stop with office tools; the handler
  // decides the reach (roomChatReach): people by room access, the lobby for
  // everyone; a privileged agent as its manager; any other agent only in its
  // live room. Ownership is a live check in the handler. The mutations emit
  // room_chat_* events to the sockets that reach the room; markRead reaches
  // only the caller's own sockets.
  defineRoute<void, MembersChatPageRes>({
    opId: "membersChat.page",
    method: "GET",
    path: "/api/members-chat",
    query: ["before", "limit"],
    auth: cap("chat:room", "operationalAuthenticated"),
    tokenArea: { area: "membersChat", level: "read" },
    emits: [],
  }),
  defineRoute<MembersChatPostReq, MembersChatMessage>({
    opId: "membersChat.post",
    audit: {
      owner: "executor",
      targets: selectedTargets({ result: ["messageId"] }),
    },
    method: "POST",
    path: "/api/members-chat",
    auth: cap("chat:room", "operationalAuthenticated"),
    tokenArea: { area: "membersChat", level: "write" },
    emits: ["room_chat_message"],
  }),
  defineRoute<MembersChatPinReq, MembersChatMessage>({
    opId: "membersChat.pin",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PUT",
    path: "/api/members-chat/:id/pin",
    auth: cap("chat:room", "operationalAuthenticated"),
    tokenArea: { area: "membersChat", level: "write" },
    emits: ["room_chat_message"],
  }),
  defineRoute<MembersChatThumbsUpReq, MembersChatMessage>({
    opId: "membersChat.thumbsUp",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PUT",
    path: "/api/members-chat/:id/thumbs-up",
    auth: cap("chat:room", "operationalAuthenticated"),
    tokenArea: { area: "membersChat", level: "write" },
    emits: ["room_chat_message"],
  }),
  defineRoute<MembersChatEditReq, MembersChatMessage>({
    opId: "membersChat.edit",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PATCH",
    path: "/api/members-chat/:id",
    auth: cap("chat:room", "operationalAuthenticated"),
    tokenArea: { area: "membersChat", level: "write" },
    emits: ["room_chat_message"],
  }),
  defineRoute<void, NoContent>({
    opId: "membersChat.delete",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/members-chat/:id",
    auth: cap("chat:room", "operationalAuthenticated"),
    tokenArea: { area: "membersChat", level: "write" },
    emits: ["room_chat_deleted"],
  }),
  defineRoute<MembersChatReadReq, MembersChatReadRes>({
    opId: "membersChat.markRead",
    audit: { owner: "none", reason: "Read markers are internal bookkeeping." },
    method: "POST",
    path: "/api/members-chat/read",
    auth: cap("chat:room", "operationalAuthenticated"),
    tokenArea: { area: "membersChat", level: "write" },
    emits: ["room_chat_read"],
  }),
  defineRoute<UploadForm, { attachments: Attachment[] }>({
    opId: "membersChat.upload",
    audit: { owner: "store" },
    method: "POST",
    path: "/api/members-chat/uploads",
    auth: cap("chat:room", "operationalAuthenticated"),
    tokenArea: { area: "membersChat", level: "write" },
    emits: [],
  }),
  defineRoute<void, unknown>({
    opId: "membersChat.getFile",
    method: "GET",
    path: "/api/members-chat/files/:filename",
    query: ["download"],
    auth: cap("chat:room", "operationalAuthenticated"),
    tokenArea: { area: "membersChat", level: "read" },
    emits: [],
  }),

  defineRoute<void, MembersChatPageRes>({
    opId: "roomChat.page",
    method: "GET",
    path: "/api/rooms/:roomId/chat",
    query: ["before", "limit"],
    auth: cap("chat:room", "operationalAuthenticated"),
    tokenArea: { area: "membersChat", level: "read" },
    emits: [],
  }),
  defineRoute<MembersChatPostReq, MembersChatMessage>({
    opId: "roomChat.post",
    audit: {
      owner: "executor",
      targets: selectedTargets({ result: ["messageId"] }),
    },
    method: "POST",
    path: "/api/rooms/:roomId/chat",
    auth: cap("chat:room", "operationalAuthenticated"),
    tokenArea: { area: "membersChat", level: "write" },
    emits: ["room_chat_message"],
  }),
  defineRoute<MembersChatPinReq, MembersChatMessage>({
    opId: "roomChat.pin",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PUT",
    path: "/api/rooms/:roomId/chat/:id/pin",
    auth: cap("chat:room", "operationalAuthenticated"),
    tokenArea: { area: "membersChat", level: "write" },
    emits: ["room_chat_message"],
  }),
  defineRoute<MembersChatThumbsUpReq, MembersChatMessage>({
    opId: "roomChat.thumbsUp",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PUT",
    path: "/api/rooms/:roomId/chat/:id/thumbs-up",
    auth: cap("chat:room", "operationalAuthenticated"),
    tokenArea: { area: "membersChat", level: "write" },
    emits: ["room_chat_message"],
  }),
  defineRoute<MembersChatEditReq, MembersChatMessage>({
    opId: "roomChat.edit",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PATCH",
    path: "/api/rooms/:roomId/chat/:id",
    auth: cap("chat:room", "operationalAuthenticated"),
    tokenArea: { area: "membersChat", level: "write" },
    emits: ["room_chat_message"],
  }),
  defineRoute<void, NoContent>({
    opId: "roomChat.delete",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/rooms/:roomId/chat/:id",
    auth: cap("chat:room", "operationalAuthenticated"),
    tokenArea: { area: "membersChat", level: "write" },
    emits: ["room_chat_deleted"],
  }),
  defineRoute<MembersChatReadReq, MembersChatReadRes>({
    opId: "roomChat.markRead",
    audit: { owner: "none", reason: "Read markers are internal bookkeeping." },
    method: "POST",
    path: "/api/rooms/:roomId/chat/read",
    auth: cap("chat:room", "operationalAuthenticated"),
    tokenArea: { area: "membersChat", level: "write" },
    emits: ["room_chat_read"],
  }),
  defineRoute<UploadForm, { attachments: Attachment[] }>({
    opId: "roomChat.upload",
    audit: { owner: "store" },
    method: "POST",
    path: "/api/rooms/:roomId/chat/uploads",
    auth: cap("chat:room", "operationalAuthenticated"),
    tokenArea: { area: "membersChat", level: "write" },
    emits: [],
  }),
  defineRoute<void, unknown>({
    opId: "roomChat.getFile",
    method: "GET",
    path: "/api/rooms/:roomId/chat/files/:filename",
    query: ["download"],
    auth: cap("chat:room", "operationalAuthenticated"),
    tokenArea: { area: "membersChat", level: "read" },
    emits: [],
  }),

  // 1:1 chats between two members (server/member-dms.ts). The same
  // capability as members chat; the pair gate is in every handler
  // (server/routes/handlers/member-dms.ts): only the two members reach a chat,
  // office owners included. :username is the peer, by user id or by name.
  defineRoute<void, MemberDmListRes>({
    opId: "memberDms.list",
    method: "GET",
    path: "/api/member-chats",
    auth: member(
      cap("chat:members", "and(operationalAuthenticated,hasOwningUser)"),
    ),
    tokenArea: { area: "directMessages", level: "read" },
    emits: [],
  }),
  defineRoute<void, MemberDmPageRes>({
    opId: "memberDms.page",
    method: "GET",
    path: "/api/users/:username/chat",
    query: ["before", "limit"],
    auth: member(
      cap("chat:members", "and(operationalAuthenticated,hasOwningUser)"),
    ),
    tokenArea: { area: "directMessages", level: "read" },
    emits: [],
  }),
  defineRoute<MembersChatPostReq, MembersChatMessage>({
    opId: "memberDms.post",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/users/:username/chat",
    auth: member(
      cap("chat:members", "and(operationalAuthenticated,hasOwningUser)"),
    ),
    tokenArea: { area: "directMessages", level: "write" },
    emits: ["dm_message"],
  }),
  defineRoute<MembersChatThumbsUpReq, MembersChatMessage>({
    opId: "memberDms.thumbsUp",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PUT",
    path: "/api/users/:username/chat/:id/thumbs-up",
    auth: member(
      cap("chat:members", "and(operationalAuthenticated,hasOwningUser)"),
    ),
    tokenArea: { area: "directMessages", level: "write" },
    emits: ["dm_message"],
  }),
  defineRoute<MembersChatEditReq, MembersChatMessage>({
    opId: "memberDms.edit",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PATCH",
    path: "/api/users/:username/chat/:id",
    auth: member(
      cap("chat:members", "and(operationalAuthenticated,hasOwningUser)"),
    ),
    tokenArea: { area: "directMessages", level: "write" },
    emits: ["dm_message"],
  }),
  defineRoute<void, NoContent>({
    opId: "memberDms.delete",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/users/:username/chat/:id",
    auth: member(
      cap("chat:members", "and(operationalAuthenticated,hasOwningUser)"),
    ),
    tokenArea: { area: "directMessages", level: "write" },
    emits: ["dm_deleted"],
  }),
  defineRoute<MembersChatReadReq, MembersChatReadRes>({
    opId: "memberDms.markRead",
    audit: { owner: "none", reason: "Read markers are internal bookkeeping." },
    method: "POST",
    path: "/api/users/:username/chat/read",
    auth: member(
      cap("chat:members", "and(operationalAuthenticated,hasOwningUser)"),
    ),
    tokenArea: { area: "directMessages", level: "write" },
    emits: ["dm_read"],
  }),
  defineRoute<UploadForm, { attachments: Attachment[] }>({
    opId: "memberDms.upload",
    audit: { owner: "store" },
    method: "POST",
    path: "/api/users/:username/chat/uploads",
    auth: member(
      cap("chat:members", "and(operationalAuthenticated,hasOwningUser)"),
    ),
    tokenArea: { area: "directMessages", level: "write" },
    emits: [],
  }),
  defineRoute<void, unknown>({
    opId: "memberDms.getFile",
    method: "GET",
    path: "/api/users/:username/chat/files/:filename",
    query: ["download"],
    auth: member(
      cap("chat:members", "and(operationalAuthenticated,hasOwningUser)"),
    ),
    tokenArea: { area: "directMessages", level: "read" },
    emits: [],
  }),
];
