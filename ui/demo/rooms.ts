// The demo's rooms, their looks and chats, and the members' direct messages.
import {
  membersChatExcerpt,
  recentMembersChatPins,
} from "../../shared/members-chat.ts";
import type { RoomSkin } from "../../shared/room-skins.ts";
import type { RoomDecorPatch } from "../../shared/room-decor.ts";
import type { RoomPet } from "../../shared/pets.ts";
import type {
  RoomCreateReq,
  RoomRenameReq,
  SwapDesksReq,
} from "../../shared/contract-shapes.ts";
import type {
  UserRecord,
  MembersChatMessage,
  MemberDmSummary,
} from "../../shared/types.ts";
import { LOBBY_ROOM_ID } from "../../shared/types.ts";
import { shimEmit } from "../ws.ts";
import { ApiError } from "../api.ts";
import {
  type DemoCall,
  demoInstructions,
  demoInstructionsPut,
  emitEvents,
  NO_ROUTE,
  state,
  users,
} from "./state.ts";

// The lobby's room chat (once the members chat): a canned page seeded once
// per session.
let demoMembersChat: MembersChatMessage[] = [];
let demoMembersChatSeq = 0;

function membersChatId(): string {
  demoMembersChatSeq += 1;
  return `202609-${String(demoMembersChatSeq).padStart(8, "0")}`;
}

export function seedMembersChat(now: number): void {
  const maya = users.get("maya");
  const marco = users.get("marco");
  if (!maya || !marco) return;
  const min = 60_000;
  demoMembersChat = [
    {
      id: membersChatId(),
      kind: "user",
      userId: marco.id,
      userName: marco.name,
      device: "iPhone",
      timestamp: now - 42 * min,
      content:
        "the reset-link fix from Security is in the Dev queue. anyone else's agents quiet this morning?",
      attachments: [],
    },
    {
      id: membersChatId(),
      kind: "user",
      userId: maya.id,
      userName: maya.name,
      device: "MacBook",
      timestamp: now - 39 * min,
      content:
        "Dev is busy, the Slack fix is still open. the release dashboard has the details",
      attachments: [],
    },
    {
      id: membersChatId(),
      kind: "agent",
      userId: maya.id,
      userName: "Dev PM",
      timestamp: now - 20 * min,
      content:
        "Weekly cost report: 38 agents, 1,240 turns, all rooms under budget.",
      attachments: [],
    },
    {
      id: membersChatId(),
      kind: "api",
      userId: marco.id,
      userName: marco.name,
      device: "iPhone",
      timestamp: now - 6 * min,
      content: "reviewing the 2.0 release notes from my phone",
      attachments: [],
    },
  ];
  demoMembersChat.push({
    id: membersChatId(),
    kind: "user",
    userId: marco.id,
    userName: marco.name,
    timestamp: now - min,
    content: "**Thanks!**",
    attachments: [],
    thumbsUp: [
      { kind: "user", userId: maya.id, userName: maya.name },
      { kind: "user", userId: marco.id, userName: marco.name },
      ...["kai", "omar", "nadia"].flatMap((key) => {
        const member = users.get(key);
        return member
          ? [
              {
                kind: "user" as const,
                userId: member.id,
                userName: member.name,
              },
            ]
          : [];
      }),
    ],
  });
  // Two rooms' own chats: the Dev team and Maya's family.
  const roomPost = (
    key: string,
    device: string,
    ago: number,
    content: string,
  ): MembersChatMessage[] => {
    const who = users.get(key);
    return who
      ? [
          {
            id: membersChatId(),
            kind: "user",
            userId: who.id,
            userName: who.name,
            device,
            timestamp: now - ago * min,
            content,
            attachments: [],
          },
        ]
      : [];
  };
  demoOtherRoomChats.clear();
  const dev = state.rooms.find((r) => r.name === "AntiFeed Dev");
  if (dev)
    demoOtherRoomChats.set(dev.id, [
      ...roomPost(
        "kai",
        "MacBook",
        30,
        "QA Tester passed the sync fix on a phone, QA Checker is confirming",
      ),
      ...roomPost(
        "marco",
        "iPhone",
        12,
        "nice. Dev Reviewer 1 still wants a conflict test before we merge",
      ),
    ]);
  const support = state.rooms.find((r) => r.name === "AntiFeed Support");
  if (support)
    demoOtherRoomChats.set(support.id, [
      ...roomPost(
        "jonas",
        "Android",
        20,
        "refund queue is empty, Refunds cleared the last 4",
      ),
      ...roomPost(
        "nadia",
        "Desktop",
        14,
        "great. Support sent the calendar import bug to Dev",
      ),
    ]);
  const side = state.rooms.find((r) => r.name === "Side Projects");
  if (side)
    demoOtherRoomChats.set(side.id, [
      ...roomPost(
        "diego",
        "Laptop",
        35,
        "Bird ID got the robin right 9 times out of 10 last night",
      ),
      ...roomPost(
        "marco",
        "iPhone",
        22,
        "nice. Hiking Maps could use that on the trail pages",
      ),
    ]);
  const family = state.rooms.find((r) => r.name === "Family");
  if (family)
    demoOtherRoomChats.set(family.id, [
      ...roomPost(
        "lena",
        "iPhone",
        55,
        "who's coming saturday? the calendar agent wants a headcount",
      ),
      ...roomPost("victor", "iPad", 41, "Yes. I will bring Grandma."),
      ...roomPost(
        "ines",
        "Android",
        8,
        "Don't make a fuss for my birthday!! but yes 😊",
      ),
    ]);
  demoMembersChat[1].pinnedAt = now - 2 * min;
  demoMembersChat[1].replyTo = {
    id: demoMembersChat[0].id,
    userName: demoMembersChat[0].userName,
    excerpt: demoMembersChat[0].content,
  };
}
// The demo viewer's 1:1 chats, by the peer's user id (task 019e4d7c). Maya
// and Marco have one; the others start empty.
const demoDms = new Map<string, MembersChatMessage[]>();

