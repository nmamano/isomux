// The chat's side panels (terminal and editor) as LogView wires them: the
// keyboard shortcuts, each panel's own saved width and its limits, and the
// text a panel puts into the draft. What the panels do inside is in
// TerminalPanel.*.dom.test.tsx and EditorPanel.*.dom.test.tsx; the panel an
// agent's card opens is in card-auto-open.dom.test.tsx.
import { afterAll, afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { setUpDomTestFile, stubGlobal } from "../test-support/dom.ts";
import { DEFAULT_AGENT_CAPABILITIES } from "../../shared/types.ts";

setUpDomTestFile();

const { act, fireEvent, render, waitFor } =
  await import("@testing-library/react");
const { createElement, useReducer } = await import("react");
const { Terminal } = await import("@xterm/xterm");
const { EditorView } = await import("@codemirror/view");
const { LogView } = await import("./LogView.tsx");
const { StateCtx, DispatchCtx, reducer } = await import("../store.tsx");
const { LanguageProvider } = await import("../i18n.tsx");
const { touchPress } = await import("../test-support/pointer.ts");
const { stateWithSelfUser } =
  await import("../test-support/language-fixture.tsx");
const { setApiShim } = await import("../api.ts");
const { setShim, shimEmit } = await import("../ws.ts");
const { setEditorState } = await import("./editor-state.ts");
const { citationBlock } = await import("./cite.ts");
const { en } = await import("../../shared/i18n/en.ts");
type AgentInfo = import("../../shared/types.ts").AgentInfo;
type AppState = import("../store.tsx").AppState;
type Dispatch = import("react").Dispatch<Parameters<typeof reducer>[1]>;

const AGENT_ID = "panel-agent";
const FILE = "/w/a.txt";
const AGENT = {
  id: AGENT_ID,
  name: "Tester",
  desk: 0,
  roomId: "r1",
  cwd: "/w",
  state: "waiting_for_response",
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

setApiShim(async (method, path) =>
  method === "GET" && path.startsWith(`/api/agents/${AGENT_ID}/file?`)
    ? {
        path: FILE,
        content: "one\ntwo\n",
        mtime: 1,
        language: "text",
        size: 8,
        rev: 1,
      }
    : {},
);
setShim(
  () => {},
  () => {},
);

// happy-dom has no layout. A panel is as wide as its style says, and the end
// of an editor selection is inside the editor. The editor also says it has the
// focus: with the real one, CodeMirror writes its selection into the DOM, and
// happy-dom fires selectionchange inside that write, which CodeMirror refuses.
const terminals: InstanceType<typeof Terminal>[] = [];
const openTerminal = Terminal.prototype.open;
const opened = spyOn(Terminal.prototype, "open");
const coords = spyOn(EditorView.prototype, "coordsAtPos");
opened.mockImplementation(function (
  this: InstanceType<typeof Terminal>,
  parent: HTMLElement,
) {
  terminals.push(this);
  openTerminal.call(this, parent);
});
coords.mockImplementation(() => ({ left: 0, right: 1, top: -1, bottom: 1 }));
afterAll(() => {
  opened.mockRestore();
  coords.mockRestore();
  setApiShim(null);
  setShim(null);
});

// Puts a getter on a prototype and returns what takes it off again.
function stubGetter(
  proto: object,
  name: string,
  get: (this: HTMLElement) => unknown,
): () => void {
  const before = Object.getOwnPropertyDescriptor(proto, name);
  Object.defineProperty(proto, name, { configurable: true, get });
  return () => {
    if (before) Object.defineProperty(proto, name, before);
    else delete (proto as Record<string, unknown>)[name];
  };
}

let unmount: (() => void) | null = null;
let restore: (() => void)[] = [];
beforeEach(() => {
  stubGlobal("innerWidth", 2000);
  restore = [
    stubGetter(HTMLElement.prototype, "offsetWidth", function () {
      return parseFloat(this.style.width) || 0;
    }),
    stubGetter(EditorView.prototype, "hasFocus", () => true),
  ];
});
afterEach(() => {
  unmount?.();
  unmount = null;
  for (const putBack of restore) putBack();
  terminals.length = 0;
  setEditorState(AGENT_ID, null);
  localStorage.clear();
});

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
}

function mount(mobile = false) {
  const seeded: AppState = stateWithSelfUser(null, {
    agents: [AGENT],
    rooms: [
      { id: "r1", name: "Room", prompt: null, canCloseWhenEmpty: true },
    ] as AppState["rooms"],
    hasReceivedInitialState: true,
    connected: true,
    isMobile: mobile,
  });
  const h: { state: AppState; dispatch: Dispatch | null } = {
    state: seeded,
    dispatch: null,
  };
  function Harness() {
    const [state, dispatch] = useReducer(reducer, seeded);
    h.state = state;
    h.dispatch = dispatch;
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
  const view = render(createElement(Harness));
  unmount = () => view.unmount();
  const composer = view.container.querySelector<HTMLTextAreaElement>(
    "[data-chat-composer] textarea",
  )!;
  return {
    composer,
    open: () => h.state.sidePanels.get(AGENT_ID) ?? null,
    draft: () => h.state.drafts.get(AGENT_ID) ?? "",
    dispatch: (action: Parameters<Dispatch>[0]) =>
      act(() => h.dispatch!(action)),
    panel: () => view.container.querySelector<HTMLElement>("[data-side-panel]"),
  };
}

// Ctrl+key with the focus in `field`, or in no field. The focus moves in the
// same tick as the key: an opened terminal takes it at a time of its own.
const press = (key: string, field?: HTMLElement) =>
  act(() => {
    if (field) field.focus();
    else (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key,
      ctrlKey: true,
    });
  });

it("Ctrl+` and Ctrl+E each toggle their panel, and one takes the other's place", async () => {
  const chat = mount();
  // Ctrl+E in the composer is the text field's own key.
  press("e", chat.composer);
  expect(chat.open()).toBe(null);
  press("`", chat.composer);
  expect(chat.open()).toBe("terminal");
  press("e");
  expect(chat.open()).toBe("editor");
  press("`");
  expect(chat.open()).toBe("terminal");
  press("`");
  expect(chat.open()).toBe(null);
  await settle();
});

it("a phone has no panel shortcuts", async () => {
  const chat = mount(true);
  press("`");
  press("e");
  expect(chat.open()).toBe(null);
  await settle();
});

// Each panel has its own saved width, minimum and maximum. A crossed pair
// shows as the other row's number.
for (const row of [
  { kind: "terminal", saved: 610, min: 300, max: 1000 },
  { kind: "editor", saved: 720, min: 380, max: 1200 },
] as const) {
  const key = `isomux:panel-width:${row.kind}`;
  it(`the ${row.kind} opens at its saved width, gives way to the chat, and saves a dragged width within its limits`, async () => {
    localStorage.setItem(key, String(row.saved));
    const chat = mount();
    chat.dispatch({
      type: "set_side_panel",
      agentId: AGENT_ID,
      panel: row.kind,
    });
    const width = () => chat.panel()?.style.width;
    expect(width()).toBe(`${row.saved}px`);

    const resize = (to: number) =>
      act(() => {
        stubGlobal("innerWidth", to);
        fireEvent(window, new Event("resize"));
      });
    resize(800);
    // The chat keeps 300.
    expect(width()).toBe("500px");
    resize(400);
    expect(width()).toBe(`${row.min}px`);
    // A forced width is not the member's choice: it is not saved.
    expect(localStorage.getItem(key)).toBe(String(row.saved));
    resize(2000);

    // Drags the divider left by dx and lets go.
    const drag = (dx: number) =>
      act(() => {
        const divider = chat.panel()!.querySelector("[role=separator]")!;
        fireEvent.mouseDown(divider, { button: 0, clientX: 1500 });
        fireEvent.mouseMove(window, { clientX: 1500 - dx });
        fireEvent.mouseUp(window, { clientX: 1500 - dx });
      });
    drag(40);
    expect(width()).toBe(`${row.min + 40}px`);
    expect(localStorage.getItem(key)).toBe(String(row.min + 40));
    drag(5000);
    expect(localStorage.getItem(key)).toBe(String(row.max));
    drag(-5000);
    expect(localStorage.getItem(key)).toBe(String(row.min));
    expect(localStorage.length).toBe(1);
    await settle();
  });
}

// On a phone the panel covers the composer, so it also closes.
for (const mobile of [false, true]) {
  const where = mobile ? "on a phone, and closes it" : "on a desktop";

  it(`a panel puts its selection into the draft ${where}: the terminal as code, the editor as a cite`, async () => {
    const chat = mount(mobile);
    chat.dispatch({
      type: "set_side_panel",
      agentId: AGENT_ID,
      panel: "terminal",
    });
    await waitFor(() => expect(terminals.length).toBe(1));
    act(() =>
      shimEmit({
        type: "terminal_output",
        agentId: AGENT_ID,
        data: "a ``` b",
      }),
    );
    await settle();
    act(() => terminals[0].select(0, 0, 7));
    const send = await waitFor(() => {
      const hit = [...chat.panel()!.querySelectorAll("button")].find(
        (b) => b.title === en["panels.terminal.sendToChatHint"],
      );
      expect(hit === undefined).toBe(false);
      return hit!;
    });
    act(() => {
      fireEvent.pointerDown(send);
    });
    await settle();
    // The fence is longer than the backticks inside.
    expect(chat.draft()).toBe("````\na ``` b\n````\n");
    expect(chat.open()).toBe(mobile ? null : "terminal");

    chat.dispatch({ type: "set_draft", agentId: AGENT_ID, text: "" });
    chat.dispatch({
      type: "open_in_editor",
      agentId: AGENT_ID,
      path: FILE,
    });
    const editor = await waitFor(() => {
      const dom = chat.panel()?.querySelector<HTMLElement>(".cm-editor");
      const found = dom ? EditorView.findFromDOM(dom) : null;
      expect(found?.state.doc.lines).toBe(3);
      return found!;
    });
    act(() => editor.dispatch({ selection: { anchor: 4, head: 7 } }));
    const cite = await waitFor(() => {
      const hit = [...document.querySelectorAll("button")].find((b) =>
        b.textContent?.includes(en["logView.cite.label"]),
      );
      expect(hit === undefined).toBe(false);
      return hit!;
    });
    if (mobile) {
      const finger = touchPress(cite);
      act(() => {
        finger.down();
      });
      act(() => {
        finger.lift();
      });
    } else
      act(() => {
        fireEvent.pointerDown(cite, { pointerType: "mouse" });
      });
    await settle();
    expect(chat.draft()).toBe(
      citationBlock("two", { path: FILE, fromLine: 2, toLine: 2 }),
    );
    expect(chat.open()).toBe(mobile ? null : "editor");
  });
}
