import { afterAll, afterEach, expect, it, setSystemTime } from "bun:test";
import { lobbyChats } from "../test-support/room-chats.ts";
import { setUpDomTestFile } from "../test-support/dom.ts";
setUpDomTestFile();
const { render, fireEvent, act } = await import("@testing-library/react");
const { createElement, useState } = await import("react");
const { onLanguage } = await import("../test-support/language-fixture.tsx");
const { MembersChatPanel } = await import("./MembersChatPanel.tsx");
const { ThumbsUpReaction } = await import("./ThumbsUpReaction.tsx");
const { setApiShim, ApiError } = await import("../api.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const en = translatorFor("en");
afterAll(() => setApiShim(null));

it("closes an outside menu, closes Edit, and closes confirmed Delete even when its request fails", async () => {
  const messages = [1, 2].map((n) => ({
    id: `202609-0000000${n}`,
    kind: "user" as const,
    userId: "u1",
    userName: "Tester",
    content: `message ${n}`,
    attachments: [],
    timestamp: n,
  }));
  const deletes: string[] = [];
  setApiShim(async (method, path) => {
    if (method === "DELETE") deletes.push(path);
    throw new ApiError(500, "failed", "");
  });
  const view = render(
    onLanguage("en", createElement(MembersChatPanel), {
      roomChats: lobbyChats({
        messages,
        loaded: true,
        hasMore: false,
        readPointer: messages[1].id,
        unread: 0,
      }),
    }),
  );
  const menus = Array.from(view.container.querySelectorAll("details"));
  const summaries = view.getAllByLabelText(en.t("membersChat.actions"));
  fireEvent.click(summaries[0]);
  expect(menus[0].open).toBe(true);
  fireEvent.click(summaries[1]);
  expect(menus[0].open).toBe(false);
  expect(menus[1].open).toBe(true);
  fireEvent.click(view.getByRole("textbox"));
  expect(menus[1].open).toBe(false);
  fireEvent.click(summaries[0]);
  fireEvent.click(action(view.container, "edit"));
  expect(view.container.querySelector("details[open]") === null).toBe(true);
  fireEvent.click(view.getByRole("button", { name: en.t("common.cancel") }));
  const summary = view.getAllByLabelText(en.t("membersChat.actions"))[0];
  const menu = summary.closest("details")!;
  fireEvent.click(summary);
  // The first click arms Delete: the menu stays open and nothing is sent.
  await act(async () => fireEvent.click(action(view.container, "delete")));
  expect(menu.open).toBe(true);
  expect(armed(view.container)).toBe(true);
  expect(deletes).toEqual([]);
  // Escape ends the confirm step, not the menu.
  fireEvent.keyDown(action(view.container, "delete"), { key: "Escape" });
  expect(armed(view.container)).toBe(false);
  expect(menu.open).toBe(true);
  // Armed again, the second click deletes and closes the menu.
  await act(async () => fireEvent.click(action(view.container, "delete")));
  expect(armed(view.container)).toBe(true);
  await act(async () => fireEvent.click(action(view.container, "delete")));
  expect(menu.open).toBe(false);
  expect(deletes.length).toBe(1);
  expect(deletes[0]).toContain(messages[0].id);
  expect(view.getByRole("alert").textContent).toContain(
    en.t("membersChat.deleteFailed"),
  );
});

// Task c7fadbcf: an upload and a call through apiFetch, both with no answer.
it("says that the office gave no answer to an upload or a send, in none of the browser's words, and keeps the text", async () => {
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  setApiShim(null);
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    if (init?.method !== "POST" || String(input).endsWith("/read"))
      return new Response(null, { status: 204 });
    sent.push(String(input).split("/").at(-1)!);
    throw new TypeError("Load failed");
  }) as typeof fetch;
  try {
    const view = render(
      onLanguage("en", createElement(MembersChatPanel), {
        roomChats: lobbyChats({
          messages: [],
          loaded: true,
          hasMore: false,
          readPointer: null,
          unread: 0,
        }),
      }),
    );
    const field = view.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(field, { target: { value: "lunch at noon?" } });
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(sent).toEqual(["chat"]);
    const alert = view.getByRole("alert").textContent ?? "";
    expect(alert).toContain(en.t("common.noConnection"));
    expect(field.value).toBe("lunch at noon?");

    const shown = () =>
      (view.container.textContent ?? "").split(en.t("common.noConnection"))
        .length - 1;
    const before = shown();
    await act(async () => {
      fireEvent.change(view.container.querySelector('input[type="file"]')!, {
        target: { files: [new File(["x"], "x.txt", { type: "text/plain" })] },
      });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(sent).toEqual(["chat", "uploads"]);
    expect(shown()).toBe(before + 1);
    expect(view.container.textContent).not.toMatch(
      /Load failed|TypeError|no connection/,
    );
    view.unmount();
  } finally {
    globalThis.fetch = realFetch;
  }
});

// The row of the first message's actions menu that carries this action.
function action(container: HTMLElement, name: string): HTMLElement {
  const row = container.querySelector<HTMLElement>(
    `[data-members-chat-action="${name}"]`,
  );
  if (!row) throw new Error(`no ${name} row`);
  return row;
}

function armed(container: HTMLElement): boolean {
  return action(container, "delete").hasAttribute("data-confirm-armed");
}

afterEach(() => setSystemTime());

it("groups only adjacent messages from the same author, kind and device within five minutes, keeping each time", () => {
  const base = {
    id: "202609-ffffffff",
    userId: "sam",
    userName: "Sam",
    kind: "user" as const,
    device: "Laptop",
    timestamp: 1788973200000,
    content: "First",
    attachments: [],
  };
  // The card title has the time of day only for a message of this year.
  setSystemTime(base.timestamp + 24 * 3600_000);
  const messages = [
    base,
    {
      ...base,
      id: "202609-00000001",
      content: "Second",
      timestamp: base.timestamp + 300000,
    },
    {
      ...base,
      id: "202609-00000002",
      content: "Third",
      timestamp: base.timestamp + 600000,
    },
    {
      ...base,
      id: "202609-00000003",
      content: "Later",
      timestamp: base.timestamp + 900001,
    },
    {
      ...base,
      id: "202609-00000004",
      userId: "alex",
      userName: "Alex",
      content: "Other person",
      timestamp: base.timestamp + 900002,
    },
    {
      ...base,
      id: "202609-00000005",
      device: "Phone",
      content: "Other device",
      timestamp: base.timestamp + 900003,
    },
    {
      ...base,
      id: "202609-00000006",
      content: "Back on laptop",
      timestamp: base.timestamp + 900004,
    },
    {
      ...base,
      id: "202609-00000007",
      kind: "api" as const,
      content: "API",
      timestamp: base.timestamp + 900005,
    },
    {
      ...base,
      id: "202609-00000008",
      kind: "api" as const,
      content: "API again",
      timestamp: base.timestamp + 900006,
    },
  ];
  const view = render(
    onLanguage("en", createElement(MembersChatPanel), {
      roomChats: lobbyChats({
        messages,
        loaded: false,
        hasMore: false,
        readPointer: null,
        unread: 0,
      }),
    }),
  );
  const cards = [
    ...view.container.querySelectorAll<HTMLDivElement>(
      "[data-members-chat-message]",
    ),
  ];
  expect(
    cards.map((card) => !!card.querySelector("[data-members-chat-author]")),
  ).toEqual([true, false, false, true, true, true, true, true, true]);
  expect(
    cards[0].querySelector("[data-members-chat-author]")!.textContent,
  ).toBe(cards[0].title);
  expect(cards[0].title).toContain("Sam");
  expect(cards[1].title).toContain("Sam");
  expect(cards[1].title === cards[0].title).toBe(false);
  expect(cards[1].textContent).toContain("Second");
});

it("toggles desired state and shows the reactor names by focus, hover and tap", async () => {
  const calls: boolean[] = [];
  const names = ["Helper", "Sam"];
  function Fixture() {
    const [active, setActive] = useState(false);
    return createElement(ThumbsUpReaction, {
      active,
      isMobile: true,
      names: active ? names : [],
      onChange: async (next) => {
        calls.push(next);
        setActive(next);
      },
    });
  }
  const view = render(onLanguage("en", createElement(Fixture)));
  await act(async () =>
    fireEvent.click(
      view.getByRole("button", { name: en.t("membersChat.thumbsUp") }),
    ),
  );
  expect(calls).toEqual([true]);
  expect(
    view
      .getByRole("button", { name: en.t("membersChat.removeThumbsUp") })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  const countName = en.t("membersChat.reactors", { count: 2 });
  const count = view.getByRole("button", { name: countName });
  const joined = count.getAttribute("title")!;
  for (const name of names) expect(joined).toContain(name);
  fireEvent.focus(count);
  expect(view.getByText(joined).textContent).toBe(joined);
  fireEvent.keyDown(count, { key: "Escape" });
  expect(view.queryByText(joined) === null).toBe(true);
  fireEvent.pointerEnter(count, { pointerType: "mouse" });
  expect(view.getByText(joined).textContent).toBe(joined);
  fireEvent.pointerLeave(count, { pointerType: "mouse" });
  expect(view.queryByText(joined) === null).toBe(true);
  fireEvent.pointerEnter(count, { pointerType: "touch" });
  fireEvent.pointerLeave(count, { pointerType: "touch" });
  fireEvent.click(count);
  fireEvent.mouseLeave(count);
  expect(view.getByText(joined).textContent).toBe(joined);
  await act(async () =>
    fireEvent.click(
      view.getByRole("button", { name: en.t("membersChat.removeThumbsUp") }),
    ),
  );
  expect(calls).toEqual([true, false]);
  expect(view.queryByRole("button", { name: countName }) === null).toBe(true);
});

// Task c98fa2f2: on a phone the keyboard shrinks the chat's box, so the list
// gets shorter. A reader at the bottom keeps the newest message in view; a
// reader scrolled up keeps their place. Happy-dom has no layout, so the
// list's heights are set by hand and its ResizeObserver is a stand-in that
// reports a resize of the list.
it("keeps the list at the bottom when it gets shorter, unless the reader scrolled up", async () => {
  const Original = globalThis.ResizeObserver;
  const observers = new Map<Element, Set<ResizeObserverCallback>>();
  globalThis.ResizeObserver = class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(element: Element) {
      const set = observers.get(element) ?? new Set();
      set.add(this.callback);
      observers.set(element, set);
    }
    unobserve(element: Element) {
      observers.get(element)?.delete(this.callback);
    }
    disconnect() {
      for (const set of observers.values()) set.delete(this.callback);
    }
  } as unknown as typeof ResizeObserver;
  try {
    const messages = [1, 2, 3].map((n) => ({
      id: `202609-0000000${n}`,
      kind: "user" as const,
      userId: "u1",
      userName: "Tester",
      content: `message ${n}`,
      attachments: [],
      timestamp: n,
    }));
    setApiShim(async () => ({}));
    const view = render(
      onLanguage("en", createElement(MembersChatPanel), {
        isMobile: true,
        roomChats: lobbyChats({
          messages,
          loaded: true,
          hasMore: false,
          readPointer: messages[2].id,
          unread: 0,
        }),
      }),
    );
    const list = view.container.querySelector<HTMLDivElement>(
      "[data-members-chat-list]",
    )!;
    let clientHeight = 500;
    Object.defineProperties(list, {
      scrollHeight: { configurable: true, value: 2000 },
      clientHeight: { configurable: true, get: () => clientHeight },
    });
    // The list reports a new height, as the keyboard opening does.
    const resizeTo = async (height: number) => {
      clientHeight = height;
      const callbacks = observers.get(list);
      await act(async () => {
        for (const callback of callbacks ?? [])
          callback(
            [
              {
                target: list,
                contentRect: { height },
                contentBoxSize: [{ blockSize: height, inlineSize: 390 }],
                borderBoxSize: [{ blockSize: height, inlineSize: 390 }],
              } as unknown as ResizeObserverEntry,
            ],
            {} as ResizeObserver,
          );
      });
      return callbacks?.size ?? 0;
    };
    const gap = () => list.scrollHeight - list.scrollTop - list.clientHeight;

    // At the bottom.
    list.scrollTop = 1500;
    fireEvent.scroll(list);
    expect(gap()).toBe(0);
    const fired = await resizeTo(300);
    expect(gap()).toBeLessThanOrEqual(0);
    // The condition: something watches the list's size.
    expect(fired).toBeGreaterThan(0);

    // Scrolled up: the place stays.
    list.scrollTop = 200;
    fireEvent.scroll(list);
    expect(gap()).toBeGreaterThan(80);
    const firedUp = await resizeTo(500);
    expect(list.scrollTop).toBe(200);
    expect(firedUp).toBeGreaterThan(0);
    view.unmount();
  } finally {
    globalThis.ResizeObserver = Original;
  }
});