export function seedDms(now: number): void {
  const maya = users.get("maya");
  const marco = users.get("marco");
  if (!maya || !marco) return;
  const min = 60_000;
  const from = (
    who: UserRecord,
    device: string,
    ago: number,
    content: string,
  ): MembersChatMessage => ({
    id: membersChatId(),
    kind: "user",
    userId: who.id,
    userName: who.name,
    device,
    timestamp: now - ago * min,
    content,
    attachments: [],
  });
  demoDms.clear();
  demoDms.set(marco.id, [
    from(
      marco,
      "iPhone",
      50,
      "can you look at Dependency Watch? it keeps asking for sudo",
    ),
    from(
      maya,
      "MacBook",
      47,
      "on it. it needs apt for one package, approve its sudo request from your Inbox",
    ),
    from(marco, "iPhone", 2, "Thanks!"),
  ]);
}

export function demoDmSummaries(): MemberDmSummary[] {
  return [...demoDms.entries()].map(([peerId, messages]) => ({
    peerId,
    peerName: [...users.values()].find((u) => u.id === peerId)?.name ?? peerId,
    removed: false,
    readPointer: messages.at(-1)?.id ?? null,
    unread: 0,
    lastAt: messages.at(-1)?.timestamp ?? null,
  }));
}

// The 1:1 chat routes, or undefined for any other path.
function demoDmRoute(
  method: string,
  pathname: string,
  body: unknown,
): { handled: true; value: unknown } | undefined {
  if (method === "GET" && pathname === "/api/member-chats")
    return { handled: true, value: { chats: demoDmSummaries() } };
  const m = /^\/api\/users\/([^/]+)\/chat(?:\/(.*))?$/.exec(pathname);
  if (!m) return undefined;
  const maya = users.get("maya")!;
  const peer = [...users.values()].find(
    (u) => u.id === decodeURIComponent(m[1]) || u.name === m[1],
  );
  if (!peer) throw new ApiError(404, "not_found", "");
  if (peer.id === maya.id)
    throw new ApiError(400, "invalid_request", "you cannot chat with yourself");
  const rest = m[2] ?? "";
  const messages = demoDms.get(peer.id) ?? [];
  const emit = (message: MembersChatMessage, updateOnly?: boolean) =>
    shimEmit({
      type: "dm_message",
      peerId: peer.id,
      message,
      ...(updateOnly ? { updateOnly } : {}),
    });
  if (method === "GET" && rest === "")
    return {
      handled: true,
      value: {
        messages: [...messages],
        hasMore: false,
        readPointer: messages.at(-1)?.id ?? null,
        unread: 0,
      },
    };
  if (method === "POST" && rest === "read") {
    const readPointer = messages.at(-1)?.id ?? null;
    shimEmit({ type: "dm_read", peerId: peer.id, readPointer, unread: 0 });
    return { handled: true, value: { readPointer, unread: 0 } };
  }
  if (method === "POST" && rest === "") {
    const b = (body ?? {}) as { text?: unknown; attachments?: unknown };
    if (typeof b.text !== "string")
      throw new ApiError(400, "invalid_request", "text must be a string");
    const attachments = Array.isArray(b.attachments)
      ? (b.attachments as MembersChatMessage["attachments"])
      : [];
    if (!b.text.trim() && attachments.length === 0)
      throw new ApiError(400, "empty", "a message needs text or a file");
    const message: MembersChatMessage = {
      id: membersChatId(),
      kind: "user",
      userId: maya.id,
      userName: maya.name,
      timestamp: Date.now(),
      content: b.text,
      attachments,
    };
    demoDms.set(peer.id, [...messages, message]);
    emit(message);
    return { handled: true, value: message };
  }
  const thumbs = /^([^/]+)\/thumbs-up$/.exec(rest);
  const target = messages.findIndex((x) => x.id === (thumbs?.[1] ?? rest));
  if (target === -1) throw new ApiError(404, "not_found", "");
  if (method === "PUT" && thumbs) {
    const active = (body as { active?: unknown } | undefined)?.active === true;
    const thumbsUp = (messages[target].thumbsUp ?? []).filter(
      (r) => r.userId !== maya.id,
    );
    if (active)
      thumbsUp.push({ kind: "user", userId: maya.id, userName: maya.name });
    const message = { ...messages[target], thumbsUp };
    messages[target] = message;
    emit(message, true);
    return { handled: true, value: message };
  }
  if (messages[target].userId !== maya.id)
    throw new ApiError(403, "forbidden", "");
  if (method === "DELETE") {
    messages.splice(target, 1);
    shimEmit({ type: "dm_deleted", peerId: peer.id, id: rest });
    return { handled: true, value: undefined };
  }
  if (method === "PATCH") {
    const text = (body as { text?: unknown } | undefined)?.text;
    if (typeof text !== "string" || !text.trim())
      throw new ApiError(400, "empty", "a message needs text or a file");
    const message = {
      ...messages[target],
      content: text,
      editedAt: Date.now(),
    };
    messages[target] = message;
    emit(message, true);
    return { handled: true, value: message };
  }
  throw new ApiError(404, "not_found", "");
}

