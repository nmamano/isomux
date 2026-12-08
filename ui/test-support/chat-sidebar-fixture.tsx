// The desktop chat sidebar's office (task c61316be), through the real App,
// store and socket shim. Shared by the ui/App.chat-sidebar*.dom.test.tsx
// files, one subject per file because the 5 s cap is per file. Import it with
// `await import(...)` after setUpDomTestFile(), like every DOM module.
//
// The office: two rooms. r1 holds Scout (desk 0), Ranger (desk 1) and, in its
// back room, Builder; r2 holds Faraway (desk 0) and, in its back room,
// Backbencher. The lobby holds the receptionist. A test can seat other agents
// with setAgents.
//
// The sidebar's hooks, which the tests and the worker share (agreed with the
// worker at the design, 2026-11-11):
//   nav[data-chat-sidebar]                   the sidebar
//   button[data-sidebar-collapse]            its collapse button
//   button[data-show-sidebar]                the chat header's Show sidebar
//   button[data-log-back]                    the chat header's Back button
//   button[data-sidebar-nav="<row>"]         office, new-agent, room-chat
//                                            and the pages (asks, tasks,
//                                            cronjobs, apps, skills,
//                                            integrations, settings)
//   [data-sidebar-badge]                     a row's count, absent at 0
//   button[data-sidebar-room="<roomId>"]     a room header, aria-expanded
//   button[data-sidebar-back-room="<roomId>"] a room's Back room row,
//                                            aria-expanded
//   button[data-sidebar-agent="<agentId>"]   an agent row, rendered only while
//                                            its section is open;
//                                            aria-current="page" on the open
//                                            agent's row
//
// The human chats (task 019e4d7c, agreed with the worker at the Part B stub):
//   [data-sidebar-members]                   the Members section header
//   button[data-sidebar-member="<userId>"]   a member row; data-removed on a
//                                            removed peer, data-online on an
//                                            online member, aria-current="page"
//                                            on the open chat's row
//   [data-sidebar-member-settings]           a member row's settings button
//                                            (owners)
//   [data-sidebar-unread-dot]                the collapsed sidebar's open
//                                            button, while a human chat has
//                                            unread
//   [data-human-chat="members"|"<userId>"]   the full-screen human chat
//   [data-member-settings]                   its header's settings button
//   [data-chat-switcher]                     its title where no sidebar shows,
//   [data-chat-switcher-option="members"|"<userId>"]  and the options
//   [data-peer-removed]                      the notice that replaces the
//                                            composer for a removed peer
//   [data-lobby-chat-fab]                    the lobby's chat button
// Added by task 5dac6b9b (agreed with the worker, 2026-11-12):
//   [data-sidebar-room-summary="<roomId>"]   a folded room header's summary
//   [data-sidebar-back-room-summary="<roomId>"] a folded back room's summary
//   [data-sidebar-room-working="<n>"]        in a summary: the green dot and
//                                            the working count, absent at 0
//                                            (its badge: [data-sidebar-badge])
//   [data-sidebar-back-room-agents]          the indented list of a back room
//   [data-sidebar-tucked-rooms]              the list under Tucked rooms
//   button[data-sidebar-pin="<agentId>"]     an agent row's pin button,
//                                            aria-pressed when pinned
//   [data-agent-menu-pin="pin|unpin"]        the desk menu's pin item
//   button[data-sidebar-section="pinned|recent"] a section header,
//                                            aria-expanded, absent when empty
//   [data-sidebar-section-agents="pinned|recent"] that section's rows
//   [data-sidebar-slot]                      the sidebar's slot, its width in
//                                            style
//   [data-sidebar-resizer]                   the slot's right edge
//   nav[data-sidebar-closing]                the sidebar while it slides out
// Added by task b2889127 (agreed with the worker, 2026-11-12):
//   button[data-sidebar-pin="member:<userId>"] a live member row's pin
//                                            button, aria-pressed when pinned
//   button[data-sidebar-member="<userId>"]   also in Pinned's
//                                            [data-sidebar-section-agents],
//                                            mixed with the agent rows
// Added by task 3cced5be (the phone drawer, agreed with the worker,
// 2026-11-13):
//   [data-phone-sidebar]                     the drawer, present only while
//                                            open; it holds the same
//                                            nav[data-chat-sidebar]
//   [data-phone-sidebar-backdrop]            its dimmed backdrop
//   button[data-show-sidebar]                also the drawer's opener in the
//                                            phone office bar and the phone
//                                            chat headers
// Added by task c921308f (agreed with the worker, 2026-11-12): a settings
// button, the first button of its row's actions, before the plus or the pin:
//   button[data-sidebar-room-settings="<roomId>"] a room header's
//   button[data-sidebar-agent-settings="<agentId>"] an agent row's

