// "Discuss in chat" on a card in the agent's chat (tasks 715ab3dd, 149064de):
// the button appends a text that quotes the start of the question to the end
// of the chat draft, after a blank line as Cite does, focuses the composer
// with the caret at the end, and calls no ask route; the message the member
// then sends leaves the ask open. The Inbox
// path, where the chat mounts after the click, is in
// ui/App.inbox-ask-about.dom.test.tsx.
import { afterAll, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { DEFAULT_AGENT_CAPABILITIES } from "../../shared/types.ts";

setUpDomTestFile();

const { act, render, fireEvent, waitFor } =
  await import("@testing-library/react");
const { createElement, useReducer } = await import("react");
const { LogView } = await import("./LogView.tsx");
const { StateCtx, DispatchCtx, reducer } = await import("../store.tsx");
const { LanguageProvider } = await import("../i18n.tsx");
const { asMember, selfUserRecord, stateWithSelfUser } =
  await import("../test-support/language-fixture.tsx");
const { setApiShim } = await import("../api.ts");
const { _resetOutboxForTests } = await import("./outbox.ts");
const { askExcerpt } = await import("./ask-about.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const { MEMBER_PACK_PRESETS } = await import("../../shared/pack-fit.ts");
const { t } = translatorFor("en");
type AgentInfo = import("../../shared/types.ts").AgentInfo;
type AskEntry = import("../../shared/types.ts").AskEntry;
type AppState = import("../store.tsx").AppState;

const AGENT = {
  id: "about-agent",
  name: "Tester",
  desk: 0,
  roomId: "r1",
  cwd: "/w",
  state: "idle",
  agentType: "claude",
  modelFamily: "opus",
  topic: null,
  userId: "u1",
  username: "Tester",
  queue: [],
  contextUsage: null,
  outfit: {
    color: "#4A90D9",
    hair: "#222",
    hairStyle: "short",
    skin: "#FFD5B8",
    beard: "none",
    accessory: "none",
    hat: "none",
  },
  capabilities: DEFAULT_AGENT_CAPABILITIES,
} as unknown as AgentInfo;

// Long enough to be cut, so the excerpt and the whole prompt differ.
const REPLY_ASK: AskEntry = {
  id: "ask00001",
  agentId: AGENT.id,
  memberUserId: "u1",
  prompt: "Should we move the nightly backups to the desktop box tonight?",
  createdAt: Date.now() - 60_000,
  updatedAt: Date.now() - 60_000,
  options: ["Yes", "No"],
};
const SECRET_ASK: AskEntry = {
  id: "ask00002",
  agentId: AGENT.id,
  memberUserId: "u1",
  prompt: "To open the pull request.",
  createdAt: Date.now() - 30_000,
  updatedAt: Date.now() - 30_000,
  secret: {
    requestId: "req-1",
    scope: "personal",
    name: "GH_TOKEN",
    hosts: ["api.github.com"],
    form: { kind: "authorization" },
    reason: "To open the pull request.",
  },
};

// An ask with an image and a command: the bottom row comes after them.
const FILES_ASK: AskEntry = {
  id: "ask00003",
  agentId: AGENT.id,
  memberUserId: "u1",
  prompt: "Ship this plot?",
  createdAt: Date.now() - 20_000,
  updatedAt: Date.now() - 20_000,
  commands: ["ls /w"],
  readFiles: [
    {
      filename: "ab12.png",
      originalName: "plot.png",
      mediaType: "image/png",
      size: 7,
    },
  ],
};

// Every API call the page makes, in order.
let calls: { method: string; path: string; body: unknown }[] = [];
beforeEach(() => {
  _resetOutboxForTests();
  calls = [];
  setApiShim(async (method, path, body) => {
    calls.push({ method, path, body });
    return {};
  });
});
afterAll(() => setApiShim(null));

const askCalls = () => calls.filter((c) => c.path.includes("/asks"));
const messagePosts = () =>
  calls.filter((c) => c.method === "POST" && c.path.endsWith("/messages"));

function mount(draft: string, over: Partial<AppState> = {}) {
  const seeded: AppState = stateWithSelfUser(null, {
    agents: [AGENT],
    rooms: [
      { id: "r1", name: "Room", prompt: null, canCloseWhenEmpty: true },
    ] as AppState["rooms"],
    asks: [REPLY_ASK, SECRET_ASK, FILES_ASK],
    drafts: draft ? new Map([[AGENT.id, draft]]) : new Map(),
    hasReceivedInitialState: true,
    connected: true,
    isMobile: false,
    ...over,
  });
  const latest: { state: AppState } = { state: seeded };
  function Harness() {
    const [state, dispatch] = useReducer(reducer, seeded);
    latest.state = state;
    return createElement(
      StateCtx.Provider,
      { value: state },
      createElement(
        DispatchCtx.Provider,
        { value: dispatch },
        createElement(
          LanguageProvider,
          null,
          createElement(LogView, {
            agent: AGENT,
            logs: [],
            onBack: () => {},
            onEditAgent: () => {},
          }),
        ),
      ),
    );
  }
  return { view: render(createElement(Harness)), latest };
}

function composer(container: HTMLElement): HTMLTextAreaElement {
  const all = container.querySelectorAll("textarea");
  return all[all.length - 1];
}

function aboutButton(container: HTMLElement, askId: string) {
  const button = container.querySelector<HTMLButtonElement>(
    `[data-ask="${askId}"] button[data-ask-about]`,
  );
  if (!button) throw new Error(`no about button on ask ${askId}`);
  return button;
}

// A click with no wait after it: the composer takes focus inside the click,
// not a frame later, since a phone browser opens its keyboard only for a focus
// inside the tap.
function click(button: HTMLButtonElement) {
  act(() => {
    fireEvent.click(button);
  });
}

function blurComposer(container: HTMLElement) {
  const ta = composer(container);
  ta.blur();
  expect(document.activeElement === ta).toBe(false);
}

// The composer holds `before`, then (when `before` is not empty) a blank line,
// then a text that quotes the excerpt; it has focus, with the caret at the end.
function expectAppended(container: HTMLElement, ask: AskEntry, before: string) {
  const ta = composer(container);
  // A boolean, not toBe on two nodes: a red run would serialise both.
  expect(document.activeElement === ta).toBe(true);
  const value = ta.value;
  const sep = before === "" ? "" : "\n\n";
  expect(value.startsWith(before + sep)).toBe(true);
  const added = value.slice(before.length + sep.length);
  expect(added.startsWith("\n")).toBe(false);
  expect(added).toContain(`"${askExcerpt(ask.prompt)}"`);
  expect(ta.selectionStart).toBe(value.length);
  expect(ta.selectionEnd).toBe(value.length);
}

it("appends the text after the typed draft, focuses at the end, and calls no ask route", async () => {
  const { view, latest } = mount("and the tag?");
  // The member was in the reply field, not the composer.
  const reply = view.container.querySelector<HTMLTextAreaElement>(
    '[data-ask="ask00001"] [data-ask-reply-input]',
  )!;
  reply.focus();
  expect(document.activeElement === reply).toBe(true);

  click(aboutButton(view.container, "ask00001"));
  expectAppended(view.container, REPLY_ASK, "and the tag?");
  // The quote is the excerpt, not the whole question.
  expect(composer(view.container).value).not.toContain(REPLY_ASK.prompt);
  // The store holds the same draft, and the focus request is spent.
  expect(latest.state.drafts.get(AGENT.id)).toBe(
    composer(view.container).value,
  );
  expect(latest.state.pendingComposerFocus.has(AGENT.id)).toBe(false);
  expect(askCalls()).toEqual([]);
  expect(view.container.querySelector('[data-ask="ask00001"]')).not.toBeNull();
  view.unmount();
});

it("sends the message with the ask text as a normal chat message, and the ask stays open", async () => {
  const { view, latest } = mount("");
  // The composer does not hold focus before the click.
  blurComposer(view.container);
  click(aboutButton(view.container, "ask00001"));
  expectAppended(view.container, REPLY_ASK, "");
  const ta = composer(view.container);
  const typed = ta.value + "why tonight?";
  fireEvent.change(ta, { target: { value: typed } });
  await act(async () => {
    fireEvent.keyDown(composer(view.container), { key: "Enter" });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await waitFor(() => expect(messagePosts().length).toBe(1));
  const post = messagePosts()[0];
  expect(post.path).toBe(`/api/agents/${AGENT.id}/messages`);
  expect((post.body as { text: string }).text).toBe(typed);
  // No ask route, and the card and its store entry are still there.
  expect(askCalls()).toEqual([]);
  expect(latest.state.asks.map((a) => a.id)).toContain("ask00001");
  expect(view.container.querySelector('[data-ask="ask00001"]')).not.toBeNull();
  view.unmount();
});

it("has the button on a secret request too, quoting its own question", async () => {
  const { view } = mount("");
  // The composer does not hold focus before the click.
  blurComposer(view.container);
  click(aboutButton(view.container, "ask00002"));
  expectAppended(view.container, SECRET_ASK, "");
  expect(askCalls()).toEqual([]);
  expect(view.container.querySelector('[data-ask="ask00002"]')).not.toBeNull();
  view.unmount();
});

// Task 2389f055: the text would go into a draft that the member cannot see or
// send. The answer to the ask itself stays on: the level gives asks at write.
it("is off for a member who may not write to agents, and the answer stays on", () => {
  const readOnly = {
    ...selfUserRecord(null),
    role: "member" as const,
    pack: MEMBER_PACK_PRESETS.readOnly,
  };
  const { view, latest } = mount("", {
    ...asMember().state,
    users: new Map([[readOnly.name.toLowerCase(), readOnly]]),
  });
  expect(
    ["ask00001", "ask00002", "ask00003"].map(
      (id) => aboutButton(view.container, id).disabled,
    ),
  ).toEqual([true, true, true]);
  click(aboutButton(view.container, "ask00001"));
  expect(latest.state.drafts.size).toBe(0);
  const reply = view.container.querySelector<HTMLTextAreaElement>(
    '[data-ask="ask00001"] [data-ask-reply-input]',
  )!;
  expect(reply.disabled).toBe(false);
  view.unmount();
});

// Task 68ca98ce: a reply is what the button starts.
it("is on for an agent that takes replies only, and off for one outside the member's access", () => {
  const worker = {
    ...selfUserRecord(null),
    role: "member" as const,
    pack: MEMBER_PACK_PRESETS.workWithAgents,
  };
  const off = (["reply", "none"] as const).map((to) => {
    const { view } = mount("", {
      ...asMember().state,
      users: new Map([[worker.name.toLowerCase(), worker]]),
      agentReach: { [AGENT.id]: to },
    });
    const { disabled } = aboutButton(view.container, "ask00001");
    view.unmount();
    return disabled;
  });
  expect(off).toEqual([false, true]);
});

// Task 9fca01c0: the button is a button in the card's bottom row, after the
// prompt's images and commands, not a link under the prompt.
const FOLLOWS = Node.DOCUMENT_POSITION_FOLLOWING;

// happy-dom drops a border or background whose colour is color-mix(), which
// the card buttons use (task b87b19d4), so it reads "" on both buttons. Keep
// what React writes to those two for one test: React writes style[key].
const RAW_KEYS = new Set(["border", "background"]);
function withRawStyles(run: () => void) {
  const proto = HTMLElement.prototype;
  const original = Object.getOwnPropertyDescriptor(proto, "style")!;
  const wrappers = new WeakMap<object, object>();
  Object.defineProperty(proto, "style", {
    configurable: true,
    get() {
      const real = original.get!.call(this) as Record<string | symbol, unknown>;
      let wrapper = wrappers.get(real);
      if (!wrapper) {
        const raw = new Map<string | symbol, unknown>();
        wrapper = new Proxy(real, {
          get(target, key) {
            if (raw.has(key)) return raw.get(key);
            const value = target[key];
            return typeof value === "function" ? value.bind(target) : value;
          },
          set(target, key, value) {
            if (RAW_KEYS.has(key as string)) raw.set(key, value);
            target[key] = value;
            return true;
          },
        });
        wrappers.set(real, wrapper);
      }
      return wrapper;
    },
  });
  try {
    run();
  } finally {
    Object.defineProperty(proto, "style", original);
  }
}

// Since task 1466ea8b the row holds the send button and Discuss in chat
// only: Dismiss, filing as a task and Simplify are tags above the field.
// Task 33891b5b puts "<send> and automate" between them.
it("follows the send button in the reply row, after the ask's files, last, a bordered button of the send button's size", () => {
  withRawStyles(styledLikeSend);
});

function styledLikeSend() {
  const { view } = mount("");
  const card = view.container.querySelector('[data-ask="ask00003"]')!;
  const image = card.querySelector("img");
  const command = card.querySelector("[data-ask-command]");
  const send = card.querySelector<HTMLButtonElement>("button[data-ask-send]")!;
  // The ask shows its files and the row exists.
  expect(image).not.toBeNull();
  expect(command).not.toBeNull();
  expect(send).not.toBeNull();
  const about = aboutButton(view.container, "ask00003");
  // Booleans, not toBe on two nodes: a red run would serialise both.
  expect(about.parentElement === send.parentElement).toBe(true);
  // The row (task 33891b5b): send, "<send> and automate", Discuss in chat.
  const row = [...send.parentElement!.children].map((el) =>
    el === send
      ? "send"
      : el === about
        ? "about"
        : el.hasAttribute("data-ask-automate-open")
          ? "automate"
          : el.tagName,
  );
  expect(row).toEqual(["send", "automate", "about"]);
  expect(image!.compareDocumentPosition(about) & FOLLOWS).toBe(FOLLOWS);
  expect(command!.compareDocumentPosition(about) & FOLLOWS).toBe(FOLLOWS);
  // A bordered button, not a bare link, the size of the send button.
  expect(about.style.border).not.toBe("");
  expect(about.style.border).not.toBe("none");
  // Every button has a background (AGENTS.md UI rules).
  expect(about.style.background).not.toBe("");
  expect(about.style.background).not.toBe("none");
  for (const key of ["borderRadius", "padding", "fontSize"] as const)
    expect(`${key}: ${about.style[key]}`).toBe(`${key}: ${send.style[key]}`);
  view.unmount();
}

it("on a secret request, is in the row with Decline, after it and after the form", () => {
  withRawStyles(styledLikeDecline);
});

function styledLikeDecline() {
  const { view } = mount("");
  const card = view.container.querySelector<HTMLElement>(
    '[data-ask="ask00002"]',
  )!;
  const decline = [...card.querySelectorAll("button")].find(
    (b) => b.textContent === t("cards.secretRequest.decline"),
  );
  const field = card.querySelector("input, textarea");
  expect(decline).toBeDefined();
  expect(field).not.toBeNull();
  const about = aboutButton(view.container, "ask00002");
  expect(about.parentElement === decline!.parentElement).toBe(true);
  expect(decline!.compareDocumentPosition(about) & FOLLOWS).toBe(FOLLOWS);
  expect(field!.compareDocumentPosition(about) & FOLLOWS).toBe(FOLLOWS);
  // Drawn as Decline is.
  expect(decline!.style.border).not.toBe("");
  for (const key of ["border", "background", "padding", "fontSize"] as const) {
    expect(`${key}: ${about.style[key]}`).toBe(
      `${key}: ${decline!.style[key]}`,
    );
  }
  view.unmount();
}
