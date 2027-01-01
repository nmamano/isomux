// The chat of a member who reads agents but may not write to them (task
// 2389f055): the server refuses every send, so each control that writes to the
// agent is off, and the chat itself stays as it is.

import { expect, it } from "bun:test";
import { setUpDomTestFile, stubGlobal } from "../test-support/dom.ts";

setUpDomTestFile();

const {
  AGENT_ID,
  agentIs,
  callButton,
  click,
  entryOf,
  frame,
  openChat,
  pass,
  setUpCalls,
  world,
} = await import("../test-support/call-fixture.tsx");
const { act, fireEvent } = await import("@testing-library/react");
const { FakeRecorder, micButton } =
  await import("../test-support/openai-voice-fixture.tsx");
const { MEMBER_PACK_PRESETS } = await import("../../shared/pack-fit.ts");
const { FAILED_EDIT_TEXT_KEY } = await import("../../shared/failed-edit.ts");
const { en } = await import("../../shared/i18n/en.ts");
const { ApiError, setApiShim } = await import("../api.ts");

type AgentInfo = import("../../shared/types.ts").AgentInfo;
type ServerMessage = import("../../shared/types.ts").ServerMessage;
type UserRecord = import("../../shared/types.ts").UserRecord;
type Areas = import("../../shared/api-token-limits.ts").ApiTokenAreaLevels;

setUpCalls();
// One that records, for the mic that runs.
stubGlobal("MediaRecorder", FakeRecorder);

const withAreas = (areas: Areas): Partial<UserRecord> => ({
  role: "member",
  voiceInput: "google",
  pack: { areas, agentCeiling: "office" },
});
// With voice at write, so that the call button is there to be off.
const READS = withAreas({
  ...MEMBER_PACK_PRESETS.readOnly.areas,
  voice: "write",
});
const WRITES = withAreas({ ...READS.pack!.areas, agents: "write" });

const SKILLS = {
  type: "slash_commands",
  agentId: AGENT_ID,
  commands: [{ name: "clear", autoRun: true }],
  skills: [{ name: "zap", origin: "user" }],
} as unknown as ServerMessage;
const QUEUE = [
  { id: "q1", sender: { kind: "user", username: "Tester" }, text: "later" },
] as unknown as AgentInfo["queue"];
const CHOICE = {
  type: "interaction_added",
  interaction: {
    id: "i1",
    agentId: AGENT_ID,
    kind: "permission",
    title: "Run it?",
    instruction: "Pick one",
    choices: [
      { value: "yes", label: "Yes" },
      { value: "no", label: "No" },
    ],
  },
} as unknown as ServerMessage;

const field = (c: HTMLElement) =>
  c.querySelector<HTMLTextAreaElement>("[data-chat-input-row] textarea")!;
// The buttons of the message row: what each is called, and whether it is off.
const row = (c: HTMLElement) =>
  [
    ...c.querySelectorAll<HTMLButtonElement>("[data-chat-input-row] button"),
  ].map((b) => ({ title: b.title, off: b.disabled }));
const titles = (c: HTMLElement) => row(c).map((b) => b.title);
const byTitle = (c: HTMLElement, title: string) =>
  [...c.querySelectorAll("button")].filter((b) => b.title === title);

for (const phone of [false, true])
  it(`${phone ? "phone" : "desktop"}: the field and every button of its row are off in their places, and a line in the field says why`, async () => {
    const seen: Record<string, { titles: string[]; line: string }> = {};
    for (const [who, prefs, known] of [
      ["writes", WRITES, true],
      // Nobody who can write sees a flash of a field that is off.
      ["not loaded yet", READS, false],
      ["reads", READS, true],
    ] as const) {
      const view = await openChat(prefs, {}, { phone, selfKnown: known });
      await frame(SKILLS);
      const { container } = view;
      const reads = who === "reads";
      expect({ who, off: field(container).disabled }).toEqual({
        who,
        off: reads,
      });
      const buttons = row(container);
      const attach = buttons.find((b) => b.title === en["logView.attachFiles"]);
      expect({ who, off: attach?.off }).toEqual({ who, off: reads });
      if (reads) {
        expect(buttons.filter((b) => !b.off)).toEqual([]);
        // The chat stays usable: its button row at the top still opens.
        expect(
          container.querySelector<HTMLButtonElement>(
            '[data-nav-action="viewAvatar"]',
          )?.disabled ?? false,
        ).toBe(false);
      }
      seen[who] = {
        titles: titles(container),
        line: field(container).placeholder,
      };
      view.unmount();
    }
    // Attach, Skill, call and mic, and the send button on a phone.
    expect(seen.reads.titles).toHaveLength(phone ? 5 : 4);
    expect(seen.reads.titles).toEqual(seen.writes.titles);
    expect(seen.reads.line).not.toBe("");
    expect(seen.reads.line).not.toBe(seen.writes.line);
  });