import { afterAll, afterEach, beforeEach, expect } from "bun:test";
import { act, fireEvent, render } from "@testing-library/react";
import { createElement } from "react";
import { App } from "../App.tsx";
import { SceneDecorationContext } from "../office/scene-decoration.tsx";
import { FeaturesProvider, StoreProvider, initialState } from "../store.tsx";
import type { Features } from "../../shared/features.ts";
import { setApiShim } from "../api.ts";
import { resetInboxSeenForTests } from "../inbox-seen.ts";
import { connect, setShim, shimEmit } from "../ws.ts";
import { BACK_SEAT_BASE } from "../../shared/desks.ts";
import { selfUserRecord } from "./language-fixture.tsx";
import { saveView } from "../view-persistence.ts";
import {
  LOBBY_ROOM_ID,
  type AgentInfo,
  type AskEntry,
  type MemberDmSummary,
  type MembersChatMessage,
  type MembersChatSummary,
  type UserPublicWire,
  type UserRecord,
} from "../../shared/types.ts";
import type { MemberPack } from "../../shared/pack-fit.ts";

export type View = ReturnType<typeof render>;

const base = {
  cwd: "~",
  state: "idle",
  agentType: "claude",
  modelFamily: "opus",
  topic: null,
  capabilities: {},
  outfit: {
    color: "#4A90D9",
    hair: "#222",
    hairStyle: "short",
    skin: "#FFD5B8",
    beard: "none",
    accessory: "none",
    hat: "none",
  },
};

export function agentAt(
  id: string,
  roomId: string,
  desk: number,
  extra: Partial<AgentInfo> = {},
): AgentInfo {
  return {
    ...base,
    id,
    name: `Agent ${id}`,
    roomId,
    desk,
    ...extra,
  } as unknown as AgentInfo;
}

export const scout = agentAt("a1", "r1", 0);
export const ranger = agentAt("a2", "r1", 1);
export const builder = agentAt("a3", "r1", BACK_SEAT_BASE);
export const faraway = agentAt("a4", "r2", 0);
export const backbencher = agentAt("a5", "r2", BACK_SEAT_BASE);
export const receptionist = agentAt("a6", LOBBY_ROOM_ID, 0);

const DEFAULT_AGENTS = [
  scout,
  ranger,
  builder,
  faraway,
  backbencher,
  receptionist,
];

const ROOMS = [
  { id: "r1", name: "First room", prompt: null, canCloseWhenEmpty: true },
  { id: "r2", name: "Second room", prompt: null, canCloseWhenEmpty: true },
];
// A third room, only in the tests that seat it (setRooms).
export const THIRD_ROOM = {
  id: "r3",
  name: "Third room",
  prompt: null,
  canCloseWhenEmpty: true,
};
let rooms: typeof ROOMS = ROOMS;
export function setRooms(next: typeof ROOMS): void {
  rooms = next;
}
export const ALL_ROOMS = [...ROOMS, THIRD_ROOM];