// One company's departments, then rooms for life outside work.
export const DEMO_ROOM_NAMES = [
  "AntiFeed Dev",
  "AntiFeed Growth",
  "AntiFeed Security",
  "AntiFeed Support",
  "Research Swarm",
  "Personal",
  "Family",
  "Side Projects",
] as const;
// The company's rooms and the Research Swarm keep the default office look;
// the rooms for life outside work each have a home look.
export const DEMO_ROOM_SKINS: ReadonlyArray<RoomSkin | undefined> = [
  undefined,
  undefined,
  undefined,
  undefined,
  undefined,
  "living",
  "kitchen",
  "den",
];
// Each room's own decorations and pet, by room, so no two rooms look alike.
// The AntiFeed rooms keep the neon logo, whose colour differs by room; the
// Research Swarm has a painting, and the rooms outside work show their name.
// The first room keeps the preset: the site images show it.
export const DEMO_ROOM_LOOKS: readonly {
  decor: RoomDecorPatch;
  pet: RoomPet;
}[] = [
  { decor: {}, pet: { species: "cat", coat: 0 } },
  {
    decor: { walls: "sky", curtains: "tied" },
    pet: { species: "dog", coat: 0 },
  },
  {
    decor: { walls: "teal", trim: "rail" },
    pet: { species: "tortoise", coat: 0 },
  },
  {
    decor: { walls: "rose", sill: "blossom" },
    pet: { species: "rabbit", coat: 0 },
  },
  {
    decor: { walls: "lilac", wallArt: "landscape", trim: "rail" },
    pet: { species: "cat", coat: 2 },
  },
  {
    decor: { walls: "clay", wallArt: "name", curtains: "tied" },
    pet: { species: "dog", coat: 2 },
  },
  {
    decor: {
      walls: "clinic",
      wallArt: "name",
      curtains: "tied",
      sill: "blossom",
    },
    pet: { species: "rabbit", coat: 2 },
  },
  {
    decor: { wallArt: "name", curtains: "tied", trim: "rail" },
    pet: { species: "tortoise", coat: 1 },
  },
];