it("a saved draft is not shown and changes no button, and comes back when the member may write", async () => {
  const { container, draft, pick } = await openChat(READS, {}, { phone: true });
  await frame(SKILLS);
  const bare = titles(container);
  const line = field(container).placeholder;
  // The text would open the menu of skills.
  await draft("/za", ["notes.txt"]);
  const composer = container.querySelector("[data-chat-composer]")!;
  expect({
    value: field(container).value,
    line: field(container).placeholder,
    file: composer.textContent!.includes("notes.txt"),
    menu: container.querySelectorAll("[data-skills-scroll]").length,
    titles: titles(container),
  }).toEqual({ value: "", line, file: false, menu: 0, titles: bare });

  await pick(WRITES);
  expect({
    off: field(container).disabled,
    value: field(container).value,
    file: composer.textContent!.includes("notes.txt"),
    menu: container.querySelectorAll("[data-skills-scroll]").length,
  }).toEqual({ off: false, value: "/za", file: true, menu: 1 });
});

it("an agent at work gives a phone no stop button, and the send button in its place", async () => {
  for (const [prefs, title] of [
    [WRITES, en["logView.abortTitle"]],
    [READS, en["logView.composer.queue"]],
  ] as const) {
    const view = await openChat(prefs, { state: "thinking" }, { phone: true });
    expect(titles(view.container).at(-1)).toBe(title);
    view.unmount();
  }
});

it("push to talk and a dropped file do nothing", async () => {
  for (const [prefs, acts] of [
    [WRITES, true],
    [READS, false],
  ] as const) {
    world.micAsked = 0;
    const view = await openChat(prefs);
    const key = { code: "Space", ctrlKey: true };
    await act(async () => void fireEvent.keyDown(window, key));
    await act(async () => void fireEvent.keyUp(window, key));
    await frame();
    expect({ acts, asked: world.micAsked }).toEqual({
      acts,
      asked: acts ? 1 : 0,
    });
    const file = new File(["x"], "dropped.txt", { type: "text/plain" });
    await act(async () => {
      fireEvent.drop(view.container.querySelector(".log-view-column")!, {
        dataTransfer: { files: [file] },
      });
    });
    await frame();
    // Not staged behind the field that is off either.
    await view.pick(WRITES);
    expect({
      acts,
      staged: view.container.textContent!.includes("dropped.txt"),
    }).toEqual({ acts, staged: acts });
    await view.draft("");
    view.unmount();
  }
});

it("the mic stops and an open edit closes when the member's level changes to one that reads", async () => {
  const { container, pick } = await openChat(WRITES, {
    state: "waiting_for_response",
    capabilities: { edit: true },
  } as unknown as Partial<AgentInfo>);
  await frame(
    entryOf("user_message", "hello there", {
      metadata: { username: "Tester" },
    }),
  );
  const areas = () =>
    container.querySelectorAll(".chat-messages textarea").length;
  await click(container.querySelector<HTMLElement>("[data-edit-message]"));
  expect(areas()).toBe(1);
  await click(micButton(container));
  expect(world.tracks.map((t) => t.stopped)).toEqual([false]);

  await pick(READS);
  expect(areas()).toBe(0);
  expect(world.tracks.map((t) => t.stopped)).toEqual([true]);
  // And it does not open again by itself.
  await pick(WRITES);
  expect(areas()).toBe(0);
});

it("the skills list closes when the member's level changes, and does not open again by itself", async () => {
  const { container, pick } = await openChat(WRITES);
  await frame(SKILLS);
  const lists = () => container.querySelectorAll("[data-skills-scroll]").length;
  await click(container.querySelector<HTMLElement>("[data-skills-toggle]"));
  expect(lists()).toBe(1);
  await pick(READS);
  expect(lists()).toBe(0);
  await pick(WRITES);
  expect(lists()).toBe(0);
});

it("text that comes back after the level changed is added to the hidden draft, and replaces nothing", async () => {
  const refused = Promise.withResolvers<never>();
  const { container, draft, pick } = await openChat(WRITES, {
    state: "waiting_for_response",
    capabilities: { edit: true },
  } as unknown as Partial<AgentInfo>);
  setApiShim(async (method) => (method === "PATCH" ? refused.promise : {}));
  await frame(
    entryOf("user_message", "hello there", {
      metadata: { username: "Tester" },
    }),
  );
  await draft("my words");
  await click(container.querySelector<HTMLElement>("[data-edit-message]"));
  const editor = container.querySelector<HTMLTextAreaElement>(
    ".chat-messages textarea",
  )!;
  await act(
    async () => void fireEvent.change(editor, { target: { value: "edited" } }),
  );
  await act(async () => void fireEvent.keyDown(editor, { key: "Enter" }));

  await pick(READS);
  refused.reject(new ApiError(403, "forbidden", "no write"));
  await frame();
  expect(field(container).value).toBe("");
  await pick(WRITES);
  expect(field(container).value).toBe("my words\n\nedited");
});