let agents: AgentInfo[] = DEFAULT_AGENTS;
export function setAgents(next: AgentInfo[]): void {
  agents = next;
}
let asks: AskEntry[] = [];
export function setAsks(next: AskEntry[]): void {
  asks = next;
}
// A gate on GET /api/asks (task 73b5c130): while one is held, the read waits
// for release(), and with release(true) it fails. Reset before each test.
let asksGate: { wait: Promise<void>; failed: boolean } | null = null;
export function holdAsks(): { release: (fail?: boolean) => Promise<void> } {
  let open!: () => void;
  const gate = {
    wait: new Promise<void>((resolve) => {
      open = resolve;
    }),
    failed: false,
  };
  asksGate = gate;
  return {
    release: (fail = false) =>
      act(async () => {
        gate.failed = fail;
        open();
        await new Promise((resolve) => setTimeout(resolve, 0));
      }),
  };
}
export const ask = (id: string, agentId: string): AskEntry => ({
  id,
  agentId,
  memberUserId: "u1",
  prompt: `Question ${id}?`,
  createdAt: 1_000,
  updatedAt: 1_000,
});
// The self record user_self_updated carries after boot, or null for the
// default one (boot() always sends one, as the server does).
let selfUser: UserRecord | null = null;
export function setSelfPack(pack: MemberPack): void {
  selfUser = {
    ...selfUserRecord(null),
    id: "u1",
    name: "member",
    role: "member",
    allowedRooms: ["r1", "r2"],
    pack,
  };
}
// The member's own full record, with `over` on top (tucked rooms, a role).
export function setSelfUser(over: Partial<UserRecord>): void {
  selfUser = {
    ...selfUserRecord(null),
    id: "u1",
    name: "member",
    role: "member",
    allowedRooms: ["r1", "r2", "r3"],
    ...over,
  };
}
// The role session_context carries; "member" unless a test sets "owner".
let role: "member" | "owner" = "member";
export function setRole(next: "member" | "owner"): void {
  role = next;
}
// POST /api/agents bodies (a spawn), in order.
export const spawns: Record<string, unknown>[] = [];
// PUT /api/me/view/* writes, in order.
export const viewWrites: { path: string; body: unknown }[] = [];

// The other members (users_list after full_state, with "member" itself), who
// is online, and full_state's 1:1 chat summaries (absent: not sent).
let members: UserPublicWire[] = [];
export function setMembers(next: UserPublicWire[]): void {
  members = next;
}
export const memberWire = (id: string, name: string): UserPublicWire => ({
  id,
  name,
  role: "member",
  avatarColor: "#4a90d9",
  avatarVariant: "classic",
  createdAt: 0,
});
let onlineIds: string[] = [];
export function setOnline(next: string[]): void {
  onlineIds = next;
}
let memberDms: MemberDmSummary[] | undefined;
export function setMemberDms(next: MemberDmSummary[] | undefined): void {
  memberDms = next;
}
// full_state's room chat summaries (task 5b055cf3), by room id: by default
// the lobby and every room in `rooms`, with nothing unread; null sends none
// (a permission pack without the room chats area).
let roomChatUnread: Record<string, number> | null | undefined;
export function setRoomChats(next: Record<string, number> | null): void {
  roomChatUnread = next;
}
function roomChatSummaries(): Record<string, MembersChatSummary> | undefined {
  if (roomChatUnread === null) return undefined;
  const unread =
    roomChatUnread ??
    Object.fromEntries(
      [LOBBY_ROOM_ID, ...rooms.map((r) => r.id)].map((id) => [id, 0]),
    );
  return Object.fromEntries(
    Object.entries(unread).map(([id, n]) => [
      id,
      { readPointer: null, unread: n },
    ]),
  );
}
// GET /api/users/<id>/chat answers, by peer id; an empty page otherwise.
export const dmPages: Record<string, MembersChatMessage[]> = {};
// While true, every 1:1 chat page request fails.
let dmFail = false;
export function setDmFail(next: boolean): void {
  dmFail = next;
}
// Every API call, in order.
export const requests: { method: string; path: string; body: unknown }[] = [];

/** The entry the page loaded on: the office. */
export const LOAD_ENTRY = { loadEntry: true };

let savedWidth: PropertyDescriptor | undefined;
export function setWindowWidth(width: number): void {
  savedWidth ??= Object.getOwnPropertyDescriptor(window, "innerWidth");
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
  });
}

