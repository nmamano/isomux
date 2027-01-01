// What a chat says while its first load runs (task e390a963), through the real
// App and store over a fake socket: one loading text, no "load older" button
// and no empty-chat text, from before the load is sent until it ends. The
// button stands only above entries. The levels after the first load:
// ui/App.chat-recent.dom.test.tsx; a jump during it:
// ui/log-view/ChatTranscript.jump.dom.test.tsx; a load with no answer:
// ui/agent-log.dom.test.tsx. The row is [data-chat-rest], its value the level.

import { expect, it, spyOn } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

type ApiTokenAreaLevels =
  import("../shared/api-token-limits.ts").ApiTokenAreaLevels;
const { act } = await import("@testing-library/react");
const {
  FakeSocket,
  agentIn,
  boot,
  chatPanel,
  commands,
  deliver,
  entry,
  finishOpen,
  openPanel,
  ownOpens,
  reconnect,
  restLevel,
  scrollTo,
  setAskAgents,
  setUpLazyChatTests,
  settle,
} = await import("./test-support/lazy-chat-fixture.tsx");
const { translatorFor } = await import("../shared/i18n/translate.ts");
const { t } = translatorFor("en");

setUpLazyChatTests();

const A = agentIn("a1", 0, 200);
const B = agentIn("a2", 1, 100);

const chat = () => document.querySelector<HTMLElement>(".chat-messages")!;
// What the chat shows with no entry. The empty chat's own mark is its button
// to resume a past conversation.
const shown = () => {
  const buttons = [...chat().querySelectorAll("button")];
  return {
    level: restLevel(chat()),
    loadingTexts: chat().textContent!.split(t("common.loading")).length - 1,
    resume: buttons.filter((b) => b.textContent === t("logView.emptyResume"))
      .length,
    otherButtons: buttons.filter(
      (b) => b.textContent !== t("logView.emptyResume"),
    ).length,
  };
};
const LOADING = {
  level: "loading",
  loadingTexts: 1,
  resume: 0,
  otherButtons: 0,
};

it("a chat says once that it loads, from before its load is sent until the load ends, also while the link is down and on the next socket; an empty chat then says that it is empty", async () => {
  // The chat as it stood when the client sent the load: the commit before.
  const atSend: ReturnType<typeof shown>[] = [];
  const send = FakeSocket.prototype.send;
  const spy = spyOn(FakeSocket.prototype, "send").mockImplementation(function (
    this: InstanceType<typeof FakeSocket>,
    data: string,
  ) {
    if ((JSON.parse(data) as { type: string }).type === "open_log")
      atSend.push(shown());
    send.call(this, data);
  });
  try {
    const { socket } = await boot(`/agents/${A.id}`, [A]);
    expect(atSend).toEqual([LOADING]);
    expect(shown()).toEqual(LOADING);

    await act(async () => {
      socket.readyState = 3;
      socket.onclose?.();
    });
    // The level is not the point here: the chat may say it in its own block.
    expect({ ...shown(), level: "loading" }).toEqual(LOADING);

    const next = await reconnect(socket, [A]);
    expect(atSend).toEqual([LOADING, LOADING]);
    expect(shown()).toEqual(LOADING);
    const [open] = ownOpens(next, A.id);
    await deliver(next, {
      type: "log_open_done",
      agentId: A.id,
      requestId: open.requestId,
      tail: open.tail,
      whole: true,
    });
    await settle();
    expect(shown()).toEqual({
      level: null,
      loadingTexts: 0,
      resume: 1,
      otherButtons: 0,
    });
  } finally {
    spy.mockRestore();
  }
});

it("live entries that come during the first load show under the loading row, a scroll to the top does not ask for the rest, and the view keeps its place when the older entries come", async () => {
  setAskAgents([A.id]);
  const { view, socket } = await boot("/inbox/asks", [A]);
  await openPanel(view, A.id);
  const panel = chatPanel(view);
  for (const id of ["n1", "n2"])
    await deliver(socket, { type: "log_entry", entry: entry(id, A.id) });
  await settle();
  expect(panel.textContent).toContain("content-n2");
  expect(restLevel(panel)).toBe("loading");
  expect(panel.querySelector("[data-chat-rest] button")).toBeNull();
  const log = panel.querySelector<HTMLElement>(".app-widget-log")!;
  await scrollTo(log, 400);
  await scrollTo(log, 0);
  expect(ownOpens(socket, A.id)).toHaveLength(1);

  // A layout: each entry is 100 px high, in order.
  const rects = spyOn(
    Element.prototype,
    "getBoundingClientRect",
  ).mockImplementation(function (this: Element) {
    const at = [...log.querySelectorAll("[data-log-entry-id]")].indexOf(this);
    return at === -1
      ? new DOMRect(0, 0, 300, 200)
      : new DOMRect(0, at * 100 - log.scrollTop, 300, 100);
  });
  try {
    await scrollTo(log, 30);
    await finishOpen(socket, ownOpens(socket, A.id)[0], ["e1"]);
    expect(restLevel(panel)).toBe("recent");
    expect(panel.textContent).toContain("content-n2");
    // n1 is still 30 px above the top, with one entry more over it.
    expect(log.scrollTop).toBe(130);
  } finally {
    rects.mockRestore();
  }
});

