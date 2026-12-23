// The agent's suggested rule on the ask card (task 4898c572). When the wire
// offers it (automateRule) and the viewer may save it (a saver), a block
// under the answer buttons names whose instructions the rule is for and shows
// the rule, the same under every tag (task 794229bc), with two buttons. Its
// save button sends the card's answer with `rule` to the tag's route (reply,
// dismiss, postpone); it is off when the card's send is off.
// Change rule opens the "... and automate" section with the line in its box
// (the flow of task 33891b5b). Plain Reply, an option and a tag send no rule.
// The block hides for a viewer who is no saver, under the Rewrite tag, and
// while the automate section is open. A card that offers the rule has no
// "... and automate" button, with the section open too: Change rule opens the
// same box, and × gives the focus back to it (task 794229bc).
//
// Hooks: [data-ask-rule] (the block), [data-ask-rule-save=<kind>] (its save
// button; <kind> is reply, dismiss or postpone), [data-ask-rule-change],
// [data-ask-automate-open] (the "... and automate" button).
import { afterAll, afterEach, beforeEach, expect, it, jest } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, waitFor } = await import("@testing-library/react");
const { setApiShim } = await import("../api.ts");
const { setShim, connect } = await import("../ws.ts");
const { NOW, mount, seeded } =
  await import("../test-support/asks-stack-fixture.tsx");
const { ASK_UNDO_MS } = await import("../components/AsksView.tsx");
const inbox = await import("../test-support/asks-view.ts");
type AskEntry = import("../../shared/types.ts").AskEntry;
type AskMemberWire = import("../../shared/types.ts").AskMemberWire;
type View = ReturnType<typeof mount>;

setShim(() => {});
afterAll(() => {
  connect(
    () => {},
    () => {},
  );
  setShim(null);
});

type Post = { path: string; text: unknown; automate: unknown; rule: unknown };
let posts: Post[] = [];
beforeEach(() => {
  posts = [];
  setApiShim(async (method, path, body) => {
    if (method === "POST") {
      const b = (body ?? {}) as {
        text?: unknown;
        automate?: unknown;
        rule?: unknown;
      };
      posts.push({ path, text: b.text, automate: b.automate, rule: b.rule });
    }
    return undefined;
  });
});
afterEach(() => jest.useRealTimers());
afterAll(() => setApiShim(null));

const AGENT = "t1";
const ME = "Pam";
const LINE = "Tab order and copy changes: go with your pick, tell me after.";
const RULE = { scope: "agent", targetId: AGENT, line: LINE } as const;
const SESSION = {
  userId: "u1",
  username: ME,
  role: "owner",
  currentSessionPrefix: "abcd1234",
  connectionId: "c1",
};

const ask = (
  id: string,
  fields: Partial<AskMemberWire> = {},
): AskMemberWire => ({
  id,
  agentId: AGENT,
  memberUserId: "u1",
  prompt: `Question ${id}?`,
  createdAt: NOW - 60_000,
  updatedAt: NOW - 60_000,
  automateText: LINE,
  automateRule: { scope: "agent", targetId: AGENT, savers: [ME] },
  ...fields,
});

async function stack(...entries: AskMemberWire[]): Promise<View> {
  const view = mount(false, AGENT);
  await act(async () => {
    seeded({ type: "session_context", context: SESSION as never });
    for (const entry of entries)
      seeded({ type: "ask_upserted", entry: entry as never });
  });
  await waitFor(() =>
    expect(view.container.querySelector("[data-asks-stack]")).not.toBe(null),
  );
  const collapsed = view.container.querySelector<HTMLElement>(
    "[data-asks-stack=collapsed] button",
  );
  if (collapsed) await act(async () => void fireEvent.click(collapsed));
  await waitFor(() =>
    expect(
      view.container.querySelectorAll(`[data-ask="${entries[0].id}"]`).length,
    ).toBe(1),
  );
  return view;
}

const card = (root: HTMLElement, id: string) =>
  root.querySelector<HTMLElement>(`[data-ask="${id}"]`)!;
const q = <T extends HTMLElement = HTMLElement>(
  root: HTMLElement,
  id: string,
  sel: string,
) => card(root, id).querySelector<T>(sel);
const input = (root: HTMLElement, id: string) =>
  q<HTMLTextAreaElement>(root, id, "[data-ask-reply-input]")!;
const block = (root: HTMLElement, id: string) => q(root, id, "[data-ask-rule]");
const save = (root: HTMLElement, id: string) =>
  q<HTMLButtonElement>(root, id, "[data-ask-rule-save]");