export function setUpChatSidebarTests(): void {
  setApiShim(async (method, path, body) => {
    requests.push({ method, path, body });
    const dm = /^\/api\/users\/([^/?]+)\/chat(\/[^?]*)?(\?.*)?$/.exec(path);
    if (dm) {
      const peerId = decodeURIComponent(dm[1]);
      const rest = dm[2] ?? "";
      if (method === "GET" && rest === "") {
        if (dmFail) throw new Error("offline");
        return {
          messages: dmPages[peerId] ?? [],
          hasMore: false,
          readPointer: null,
          unread: 0,
        };
      }
      if (method === "POST" && rest === "/read")
        return {
          readPointer: (body as { lastReadId?: string })?.lastReadId ?? null,
          unread: 0,
        };
      if (method === "POST" && rest === "") {
        const text = (body as { text?: string })?.text ?? "";
        return {
          id: `202611-${(requests.length + 0x100).toString(16).padStart(8, "0")}`,
          kind: "user",
          userId: "u1",
          userName: "member",
          timestamp: 9_000,
          content: text,
          attachments: [],
        } satisfies MembersChatMessage;
      }
      return {};
    }
    if (path === "/api/member-chats") return { chats: memberDms ?? [] };
    if (path === "/api/asks") {
      const gate = asksGate;
      if (gate) {
        await gate.wait;
        if (gate.failed) throw new Error("offline");
      }
      return asks;
    }
    if (path === "/api/asks/others") return [];
    if (/^\/api\/rooms\/[^/]+\/chat(\?|$)/.test(path))
      return { messages: [], hasMore: false, readPointer: null, unread: 0 };
    if (path === "/api/apps") return [];
    if (method === "POST" && path === "/api/agents") {
      spawns.push(body as Record<string, unknown>);
      return { agent: agentAt("new", "r1", 7) };
    }
    if (method === "GET" && /^\/api\/tasks(\?|$)/.test(path)) return [];
    // The Automations page's runs.
    if (path === "/api/cron-runs") return { jobs: [] };
    // The spawn dialog's reads.
    if (path === "/api/me/rooms") return { rooms };
    // The Settings page's reads.
    if (path.startsWith("/api/memory"))
      return { text: "", version: "0", size: 0, cap: 4000 };
    if (method === "GET" && path === "/api/office/settings")
      return { prompt: null, name: null, version: "1" };
    if (method === "GET" && /^\/api\/rooms\/[^/]+\/settings$/.test(path))
      return { prompt: null, version: "1" };
    if (path === "/api/removed-members") return { members: [] };
    // An owner's member editor reads the invites (a pending sign-in link).
    if (path === "/api/invites") return { invites: [] };
    if (method === "GET" && path === "/api/office/instructions")
      return { instructions: null, version: "1" };
    if (method === "GET" && /^\/api\/rooms\/[^/]+\/instructions$/.test(path))
      return { instructions: null, version: "1" };
    if (path === "/api/validate/cwd") return { ok: true };
    if (/^\/api\/agents\/[^/]+\/sessions/.test(path))
      return { sessions: [], currentSessionId: null };
    if (path.startsWith("/api/backends/")) return { models: [] };
    // The member's view writes (order, tucked, pinned), in order.
    if (method === "PUT" && path.startsWith("/api/me/view/")) {
      viewWrites.push({ path, body });
      return undefined;
    }
    if (path.startsWith("/api/me/") || path === "/api/sessions")
      throw new Error("no fixture");
    return {};
  });
  afterAll(() => {
    setApiShim(null);
    setShim(
      () => {},
      () => {},
    );
    connect(
      () => {},
      () => {},
    );
  });
  beforeEach(() => {
    agents = DEFAULT_AGENTS;
    rooms = ROOMS;
    role = "member";
    asks = [];
    asksGate = null;
    selfUser = null;
    spawns.length = 0;
    members = [];
    onlineIds = [];
    memberDms = undefined;
    roomChatUnread = undefined;
    for (const id of Object.keys(dmPages)) delete dmPages[id];
    dmFail = false;
    requests.length = 0;
    viewWrites.length = 0;
    resetInboxSeenForTests();
    window.localStorage.clear();
    // A desktop window wide enough that the sidebar starts open.
    setWindowWidth(1440);
  });
  afterEach(() => {
    if (savedWidth) Object.defineProperty(window, "innerWidth", savedWidth);
    savedWidth = undefined;
  });
}

