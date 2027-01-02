// The chat of a member who reads agents but may not write to them (task
// 2389f055), or not to this one (task 68ca98ce): the server refuses every send,
// so each control that writes to the agent is off, and the chat itself stays as
// it is. An agent that asked the member something takes replies only: the
// controls that send, stop and take back are on, and the others are off. What
// the server says of each agent: server/test-support/agent-write-reach.test.ts.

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
  fullState,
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
type AgentWriteReach = import("../../shared/types.ts").AgentWriteReach;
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

// What the member may send this agent, and what the server said of it. Read
// only is for every agent, whatever the map says.
const MAY = {
  all: [WRITES, null],
  reply: [WRITES, "reply"],
  outside: [WRITES, "none"],
  off: [READS, "reply"],
} as const satisfies Record<
  string,
  readonly [Partial<UserRecord>, AgentWriteReach | null]
>;
type May = keyof typeof MAY;
const reach = (to: AgentWriteReach | null): ServerMessage => ({
  type: "agent_reach",
  reach: to ? { [AGENT_ID]: to } : {},
});
async function openAs(
  may: May,
  over: Partial<AgentInfo> = {},
  page: { phone?: boolean } = {},
) {
  const view = await openChat(MAY[may][0], over, page);
  await frame(reach(MAY[may][1]));
  return {
    ...view,
    become: async (next: May) => {
      await view.pick(MAY[next][0]);
      await frame(reach(MAY[next][1]));
    },
  };
}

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

// Where the chat says that this agent is outside the member's access.
const reasons = (c: HTMLElement) => [
  ...c.querySelectorAll<HTMLElement>('[data-write-reason="outside"]'),
];
const reasonText = (e: HTMLElement) =>
  (e instanceof HTMLTextAreaElement ? e.placeholder : e.textContent) ?? "";

for (const phone of [false, true])
  it(`${phone ? "phone" : "desktop"}: an agent outside the member's access has the field off and one reason, and one that takes replies has the field on without files and skills`, async () => {
    const seen: Record<string, unknown> = {};
    const lines: Record<string, string> = {};
    const sends: Record<string, boolean> = {};
    for (const may of ["all", "reply", "outside", "off"] as const) {
      const view = await openAs(may, {}, { phone });
      await frame(SKILLS);
      const { container } = view;
      const why = reasons(container);
      lines[may] = field(container).placeholder;
      seen[may] = {
        field: !field(container).disabled,
        titles: titles(container),
        on: row(container)
          .filter((b) => !b.off)
          .map((b) => b.title),
        reasons: why.length,
        // In the field where it has the room, else on a line of its own.
        inField: why.some((e) => e === field(container)),
        said: why.every((e) => reasonText(e).trim() !== ""),
      };
      // The send button of a phone needs words, also where they are hidden.
      await view.draft("hello");
      sends[may] = phone && !row(container).at(-1)!.off;
      view.unmount();
    }
    const all = (seen.all as { titles: string[] }).titles;
    expect(all).toHaveLength(phone ? 5 : 4);
    // With no words yet, the last one of a phone, which sends, is off.
    const on = phone ? all.slice(0, -1) : all;
    const noFiles = on.filter(
      (title) =>
        title !== en["logView.attachFiles"] &&
        title !== en["logView.skills.title"],
    );
    expect(noFiles).toHaveLength(on.length - 2);
    const off = { field: false, titles: all, on: [], said: true };
    expect(seen).toEqual({
      all: {
        field: true,
        titles: all,
        on,
        reasons: 0,
        inField: false,
        said: true,
      },
      reply: {
        field: true,
        titles: all,
        on: noFiles,
        reasons: 0,
        inField: false,
        said: true,
      },
      outside: { ...off, reasons: 1, inField: !phone },
      off: { ...off, reasons: 0, inField: false },
    });
    expect(sends).toEqual({
      all: phone,
      reply: phone,
      outside: false,
      off: false,
    });
    // A command is plain text to an agent that takes replies only.
    expect(lines.reply).not.toContain("/");
    expect(lines.reply).not.toBe("");
  });

