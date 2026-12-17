// The previous conversation (task cf2a3311, GitHub #112): a whole chat with a
// past session shows a link to it at the top, or on the carried reply's label
// after a handoff; a click opens that session in the same pane, read only,
// through open_log with its sessionId, and the read view links on to the
// session before it. The ways back: ui/App.previous-conversation-back.dom.test.tsx.
// The link alone reads as the last conversation; only the carried reply's
// label reads as a reply from the previous conversation (task 4a82563b).

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { translatorFor } = await import("../shared/i18n/translate.ts");
const { formatDateTime } = await import("../shared/i18n/time.ts");
const { t } = translatorFor("en");

const {
  A,
  CURRENT,
  OLDER,
  PAST,
  bootChat,
  carried,
  click,
  finishOwn,
  finishRead,
  liveLinks,
  ownLoads,
  readOpens,
  readView,
  session,
  setSessions,
  setUpPreviousConversationTests,
  userMessage,
} = await import("./test-support/previous-conversation-fixture.tsx");

setUpPreviousConversationTests();

it("a whole chat links to the previous conversation at the top; the link opens it read only, with its own link to the one before", async () => {
  const { view, socket } = await bootChat();
  await finishOwn(socket, [userMessage("u-live"), "e1"]);
  // Enabling condition: a user message in the live chat can be edited.
  const liveEdit = view.container.querySelectorAll("[data-edit-message]");
  expect(liveEdit.length).toBe(1);

  const links = liveLinks(view);
  expect(links).toHaveLength(1);
  expect(links[0].textContent).toBe(
    t("logView.lastConversation", { title: PAST.topic! }),
  );
  // At the top: before the chat's first entry.
  const first = view.container.querySelector('[data-log-entry-id="u-live"]');
  expect(first).not.toBeNull();
  expect(
    links[0].compareDocumentPosition(first!) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();

  await click(links[0]);
  const reads = readOpens(socket);
  expect(reads).toHaveLength(1);
  expect(reads[0]).toMatchObject({ agentId: A.id, sessionId: PAST.sessionId });
  expect(reads[0].prefetch).toBeUndefined();
  // The chat's own load is not sent again.
  expect(ownLoads(socket)).toHaveLength(1);
  expect(readView(view)?.getAttribute("data-session-read")).toBe(
    PAST.sessionId,
  );

  await finishRead(socket, [userMessage("u-past"), "p1"]);
  const read = readView(view)!;
  expect(read.textContent).toContain("content-u-past");
  expect(read.textContent).toContain("content-p1");
  // The banner dates the session as the cards date their entries.
  expect(read.textContent).toContain(
    t("logView.sessionReadBanner", {
      title: PAST.topic!,
      when: formatDateTime("en", PAST.lastModified, "dateTime"),
    }),
  );
  // The banner says the read is read only, the agent is not interrupted, and
  // a send goes to its current conversation (task 1a9b17d2). It is in the
  // sticky banner with the way back, so it stays in view on scroll.
  const banner = read.querySelector("[data-session-read-back]")?.parentElement;
  expect(banner?.style.position).toBe("sticky");
  const note = banner!.querySelector("[data-session-read-note]");
  expect(note).not.toBeNull();
  expect(note!.textContent).toBe(t("logView.sessionReadNote"));
  expect(note!.textContent).not.toBe("logView.sessionReadNote");
  expect(note!.textContent!.trim()).not.toBe("");
  // Read only: no edit button on its user message.
  expect(read.querySelectorAll("[data-edit-message]").length).toBe(0);

  // The read view's own link goes to the session before it.
  const next = read.querySelectorAll<HTMLElement>(
    "[data-previous-conversation]",
  );
  expect(next.length).toBe(1);
  expect(next[0].textContent).toBe(
    t("logView.lastConversation", { title: OLDER.topic! }),
  );
  await click(next[0]);
  expect(readOpens(socket).map((c) => c.sessionId)).toEqual([
    PAST.sessionId,
    OLDER.sessionId,
  ]);
  expect(readView(view)?.getAttribute("data-session-read")).toBe(
    OLDER.sessionId,
  );
  await finishRead(socket, ["o1"]);
  // The oldest session links nowhere.
  expect(
    readView(view)!.querySelectorAll("[data-previous-conversation]").length,
  ).toBe(0);
  expect(readView(view)!.textContent).toContain("content-o1");
  expect(readView(view)!.textContent).not.toContain("content-p1");
});

it("after a handoff the carried reply's label is the link, with no second link", async () => {
  const { view, socket } = await bootChat();
  await finishOwn(socket, [carried("c1"), "e1"]);
  const links = liveLinks(view);
  expect(links).toHaveLength(1);
  expect(links[0].closest("[data-carried-reply]")).not.toBeNull();
  expect(links[0].textContent).toBe(
    t("logView.previousConversation", { title: PAST.topic! }),
  );
  await click(links[0]);
  expect(readOpens(socket).map((c) => c.sessionId)).toEqual([PAST.sessionId]);
});

it("shows no link with no past session, or while the chat is not whole", async () => {
  setSessions([session(CURRENT, 300, "Now")]);
  const first = await bootChat();
  await finishOwn(first.socket, [carried("c1"), "e1"]);
  // Enabling condition: the carried reply is on screen.
  expect(
    first.view.container.querySelector("[data-carried-reply]"),
  ).not.toBeNull();
  expect(liveLinks(first.view)).toHaveLength(0);
  first.view.unmount();

  setSessions([session(CURRENT, 300, "Now"), PAST]);
  const second = await bootChat();
  // The recent entries only: the top of the chat is not loaded.
  await finishOwn(second.socket, ["e1"], false);
  expect(
    second.view.container.querySelector("[data-chat-rest]"),
  ).not.toBeNull();
  expect(liveLinks(second.view)).toHaveLength(0);
});