/** Load the office at `path` ("/" by default), signed in as "member", on the
 *  load entry. `features` is the office the App runs in: production unless a
 *  test passes another, as the landing-page embed does. */
export async function boot(features?: Features, path = "/"): Promise<View> {
  window.history.replaceState(LOAD_ENTRY, "", path);
  let hydrated!: () => void;
  const hydration = new Promise<void>((resolve) => {
    hydrated = resolve;
  });
  setShim(
    () => {},
    () => {
      shimEmit({
        type: "session_context",
        context: { username: "member", userId: "u1", role },
      } as never);
      shimEmit({
        type: "full_state",
        agents,
        rooms,
        office: { name: "Test Office" },
        recentCwds: [],
        killedAgents: [],
        interactions: [],
        ...(memberDms ? { memberDms } : {}),
        ...(roomChatSummaries() ? { roomChats: roomChatSummaries() } : {}),
      } as never);
      if (members.length > 0)
        shimEmit({
          type: "users_list",
          users: [{ ...memberWire("u1", "member"), role }, ...members],
        } as never);
      if (onlineIds.length > 0)
        shimEmit({
          type: "presence_list",
          entries: [],
          totalOnlineUsers: onlineIds.length,
          onlineUserIds: onlineIds,
        } as never);
      // The server always sends the member's own full record; with no
      // setSelfUser or setSelfPack, a plain one (no pack).
      shimEmit({
        type: "user_self_updated",
        user: selfUser ?? {
          ...selfUserRecord(null),
          id: "u1",
          name: "member",
          role,
          allowedRooms: ["r1", "r2", "r3"],
        },
      } as never);
      hydrated();
    },
  );
  const app = createElement(
    StoreProvider,
    null,
    createElement(
      SceneDecorationContext.Provider,
      { value: false },
      createElement(App),
    ),
  );
  const view = render(
    features
      ? createElement(FeaturesProvider, { features, children: app })
      : app,
  );
  await act(async () => {
    await hydration;
  });
  // Let GET /api/asks land.
  await act(async () => {});
  await act(async () => {});
  return view;
}

/** Resize the window to `width` and let the store's 150 ms resize debounce
 *  run, so isMobile follows (the store reads the width once at import). */