it("a clear of a recent chat takes its button away, and the entries of the new conversation do not bring it back", async () => {
  setAskAgents([A.id]);
  const { view, socket } = await boot("/inbox/asks", [A]);
  await openPanel(view, A.id);
  const panel = chatPanel(view);
  await finishOpen(socket, ownOpens(socket, A.id)[0], ["e1"]);
  // Enabling condition: the chat is recent.
  expect(restLevel(panel)).toBe("recent");
  await deliver(socket, { type: "clear_logs", agentId: A.id });
  expect(panel.textContent).not.toContain("content-e1");
  expect(restLevel(panel)).toBeNull();
  await deliver(socket, { type: "log_entry", entry: entry("n1", A.id) });
  expect(panel.textContent).toContain("content-n1");
  expect(restLevel(panel)).toBeNull();
});

it("an agent removed and brought back loads its chat again when the chat opens", async () => {
  setAskAgents([A.id, B.id]);
  const { view, socket } = await boot("/inbox/asks", [A, B]);
  await openPanel(view, A.id);
  await finishOpen(socket, ownOpens(socket, A.id)[0], ["e1"]);
  await deliver(socket, { type: "agent_removed", agentId: A.id });
  await settle();
  // Enabling condition: the panel closed with its agent.
  expect(chatPanel(view)).toBeNull();
  await deliver(socket, { type: "agent_added", agent: A });
  await settle();
  await openPanel(view, A.id);
  expect(ownOpens(socket, A.id)).toHaveLength(2);
  expect(restLevel(chatPanel(view))).toBe("loading");
});

// A member with this pack, signed in.
async function signInWith(
  socket: InstanceType<typeof FakeSocket>,
  areas: ApiTokenAreaLevels,
) {
  await deliver(socket, {
    type: "session_context",
    context: { username: "owner", userId: "u1", role: "member" },
  });
  await deliver(socket, {
    type: "user_self_updated",
    user: {
      id: "u1",
      name: "owner",
      role: "member",
      // A full record of the member: these fields mark one.
      allowedRooms: ["r1", "r2"],
      notifRooms: [],
      hidden: [],
      order: [],
      memberPrompt: null,
      language: "en",
      pack: { areas, agentCeiling: "web" },
    },
  });
  await settle();
}
const count = (root: Element, text: string) =>
  root.textContent!.split(text).length - 1;

it("the small chat of a member whose access has no chats says so once, and not that a chat loads; with the chats it does not", async () => {
  setAskAgents([A.id]);
  const { view, socket } = await boot("/inbox/asks", [A]);
  await signInWith(socket, { agents: "read", asks: "write" });
  await openPanel(view, A.id);
  // Enabling condition: the pack reads no logs, so nothing was asked.
  expect(commands(socket, "open_log")).toHaveLength(0);
  expect(chatPanel(view)).not.toBeNull();
  expect(restLevel(chatPanel(view))).toBeNull();
  expect(count(chatPanel(view), t("logView.noChats"))).toBe(1);

  await signInWith(socket, { agents: "read", asks: "write", logs: "read" });
  await finishOpen(socket, ownOpens(socket, A.id)[0], []);
  expect(count(chatPanel(view), t("logView.noChats"))).toBe(0);
});

it("the full chat of a member whose access has no chats says so once, with the link up or down, and offers no past conversation", async () => {
  const { socket } = await boot(`/agents/${A.id}`, [A]);
  // With the chats, an empty chat says that it is empty.
  await finishOpen(socket, ownOpens(socket, A.id)[0], []);
  expect({ ...shown(), none: count(chat(), t("logView.noChats")) }).toEqual({
    level: null,
    loadingTexts: 0,
    resume: 1,
    otherButtons: 0,
    none: 0,
  });

  await signInWith(socket, { agents: "write" });
  const NO_CHATS = {
    level: null,
    loadingTexts: 0,
    resume: 0,
    otherButtons: 0,
    none: 1,
  };
  const now = () => ({
    ...shown(),
    none: count(chat(), t("logView.noChats")),
  });
  expect(now()).toEqual(NO_CHATS);
  await act(async () => {
    socket.readyState = 3;
    socket.onclose?.();
  });
  expect(now()).toEqual(NO_CHATS);
});