const change = (root: HTMLElement, id: string) =>
  q<HTMLButtonElement>(root, id, "[data-ask-rule-change]");
const opener = (root: HTMLElement, id: string) =>
  q<HTMLButtonElement>(root, id, "[data-ask-automate-open]");
// The block's words without its buttons, whose labels follow the tag.
const words = (root: HTMLElement, id: string) => {
  const copy = block(root, id)!.cloneNode(true) as HTMLElement;
  for (const b of copy.querySelectorAll("button")) b.remove();
  return copy.textContent ?? "";
};
const box = (root: HTMLElement, id: string) =>
  q<HTMLTextAreaElement>(root, id, "[data-ask-automate-input]");
const section = (root: HTMLElement, id: string) =>
  q(root, id, "[data-ask-automate]");
const closeSection = (root: HTMLElement, id: string) =>
  q<HTMLButtonElement>(root, id, "[data-ask-automate-close]")!;
const sendButton = (root: HTMLElement, id: string) =>
  q<HTMLButtonElement>(root, id, "[data-ask-send]")!;
const tagButton = (root: HTMLElement, id: string, tag: string) =>
  q<HTMLButtonElement>(root, id, `[data-ask-tag="${tag}"]`)!;
const option = (root: HTMLElement, id: string, label: string) =>
  [
    ...card(root, id).querySelectorAll<HTMLButtonElement>("[data-ask-option]"),
  ].find((b) => b.textContent?.includes(label))!;
const click = (el: HTMLElement) => act(async () => void fireEvent.click(el));
const type = (el: HTMLTextAreaElement, value: string) =>
  act(async () => void fireEvent.change(el, { target: { value } }));

it("shows the block to a saver, with the line and its two buttons; the save button follows the tag, the words do not, and they leave out the answer", async () => {
  const id = "rule0001";
  const view = await stack(ask(id));
  const root = view.container;
  await type(input(root, id), "Ship now");
  expect(block(root, id) !== null).toBe(true);
  expect(block(root, id)!.textContent).toContain(LINE);
  const shown = words(root, id);
  // The owner of the instructions (the fixture's agent is named by its id).
  expect(shown).toContain(AGENT);
  expect(shown).not.toContain("Ship now");
  expect([
    save(root, id)?.dataset.askRuleSave,
    change(root, id) !== null,
  ]).toEqual(["reply", true]);
  // Under the answer buttons.
  expect(
    (sendButton(root, id).compareDocumentPosition(block(root, id)!) &
      Node.DOCUMENT_POSITION_FOLLOWING) !==
      0,
  ).toBe(true);
  await click(tagButton(root, id, "dismiss"));
  expect(save(root, id)?.dataset.askRuleSave).toBe("dismiss");
  expect(words(root, id)).toBe(shown);
  await click(tagButton(root, id, "postpone"));
  expect(save(root, id)?.dataset.askRuleSave).toBe("postpone");
  expect(words(root, id)).toBe(shown);
  // Rewrite asks for a new ask: nothing to save with it.
  await click(tagButton(root, id, "rewrite"));
  expect(block(root, id)).toBe(null);
});

it("hides the block for a viewer who is no saver, and where the wire offers no rule", async () => {
  const view = await stack(
    ask("rule0101"),
    ask("rule0102", {
      automateRule: { scope: "member", targetId: "u9", savers: ["Jim"] },
    }),
    ask("rule0103", { automateRule: undefined }),
  );
  const root = view.container;
  // The condition: every card is drawn, and a saver's has the block.
  expect(block(root, "rule0101") !== null).toBe(true);
  expect([
    card(root, "rule0102") !== null,
    block(root, "rule0102"),
    card(root, "rule0103") !== null,
    block(root, "rule0103"),
  ]).toEqual([true, null, true, null]);
});

it("a card that offers the rule has no automate button, with the section open too; Rewrite, which offers none, brings it back", async () => {
  const id = "rule0601";
  const view = await stack(ask(id));
  const root = view.container;
  const seen: Record<string, [boolean, boolean]> = {};
  const look = (name: string) => {
    seen[name] = [block(root, id) !== null, opener(root, id) !== null];
  };
  look("reply");
  for (const tag of ["dismiss", "postpone", "rewrite"]) {
    await click(tagButton(root, id, tag));
    look(tag);
  }
  await click(tagButton(root, id, "postpone"));
  await click(change(root, id)!);
  expect(section(root, id) !== null).toBe(true);
  look("section open");
  expect(seen).toEqual({
    reply: [true, false],
    dismiss: [true, false],
    postpone: [true, false],
    rewrite: [false, true],
    "section open": [false, false],
  });
  expect(posts).toEqual([]);
});

