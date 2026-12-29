// The previous conversation (task cf2a3311, GitHub #112), through the real
// App and store over a fake socket (lazy-chat-fixture.tsx): agent a1's chat
// open at boot, its sessions from GET /api/agents/a1/sessions, the sends it
// makes recorded. Shared by ui/App.previous-conversation*.dom.test.tsx
// (several files because the DOM cap is per file). Import it with
// `await import(...)` after setUpDomTestFile(), like every DOM module.
//
// Markers the tests read:
//   [data-previous-conversation]  the link (alone at the top, or the carried
//                                 reply's label); its text holds the title
//   [data-session-read="<id>"]    the read view of that past session

import { beforeEach, expect } from "bun:test";
const { act, fireEvent } = await import("@testing-library/react");
const lazy = await import("./lazy-chat-fixture.tsx");
const { setApiShim } = await import("../api.ts");
const { saveView } = await import("../view-persistence.ts");
const { setChatSidebar } = await import("../device-settings.ts");
type AgentInfo = import("../../shared/types.ts").AgentInfo;
type LogEntry = import("../../shared/types.ts").LogEntry;
type SessionInfo = import("../../shared/types.ts").SessionInfo;
type TaskItem = import("../../shared/types.ts").TaskItem;
type FakeSocket = import("./lazy-chat-fixture.tsx").FakeSocket;
export type View = { container: HTMLElement };

export const { commands, deliver, entry, settle, sockets } = lazy;

// a1 waits for the member, and its engine can edit: the live chat's user
// messages show their edit button.
export const A = {
  ...lazy.agentIn("a1", 0),
  state: "waiting_for_response",
  capabilities: { edit: true },
} as unknown as AgentInfo;

export const CURRENT = "sess-current";
export const session = (
  sessionId: string,
  lastModified: number,
  topic: string,
): SessionInfo => ({ sessionId, lastModified, topic });
// Newest first: the agent's conversation, then two past ones.
export const PAST = session("sess-past", 200, "Quarterly numbers");
export const OLDER = session("sess-older", 100, "Budget draft");

let sessions: SessionInfo[] = [];
let currentSessionId: string | null = CURRENT;
export function setSessions(
  next: SessionInfo[],
  current: string | null = CURRENT,
) {
  sessions = next;
  currentSessionId = current;
}
export const sentMessages: { path: string; body: Record<string, unknown> }[] =
  [];

export function setUpPreviousConversationTests() {
  lazy.setUpLazyChatTests();
  setApiShim(async (method, path, body) => {
    if (path === `/api/agents/${A.id}/sessions`)
      return { sessions, currentSessionId };
    if (method === "POST" && /^\/api\/agents\/[^/]+\/messages$/.test(path)) {
      sentMessages.push({ path, body: body as Record<string, unknown> });
      return { ok: true };
    }
    if (path === "/api/asks" || path === "/api/asks/others") return [];
    if (path === "/api/apps") return [];
    if (/^\/api\/rooms\/[^/]+\/chat(\?|$)/.test(path))
      return { messages: [], hasMore: false, readPointer: null, unread: 0 };
    if (path.startsWith("/api/tasks")) return [];
    return {};
  });
  beforeEach(() => {
    sentMessages.length = 0;
    setSessions([session(CURRENT, 300, "Now"), PAST, OLDER]);
  });
}

export const userMessage = (id: string): LogEntry =>
  ({
    id,
    agentId: A.id,
    kind: "user_message",
    content: `content-${id}`,
    timestamp: 1_000,
  }) as LogEntry;
export const carried = (id: string): LogEntry =>
  ({
    id,
    agentId: A.id,
    kind: "system",
    content: `content-${id}`,
    timestamp: 1_000,
    metadata: { carriedReply: true },
  }) as LogEntry;

const asEntry = (e: string | LogEntry) =>
  typeof e === "string" ? entry(e, A.id) : e;

// Boot on the office with a1's chat restored from the saved view: the chat's
// history entry is one the App pushed, so Back stays in the app.
export async function bootChat() {
  saveView("owner", { roomId: "r1", agentId: A.id, panel: null, lobby: false });
  const booted = await lazy.boot("/", [A]);
  expect(chatOpen(booted.view)).toBe(true);
  return booted;
}

// Answer the chat's own load with these entries; whole: the replay began at
// the first entry, so the chat holds its whole log.
export async function finishOwn(
  socket: FakeSocket,
  entries: (string | LogEntry)[],
  whole = true,
) {
  const open = ownLoads(socket).at(-1);
  if (!open) throw new Error("the chat sent no open_log");
  for (const e of entries)
    await deliver(socket, {
      type: "log_entry",
      entry: asEntry(e),
      requestId: open.requestId,
    });
  await deliver(socket, {
    type: "log_open_done",
    agentId: A.id,
    requestId: open.requestId,
    ...(open.tail !== undefined ? { tail: open.tail } : {}),
    ...(whole ? { whole: true } : {}),
  });
  await settle();
}

