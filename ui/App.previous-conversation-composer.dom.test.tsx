// The composer while a previous conversation is open for reading (task
// ad01025f, GitHub #112): nothing in it acts on the agent's conversation. The
// draft, its attachments, the queue and the asks stay mounted but hidden, a
// read-only box with a way back shows in their place, a file drop stages
// nothing, and the mic stops and does not start. The link and the read view:
// ui/App.previous-conversation.dom.test.tsx; the other ways back:
// ui/App.previous-conversation-back.dom.test.tsx.

import { expect, it } from "bun:test";
import { setUpDomTestFile, stubGlobal } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
const { saveView } = await import("./view-persistence.ts");
const lazy = await import("./test-support/lazy-chat-fixture.tsx");
const { selfUserRecord } = await import("./test-support/language-fixture.tsx");
const {
  A,
  chatOpen,
  click,
  deliver,
  finishOwn,
  openRead,
  readView,
  sentMessages,
  settle,
  setUpPreviousConversationTests,
} = await import("./test-support/previous-conversation-fixture.tsx");
type View = import("./test-support/previous-conversation-fixture.tsx").View;

setUpPreviousConversationTests();

// a1 with one queued message, so the composer shows its queue chip.
const QUEUED = "queued-words";
const withQueue = {
  ...A,
  queue: [
    {
      id: "q0000001",
      sender: { kind: "user", username: "owner" },
      text: QUEUED,
      queuedAt: 1_000,
    },
  ],
} as typeof A;

async function boot() {
  saveView("owner", { roomId: "r1", agentId: A.id, panel: null, lobby: false });
  const booted = await lazy.boot("/", [withQueue]);
  expect(chatOpen(booted.view)).toBe(true);
  await finishOwn(booted.socket, ["e1"]);
  return booted;
}

const composer = (view: View) =>
  view.container.querySelector<HTMLElement>("[data-chat-composer]")!;
const textarea = (view: View) =>
  view.container.querySelector<HTMLTextAreaElement>(
    // The draft's: an open ask's reply box is a textarea in the composer too.
    "[data-chat-input-row] textarea",
  );
const readComposer = (view: View) =>
  view.container.querySelector<HTMLElement>("[data-session-read-composer]");

// Shown: in the DOM, with no ancestor hidden or set to display none.
function shown(el: Element | null): boolean {
  if (!el) return false;
  for (let n: Element | null = el; n; n = n.parentElement) {
    if (n instanceof HTMLElement && n.hidden) return false;
    if (getComputedStyle(n).display === "none") return false;
  }
  return true;
}

// The composer's elements that act on the agent's conversation, each by
// something only it holds.
function composerParts(view: View) {
  const root = composer(view);
  return {
    textarea: textarea(view),
    inputRow: root.querySelector("[data-chat-input-row]"),
    asks: root.querySelector("[data-asks-stack]"),
    // The queue chip: the innermost element with the queued text.
    queue:
      [...root.querySelectorAll("*")].find(
        (d) => d.children.length === 0 && d.textContent?.includes(QUEUED),
      ) ?? null,
  };
}

async function type(view: View, text: string) {
  await act(async () =>
    fireEvent.change(textarea(view)!, { target: { value: text } }),
  );
  await settle();
}

function dropFile(target: Element, name: string) {
  const file = new File(["x"], name, { type: "text/plain" });
  const dataTransfer = { files: [file], types: ["Files"], dropEffect: "" };
  fireEvent.dragEnter(target, { dataTransfer });
  fireEvent.dragOver(target, { dataTransfer });
  fireEvent.drop(target, { dataTransfer });
}

