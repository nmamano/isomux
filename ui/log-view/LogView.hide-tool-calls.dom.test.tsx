// Tool calls in the chat (task e7579473, Nil 2026-11-15: "for non-technical
// folks who would get overwhelmed by anything that looks like terminal
// commands"). Every chat folds each run of tool steps, office actions too
// (task 17fb1a29), into one "N steps" line. No setting shows them (task
// 7c3856ae): a tap opens the line. Which entries a run holds is pinned
// in tool-call-groups.test.ts; this file pins the chat that LogView draws. The
// export shows everything:
// LogView.chat-copy.dom.test.tsx.

import { afterAll, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { LogView } = await import("./LogView.tsx");
const { onLanguage } = await import("../test-support/language-fixture.tsx");
const { setApiShim } = await import("../api.ts");
const { en } = await import("../../shared/i18n/en.ts");

type LogEntry = import("../../shared/types.ts").LogEntry;
type AgentInfo = import("../../shared/types.ts").AgentInfo;
type AppState = import("../store.tsx").AppState;

setApiShim(async () => ({}));
afterAll(() => setApiShim(null));

const agent = {
  id: "a1",
  name: "Worker",
  desk: 0,
  roomId: "r1",
  cwd: "~",
  state: "idle",
  agentType: "claude",
  modelFamily: "opus",
  topic: null,
  outfit: {
    color: "#4A90D9",
    hair: "#222",
    hairStyle: "short",
    skin: "#FFD5B8",
    beard: "none",
    accessory: "none",
    hat: "none",
  },
  queue: [],
  pendingPrompt: null,
  contextUsage: null,
  capabilities: { edit: true },
} as unknown as AgentInfo;

function entry(
  id: string,
  kind: LogEntry["kind"],
  content: string,
  metadata?: LogEntry["metadata"],
): LogEntry {
  return { id, agentId: agent.id, timestamp: 1, kind, content, metadata };
}
const shellCall = (id: string, command: string, name = "Bash") =>
  entry(id, "tool_call", name, { toolId: `${id}-t`, input: { command } });
const done = (id: string, callId: string, content = "ok") =>
  entry(id, "tool_result", content, { toolUseId: `${callId}-t` });

const OFFICE = "curl -s localhost:4000/api/tasks";
// Each command shows on its card, so a marker in the page means a card shows.
const logs: LogEntry[] = [
  entry("u1", "user_message", "Tidy up.", { username: "Tester" }),
  shellCall("c1", "echo HIDE-ONE"),
  done("r1", "c1"),
  entry("x1", "text", "First part done."),
  shellCall("c2", "echo HIDE-TWO"),
  done("r2", "c2"),
  shellCall("o1", OFFICE),
  done("o1r", "o1", "[]"),
  entry("x2", "text", "All done."),
];
const MARKERS = ["HIDE-ONE", "HIDE-TWO"];

function mount(over: Partial<AppState>, props = { agent, logs }) {
  const tree = (p: typeof props, o: Partial<AppState>) =>
    onLanguage(
      null,
      createElement(LogView, { ...p, onBack() {}, onEditAgent() {} }),
      {
        agents: [p.agent],
        rooms: [
          { id: "r1", name: "Room", prompt: null, canCloseWhenEmpty: true },
        ],
        hasReceivedInitialState: true,
        connected: true,
        isMobile: false,
        ...o,
      },
    );
  const view = render(tree(props, over));
  return {
    view,
    rerender: (p: typeof props, o: Partial<AppState> = over) =>
      view.rerender(tree(p, o)),
  };
}

const runLines = (root: ParentNode) =>
  Array.from(root.querySelectorAll<HTMLElement>("button[data-hidden-steps]"));
// The chat entries drawn at the top level, in order. A result paired with a
// call in the chat folds into that call's card (it draws nothing), so it is
// left out whichever way the chat holds it.
const drawn = (root: ParentNode, entries: LogEntry[] = logs) => {
  const callIds = new Set(
    entries
      .filter((e) => e.kind === "tool_call")
      .map((e) => e.metadata?.toolId),
  );
  const folded = new Set(
    entries
      .filter(
        (e) => e.kind === "tool_result" && callIds.has(e.metadata?.toolUseId),
      )
      .map((e) => e.id),
  );
  return Array.from(root.querySelectorAll("[data-log-entry-id]"))
    .map((el) => el.getAttribute("data-log-entry-id"))
    .filter((id) => !folded.has(id!));
};
const shown = (root: ParentNode) =>
  MARKERS.filter((m) => root.textContent?.includes(m));

// Each card in an open run: the line's siblings.
const openCards = (run: Element) =>
  Array.from(
    run.querySelector("button[data-hidden-steps-open]")!.parentElement!
      .children,
  ).slice(1);

it("folds the tool calls: one line per run, office actions too, and replies stay", () => {
  const { view } = mount({});
  const chat = view.container;
  expect(shown(chat)).toEqual([]);
  expect(runLines(chat).length).toBe(2);
  // The runs sit where their first call was; the office call is in the
  // second run, and the replies are drawn on their own.
  expect(drawn(chat)).toEqual(["u1", "c1", "x1", "c2", "x2"]);
  for (const id of ["c1", "c2"])
    expect(
      chat.querySelector(
        `[data-log-entry-id="${id}"] button[data-hidden-steps]`,
      ),
    ).not.toBeNull();
  expect(chat.textContent).toContain("All done.");
  // Opened, the second run holds its command and the office card.
  const second = chat.querySelector('[data-log-entry-id="c2"]')!;
  fireEvent.click(second.querySelector("button[data-hidden-steps]")!);
  expect(openCards(second).length).toBe(2);
  expect(openCards(second)[0].textContent).toContain("HIDE-TWO");
  expect(openCards(second)[1].textContent).not.toContain("HIDE-TWO");
  view.unmount();
});

it("a tap on a run's line opens its cards", () => {
  const { view } = mount({});
  const chat = view.container;
  fireEvent.click(runLines(chat)[0]);
  expect(shown(chat)).toEqual(["HIDE-ONE"]);
  view.unmount();
});

it("folds while the member's record has not arrived, and with no session", () => {
  for (const over of [
    { users: new Map() },
    { users: new Map(), sessionContext: null },
  ] as Partial<AppState>[]) {
    const { view } = mount(over);
    expect(runLines(view.container).length).toBe(2);
    expect(shown(view.container)).toEqual([]);
    view.unmount();
  }
});

// OpenCode names its shell tool "shell": its office calls fold with its
// other commands.
it("an OpenCode office call folds with its other shell commands", () => {
  const opencode = [
    entry("u1", "user_message", "Go.", { username: "Tester" }),
    shellCall("s1", "echo HIDE-ONE", "shell"),
    done("s1r", "s1"),
    shellCall("o1", OFFICE, "shell"),
    done("o1r", "o1", "[]"),
    entry("x1", "text", "Done."),
  ];
  const { view } = mount({}, { agent, logs: opencode });
  const chat = view.container;
  expect(shown(chat)).toEqual([]);
  expect(runLines(chat).length).toBe(1);
  expect(drawn(chat, opencode)).toEqual(["u1", "s1", "x1"]);
  const run = chat.querySelector('[data-log-entry-id="s1"]')!;
  fireEvent.click(run.querySelector("button[data-hidden-steps]")!);
  expect(openCards(run).length).toBe(2);
  view.unmount();
});

// Task d94ab16e: only a picture an agent posts (a file-view card) shows in the
// chat. A picture it opens for itself is in its step, under the step's card
// once the member opens the line.
const picture = (e: LogEntry, name: string): LogEntry => ({
  ...e,
  attachments: [
    {
      filename: `${name}-hash.png`,
      originalName: `${name}.png`,
      mediaType: "image/png",
      size: 10,
    },
  ],
});
const readCall = (id: string, path: string) =>
  entry(id, "tool_call", "Read", {
    toolId: `${id}-t`,
    input: { file_path: path },
  });
// The pictures the chat draws, by file, in order.
const pictures = (root: ParentNode) =>
  Array.from(root.querySelectorAll<HTMLImageElement>("img"))
    .map((img) => img.getAttribute("src") ?? "")
    .filter((src) => src.startsWith("/api/files/"))
    .map((src) => src.split("/").at(-1));
const openAllLines = (root: ParentNode) => {
  for (const line of runLines(root)) fireEvent.click(line);
};

it("a picture an agent posts shows once, also when the agent opens the same file; the opened one shows in its step", () => {
  const both = [
    entry("u1", "user_message", "Draw it.", { username: "Tester" }),
    picture(entry("f1", "file-view", "shot.png"), "posted"),
    readCall("c1", "/tmp/shot.png"),
    picture(done("r1", "c1", ""), "opened"),
    entry("x1", "text", "Here."),
  ];
  for (const isMobile of [false, true]) {
    const { view } = mount({ isMobile }, { agent, logs: both });
    const chat = view.container;
    expect(pictures(chat)).toEqual(["posted-hash.png"]);
    openAllLines(chat);
    expect(pictures(chat)).toEqual(["posted-hash.png", "opened-hash.png"]);
    view.unmount();
  }
});

it("each picture an agent opens shows under its own step, with the card closed or open", () => {
  const drafts = [
    entry("u1", "user_message", "Draw it.", { username: "Tester" }),
    // Parallel calls: the results come after both.
    readCall("c1", "/tmp/one.png"),
    readCall("c2", "/tmp/two.png"),
    picture(done("r1", "c1", ""), "one"),
    picture(done("r2", "c2", ""), "two"),
    entry("x1", "text", "Done."),
  ];
  const { view } = mount({}, { agent, logs: drafts });
  const chat = view.container;
  expect(runLines(chat).length).toBe(1);
  expect(pictures(chat)).toEqual([]);
  openAllLines(chat);
  const run = chat.querySelector('[data-log-entry-id="c1"]')!;
  const cards = openCards(run);
  expect(cards.map((card) => pictures(card))).toEqual([
    ["one-hash.png"],
    ["two-hash.png"],
  ]);
  expect(cards[0].textContent).toContain("one.png");

  // The step's own card opens too: still one picture, and a result that is
  // only a picture does not read as a step with no output.
  fireEvent.click(cards[0].querySelector("button")!);
  expect(cards[0].textContent).toContain(en["cards.toolCall.input"]);
  expect(pictures(cards[0])).toEqual(["one-hash.png"]);
  expect(cards[0].textContent).not.toContain(en["cards.tool.noOutput"]);
  view.unmount();
});

// The pairing the card uses and the pairing the runs use must agree when a
// message starts a new turn between a call and its result.
it("a picture that arrives after a member message is in a step too, once", () => {
  const steered = [
    entry("u1", "user_message", "Draw it.", { username: "Tester" }),
    readCall("c1", "/tmp/late.png"),
    entry("u2", "user_message", "In blue.", { username: "Tester" }),
    entry("x1", "text", "Done."),
    picture(done("r1", "c1", ""), "late"),
  ];
  const { view } = mount({}, { agent, logs: steered });
  const chat = view.container;
  expect(pictures(chat)).toEqual([]);
  // The reply is the last card its turn draws, so it has the copy button.
  expect(
    chat.querySelectorAll(
      `[data-log-entry-id="x1"] button[title="${en["common.copy"]}"]`,
    ).length,
  ).toBe(1);
  openAllLines(chat);
  expect(pictures(chat)).toEqual(["late-hash.png"]);
  view.unmount();
});

// The call sits in an older part of the chat that is not loaded. The second
// case ends in a reply that draws nothing: the line still opens.
it("a picture whose call is not in the chat is in a line the member can open", () => {
  for (const last of ["Done.", "NO_UPDATE"]) {
    const orphan = [
      picture(done("r1", "gone", ""), "orphan"),
      entry("x1", "text", last),
    ];
    const { view } = mount({}, { agent, logs: orphan });
    const chat = view.container;
    expect({ last, closed: pictures(chat) }).toEqual({ last, closed: [] });
    openAllLines(chat);
    expect({ last, open: pictures(chat) }).toEqual({
      last,
      open: ["orphan-hash.png"],
    });
    view.unmount();
  }
});

// While the agent works, the run it adds to stays one line however long it
// grows (no live tail of open cards), and a member who opened it keeps it
// open as steps arrive.
it("a live run stays one line past the live tail cap, and stays open as it grows", () => {
  const busy = { ...agent, state: "tool_executing" } as AgentInfo;
  const STEPS = 120;
  const live = [entry("u1", "user_message", "Go.", { username: "Tester" })];
  for (let i = 0; i < STEPS; i++)
    live.push(shellCall(`c${i}`, `echo STEP-${i}`), done(`r${i}`, `c${i}`));
  const { view, rerender } = mount({}, { agent: busy, logs: live });
  const chat = view.container;
  expect(runLines(chat).length).toBe(1);
  expect(runLines(chat)[0].textContent).toContain(String(STEPS));
  expect(chat.textContent).not.toContain("STEP-");
  expect(drawn(chat, live)).toEqual(["u1", "c0"]);
  // The activity line says the agent works.
  expect(chat.textContent).toContain(en["logView.state.working"]);

  fireEvent.click(runLines(chat)[0]);
  expect(chat.textContent).toContain(`STEP-${STEPS - 1}`);
  act(() => {
    rerender({
      agent: busy,
      logs: [...live, shellCall("c-new", "echo STEP-NEW")],
    });
  });
  // Still open, and the new step joined it rather than a new line.
  expect(chat.textContent).toContain("STEP-0");
  expect(chat.textContent).toContain("STEP-NEW");
  view.unmount();
});

// The turn's copy button sits on its last card. A closed run that ends the
// turn carries it beside its "N steps" line, and it copies the whole turn
// (Nil at sign-off, task 59aca671); once the member opens the run, the last
// card in it has the button, as every expanded card does.
it("a turn that ends in a closed run has its copy button beside the steps line, and it copies the whole turn", async () => {
  const endsInRun = [
    entry("u1", "user_message", "Go.", { username: "Tester" }),
    entry("x1", "text", "Starting."),
    shellCall("c1", "echo HIDE-ONE"),
    done("r1", "c1"),
    shellCall("c2", "echo HIDE-TWO"),
  ];
  const copied: string[] = [];
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copied.push(text);
      },
    },
  });
  try {
    const { view } = mount({}, { agent, logs: endsInRun });
    const chat = view.container;
    const copyTitle = en["common.copy"];
    const copyButtons = (root: ParentNode) =>
      root.querySelectorAll<HTMLElement>(`button[title="${copyTitle}"]`);
    const turnRun = () => chat.querySelector('[data-log-entry-id="c1"]')!;
    const inChat = () => copyButtons(chat).length;
    // The run is closed and is the last thing in the agent's turn.
    expect(runLines(chat).length).toBe(1);
    expect(turnRun().querySelectorAll("button[data-hidden-steps]").length).toBe(
      1,
    );
    expect(copyButtons(turnRun()).length).toBe(1);
    // The text before the run is not the turn's last card.
    expect(
      copyButtons(chat.querySelector('[data-log-entry-id="x1"]')!).length,
    ).toBe(0);
    const closedCount = inChat();

    // It copies the whole turn, the steps the line hides too, and the click
    // leaves the run closed.
    await act(async () => {
      fireEvent.click(copyButtons(turnRun())[0]);
    });
    expect(copied.length).toBe(1);
    expect(copied[0]).toContain("Starting.");
    expect(copied[0]).toContain("HIDE-TWO");
    expect(runLines(chat).length).toBe(1);
    expect(shown(chat)).toEqual([]);

    fireEvent.click(runLines(chat)[0]);
    expect(shown(chat)).toEqual(MARKERS);
    // Still one turn button, now on the run's last card: the cards follow
    // the open line.
    expect(inChat()).toBe(closedCount);
    expect(copyButtons(turnRun()).length).toBe(1);
    const cards = openCards(turnRun());
    expect(cards.length).toBe(2);
    expect(cards[1].textContent).toContain("HIDE-TWO");
    expect(copyButtons(cards[1]).length).toBe(1);
    view.unmount();
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

// A message from another agent starts a turn but stays in the line, so the
// line can end in the late result of an earlier turn's call.
it("a line that ends in a late result copies the turn of the last card it draws", async () => {
  const late = [
    entry("u1", "user_message", "Go.", { username: "Tester" }),
    readCall("c1", "/tmp/late.png"),
    entry("p1", "user_message", "News.", {
      sender_agent_id: "a2",
      sender_agent_name: "Peer",
    }),
    picture(done("r1", "c1", ""), "late"),
  ];
  const copied: string[] = [];
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
  try {
    const { view } = mount({}, { agent, logs: late });
    const run = view.container.querySelector('[data-log-entry-id="c1"]')!;
    const copyButtons = (root: ParentNode) =>
      root.querySelectorAll<HTMLElement>(
        `button[title="${en["common.copy"]}"]`,
      );
    expect(runLines(view.container).length).toBe(1);
    expect(copyButtons(run).length).toBe(1);
    await act(async () => {
      fireEvent.click(copyButtons(run)[0]);
    });
    expect(copied.length).toBe(1);
    expect(copied[0]).toContain("/tmp/late.png");
    // Open, the button moves to the call's card, which has the picture.
    openAllLines(view.container);
    expect(copyButtons(openCards(run)[0]).length).toBe(1);
    expect(pictures(openCards(run)[0])).toEqual(["late-hash.png"]);
    view.unmount();
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("a closed run in the middle of a turn has no copy button", () => {
  const { view } = mount({});
  const chat = view.container;
  const run = chat.querySelector('[data-log-entry-id="c1"]')!;
  expect(run.querySelectorAll("button[data-hidden-steps]").length).toBe(1);
  expect(
    run.querySelectorAll(`button[title="${en["common.copy"]}"]`).length,
  ).toBe(0);
  view.unmount();
});