// The chat's own loads: open_log of a1 with no sessionId (a read has one).
export const ownLoads = (socket: FakeSocket) =>
  lazy
    .ownOpens(socket, A.id)
    .filter((c) => (c as { sessionId?: string }).sessionId === undefined);

export const readOpens = (socket: FakeSocket) =>
  commands(socket, "open_log").filter(
    (c) => (c as { sessionId?: string }).sessionId !== undefined,
  ) as (ReturnType<typeof commands>[number] & { sessionId: string })[];

// Answer the last read with these entries and its done.
export async function finishRead(
  socket: FakeSocket,
  entries: (string | LogEntry)[],
) {
  const open = readOpens(socket).at(-1);
  if (!open) throw new Error("no read was sent");
  for (const e of entries)
    await deliver(socket, {
      type: "log_entry",
      entry: asEntry(e),
      requestId: open.requestId,
    });
  await deliver(socket, {
    type: "log_open_done",
    agentId: A.id,
    requestId: open.requestId,
    sessionId: open.sessionId,
  });
  await settle();
}

export const chatOpen = (view: View) =>
  view.container.querySelector(".log-view-shell") !== null;
export const readView = (view: View) =>
  view.container.querySelector<HTMLElement>("[data-session-read]");
// The links outside the read view: the live chat's.
export const liveLinks = (view: View) =>
  [
    ...view.container.querySelectorAll<HTMLElement>(
      "[data-previous-conversation]",
    ),
  ].filter((el) => !el.closest("[data-session-read]"));

export async function click(el: Element | null | undefined) {
  expect(el ?? null).not.toBeNull();
  await act(async () => fireEvent.click(el!));
  await settle();
}

// Open the previous conversation from the live chat's link and finish its
// read with these entries.
export async function openRead(
  view: View,
  socket: FakeSocket,
  entries: (string | LogEntry)[],
) {
  const links = liveLinks(view);
  expect(links).toHaveLength(1);
  await click(links[0]);
  await finishRead(socket, entries);
  expect(readView(view)).not.toBeNull();
}

// Task and ask ids in a read (task 6291548e), for
// ui/App.previous-conversation-chips.dom.test.tsx and -leave: a member's
// message and an agent's text, each with the id of a task and of an open ask.
export const B = lazy.agentIn("b1", 1);
export const TASK_ID = "ce5e7fe0";
export const ASK_ID = "a5a5e0f1";
export const TASK = {
  id: TASK_ID,
  title: "A chip in a past conversation",
  priority: "P1",
  status: "open",
  createdBy: "owner",
  username: "owner",
  createdAt: 1,
  roomId: "r1",
} as TaskItem;
const withIds = (e: LogEntry): LogEntry => ({
  ...e,
  content: `Look at ${TASK_ID} and ${ASK_ID} now`,
});
export const MEMBER = withIds(userMessage("u-past"));
export const AGENT = withIds(entry("p1", A.id));

export async function deliverAsk(socket: FakeSocket, id: string) {
  await deliver(socket, {
    type: "ask_upserted",
    entry: {
      id,
      agentId: A.id,
      memberUserId: "u1",
      prompt: `Question ${id}?`,
      createdAt: 1_000,
      updatedAt: 1_000,
    },
  });
}

// a1's chat open and whole, with the sidebar beside it, b1 in the room, and
// the task and the ask in the store.
export async function bootWithIds() {
  setChatSidebar("open");
  saveView("owner", { roomId: "r1", agentId: A.id, panel: null, lobby: false });
  const { view, socket } = await lazy.boot("/", [A, B]);
  expect(chatOpen(view)).toBe(true);
  await deliver(socket, { type: "tasks", tasks: [TASK] });
  await deliverAsk(socket, ASK_ID);
  await finishOwn(socket, [userMessage("u-live"), "e1"]);
  return { view, socket };
}

// The chip of an id in an entry of the read. An id that is no chip yet is a
// data-chip-id span without the class.
export const readChip = (view: View, entryId: string, id: string) =>
  readView(view)?.querySelector<HTMLElement>(
    `[data-log-entry-id="${entryId}"] .task-id-chip[data-chip-id="${id}"]`,
  ) ?? null;
export const shownRead = (view: View) =>
  readView(view)?.getAttribute("data-session-read") ?? null;
// Open the read and leave it loading, with the agent's text in it.
export async function startRead(view: View, socket: FakeSocket) {
  await click(liveLinks(view)[0]);
  const open = readOpens(socket).at(-1)!;
  await deliver(socket, {
    type: "log_entry",
    entry: AGENT,
    requestId: open.requestId,
  });
  return open;
}
export const readCloses = (socket: FakeSocket) =>
  commands(socket, "close_log").filter(
    (c) => (c as { sessionId?: string }).sessionId !== undefined,
  );