// Writes, for each Integrations card and Settings view whose held layout the
// demo's own data decides, the layout that data gives, so a demo visitor's
// first visit holds the shape the answers bring. demo-entry calls it at each
// boot.
// A room's chat (the lobby's is the seeded one; other rooms start empty). A
// post from the demo viewer lands as Maya and fans out through the same wire
// event the real server sends.
const demoOtherRoomChats = new Map<string, MembersChatMessage[]>();
export function demoRoomChat(roomId: string): MembersChatMessage[] {
  if (roomId === LOBBY_ROOM_ID) return demoMembersChat;
  let chat = demoOtherRoomChats.get(roomId);
  if (!chat) {
    chat = [];
    demoOtherRoomChats.set(roomId, chat);
  }
  return chat;
}

function demoRoomChatRoute(
  method: string,
  roomId: string,
  rest: string,
  body: unknown,
): unknown {
  const chat = demoRoomChat(roomId);
  const maya = users.get("maya");
  const pinMatch = /^\/([^/]+)\/pin$/.exec(rest);
  if (method === "PUT" && pinMatch) {
    const index = chat.findIndex((message) => message.id === pinMatch[1]);
    if (index === -1) throw new ApiError(404, "not_found", "");
    const active = (body as { active?: unknown } | undefined)?.active;
    if (typeof active !== "boolean")
      throw new ApiError(400, "invalid_request", "active must be a boolean");
    const { pinnedAt: previous, ...others } = chat[index];
    const message = active
      ? { ...others, pinnedAt: previous ?? Date.now() }
      : others;
    chat[index] = message;
    shimEmit({ type: "room_chat_message", roomId, message, updateOnly: true });
    return message;
  }
  const thumbsUpMatch = /^\/([^/]+)\/thumbs-up$/.exec(rest);
  if (method === "PUT" && thumbsUpMatch) {
    const i = chat.findIndex((m) => m.id === thumbsUpMatch[1]);
    if (i === -1 || !maya)
      throw new ApiError(404, "not_found", "No such message.");
    const active = (body as { active?: unknown } | undefined)?.active;
    if (typeof active !== "boolean")
      throw new ApiError(400, "invalid_request", "active must be a boolean");
    const thumbsUp = (chat[i].thumbsUp ?? []).filter(
      (r) => r.userId !== maya.id || r.agentId,
    );
    if (active)
      thumbsUp.push({ kind: "user", userId: maya.id, userName: maya.name });
    const message = { ...chat[i], thumbsUp };
    chat[i] = message;
    shimEmit({ type: "room_chat_message", roomId, message, updateOnly: true });
    return message;
  }
  const idMatch = /^\/([^/]+)$/.exec(rest);
  if (
    idMatch &&
    idMatch[1] !== "read" &&
    (method === "PATCH" || method === "DELETE")
  ) {
    const id = idMatch[1];
    const i = chat.findIndex((m) => m.id === id);
    if (i === -1) throw new ApiError(404, "not_found", "No such message.");
    if (method === "DELETE") {
      chat.splice(i, 1);
      shimEmit({ type: "room_chat_deleted", roomId, id });
      return undefined;
    }
    const text = (body as { text?: unknown } | undefined)?.text;
    if (typeof text !== "string" || !text.trim()) {
      throw new ApiError(400, "empty", "a message needs text or a file");
    }
    const edited: MembersChatMessage = {
      ...chat[i],
      content: text,
      editedAt: Date.now(),
    };
    chat[i] = edited;
    shimEmit({
      type: "room_chat_message",
      roomId,
      message: edited,
      updateOnly: true,
    });
    return edited;
  }
  if (method === "GET" && rest === "")
    return {
      messages: [...chat],
      pinned: recentMembersChatPins(chat),
      hasMore: false,
      readPointer: chat.at(-1)?.id ?? null,
      unread: 0,
    };
  if (method === "POST" && rest === "") {
    const b = (body ?? {}) as {
      text?: unknown;
      attachments?: unknown;
      device?: unknown;
      replyTo?: unknown;
    };
    if (!maya || typeof b.text !== "string") {
      throw new ApiError(400, "invalid_request", "text must be a string");
    }
    const attachments = Array.isArray(b.attachments)
      ? (b.attachments as MembersChatMessage["attachments"])
      : [];
    if (!b.text.trim() && attachments.length === 0) {
      throw new ApiError(400, "empty", "a message needs text or a file");
    }
    if (b.replyTo !== undefined && typeof b.replyTo !== "string")
      throw new ApiError(
        400,
        "invalid_request",
        "replyTo must be a message id",
      );
    const target =
      b.replyTo === undefined
        ? undefined
        : chat.find((m) => m.id === b.replyTo);
    if (b.replyTo !== undefined && !target)
      throw new ApiError(404, "reply_not_found", "");
    const message: MembersChatMessage = {
      id: membersChatId(),
      ...(target
        ? {
            replyTo: {
              id: target.id,
              userName: target.userName,
              excerpt: membersChatExcerpt(target.content, target.attachments),
            },
          }
        : {}),
      kind: "user",
      userId: maya.id,
      userName: maya.name,
      ...(typeof b.device === "string" && b.device ? { device: b.device } : {}),
      timestamp: Date.now(),
      content: b.text,
      attachments,
    };
    chat.push(message);
    shimEmit({ type: "room_chat_message", roomId, message });
    return message;
  }
  if (method === "POST" && rest === "/read") {
    const lastReadId = (body as { lastReadId?: unknown } | undefined)
      ?.lastReadId;
    const known = chat.some((m) => m.id === lastReadId);
    const readPointer = known
      ? (lastReadId as string)
      : (chat.at(-1)?.id ?? null);
    shimEmit({ type: "room_chat_read", roomId, readPointer, unread: 0 });
    return { readPointer, unread: 0 };
  }
  throw new ApiError(404, "not_found", "");
}

