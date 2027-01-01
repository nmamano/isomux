// The small chat (the app page's, and the Inbox's) of a member who reads
// agents but may not write to them (task 2389f055): the server refuses every
// send, so the message box and its buttons are off.

import { afterAll, beforeEach, expect, it, spyOn } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";
setUpDomTestFile();
const { render, fireEvent, act } = await import("@testing-library/react");
const { WidgetChat } = await import("./AppWidgetPage.tsx");
const { setApiShim } = await import("./api.ts");
const { asMember, onLanguage, selfUserRecord } =
  await import("./test-support/language-fixture.tsx");
const { MEMBER_PACK_PRESETS } = await import("../shared/pack-fit.ts");
type AgentInfo = import("../shared/types.ts").AgentInfo;
type AppState = import("./store.tsx").AppState;

const agent = {
  id: "one",
  name: "One",
  state: "idle",
  outfit: { color: "#218cff", hair: "#3e3025", skin: "#FFD5B8" },
  queue: [
    { id: "q1", sender: { kind: "user", username: "Tester" }, text: "later" },
  ],
} as unknown as AgentInfo;

const member = (level: "readOnly" | "workWithAgents"): Partial<AppState> => {
  const user = {
    ...selfUserRecord("en"),
    role: "member" as const,
    pack: MEMBER_PACK_PRESETS[level],
  };
  return {
    ...asMember().state,
    users: new Map([[user.name.toLowerCase(), user]]),
  };
};
const WRITES = member("workWithAgents");
const READS = member("readOnly");
// Nobody who can write sees a flash of a box that is off.
const NOT_LOADED: Partial<AppState> = { ...WRITES, users: new Map() };

let posts: string[] = [];
beforeEach(() => {
  sessionStorage.clear();
  posts = [];
  setApiShim(async (method, path) => {
    if (method === "POST") posts.push(path);
    return {};
  });
});
afterAll(() => setApiShim(null));

const chat = (who: Partial<AppState>) =>
  onLanguage(
    "en",
    <WidgetChat
      boot={{ name: "hello", registration: 1 }}
      agent={agent}
      logs={[]}
      connected
      open
      onRecheck={() => {}}
    />,
    who,
  );
const box = (c: HTMLElement) => c.querySelector("textarea")!;
const form = (c: HTMLElement) => c.querySelector("form")!;
const buttons = (c: HTMLElement) => [...form(c).querySelectorAll("button")];
const pictures = (c: HTMLElement) =>
  c.querySelectorAll(".app-widget-image").length;
const picture = () => new File(["png"], "shot.png", { type: "image/png" });

it("the box and every button of it are off in their places, and a line in the box says why", () => {
  const seen = [WRITES, NOT_LOADED, READS].map((who) => {
    const { container, unmount } = render(chat(who));
    const shown = {
      off: box(container).disabled,
      line: box(container).placeholder,
      names: buttons(container).map((b) => b.textContent),
      on: buttons(container).filter((b) => !b.disabled).length,
      hint: container.querySelectorAll(".app-widget-hint").length,
    };
    unmount();
    return shown;
  });
  const [writes, notLoaded, reads] = seen;
  expect(seen.map((s) => s.off)).toEqual([false, false, true]);
  expect(notLoaded.line).toBe(writes.line);
  expect(writes.on).toBeGreaterThan(0);
  expect(reads.on).toBe(0);
  expect(reads.names).toEqual(writes.names);
  expect(reads.line).not.toBe("");
  expect(reads.line).not.toBe(writes.line);
  // How to put a screenshot in a box that is off.
  expect([writes.hint, reads.hint]).toEqual([1, 0]);
});

it("nothing is sent or uploaded, and a draft is not shown but comes back when the member may write", async () => {
  const uploads = spyOn(globalThis, "fetch").mockImplementation((async () =>
    Response.json({
      attachments: [
        {
          filename: "image.png",
          originalName: "shot.png",
          mediaType: "image/png",
          size: 3,
        },
      ],
    })) as unknown as typeof fetch);
  const view = render(chat(WRITES));
  const { container } = view;
  const content = container.querySelector(".app-widget-chat-content")!;
  const drop = () =>
    act(async () => {
      fireEvent.drop(content, { dataTransfer: { files: [picture()] } });
    });
  const paste = () =>
    act(async () => {
      fireEvent.paste(content, {
        clipboardData: {
          items: [{ kind: "file", type: "image/png", getAsFile: picture }],
        },
      });
    });
  try {
    await act(async () => {
      fireEvent.change(box(container), { target: { value: "my words" } });
    });
    await drop();
    expect([box(container).value, pictures(container)]).toEqual([
      "my words",
      1,
    ]);
    expect(uploads).toHaveBeenCalledTimes(1);

    view.rerender(chat(READS));
    expect([box(container).value, pictures(container)]).toEqual(["", 0]);
    // With a draft behind it too.
    expect(buttons(container).filter((b) => !b.disabled).length).toBe(0);
    await drop();
    await paste();
    await act(async () => {
      fireEvent.submit(form(container));
    });
    expect(uploads).toHaveBeenCalledTimes(1);
    expect(posts).toEqual([]);

    view.rerender(chat(WRITES));
    expect([box(container).value, pictures(container)]).toEqual([
      "my words",
      1,
    ]);
    await act(async () => {
      fireEvent.submit(form(container));
    });
    expect(posts).toEqual(["/api/agents/one/messages"]);
  } finally {
    view.unmount();
    uploads.mockRestore();
  }
});