export async function resizeWindow(width: number): Promise<void> {
  setWindowWidth(width);
  await act(async () => {
    window.dispatchEvent(new Event("resize"));
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
}

/** boot() as a load on a 390 px phone: the store starts as a phone, as it
 *  does when it reads the width at a real load (its initialState, read once
 *  at import, would otherwise say whatever width the first importer had). */
export async function bootPhone(
  features?: Features,
  path = "/",
): Promise<View> {
  setWindowWidth(390);
  const was = initialState.isMobile;
  initialState.isMobile = true;
  try {
    return await boot(features, path);
  } finally {
    initialState.isMobile = was;
  }
}

export async function press(key: string): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

export async function goBack(): Promise<void> {
  await act(async () => {
    window.history.back();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** The chat of the agent at desk 0 of the room in view, as "1" opens it from
 *  the office: Scout's, at boot. */
export async function openFirstDesk(view: View): Promise<void> {
  await press("1");
  expect(chatOpen(view)).toBe(true);
}

/** The sidebar, or null when it is hidden or sliding out (task 5dac6b9b: a
 *  closing sidebar stays mounted, inert, for its slide). */
export const sidebar = (view: View) =>
  view.container.querySelector<HTMLElement>(
    "nav[data-chat-sidebar]:not([data-sidebar-closing])",
  );
export const chatOpen = (view: View) =>
  view.container.querySelector(".log-view-shell") !== null;
export const backScreen = (view: View) =>
  view.container.querySelector("[data-back-room]") !== null;
export const activeRoom = (view: View) =>
  view.container
    .querySelector("[data-active-room-tab] [data-room-tab-button]")
    ?.getAttribute("data-room-tab-button") ?? null;

export const navRow = (view: View, row: string) =>
  view.container.querySelector<HTMLButtonElement>(
    `nav[data-chat-sidebar] button[data-sidebar-nav="${row}"]`,
  );
export const agentRow = (view: View, agentId: string) =>
  view.container.querySelector<HTMLButtonElement>(
    `nav[data-chat-sidebar] button[data-sidebar-agent="${agentId}"]`,
  );
export const roomHeader = (view: View, roomId: string) =>
  view.container.querySelector<HTMLButtonElement>(
    `nav[data-chat-sidebar] button[data-sidebar-room="${roomId}"]`,
  );
export const backRoomRow = (view: View, roomId: string) =>
  view.container.querySelector<HTMLButtonElement>(
    `nav[data-chat-sidebar] button[data-sidebar-back-room="${roomId}"]`,
  );
/** The ids of the agent rows marked as the open agent's. */
export const currentRows = (view: View) =>
  [
    ...view.container.querySelectorAll(
      'nav[data-chat-sidebar] button[data-sidebar-agent][aria-current="page"]',
    ),
  ].map((row) => row.getAttribute("data-sidebar-agent"));

export async function click(el: Element | null): Promise<void> {
  expect(el).not.toBeNull();
  await act(async () => fireEvent.click(el!));
}

/** Open a back agent's chat through the sidebar: its room's Back room row,
 *  then its row. */
export async function openBackAgent(
  view: View,
  roomId: string,
  agentId: string,
): Promise<void> {
  if (roomHeader(view, roomId)?.getAttribute("aria-expanded") !== "true")
    await click(roomHeader(view, roomId));
  if (backRoomRow(view, roomId)?.getAttribute("aria-expanded") !== "true")
    await click(backRoomRow(view, roomId));
  await click(agentRow(view, agentId));
  expect(chatOpen(view)).toBe(true);
  expect(currentRows(view)).toEqual([agentId]);
}

// The walk of every sidebar button (task c61316be: no entry hides the
// sidebar), in three files because the 5 s cap is per file (tasks ecc302ca,
// 1c38eae6): ui/App.chat-sidebar-walk-nav.dom.test.tsx walks the page rows
// (isNavRow), ui/App.chat-sidebar-walk-agents.dom.test.tsx the buttons inside
// an agent row (inAgentRow), and ui/App.chat-sidebar-walk.dom.test.tsx every
// other button. The three picks cover every button, so a button added later
// is walked by one of them. A picked button that shows only after a click of another pick is
// not walked; each file's expected list holds today's buttons.

/** A third room the member tucked, with one agent at a desk and one in its
 *  back room. */
export const thirdDesk = agentAt("a7", "r3", 0);
export const thirdBack = agentAt("a8", "r3", BACK_SEAT_BASE);
/** One agent per place: a desk and a back room of two rooms and of a tucked
 *  room, and the lobby. A second agent at the same place adds clicks, not
 *  cases. */
export const WALK_AGENTS = [
  scout,
  builder,
  faraway,
  backbencher,
  receptionist,
  thirdDesk,
  thirdBack,
];

/** The walk's office, booted with the sidebar open. */
export async function bootWalk(): Promise<View> {
  setRooms(ALL_ROOMS);
  setAgents(WALK_AGENTS);
  setSelfUser({ tucked: ["r3"] });
  const view = await boot();
  expect(sidebar(view)).not.toBeNull();
  return view;
}

/** A button's identity: its data-sidebar-* attributes. Every sidebar button
 *  carries one, so the walk can tell entries apart. data-sidebar-muted is a
 *  look, not an identity: a pinned agent's row in its room is muted, and it
 *  opens the same chat as its Pinned row. */
export function entryKey(button: Element): string {
  return button
    .getAttributeNames()
    .filter(
      (name) =>
        name.startsWith("data-sidebar-") && name !== "data-sidebar-muted",
    )
    .sort()
    .map((name) => `${name}=${button.getAttribute(name)}`)
    .join(" ");
}

const COLLAPSE = "data-sidebar-collapse=";

/** A button in an agent row: the row, its settings and its pin. */
export const inAgentRow = (button: Element) =>
  button.closest(".chat-sidebar-agent") !== null;

/** A page row of the sidebar: Office, Members chat and the pages. */
export const isNavRow = (button: Element) =>
  button.hasAttribute("data-sidebar-nav");

/** Click each sidebar button that `pick` accepts once, and assert after each
 *  click that the sidebar is still open. Before that, open each closed section
 *  that `pick` does not accept (and assert the same), so its buttons show.
 *  Returns the keys of every button it clicked. */
export async function walkSidebar(
  view: View,
  pick: (button: Element) => boolean,
): Promise<Set<string>> {
  const visited = new Set<string>();
  for (let step = 0; step < 200; step++) {
    const buttons = [
      ...sidebar(view)!.querySelectorAll<HTMLButtonElement>("button"),
    ];
    // Every button names itself.
    expect(buttons.filter((b) => entryKey(b) === "").length).toBe(0);
    const fresh = buttons.filter(
      (b) => !visited.has(entryKey(b)) && entryKey(b) !== COLLAPSE,
    );
    const picked = fresh.filter(pick);
    // A closed section the walk does not pick first, then a closed section or
    // a plain entry it picks; an open header it picks (whose click would close
    // it and hide entries not walked yet) last.
    const next =
      fresh.find(
        (b) => !pick(b) && b.getAttribute("aria-expanded") === "false",
      ) ??
      picked.find((b) => b.getAttribute("aria-expanded") !== "true") ??
      picked[0];
    if (next === undefined) return visited;
    const key = entryKey(next);
    visited.add(key);
    await click(next);
    expect({ key, sidebar: sidebar(view) !== null }).toEqual({
      key,
      sidebar: true,
    });
  }
  throw new Error("the sidebar walk did not end in 200 clicks");
}

// The sidebar search (task 0f0b78ea), for ui/App.chat-sidebar-search*.dom
// tests. Hooks agreed with the worker at the stub (2026-11-30):
//   nav[data-chat-sidebar] input[type="search"]   the field
//   [data-sidebar-search-results]                 the results, present only
//                                                 while the query is not blank
//   button[data-sidebar-agent="<id>"] and button[data-sidebar-member="<id>"]
//                                                 a hit's row, in it
//   [data-sidebar-search-active]                  on the highlighted hit's
//                                                 row button, one at a time
//   [data-sidebar-search-none]                    the no-match line
// The lists block ([data-sidebar-block="lists"]) is not in the DOM while
// results show; the page rows ([data-sidebar-block="top"]) stay, above the
// field (Nil, sign-off 2026-11-30).

/** The fixture's office, with names a search can tell apart: "scout" finds
 *  Scout (starts with it), then Bench Scout and Far Scout (a word starts
 *  with it), by name. */
export const SEARCH_AGENTS = [
  agentAt("a1", "r1", 0, { name: "Scout" }),
  agentAt("a2", "r1", 1, { name: "Ranger" }),
  agentAt("a3", "r1", BACK_SEAT_BASE, { name: "Builder" }),
  agentAt("a4", "r2", 0, { name: "Far Scout" }),
  agentAt("a5", "r2", BACK_SEAT_BASE, { name: "Bench Scout" }),
  agentAt("a6", LOBBY_ROOM_ID, 0, { name: "Front Desk" }),
];

const inSidebar = (view: View, selector: string) =>
  view.baseElement.querySelector<HTMLElement>(
    `nav[data-chat-sidebar] ${selector}`,
  );
export function searchField(view: View): HTMLInputElement {
  const el = inSidebar(view, 'input[type="search"]') as HTMLInputElement | null;
  expect(el).not.toBeNull();
  return el!;
}
export async function typeSearch(view: View, query: string): Promise<void> {
  await act(async () => {
    fireEvent.change(searchField(view), { target: { value: query } });
  });
}
/** A keydown in the field; false when the handler prevented the default. */
export async function searchKey(
  view: View,
  key: string,
  init: KeyboardEventInit = {},
): Promise<boolean> {
  let kept = true;
  await act(async () => {
    kept = fireEvent.keyDown(searchField(view), { key, ...init });
  });
  return kept;
}
export const searchResults = (view: View) =>
  inSidebar(view, "[data-sidebar-search-results]");
/** The hits in order: an agent's id, or "member:<id>". */
export const searchHits = (view: View) =>
  [
    ...(searchResults(view)?.querySelectorAll(
      "button[data-sidebar-agent], button[data-sidebar-member]",
    ) ?? []),
  ].map(
    (b) =>
      b.getAttribute("data-sidebar-agent") ??
      `member:${b.getAttribute("data-sidebar-member")}`,
  );
/** The highlighted hits, in the same form (one when a highlight shows). */
export const searchActive = (view: View) =>
  [
    ...(searchResults(view)?.querySelectorAll("[data-sidebar-search-active]") ??
      []),
  ].map(
    (b) =>
      b.getAttribute("data-sidebar-agent") ??
      `member:${b.getAttribute("data-sidebar-member")}`,
  );
export const searchHitRow = (view: View, agentId: string) =>
  searchResults(view)?.querySelector<HTMLElement>(
    `button[data-sidebar-agent="${agentId}"]`,
  ) ?? null;
export const listsShown = (view: View) =>
  inSidebar(view, '[data-sidebar-block="lists"]') !== null;
export const pageRowsShown = (view: View) =>
  inSidebar(view, '[data-sidebar-block="top"]') !== null;

// Added by task ed329783 (Tab follows where the chat was opened, agreed with
// the worker, 2026-12-08), for ui/App.chat-sidebar-cycle*.dom.test.tsx: the
// rows of the Pinned and Recent sections are the
// [data-sidebar-section-agents] rows above; every other agent row is a room
// row. Queried from baseElement, so the phone drawer is in reach.

/** The office on the front of r1, no chat. */
export async function bootInR1(): Promise<View> {
  saveView("member", {
    roomId: "r1",
    agentId: null,
    panel: null,
    lobby: false,
  });
  const view = await boot();
  expect(chatOpen(view)).toBe(false);
  return view;
}

/** The open agent's chat, by the tab title (desktop and phone alike). */
export const titleAgent = () =>
  /Agent (a\d+)/.exec(document.title)?.[1] ?? null;
/** `agentId`'s row in the Pinned or Recent section. */
export const listRow = (
  view: View,
  section: "pinned" | "recent",
  agentId: string,
) =>
  view.baseElement.querySelector<HTMLButtonElement>(
    `nav[data-chat-sidebar] [data-sidebar-section-agents="${section}"] button[data-sidebar-agent="${agentId}"]`,
  );
/** `agentId`'s row in its room, with the room's section opened. */
export async function roomRow(
  view: View,
  roomId: string,
  agentId: string,
): Promise<HTMLButtonElement | null> {
  if (roomHeader(view, roomId)?.getAttribute("aria-expanded") !== "true")
    await click(roomHeader(view, roomId));
  const rows = view.baseElement.querySelectorAll<HTMLButtonElement>(
    `nav[data-chat-sidebar] button[data-sidebar-agent="${agentId}"]`,
  );
  return (
    [...rows].find((r) => !r.closest("[data-sidebar-section-agents]")) ?? null
  );
}
/** Every agent row marked as the open agent's, as "<section>:<agentId>":
 *  section "pinned", "recent" or "room". */
export const markedRows = (view: View) =>
  [
    ...view.baseElement.querySelectorAll(
      'nav[data-chat-sidebar] button[data-sidebar-agent][aria-current="page"]',
    ),
  ].map(
    (row) =>
      `${row.closest("[data-sidebar-section-agents]")?.getAttribute("data-sidebar-section-agents") ?? "room"}:${row.getAttribute("data-sidebar-agent")}`,
  );
export async function pressShiftTab(): Promise<void> {
  await act(async () => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Tab",
        shiftKey: true,
        bubbles: true,
      }),
    );
  });
}