it("a read hides the whole composer behind a read-only box, whose button brings it back with the draft", async () => {
  const { view, socket } = await boot();
  await deliver(socket, {
    type: "ask_upserted",
    entry: {
      id: "ask1",
      agentId: A.id,
      memberUserId: "u1",
      prompt: "Question from a1?",
      createdAt: 1_000,
      updatedAt: 1_000,
    },
  });
  await settle();
  await type(view, "my unsent draft");

  // Enabling conditions: each part is on screen before the read.
  const before = composerParts(view);
  expect({
    textarea: shown(before.textarea),
    inputRow: shown(before.inputRow),
    asks: shown(before.asks),
    queue: shown(before.queue),
  }).toEqual({ textarea: true, inputRow: true, asks: true, queue: true });
  expect(readComposer(view)).toBeNull();

  await openRead(view, socket, ["p1"]);
  const during = composerParts(view);
  // Still mounted, so the draft is kept, but none of it is shown.
  expect(during.textarea).not.toBeNull();
  expect(during.textarea!.value).toBe("my unsent draft");
  expect({
    textarea: shown(during.textarea),
    inputRow: shown(during.inputRow),
    asks: shown(during.asks),
    queue: shown(during.queue),
  }).toEqual({ textarea: false, inputRow: false, asks: false, queue: false });
  const box = readComposer(view);
  expect(shown(box)).toBe(true);
  // In the composer, where the input was, not in the read view.
  expect(composer(view).contains(box)).toBe(true);
  expect(box!.textContent!.trim()).not.toBe("");
  expect(box!.textContent).not.toContain("logView.");

  const back = box!.querySelector<HTMLElement>(
    "[data-session-read-composer-back]",
  );
  expect(shown(back)).toBe(true);
  // The focus is somewhere else before the click (LogView focuses the
  // composer on mount).
  (document.activeElement as HTMLElement | null)?.blur?.();
  expect(document.activeElement === textarea(view)).toBe(false);
  await click(back);

  expect(readView(view)).toBeNull();
  expect(readComposer(view)).toBeNull();
  const after = composerParts(view);
  expect({
    textarea: shown(after.textarea),
    inputRow: shown(after.inputRow),
    asks: shown(after.asks),
    queue: shown(after.queue),
  }).toEqual({ textarea: true, inputRow: true, asks: true, queue: true });
  expect(after.textarea!.value).toBe("my unsent draft");
  // Not a touch screen here: the member can type at once.
  expect(document.activeElement === after.textarea).toBe(true);
});

it("a file dropped during a read is not staged and lights nothing; the draft's files stay", async () => {
  const uploads: string[] = [];
  stubGlobal("fetch", (url: string) => {
    uploads.push(String(url));
    // The upload never answers: the chip stays as uploading.
    return new Promise(() => {});
  });
  const { view, socket } = await boot();
  const column = view.container.querySelector(".log-view-column")!;

  // Enabling conditions: outside a read, a drag lights the composer and a
  // drop stages the file.
  fireEvent.dragEnter(column, {
    dataTransfer: { files: [], types: ["Files"] },
  });
  await settle();
  expect(composer(view).style.borderTop).toContain("--green");
  fireEvent.dragLeave(column, {
    dataTransfer: { files: [], types: ["Files"] },
  });
  dropFile(column, "before-read.txt");
  await settle();
  expect(uploads).toHaveLength(1);
  expect(composer(view).textContent).toContain("before-read.txt");

  await openRead(view, socket, ["p1"]);
  fireEvent.dragEnter(column, {
    dataTransfer: { files: [], types: ["Files"] },
  });
  await settle();
  expect(composer(view).style.borderTop).not.toContain("--green");
  fireEvent.dragLeave(column, {
    dataTransfer: { files: [], types: ["Files"] },
  });
  dropFile(column, "during-read.txt");
  await settle();
  expect(uploads).toHaveLength(1);

  await click(
    readComposer(view)!.querySelector("[data-session-read-composer-back]"),
  );
  expect(readView(view)).toBeNull();
  expect(composer(view).textContent).toContain("before-read.txt");
  expect(composer(view).textContent).not.toContain("during-read.txt");
});