export function roomRoutes(call: DemoCall): unknown {
  const { method, pathname, route, body } = call;
  const dmRoute = demoDmRoute(method, pathname, body);
  if (dmRoute) return dmRoute.value;
  const roomChatMatch = /^\/api\/rooms\/([^/]+)\/chat(\/.*)?$/.exec(pathname);
  if (roomChatMatch)
    return demoRoomChatRoute(
      method,
      decodeURIComponent(roomChatMatch[1]),
      roomChatMatch[2] ?? "",
      body,
    );
  switch (route) {
    // rooms.create - create + broadcast room_created; RETURN { room } (the
    // contract shape; the UI ignores it and relies on the broadcast). No
    // rule-based creator grant in the demo: the single demo user (Maya) is an
    // owner and reaches every room by rule, matching the production no-fan-out.
    case "POST /api/rooms": {
      const b = (body ?? {}) as RoomCreateReq;
      const events = state.createRoom(b.name, b.skin);
      emitEvents(events);
      const created = events.find((e) => e.type === "room_created");
      return { room: created?.room };
    }
  }
  // rooms.{read,set}Instructions - the room pane's text. Listed before the bare
  // /:id route.
  const roomInstructionsMatch = pathname.match(
    /^\/api\/rooms\/([^/]+)\/instructions$/,
  );
  if (roomInstructionsMatch && (method === "GET" || method === "PUT")) {
    const id = decodeURIComponent(roomInstructionsMatch[1]);
    const prompt = () => state.rooms.find((r) => r.id === id)?.prompt ?? null;
    if (!state.rooms.some((r) => r.id === id))
      throw new ApiError(404, "room_not_found", "Room not found");
    if (method === "GET") return demoInstructions(prompt());
    return demoInstructionsPut(body, prompt(), (text) => {
      emitEvents(state.setRoomSettings(id, text));
      return prompt();
    });
  }
  const roomSettingsMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/settings$/);
  // rooms.getSettings - the room's look.
  if (roomSettingsMatch && method === "GET") {
    const id = decodeURIComponent(roomSettingsMatch[1]);
    const room = state.rooms.find((r) => r.id === id);
    return {
      skin: room?.skin ?? null,
      pet: room?.pet ?? null,
      decor: room?.decor ?? null,
      cwd: room?.cwd ?? null,
    };
  }
  // rooms.rename (PATCH) / rooms.close (DELETE) - mutate + broadcast
  // room_renamed / room_closed; no body (204-like). The production close also
  // strips the dead roomId from user records, but the single demo user is an
  // owner (rule-based access, no materialized allowedRooms), so there is nothing
  // to clean up - matching the pre-cutover demo close_room handleCommand.
  const roomIdMatch = pathname.match(/^\/api\/rooms\/([^/]+)$/);
  if (roomIdMatch && (method === "PATCH" || method === "DELETE")) {
    const id = decodeURIComponent(roomIdMatch[1]);
    if (method === "PATCH") {
      const b = (body ?? {}) as RoomRenameReq;
      // PATCH is a partial update: the settings pane sends whichever of name,
      // pet, skin, decor and cwd changed, the pet picker sends a pet, and any
      // of them may arrive alone. A backRoom key is ignored, as on the server.
      if (typeof b.name === "string") emitEvents(state.renameRoom(id, b.name));
      if (b.pet !== undefined) emitEvents(state.setRoomPet(id, b.pet));
      if (b.skin !== undefined) emitEvents(state.setRoomSkin(id, b.skin));
      if (b.decor !== undefined) emitEvents(state.setRoomDecor(id, b.decor));
      if (b.cwd !== undefined)
        emitEvents(state.setRoomCwd(id, b.cwd?.trim() || null));
      return undefined;
    }
    emitEvents(state.closeRoom(id));
    return undefined;
  }
  // rooms.swapDesks (POST /api/rooms/:roomId/swap-desks) - swap + broadcast.
  const swapDesksMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/swap-desks$/);
  if (swapDesksMatch && method === "POST") {
    const roomId = decodeURIComponent(swapDesksMatch[1]);
    const b = (body ?? {}) as SwapDesksReq;
    emitEvents(state.swapDesks(b.deskA, b.deskB, roomId));
    return undefined;
  }
  return NO_ROUTE;
}