it("a viewer who is no saver keeps the automate button, disabled while the section is open; × focuses it", async () => {
  const id = "rule0701";
  const view = await stack(
    ask(id, {
      automateRule: { scope: "member", targetId: "u9", savers: ["Jim"] },
    }),
  );
  const root = view.container;
  expect(opener(root, id)?.disabled).toBe(false);
  await click(opener(root, id)!);
  expect([section(root, id) !== null, opener(root, id)?.disabled]).toEqual([
    true,
    true,
  ]);
  await click(closeSection(root, id));
  expect(opener(root, id)?.disabled).toBe(false);
  expect(document.activeElement?.hasAttribute("data-ask-automate-open")).toBe(
    true,
  );
});

it("Reply and save rule sends the field's text with the rule to the tag's route; a tag's bare send needs no text", async () => {
  const cases: [string, string, string][] = [
    ["reply", "Ship now", "reply"],
    ["dismiss", "", "dismiss"],
    ["postpone", "Next week", "postpone"],
  ];
  for (const [i, [tag, words, route]] of cases.entries()) {
    const id = `rule02${String(i).padStart(2, "0")}`;
    posts = [];
    const view = await stack(ask(id));
    const root = view.container;
    if (tag !== "reply") await click(tagButton(root, id, tag));
    await type(input(root, id), words);
    await click(save(root, id)!);
    expect({ tag, posts }).toEqual({
      tag,
      posts: [
        {
          path: `/api/asks/${id}/${route}`,
          text: words === "" ? undefined : words,
          automate: undefined,
          rule: RULE,
        },
      ],
    });
    view.unmount();
  }
});

it("Reply and save rule is off when Reply is: an empty reply sends nothing", async () => {
  const id = "rule0301";
  const view = await stack(ask(id));
  const root = view.container;
  await type(input(root, id), "");
  expect([sendButton(root, id).disabled, save(root, id)!.disabled]).toEqual([
    true,
    true,
  ]);
  await click(save(root, id)!);
  expect(posts).toEqual([]);
});

it("plain Reply and an option send no rule", async () => {
  const id = "rule0401";
  const view = await stack(ask(id, { options: ["Jim", "Dwight"] }));
  const root = view.container;
  await type(input(root, id), "Ship now");
  await click(sendButton(root, id));
  expect(posts.map((p) => [p.path, p.rule])).toEqual([
    [`/api/asks/${id}/reply`, undefined],
  ]);
  view.unmount();
  posts = [];
  const id2 = "rule0402";
  const again = await stack(ask(id2, { options: ["Jim", "Dwight"] }));
  await click(option(again.container, id2, "Jim"));
  await click(sendButton(again.container, id2));
  expect(posts.map((p) => p.rule)).toEqual([undefined]);
});

it("Change rule opens the automate section with the line in its box and hides the block; closing the section shows it again and focuses Change rule", async () => {
  const id = "rule0501";
  const view = await stack(ask(id));
  const root = view.container;
  await type(input(root, id), "Ship now");
  await click(change(root, id)!);
  expect(section(root, id) !== null).toBe(true);
  expect(box(root, id)?.value).toBe(LINE);
  expect(block(root, id)).toBe(null);
  await click(closeSection(root, id));
  expect(block(root, id) !== null).toBe(true);
  expect(document.activeElement?.hasAttribute("data-ask-rule-change")).toBe(
    true,
  );
  expect(posts).toEqual([]);
});

it("on the Inbox, Reply and save rule is held with Undo; the held send carries the rule", async () => {
  jest.useFakeTimers();
  const id = "held";
  const { view } = inbox.mount(
    [
      {
        ...inbox.ask(id, "a1", 5),
        automateText: LINE,
        automateRule: { scope: "agent", targetId: "a1", savers: [ME] },
      } as AskEntry,
    ],
    { sessionContext: SESSION as never },
  );
  const root = view.container;
  await type(input(root, id), "Ship now");
  await click(save(root, id)!);
  expect(posts).toEqual([]);
  expect(root.querySelector("[data-ask-undo]") !== null).toBe(true);
  await act(async () => {
    jest.advanceTimersByTime(ASK_UNDO_MS);
  });
  await act(async () => {});
  expect(posts).toEqual([
    {
      path: `/api/asks/${id}/reply`,
      text: "Ship now",
      automate: undefined,
      rule: { scope: "agent", targetId: "a1", line: LINE },
    },
  ]);
});