it("the open chat follows each answer of the server, and first data with no answer takes the last one back", async () => {
  const { container, draft } = await openAs("all");
  await draft("my words");
  const now = () => ({
    on: !field(container).disabled,
    value: field(container).value,
    reasons: reasons(container).length,
  });
  const on = { on: true, value: "my words", reasons: 0 };
  const off = { on: false, value: "", reasons: 1 };
  expect(now()).toEqual(on);
  await frame(reach("none"));
  expect(now()).toEqual(off);
  await frame(reach("reply"));
  expect(now()).toEqual(on);
  await frame(reach("none"), reach(null));
  expect(now()).toEqual(on);
  // A reconnect, with the answer in the first data.
  await frame({
    ...fullState(),
    agentReach: { [AGENT_ID]: "none" },
  } as ServerMessage);
  expect(now()).toEqual(off);
  // An older server, or an access that now covers the agent.
  await frame(fullState());
  expect(now()).toEqual(on);
});

it("with no chats either, the reason still shows", async () => {
  for (const phone of [false, true]) {
    const view = await openChat(
      withAreas({ agents: "write", voice: "write" }),
      {},
      { phone },
    );
    await frame(reach("none"));
    const why = reasons(view.container);
    expect({
      phone,
      off: field(view.container).disabled,
      said: why.map((e) => reasonText(e).trim() !== ""),
    }).toEqual({ phone, off: true, said: [true] });
    view.unmount();
  }
});

it("to an agent that takes replies only, a message goes with Ctrl+Enter too and a command goes as text; an empty Ctrl+Enter sends nothing", async () => {
  const calls: string[] = [];
  const { container, draft } = await openAs("reply", {
    state: "thinking",
    queue: QUEUE,
  });
  await frame(SKILLS);
  setApiShim(async (method, path, body) => {
    const text = (body as { text?: string } | undefined)?.text;
    if (method !== "GET")
      calls.push(
        [method, path.replace(`/api/agents/${AGENT_ID}/`, ""), text]
          .filter(Boolean)
          .join(" "),
      );
    return {};
  });
  const press = (key: string, more: object = {}) =>
    act(async () => void fireEvent.keyDown(field(container), { key, ...more }));
  await press("Enter", { ctrlKey: true });
  expect(calls).toEqual([]);
  await draft("/cl");
  expect(container.querySelectorAll("[data-skills-scroll]")).toHaveLength(0);
  await draft("/clear");
  await press("Enter");
  await frame();
  await draft("go on");
  await press("Enter", { ctrlKey: true });
  await frame();
  expect(calls).toEqual(["POST messages /clear", "POST messages go on"]);
});

it("a file that is already on the draft stays when the agent comes to take replies only, and goes with the message", async () => {
  const { container, draft, become } = await openAs("all");
  await draft("see this", ["notes.txt"]);
  const composer = container.querySelector("[data-chat-composer]")!;
  const shown = () => composer.textContent!.includes("notes.txt");
  await become("reply");
  expect(shown()).toBe(true);
  await become("outside");
  expect(shown()).toBe(false);
  await become("reply");
  expect(shown()).toBe(true);
  await act(
    async () => void fireEvent.keyDown(field(container), { key: "Enter" }),
  );
  await frame();
  const sent = world.sent as unknown as {
    text: string;
    attachments?: { originalName: string }[];
  }[];
  expect(
    sent.map((m) => [m.text, m.attachments?.map((a) => a.originalName)]),
  ).toEqual([["see this", ["notes.txt"]]]);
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
  for (const [may, title] of [
    ["all", en["logView.abortTitle"]],
    ["reply", en["logView.abortTitle"]],
    ["outside", en["logView.composer.queue"]],
    ["off", en["logView.composer.queue"]],
  ] as const) {
    const view = await openAs(may, { state: "thinking" }, { phone: true });
    expect({ may, last: titles(view.container).at(-1) }).toEqual({
      may,
      last: title,
    });
    view.unmount();
  }
});

it("push to talk works only where a message goes, and a dropped or pasted file stays only where the agent takes every write", async () => {
  for (const [may, talks, takesFiles] of [
    ["all", true, true],
    ["reply", true, false],
    ["outside", false, false],
    ["off", false, false],
  ] as const) {
    world.micAsked = 0;
    const view = await openAs(may);
    const key = { code: "Space", ctrlKey: true };
    await act(async () => void fireEvent.keyDown(window, key));
    await act(async () => void fireEvent.keyUp(window, key));
    await frame();
    expect({ may, asked: world.micAsked }).toEqual({
      may,
      asked: talks ? 1 : 0,
    });
    const file = new File(["x"], "dropped.txt", { type: "text/plain" });
    await act(async () => {
      fireEvent.drop(view.container.querySelector(".log-view-column")!, {
        dataTransfer: { files: [file] },
      });
    });
    await act(async () => {
      fireEvent.paste(field(view.container), {
        clipboardData: {
          items: [
            {
              kind: "file",
              getAsFile: () => new File(["x"], "pasted.txt"),
            },
          ],
        },
      });
    });
    await frame();
    // Not staged behind the field that is off either.
    await view.become("all");
    expect({
      may,
      staged: ["dropped.txt", "pasted.txt"].filter((name) =>
        view.container.textContent!.includes(name),
      ),
    }).toEqual({
      may,
      staged: takesFiles ? ["dropped.txt", "pasted.txt"] : [],
    });
    await view.draft("");
    view.unmount();
  }
});