it("the chat's own controls that write to the agent are off or not drawn", async () => {
  const shown: Record<string, unknown>[] = [];
  for (const prefs of [WRITES, READS]) {
    const view = await openChat(prefs, {
      state: "waiting_for_response",
      capabilities: { edit: true },
      queue: QUEUE,
    } as unknown as Partial<AgentInfo>);
    const { container } = view;
    const count = (selector: string) =>
      container.querySelectorAll(selector).length;
    const off = (buttons: Element[]) =>
      buttons.map((b) => (b as HTMLButtonElement).disabled);
    // An empty chat offers to open a past conversation, which is a send.
    const resume = count(".chat-messages button");
    await frame(
      entryOf("user_message", "hello there", {
        metadata: { username: "Tester" },
      }),
      entryOf("error", "The edit failed", {
        metadata: { [FAILED_EDIT_TEXT_KEY]: "my words" },
      }),
      CHOICE,
    );
    const now = {
      resume,
      edit: count("[data-edit-message]"),
      restore: count("[data-restore-failed-edit]"),
      end: off([
        ...container.querySelectorAll('[data-nav-action="endConversation"]'),
      ]),
      sendNow: off(byTitle(container, en["logView.queue.flushHint"])),
      cancel: off(byTitle(container, en["logView.queue.cancel"])),
      choices: off([
        ...container.querySelectorAll('section[aria-label="Run it?"] button'),
      ]),
    };
    // Two minutes into a turn the chat offers to stop it.
    await frame(agentIs("thinking"));
    await pass(125_000, 1_000);
    shown.push({
      ...now,
      abort: byTitle(container, en["logView.abortTitle"]).length,
    });
    view.unmount();
  }
  expect(shown).toEqual([
    {
      resume: 1,
      edit: 1,
      restore: 1,
      end: [false],
      sendNow: [false],
      cancel: [false],
      choices: [false, false],
      abort: 1,
    },
    {
      resume: 0,
      edit: 0,
      restore: 0,
      end: [true],
      sendNow: [true],
      cancel: [true],
      choices: [true, true],
      abort: 0,
    },
  ]);
});

it("a message that was not sent can only be discarded", async () => {
  const { container, draft, pick } = await openChat(WRITES);
  world.refuse = 1;
  await draft("lost words");
  await act(
    async () => void fireEvent.keyDown(field(container), { key: "Enter" }),
  );
  await frame();
  const actions = () =>
    [
      ...container.querySelectorAll<HTMLButtonElement>(
        '[data-outbox-attempt="failed"] [data-outbox-action]',
      ),
    ].map((b) => [b.dataset.outboxAction, b.disabled]);
  expect(actions()).toEqual([
    ["resend", false],
    ["edit", false],
    ["discard", false],
  ]);
  await pick(READS);
  expect(actions()).toEqual([
    ["resend", true],
    ["edit", true],
    ["discard", false],
  ]);
});

it("a Custom level with neither chats nor agents at write claims no reading, and its field keeps a name", async () => {
  const { container } = await openChat(
    withAreas({ agents: "read", voice: "write" }),
  );
  expect(field(container).disabled).toBe(true);
  expect(field(container).placeholder).toBe("");
  expect(field(container).getAttribute("aria-label") ?? "").not.toBe("");
  expect(callButton(container)?.disabled).toBe(true);
});

it("a selection in the chat offers no Cite, which writes to the draft", async () => {
  // happy-dom has no layout: every box holds the selection.
  const rects = Object.getOwnPropertyDescriptor(
    Range.prototype,
    "getClientRects",
  );
  const bounds = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "getBoundingClientRect",
  );
  const line = new DOMRect(10, 40, 100, 20);
  Range.prototype.getClientRects = () =>
    Object.assign([line], { item: () => line }) as unknown as DOMRectList;
  HTMLElement.prototype.getBoundingClientRect = () =>
    new DOMRect(0, 0, 500, 500);
  try {
    const shown: number[] = [];
    for (const prefs of [WRITES, READS]) {
      const view = await openChat(prefs);
      await frame(entryOf("text", "the build broke"));
      const walker = document.createTreeWalker(
        view.container.querySelector(".chat-messages")!,
        NodeFilter.SHOW_TEXT,
      );
      let node = walker.nextNode();
      while (node && !node.textContent!.includes("the build broke"))
        node = walker.nextNode();
      act(() => {
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        const range = document.createRange();
        range.selectNodeContents(node!);
        selection.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
      });
      await pass(200);
      // The setup reached the text.
      expect(window.getSelection()!.toString()).toContain("the build broke");
      shown.push(byTitle(document.body, en["logView.cite.hint"]).length);
      window.getSelection()!.removeAllRanges();
      view.unmount();
    }
    expect(shown).toEqual([1, 0]);
  } finally {
    const putBack = (target: object, name: string, d?: PropertyDescriptor) => {
      if (d) Object.defineProperty(target, name, d);
      else Reflect.deleteProperty(target, name);
    };
    putBack(Range.prototype, "getClientRects", rects);
    putBack(HTMLElement.prototype, "getBoundingClientRect", bounds);
  }
});