class Recognition {
  static instances: Recognition[] = [];
  continuous = false;
  interimResults = false;
  lang = "";
  onstart: (() => void) | null = null;
  onresult: ((event: unknown) => void) | null = null;
  onend: (() => void) | null = null;
  onerror: unknown = null;
  startCalls = 0;
  stopCalls = 0;
  abortCalls = 0;
  constructor() {
    Recognition.instances.push(this);
  }
  start() {
    this.startCalls++;
  }
  stop() {
    this.stopCalls++;
  }
  abort() {
    this.abortCalls++;
  }
  final(transcript: string) {
    const result = Object.assign([{ transcript }], { isFinal: true });
    this.onresult?.({ resultIndex: 0, results: [result] });
  }
}

const ctrlSpace = (type: "keydown" | "keyup") =>
  act(async () => {
    window.dispatchEvent(
      new KeyboardEvent(type, {
        code: "Space",
        key: " ",
        ctrlKey: type === "keydown",
      }),
    );
  });

it("opening a read stops the mic and keeps its words; Ctrl+Space starts none until the read closes", async () => {
  Recognition.instances = [];
  stubGlobal("SpeechRecognition", Recognition);
  stubGlobal("isSecureContext", true);
  const { view, socket } = await boot();
  // The member's own record (u1, the session's user): the mic needs it.
  await deliver(socket, {
    type: "user_self_updated",
    user: selfUserRecord("en"),
  });
  await settle();
  // Enabling conditions: a secure page, and Ctrl+Space starts the mic.
  expect(window.isSecureContext).toBe(true);
  await ctrlSpace("keydown");
  expect(Recognition.instances).toHaveLength(1);
  const mic = Recognition.instances[0];
  expect(mic.startCalls).toBe(1);
  await act(async () => mic.onstart?.());
  expect(mic.stopCalls).toBe(0);

  // The key is still held when the read opens.
  await openRead(view, socket, ["p1"]);
  // Stopped, not aborted: abort drops the words not yet final.
  expect({ stop: mic.stopCalls, abort: mic.abortCalls }).toEqual({
    stop: 1,
    abort: 0,
  });
  await act(async () => mic.onend?.());
  await ctrlSpace("keyup");

  await ctrlSpace("keydown");
  await ctrlSpace("keyup");
  expect(Recognition.instances).toHaveLength(1);
  expect(mic.startCalls).toBe(1);

  await click(
    readComposer(view)!.querySelector("[data-session-read-composer-back]"),
  );
  expect(readView(view)).toBeNull();
  await ctrlSpace("keydown");
  expect(Recognition.instances).toHaveLength(2);
  await ctrlSpace("keyup");
});

it("a spoken submit that lands after a read opened sends nothing, and its words stay on the draft", async () => {
  Recognition.instances = [];
  stubGlobal("SpeechRecognition", Recognition);
  stubGlobal("isSecureContext", true);
  const { view, socket } = await boot();
  await deliver(socket, {
    type: "user_self_updated",
    user: selfUserRecord("en"),
  });
  await settle();

  // Enabling condition: outside a read, a spoken submit sends the words.
  await ctrlSpace("keydown");
  const first = Recognition.instances[0];
  expect(first).toBeDefined();
  await act(async () => first.final("first words"));
  await act(async () => first.final("submit"));
  await settle();
  expect(sentMessages.map((m) => m.body.text)).toEqual(["first words"]);
  await ctrlSpace("keyup");
  await act(async () => first.onend?.());

  await ctrlSpace("keydown");
  const second = Recognition.instances[1];
  expect(second).toBeDefined();
  await act(async () => second.final("kept words"));
  await openRead(view, socket, ["p1"]);
  // The recognizer was stopped, not aborted, so its last results still
  // arrive.
  await act(async () => second.final("submit"));
  await settle();
  await ctrlSpace("keyup");
  expect(sentMessages).toHaveLength(1);

  await click(
    readComposer(view)!.querySelector("[data-session-read-composer-back]"),
  );
  expect(readView(view)).toBeNull();
  expect(textarea(view)!.value).toContain("kept words");
  expect(sentMessages).toHaveLength(1);
});