it("an open edit closes when only replies go, and the mic stops when nothing goes; neither starts again by itself", async () => {
  for (const [next, listens] of [
    ["reply", true],
    ["outside", false],
    ["off", false],
  ] as const) {
    world.tracks = [];
    const view = await openAs("all", {
      state: "waiting_for_response",
      capabilities: { edit: true },
    } as unknown as Partial<AgentInfo>);
    const { container, become } = view;
    await frame(
      entryOf("user_message", "hello there", {
        metadata: { username: "Tester" },
      }),
    );
    const now = () => ({
      edits: container.querySelectorAll(".chat-messages textarea").length,
      listens: world.tracks.map((t) => !t.stopped),
    });
    await click(container.querySelector<HTMLElement>("[data-edit-message]"));
    await click(micButton(container));
    const seen = [now()];
    await become(next);
    seen.push(now());
    await become("all");
    seen.push(now());
    const after = { edits: 0, listens: [listens] };
    expect({ next, seen }).toEqual({
      next,
      seen: [{ edits: 1, listens: [true] }, after, after],
    });
    view.unmount();
  }
});

it("the skills list closes when the member may no longer use it, and does not open again by itself", async () => {
  for (const next of ["reply", "off"] as const) {
    const view = await openAs("all");
    const { container, become } = view;
    await frame(SKILLS);
    const lists = () =>
      container.querySelectorAll("[data-skills-scroll]").length;
    await click(container.querySelector<HTMLElement>("[data-skills-toggle]"));
    const seen = [lists()];
    await become(next);
    seen.push(lists());
    await become("all");
    seen.push(lists());
    expect({ next, seen }).toEqual({ next, seen: [1, 0, 0] });
    view.unmount();
  }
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
  const shown: Record<string, unknown> = {};
  for (const may of ["all", "reply", "outside", "off"] as const) {
    const view = await openAs(may, {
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
    shown[may] = {
      ...now,
      abort: byTitle(container, en["logView.abortTitle"]).length,
    };
    view.unmount();
  }
  const off = {
    resume: 0,
    edit: 0,
    restore: 0,
    end: [true],
    sendNow: [true],
    cancel: [true],
    choices: [true, true],
    abort: 0,
  };
  expect(shown).toEqual({
    all: {
      resume: 1,
      edit: 1,
      restore: 1,
      end: [false],
      sendNow: [false],
      cancel: [false],
      choices: [false, false],
      abort: 1,
    },
    // A message taken back and a stop go with a reply.
    reply: { ...off, cancel: [false], abort: 1 },
    outside: off,
    off,
  });
});

it("a message that was not sent can be sent again only where a message goes, and discarded anywhere", async () => {
  const { container, draft, become } = await openAs("all");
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
  const seen: Record<string, unknown> = { all: actions() };
  for (const may of ["reply", "outside", "off"] as const) {
    await become(may);
    seen[may] = actions();
  }
  const rows = (off: boolean) => [
    ["resend", off],
    ["edit", off],
    ["discard", false],
  ];
  expect(seen).toEqual({
    all: rows(false),
    reply: rows(false),
    outside: rows(true),
    off: rows(true),
  });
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

it("a selection in the chat offers Cite, which writes to the draft, only where a message goes", async () => {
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
    for (const may of ["all", "reply", "outside", "off"] as const) {
      const view = await openAs(may);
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
    expect(shown).toEqual([1, 1, 0, 0]);
  } finally {
    const putBack = (target: object, name: string, d?: PropertyDescriptor) => {
      if (d) Object.defineProperty(target, name, d);
      else Reflect.deleteProperty(target, name);
    };
    putBack(Range.prototype, "getClientRects", rects);
    putBack(HTMLElement.prototype, "getBoundingClientRect", bounds);
  }
});
