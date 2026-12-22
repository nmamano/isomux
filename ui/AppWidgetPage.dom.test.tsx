import { afterAll, expect, it, spyOn } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";
setUpDomTestFile();
const { render, fireEvent, act, within } =
  await import("@testing-library/react");
const { WidgetChat, AppWidgetPage } = await import("./AppWidgetPage.tsx");
const { beginAppHandshake } = await import("./app-widget-state.ts");
const { setApiShim } = await import("./api.ts");
const { en } = await import("../shared/i18n/en.ts");
afterAll(() => setApiShim(null));

const boot = { name: "hello", registration: 1 };
const agent = {
  id: "one",
  name: "One",
  state: "idle",
  outfit: { color: "#218cff", hair: "#3e3025", skin: "#FFD5B8" },
  queue: [],
} as unknown as import("../shared/types.ts").AgentInfo;
// No remote page loads in a DOM test: the widget's iframe stays empty. Returns
// the undo.
function iframesOff(): () => void {
  const settings = (
    window as unknown as {
      happyDOM: { settings: { disableIframePageLoading: boolean } };
    }
  ).happyDOM.settings;
  const before = settings.disableIframePageLoading;
  settings.disableIframePageLoading = true;
  return () => {
    settings.disableIframePageLoading = before;
  };
}

const props = {
  boot,
  agent,
  logs: [],
  connected: true,
  open: true,
  onRecheck: () => {},
};

// One platform: this proves WidgetChat reads the navigator and shows the hint.
// Which hint each platform gets is the table in ui/app-widget-state.test.ts.
for (const [platform, hint] of [["Win32", "appWidget.windowsHint"]] as const) {
  it(`renders the screenshot shortcut for ${platform}`, () => {
    sessionStorage.clear();
    const values = { platform, userAgent: "Mozilla/5.0", maxTouchPoints: 0 };
    const descriptors = Object.getOwnPropertyDescriptors(navigator);
    for (const [key, value] of Object.entries(values))
      Object.defineProperty(navigator, key, { configurable: true, value });
    let view: ReturnType<typeof render> | undefined;
    try {
      view = render(<WidgetChat {...props} />);
      expect(
        view.container.querySelector(".app-widget-hint")?.textContent,
      ).toBe(en[hint]);
    } finally {
      view?.unmount();
      for (const key of Object.keys(values)) {
        if (descriptors[key])
          Object.defineProperty(navigator, key, descriptors[key]);
        else Reflect.deleteProperty(navigator, key);
      }
    }
  });
}

it("keeps a failed draft and retry id across remount, and separates a changed target", async () => {
  sessionStorage.clear();
  const posts: {
    text: string;
    clientMessageId: string;
    appContext: unknown;
  }[] = [];
  let fail = true;
  setApiShim(async (method, path, body) => {
    expect(method).toBe("POST");
    expect(path).toBe("/api/agents/one/messages");
    posts.push(body as (typeof posts)[number]);
    if (fail) throw new Error("offline");
    return {};
  });
  let view = render(<WidgetChat {...props} />);
  await act(async () => {
    fireEvent.change(view.getByRole("textbox"), {
      target: { value: "original draft" },
    });
  });
  await act(async () => {
    fireEvent.submit(view.container.querySelector("form")!);
  });
  expect((view.getByRole("textbox") as HTMLTextAreaElement).value).toBe(
    "original draft",
  );
  expect(posts[0].appContext).toEqual(boot);
  view.unmount();
  view = render(<WidgetChat {...props} />);
  expect((view.getByRole("textbox") as HTMLTextAreaElement).value).toBe(
    "original draft",
  );
  fail = false;
  await act(async () => {
    fireEvent.submit(view.container.querySelector("form")!);
  });
  expect(posts[1].clientMessageId).toBe(posts[0].clientMessageId);
  expect((view.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
  await act(async () => {
    fireEvent.change(view.getByRole("textbox"), {
      target: { value: "only for one" },
    });
  });
  view.rerender(<WidgetChat {...props} agent={{ ...agent, id: "two" }} />);
  expect((view.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
  await act(async () => {
    fireEvent.submit(view.container.querySelector("form")!);
  });
  expect(posts).toHaveLength(2);
  view.unmount();
});

// Task 419dcb70: a send the Enterprise Contract lock refuses names the help
// email in the status line, as a value.
it("shows the Enterprise Contract lock with the help email as a value", async () => {
  sessionStorage.clear();
  const { ApiError } = await import("./api.ts");
  const { ENTERPRISE_HELP_EMAIL } = await import("./send-failure.ts");
  const { expectValueAsData } = await import("./test-support/data-values.ts");
  setApiShim(async () => {
    throw new ApiError(409, "enterprise_secret_needed", "server text");
  });
  const view = render(<WidgetChat {...props} />);
  await act(async () => {
    fireEvent.change(view.getByRole("textbox"), {
      target: { value: "hello" },
    });
  });
  await act(async () => {
    fireEvent.submit(view.container.querySelector("form")!);
  });
  expectValueAsData(
    view.container.querySelector(".app-widget-status")!,
    ENTERPRISE_HELP_EMAIL,
  );
  view.unmount();
  sessionStorage.clear();
});

it("does not send while the reply connection is offline", async () => {
  sessionStorage.clear();
  let sends = 0;
  setApiShim(async () => {
    sends++;
    return {};
  });
  const view = render(<WidgetChat {...props} connected={false} />);
  await act(async () => {
    fireEvent.change(view.getByRole("textbox"), {
      target: { value: "wait for reconnect" },
    });
    fireEvent.submit(view.container.querySelector("form")!);
  });
  expect(sends).toBe(0);
  expect((view.getByRole("textbox") as HTMLTextAreaElement).value).toBe(
    "wait for reconnect",
  );
});

for (const serverLive of [false, true]) {
  it(`latches failed recovery across later refreshes (server live: ${serverLive})`, async () => {
    sessionStorage.clear();
    const iframesOn = iframesOff();
    let now = 100000;
    const date = spyOn(Date, "now").mockImplementation(() => now);
    const assign = spyOn(window.location, "assign").mockImplementation(
      () => {},
    );
    beginAppHandshake(sessionStorage, boot, now);
    const appUrl = "https://hello.office.example";
    setApiShim(async () => ({
      ...boot,
      appUrl,
      sessionExpiresAt: serverLive ? now + 1000000 : null,
      chat: null,
    }));
    let view: ReturnType<typeof render> | undefined;
    try {
      await act(async () => {
        view = render(<AppWidgetPage boot={boot} />);
      });
      if (serverLive) {
        const frame = document.body.querySelector("iframe")!;
        expect(frame).not.toBeNull();
        // No remote iframe loads in the DOM test; supply its window identity.
        const frameWindow = {} as Window;
        Object.defineProperty(frame, "contentWindow", { value: frameWindow });
        await act(async () => {
          window.dispatchEvent(
            new MessageEvent("message", {
              source: frame.contentWindow,
              origin: appUrl,
              data: "isomux:app-session-required",
            }),
          );
        });
      }
      expect(
        view!.container.querySelector(".app-widget-unavailable"),
      ).not.toBeNull();
      now += 61000;
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(assign).not.toHaveBeenCalled();
      expect(
        view!.container.querySelector(".app-widget-unavailable"),
      ).not.toBeNull();
      expect(document.body.querySelector("iframe")).toBeNull();
    } finally {
      view?.unmount();
      assign.mockRestore();
      date.mockRestore();
      iframesOn();
    }
  });
}

const imageAttachment = {
  filename: "image.png",
  originalName: "shot.png",
  mediaType: "image/png",
  size: 3,
};
const imageFile = () => new File(["png"], "shot.png", { type: "image/png" });

it("uploads file selection, preserves image retries, and rotates ids for changed image sets", async () => {
  sessionStorage.clear();
  const uploads = spyOn(globalThis, "fetch").mockImplementation((async (
    url,
    init,
  ) => {
    expect(url).toBe("/api/upload/one");
    expect(init?.method).toBe("POST");
    expect((init?.body as FormData).get("file")).toBeInstanceOf(File);
    return new Response(JSON.stringify({ attachments: [imageAttachment] }));
  }) as typeof fetch);
  const posts: { attachments: unknown[]; clientMessageId: string }[] = [];
  setApiShim(async (_method, _path, body) => {
    posts.push(body as (typeof posts)[number]);
    throw new Error("send failed");
  });
  let view = render(<WidgetChat {...props} />);
  try {
    await act(async () => {
      fireEvent.change(view.container.querySelector('input[type="file"]')!, {
        target: { files: [imageFile()] },
      });
    });
    expect(uploads).toHaveBeenCalledTimes(1);
    expect(
      view.container.querySelectorAll(".app-widget-image img"),
    ).toHaveLength(1);
    await act(async () => {
      fireEvent.submit(view.container.querySelector("form")!);
    });
    expect(posts[0].attachments).toEqual([imageAttachment]);
    view.unmount();
    view = render(<WidgetChat {...props} />);
    expect(
      view.container.querySelectorAll(".app-widget-image img"),
    ).toHaveLength(1);
    await act(async () => {
      fireEvent.submit(view.container.querySelector("form")!);
    });
    expect(posts[1].clientMessageId).toBe(posts[0].clientMessageId);
    await act(async () => {
      fireEvent.change(view.container.querySelector('input[type="file"]')!, {
        target: { files: [imageFile()] },
      });
    });
    await act(async () => {
      fireEvent.submit(view.container.querySelector("form")!);
    });
    expect(posts[2].clientMessageId).not.toBe(posts[1].clientMessageId);
    expect(posts[2].attachments).toHaveLength(2);
    await act(async () => {
      fireEvent.click(
        view.container.querySelector(".app-widget-image button")!,
      );
    });
    await act(async () => {
      fireEvent.submit(view.container.querySelector("form")!);
    });
    expect(posts[3].clientMessageId).not.toBe(posts[2].clientMessageId);
    expect(posts[3].attachments).toHaveLength(1);
  } finally {
    view.unmount();
    uploads.mockRestore();
  }
});

it("uploads image paste and drop, and leaves text paste and other files alone", async () => {
  sessionStorage.clear();
  const uploads = spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify({ attachments: [imageAttachment] })),
  );
  const view = render(<WidgetChat {...props} />);
  try {
    const target = view.container.querySelector(".app-widget-chat-content")!;
    const textPaste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(textPaste, "clipboardData", {
      value: { items: [{ kind: "string", type: "text/plain" }] },
    });
    await act(async () => {
      fireEvent(target, textPaste);
    });
    expect(textPaste.defaultPrevented).toBe(false);
    expect(uploads).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.change(view.container.querySelector('input[type="file"]')!, {
        target: {
          files: [new File(["txt"], "note.txt", { type: "text/plain" })],
        },
      });
    });
    expect(uploads).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.paste(target, {
        clipboardData: {
          items: [{ kind: "file", type: "image/png", getAsFile: imageFile }],
        },
      });
    });
    expect(uploads).toHaveBeenCalledTimes(1);
    uploads.mockResolvedValue(
      new Response(JSON.stringify({ attachments: [imageAttachment] })),
    );
    await act(async () => {
      fireEvent.drop(target, { dataTransfer: { files: [imageFile()] } });
    });
    expect(uploads).toHaveBeenCalledTimes(2);
    expect(
      view.container.querySelectorAll(".app-widget-image img"),
    ).toHaveLength(2);
  } finally {
    view.unmount();
    uploads.mockRestore();
  }
});

for (const change of ["remove", "target"] as const) {
  it(`ignores an upload completion after ${change}`, async () => {
    sessionStorage.clear();
    let finish!: (response: Response) => void;
    const uploads = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          }),
        { preconnect: () => {} },
      ),
    );
    let sends = 0;
    setApiShim(async () => {
      sends++;
      return {};
    });
    const view = render(<WidgetChat {...props} />);
    try {
      await act(async () => {
        fireEvent.change(view.container.querySelector('input[type="file"]')!, {
          target: { files: [imageFile()] },
        });
      });
      expect(uploads.mock.calls[0][0]).toBe("/api/upload/one");
      await act(async () => {
        fireEvent.submit(view.container.querySelector("form")!);
      });
      expect(sends).toBe(0);
      if (change === "remove")
        await act(async () => {
          fireEvent.click(
            view.container.querySelector(".app-widget-image button")!,
          );
        });
      else
        view.rerender(
          <WidgetChat {...props} agent={{ ...agent, id: "two" }} />,
        );
      await act(async () => {
        finish(
          new Response(JSON.stringify({ attachments: [imageAttachment] })),
        );
      });
      expect(view.container.querySelectorAll(".app-widget-image")).toHaveLength(
        0,
      );
      await act(async () => {
        fireEvent.submit(view.container.querySelector("form")!);
      });
      expect(sends).toBe(0);
      await act(async () => {
        fireEvent.change(view.getByRole("textbox"), {
          target: { value: "fresh text" },
        });
        fireEvent.submit(view.container.querySelector("form")!);
      });
      expect(sends).toBe(1);
    } finally {
      view.unmount();
      uploads.mockRestore();
    }
  });
}

it("keeps oversize and failed images removable without sending them", async () => {
  sessionStorage.clear();
  const uploads = spyOn(globalThis, "fetch").mockResolvedValue(
    new Response("failed", { status: 500 }),
  );
  const view = render(<WidgetChat {...props} />);
  try {
    const tooLarge = imageFile();
    Object.defineProperty(tooLarge, "size", { value: 201 * 1024 * 1024 });
    await act(async () => {
      fireEvent.change(view.container.querySelector('input[type="file"]')!, {
        target: { files: [tooLarge] },
      });
    });
    expect(uploads).not.toHaveBeenCalled();
    expect(
      view.container.querySelector(".app-widget-image [role=status]"),
    ).not.toBeNull();
    await act(async () => {
      fireEvent.click(
        view.container.querySelector(".app-widget-image button")!,
      );
    });
    await act(async () => {
      fireEvent.change(view.container.querySelector('input[type="file"]')!, {
        target: { files: [imageFile()] },
      });
    });
    expect(uploads).toHaveBeenCalledTimes(1);
    expect(
      view.container.querySelector(".app-widget-image [role=status]"),
    ).not.toBeNull();
    expect(
      (
        view.container.querySelector(
          'button[type="submit"]',
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    await act(async () => {
      fireEvent.click(
        view.container.querySelector(".app-widget-image button")!,
      );
    });
    expect(view.container.querySelectorAll(".app-widget-image")).toHaveLength(
      0,
    );
  } finally {
    view.unmount();
    uploads.mockRestore();
  }
});

// The widget's viewer has no record that shows tool calls, so the chat folds
// them (task e7579473): one steps line, opened on demand, and still one line
// while the agent works.
it("folds the tool calls into one steps line, opens it on demand, and updates the office avatar", () => {
  const entries: import("../shared/types.ts").LogEntry[] = [
    {
      id: "c1",
      agentId: "one",
      timestamp: 1,
      kind: "tool_call",
      content: "Bash",
      metadata: { toolId: "t1", input: { command: "pwd" } },
    },
    {
      id: "r1",
      agentId: "one",
      timestamp: 2,
      kind: "tool_result",
      content: "first result body",
      metadata: { toolUseId: "t1" },
    },
    {
      id: "c2",
      agentId: "one",
      timestamp: 3,
      kind: "tool_call",
      content: "Bash",
      metadata: { toolId: "t2", input: { command: "ls" } },
    },
    {
      id: "r2",
      agentId: "one",
      timestamp: 4,
      kind: "tool_result",
      content: "second result body",
      metadata: { toolUseId: "t2" },
    },
  ];
  const view = render(<WidgetChat {...props} logs={entries} />);
  const avatarHas = (part: string) =>
    view.container.querySelector(`.app-widget-avatar [${part}]`) !== null;
  // Awake between turns, not the office's sleeping pose.
  expect(avatarHas("data-wave-arm")).toBe(true);
  const log = view.container.querySelector('[role="log"]')!;
  expect(log.textContent?.includes("first result body")).toBe(false);
  expect(log.textContent?.includes("pwd")).toBe(false);
  expect(log.querySelectorAll("button[data-hidden-steps]").length).toBe(1);
  fireEvent.click(log.querySelector("button[data-hidden-steps]")!);
  expect(log.textContent?.includes("pwd")).toBe(true);
  fireEvent.click(log.querySelector("button[data-hidden-steps-open]")!);
  expect(log.textContent?.includes("pwd")).toBe(false);
  view.rerender(
    <WidgetChat
      {...props}
      logs={entries}
      agent={{ ...agent, state: "thinking" }}
      stateChangedAt={Date.now() - 180000}
    />,
  );
  expect(
    view.container
      .querySelector(".app-widget-avatar")
      ?.getAttribute("data-agent-state"),
  ).toBe("thinking");
  expect(avatarHas("data-laptop")).toBe(true);
  // Busy, the run stays one closed line: no live cards open.
  expect(log.textContent?.includes("pwd")).toBe(false);
  expect(log.querySelectorAll("button[data-hidden-steps]").length).toBe(1);
  // Only the tool disclosure/copy controls occur in the transcript; no abort.
  expect(
    log.querySelector('button[title="' + en["logView.abortTitle"] + '"]'),
  ).toBeNull();
});

// One chat on every device (task 55d1bb8b, Nil, 2026-10-28): a phone opens
// the panel over the app in place, as a desktop does, so the panel's header
// (direct link, install entry) is reachable there too. The iPhone Home Screen
// window opens it in place as well; nothing leaves for Safari or the office,
// and it has no direct link (task 79beacd9: Safari holds no session, and the
// app's own host is outside the window). A desktop window narrow enough for
// the phone layout keeps a mouse and a keyboard (task 472fa057).
for (const [device, phone, homeScreen, touch] of [
  ["desktop", false, false, false],
  ["narrow desktop window", true, false, false],
  ["phone", true, false, true],
  ["phone on the iPhone Home Screen", true, true, true],
] as const) {
  it(`toggles the chat in place with its launcher, and Escape closes it (${device})`, async () => {
    sessionStorage.clear();
    const { StateCtx, initialState } = await import("./store.tsx");
    const { asDevice, IPHONE_HOME_SCREEN } =
      await import("./test-support/ios-home-screen.ts");
    const { primaryPointer } = await import("./test-support/pointer.ts");
    const undo = homeScreen ? asDevice(IPHONE_HOME_SCREEN) : () => {};
    const undoPointer = primaryPointer(touch);
    const iframesOn = iframesOff();
    setApiShim(async () => ({
      ...boot,
      appUrl: "https://hello.office.example",
      sessionExpiresAt: Date.now() + 1000000,
      chat: { agentId: agent.id, agentName: agent.name },
    }));
    let view: ReturnType<typeof render> | undefined;
    try {
      await act(async () => {
        view = render(
          <StateCtx.Provider
            value={{
              ...initialState,
              agents: [agent],
              connected: true,
              isMobile: phone,
            }}
          >
            <AppWidgetPage boot={boot} />
          </StateCtx.Provider>,
        );
      });
      const launcher = view!.container.querySelector<HTMLElement>(
        ".app-widget-launcher",
      )!;
      // A button that opens the chat here, not a link that leaves the page.
      expect(launcher.tagName).toBe("BUTTON");
      expect(launcher.hasAttribute("href")).toBe(false);
      // It shows the agent's character and no word, so its name is a label,
      // which a mouse reads as the tooltip.
      expect(launcher.textContent).toBe("");
      expect(launcher.querySelector("[data-wave-arm]") !== null).toBe(true);
      expect(launcher.getAttribute("aria-label")).toContain(agent.name);
      expect(launcher.title).toBe(launcher.getAttribute("aria-label")!);
      const controls = launcher.getAttribute("aria-controls");
      expect(controls).toBeTruthy();
      const panel = document.getElementById(controls!)!;
      expect(panel).not.toBeNull();
      const isOpen = () => {
        const expanded = launcher.getAttribute("aria-expanded");
        expect(panel.style.display).toBe(expanded === "true" ? "flex" : "none");
        return expanded === "true";
      };
      // Opening and closing the chat keeps the app's frame: same element, same
      // page, no reload.
      const frame = () => document.body.querySelector("iframe");
      const src = frame()!.getAttribute("src");
      expect(src).toBeTruthy();
      frame()!.setAttribute("data-test-first-frame", "");
      const sameFrame = () => {
        expect(frame()?.hasAttribute("data-test-first-frame")).toBe(true);
        expect(frame()!.getAttribute("src")).toBe(src);
      };
      // The direct link is only in the open panel's header: the closed dock
      // holds the launcher alone (Nil, 2026-10-20).
      const direct = homeScreen
        ? null
        : "https://hello.office.example/" + window.location.search;
      const dock = view!.container.querySelector(".app-widget-dock")!;
      const dockLink = () =>
        view!.container.querySelector<HTMLAnchorElement>(".app-widget-dock a");
      const headerLink = () =>
        panel.querySelector<HTMLAnchorElement>("header a.app-widget-direct");
      const textarea = panel.querySelector("textarea")!;
      expect(isOpen()).toBe(false);
      expect(dock.contains(launcher)).toBe(true);
      expect(dockLink()).toBeNull();
      await act(async () => {
        fireEvent.click(launcher);
      });
      expect(isOpen()).toBe(true);
      sameFrame();
      expect(dockLink()).toBeNull();
      expect(panel.querySelector("header")).not.toBeNull();
      expect(headerLink()?.getAttribute("href") ?? null).toBe(direct);
      if (direct) expect(headerLink()?.target).toBe("_blank");
      // A mouse and keyboard open the chat ready to type, at any width. A
      // touch screen does not: the soft keyboard would cover the app and half
      // the panel at each open, as the office composer avoids.
      expect(window.matchMedia("(pointer: coarse)").matches).toBe(touch);
      expect(document.activeElement === textarea).toBe(!touch);
      await act(async () => {
        fireEvent.click(launcher);
      });
      expect(isOpen()).toBe(false);
      sameFrame();
      expect(dockLink()).toBeNull();
      // The header's Close does what Escape does: the focus goes back too.
      await act(async () => {
        fireEvent.click(launcher);
      });
      launcher.blur();
      await act(async () => {
        fireEvent.click(
          within(panel.querySelector("header")!).getByRole("button", {
            name: en["common.close"],
          }),
        );
      });
      expect(isOpen()).toBe(false);
      expect(document.activeElement?.className).toBe(launcher.className);
      sameFrame();
      await act(async () => {
        fireEvent.click(launcher);
      });
      expect(isOpen()).toBe(true);
      fireEvent.keyDown(textarea, { key: "Escape" });
      expect(isOpen()).toBe(false);
      expect(document.activeElement).toBe(launcher);
      sameFrame();
    } finally {
      view?.unmount();
      iframesOn();
      undoPointer();
      undo();
    }
  });
}

// A phone's panel covers about 80% of the screen and ends above the launcher,
// which closes it. 80dvh does not shrink for the soft keyboard, so the panel
// takes its box from the visual viewport: with the keyboard up it fits the
// visible area, and the composer stays in sight (as LogView does for the
// office chat). iOS moves the visual viewport by scroll, not resize. The dock
// stands on the safe area (34px on an iPhone Home Screen), and the panel ends
// above the dock wherever it stands; a dock with no measured offset is 20px up.
for (const [device, phone, dockBottom] of [
  ["phone", true, ""],
  ["phone with a raised dock", true, "60px"],
  ["desktop", false, ""],
] as const) {
  it(`fits the open chat to the visible area of a ${device}`, async () => {
    sessionStorage.clear();
    const computed = globalThis.getComputedStyle;
    globalThis.getComputedStyle = (element, pseudo) => {
      const style = computed(element, pseudo);
      if (!dockBottom || !element.classList.contains("app-widget-dock"))
        return style;
      return new Proxy(style, {
        get: (target, key) =>
          key === "bottom" ? dockBottom : Reflect.get(target, key),
      });
    };
    const { StateCtx, initialState } = await import("./store.tsx");
    const iframesOn = iframesOff();
    const layoutHeight = 800;
    const innerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight");
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: layoutHeight,
    });
    const viewport = Object.assign(new EventTarget(), {
      offsetTop: 0,
      offsetLeft: 0,
      height: layoutHeight,
      width: 390,
      scale: 1,
    });
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: viewport,
    });
    setApiShim(async () => ({
      ...boot,
      appUrl: "https://hello.office.example",
      sessionExpiresAt: Date.now() + 1000000,
      chat: { agentId: agent.id, agentName: agent.name },
    }));
    let view: ReturnType<typeof render> | undefined;
    try {
      await act(async () => {
        view = render(
          <StateCtx.Provider
            value={{
              ...initialState,
              agents: [agent],
              connected: true,
              isMobile: phone,
            }}
          >
            <AppWidgetPage boot={boot} />
          </StateCtx.Provider>,
        );
      });
      const launcher = view!.container.querySelector<HTMLElement>(
        ".app-widget-launcher",
      )!;
      await act(async () => {
        fireEvent.click(launcher);
      });
      const panel =
        view!.container.querySelector<HTMLElement>("#app-widget-chat")!;
      expect(panel).not.toBeNull();
      expect(panel.style.display).toBe("flex");
      if (!phone) {
        // The desktop panel keeps its stylesheet box (out of this task).
        expect([panel.style.top, panel.style.height]).toEqual(["", ""]);
        return;
      }
      const box = () => {
        const top = parseFloat(panel.style.top);
        const height = parseFloat(panel.style.height);
        expect([Number.isFinite(top), Number.isFinite(height)]).toEqual([
          true,
          true,
        ]);
        return { top, bottom: top + height, height };
      };
      // The visual viewport changes, as the browser reports it.
      const move = async (
        next: { offsetTop: number; height: number },
        event: "resize" | "scroll",
      ) => {
        Object.assign(viewport, next);
        await act(async () => {
          viewport.dispatchEvent(new Event(event));
        });
      };
      // The launcher and the head over it are about 70px high: the panel
      // ends above them.
      const aboveLauncher =
        layoutHeight - Math.max(20, parseFloat(dockBottom) || 0) - 70;
      const keyboardDown = () => {
        const { top, bottom, height } = box();
        expect(top).toBeGreaterThanOrEqual(0);
        expect(bottom).toBeLessThanOrEqual(aboveLauncher);
        expect(Math.abs(height - 0.8 * layoutHeight)).toBeLessThanOrEqual(1);
      };
      keyboardDown();
      // The keyboard opens: the visual viewport shrinks to 400px.
      await move({ offsetTop: 0, height: 400 }, "resize");
      const up = box();
      expect(up.top).toBeGreaterThanOrEqual(0);
      expect(up.bottom).toBeLessThanOrEqual(400);
      // It fills the visible area, not a fixed short box.
      expect(up.height).toBeGreaterThanOrEqual(0.9 * 400);
      // iOS scrolls the page under the keyboard: the visible area moves down.
      await move({ offsetTop: 150, height: 400 }, "scroll");
      const scrolled = box();
      expect(scrolled.top).toBeGreaterThanOrEqual(150);
      expect(scrolled.bottom).toBeLessThanOrEqual(550);
      expect(scrolled.height).toBeGreaterThanOrEqual(0.9 * 400);
      // The keyboard closes: back to the full box.
      await move({ offsetTop: 0, height: layoutHeight }, "resize");
      keyboardDown();
      // The iPhone Home Screen app (Nil, 2026-10-30): the keyboard shrinks the
      // window too, and WebKit reports an offset the window cannot hold. The
      // chat stays in the window with room to type; it once fell to zero
      // height there.
      const shrunk = 400;
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        value: shrunk,
      });
      await move({ offsetTop: 380, height: shrunk }, "resize");
      const homeScreen = box();
      expect(homeScreen.top).toBeGreaterThanOrEqual(0);
      expect(homeScreen.bottom).toBeLessThanOrEqual(shrunk);
      expect(homeScreen.height).toBeGreaterThanOrEqual(0.5 * shrunk);
    } finally {
      view?.unmount();
      iframesOn();
      Reflect.deleteProperty(window, "visualViewport");
      if (innerHeight)
        Object.defineProperty(window, "innerHeight", innerHeight);
      globalThis.getComputedStyle = computed;
    }
  });
}

// With no chat target there is no widget, and the lone dock link is the way
// out of the frame. The iPhone Home Screen window has none (task 79beacd9):
// the way out there is the Back link below.
for (const [variant, homeScreen] of [
  ["no chat target", false],
  ["no chat target on the iPhone Home Screen", true],
] as const) {
  it(`${homeScreen ? "shows no direct link" : "shows the direct link in the dock"} where no chat launcher is (${variant})`, async () => {
    sessionStorage.clear();
    const { asDevice, IPHONE_HOME_SCREEN } =
      await import("./test-support/ios-home-screen.ts");
    const undo = homeScreen ? asDevice(IPHONE_HOME_SCREEN) : () => {};
    const { StateCtx, initialState } = await import("./store.tsx");
    const iframesOn = iframesOff();
    setApiShim(async () => ({
      ...boot,
      appUrl: "https://hello.office.example",
      sessionExpiresAt: Date.now() + 1000000,
      chat: null,
    }));
    let view: ReturnType<typeof render> | undefined;
    try {
      await act(async () => {
        view = render(
          <StateCtx.Provider
            value={{ ...initialState, agents: [agent], connected: true }}
          >
            <AppWidgetPage boot={boot} />
          </StateCtx.Provider>,
        );
      });
      const dock = view!.container.querySelector(".app-widget-dock");
      const links = view!.container.querySelectorAll<HTMLAnchorElement>("a");
      expect(view!.container.querySelector("#app-widget-chat")).toBeNull();
      expect(view!.container.querySelector(".app-widget-launcher")).toBeNull();
      expect(document.body.querySelector("iframe")).not.toBeNull();
      // With nothing stored, the Home Screen dock has nothing to hold.
      if (homeScreen) {
        expect(links).toHaveLength(0);
        return;
      }
      expect(dock).not.toBeNull();
      expect(links).toHaveLength(1);
      expect(dock!.contains(links[0])).toBe(true);
      expect(links[0].getAttribute("href")).toBe(
        "https://hello.office.example/" + window.location.search,
      );
      expect(links[0].getAttribute("aria-label")).toBeTruthy();
    } finally {
      view?.unmount();
      iframesOn();
      undo();
    }
  });
}

// The way back to the office from the iPhone Home Screen window (task
// 79beacd9). The office stores the page it showed in this window's
// sessionStorage; the app page then shows a Back link to it in the dock, with
// or without a chat, so it is in sight without opening the panel. It stays in
// the window (no target). With nothing stored the window is the app's own
// Home Screen install, where the office is out of scope: no Back link. Off
// the Home Screen the browser has its own Back. When iOS opened the app page
// as a new page, sessionStorage is empty, but the office's localStorage mark
// says the window is the office's: Back goes to the office home (Nil,
// 2026-10-30).
for (const [variant, device, stored, chat, back, mark = false] of [
  [
    "Home Screen, chat",
    "home",
    "/agents/one?x=1#end",
    true,
    "/agents/one?x=1#end",
  ],
  ["Home Screen, no chat", "home", "/apps", false, "/apps"],
  ["Home Screen, nothing stored", "home", null, true, null],
  ["Home Screen, another host stored", "home", "//evil.example/", true, null],
  ["Home Screen, only the office mark", "home", null, true, "/", true],
  [
    "Home Screen, a stored page and the mark",
    "home",
    "/apps",
    false,
    "/apps",
    true,
  ],
  ["iPhone Safari", "safari", "/apps", true, null, true],
  ["desktop", "desktop", "/apps", false, null, true],
] as const) {
  it(`links back to the office page the window came from (${variant})`, async () => {
    sessionStorage.clear();
    const { OFFICE_RETURN_KEY, OFFICE_WINDOW_KEY } =
      await import("./home-screen-office.ts");
    localStorage.removeItem(OFFICE_WINDOW_KEY);
    if (stored !== null) sessionStorage.setItem(OFFICE_RETURN_KEY, stored);
    if (mark) localStorage.setItem(OFFICE_WINDOW_KEY, "1");
    const { asDevice, IPHONE_HOME_SCREEN } =
      await import("./test-support/ios-home-screen.ts");
    const undo =
      device === "home"
        ? asDevice(IPHONE_HOME_SCREEN)
        : device === "safari"
          ? asDevice({ ...IPHONE_HOME_SCREEN, standalone: false })
          : () => {};
    const { StateCtx, initialState } = await import("./store.tsx");
    const iframesOn = iframesOff();
    setApiShim(async () => ({
      ...boot,
      appUrl: "https://hello.office.example",
      sessionExpiresAt: Date.now() + 1000000,
      chat: chat ? { agentId: agent.id, agentName: agent.name } : null,
    }));
    let view: ReturnType<typeof render> | undefined;
    try {
      await act(async () => {
        view = render(
          <StateCtx.Provider
            value={{
              ...initialState,
              agents: [agent],
              connected: true,
              isMobile: device !== "desktop",
            }}
          >
            <AppWidgetPage boot={boot} />
          </StateCtx.Provider>,
        );
      });
      const dock = view!.container.querySelector(".app-widget-dock")!;
      expect(dock).not.toBeNull();
      expect(document.body.querySelector("iframe")).not.toBeNull();
      // The launcher is there exactly when there is a chat.
      expect(dock.querySelector(".app-widget-launcher") !== null).toBe(chat);
      const backLinks = () =>
        view!.container.querySelectorAll<HTMLAnchorElement>(
          "a.app-widget-dock-back",
        );
      if (!back) {
        expect(backLinks()).toHaveLength(0);
        // Off the Home Screen the direct link is still there (in the dock
        // with no chat, in the panel header with one).
        if (device !== "home" && !chat)
          expect(
            dock.querySelector<HTMLAnchorElement>("a.app-widget-dock-direct")
              ?.href,
          ).toStartWith("https://hello.office.example/");
        return;
      }
      expect(backLinks()).toHaveLength(1);
      const link = backLinks()[0];
      expect(dock.contains(link)).toBe(true);
      expect(link.getAttribute("href")).toBe(back);
      expect(link.hasAttribute("target")).toBe(false);
      expect(link.getAttribute("aria-label")).toBeTruthy();
      // The Back link is the only link out in the dock: no direct link.
      expect(
        Array.from(dock.querySelectorAll("a")).map((a) =>
          a.getAttribute("href"),
        ),
      ).toEqual([back]);
      if (chat) {
        // Opening the panel shows no direct link either, and Back stays.
        await act(async () => {
          fireEvent.click(dock.querySelector(".app-widget-launcher")!);
        });
        const panel = document.getElementById("app-widget-chat")!;
        expect(panel.style.display).toBe("flex");
        expect(panel.querySelector("a.app-widget-direct")).toBeNull();
        expect(backLinks()).toHaveLength(1);
      }
    } finally {
      view?.unmount();
      iframesOn();
      undo();
      sessionStorage.clear();
      localStorage.clear();
    }
  });
}

// A scroll model for the widget log: scrollHeight is set by the test, any
// scrollTop change is clamped and fires scroll as a browser does, and
// scrollIntoView on a node inside the log moves it to the bottom.
function scrollModel(log: HTMLElement) {
  const viewport = 200;
  let top = 0;
  const model = {
    height: 1000,
    get top() {
      return top;
    },
    get gap() {
      return model.height - viewport - top;
    },
    // The member scrolls the log.
    scrollTo(value: number) {
      log.scrollTop = value;
    },
  };
  Object.defineProperty(log, "scrollHeight", { get: () => model.height });
  Object.defineProperty(log, "clientHeight", { get: () => viewport });
  Object.defineProperty(log, "scrollTop", {
    get: () => top,
    set: (value: number) => {
      const next = Math.max(0, Math.min(value, model.height - viewport));
      if (next === top) return;
      top = next;
      log.dispatchEvent(new Event("scroll"));
    },
  });
  const original = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "scrollIntoView",
  );
  Element.prototype.scrollIntoView = function (this: Element) {
    if (log.contains(this)) log.scrollTop = model.height;
  };
  const restore = () => {
    if (original)
      Object.defineProperty(Element.prototype, "scrollIntoView", original);
    else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  };
  return { model, restore };
}

function textEntry(n: number): import("../shared/types.ts").LogEntry {
  return {
    id: `m${n}`,
    agentId: "one",
    timestamp: n,
    kind: "text",
    content: `message ${n}`,
  };
}

it("follows new messages only while the member is at the bottom of the log", async () => {
  sessionStorage.clear();
  let logs = [textEntry(1)];
  const view = render(<WidgetChat {...props} logs={logs} open={false} />);
  const log = view.container.querySelector<HTMLElement>('[role="log"]')!;
  const { model, restore } = scrollModel(log);
  const arrive = (open = true) => {
    logs = [...logs, textEntry(logs.length + 1)];
    model.height += 100;
    view.rerender(<WidgetChat {...props} logs={logs} open={open} />);
  };
  try {
    view.rerender(<WidgetChat {...props} logs={logs} open />);
    expect(model.gap).toBe(0);
    arrive();
    expect(model.gap).toBe(0);

    // Scrolled up to read: a new message and an unrelated re-render keep the view.
    model.scrollTo(300);
    arrive();
    expect(model.top).toBe(300);
    view.rerender(
      <WidgetChat
        {...props}
        logs={logs}
        open
        agent={{ ...agent, state: "thinking" }}
      />,
    );
    expect(model.top).toBe(300);

    // Back at the bottom: follows again.
    model.scrollTo(model.height);
    arrive();
    expect(model.gap).toBe(0);

    // A small move up near the bottom still follows.
    model.scrollTo(model.top - 20);
    expect(model.gap).toBe(20);
    arrive();
    expect(model.gap).toBe(0);

    // Content grew under the pinned view before its scroll event: no move up,
    // so it still follows.
    model.height += 300;
    fireEvent.scroll(log);
    expect(model.gap).toBe(300);
    arrive();
    expect(model.gap).toBe(0);

    // Scrolled up, closed, a message arrives, reopened: back at the bottom.
    model.scrollTo(200);
    view.rerender(<WidgetChat {...props} logs={logs} open={false} />);
    arrive(false);
    expect(model.top).toBe(200);
    view.rerender(<WidgetChat {...props} logs={logs} open />);
    expect(model.gap).toBe(0);
  } finally {
    restore();
    view.unmount();
  }
});

for (const echo of ["before", "after"] as const) {
  it(`shows the member's own message after a send from an earlier position (echo ${echo} the reply)`, async () => {
    sessionStorage.clear();
    let respond: (ok: boolean) => void = () => {};
    setApiShim(
      () =>
        new Promise((resolve, reject) => {
          respond = (ok) => (ok ? resolve({}) : reject(new Error("offline")));
        }),
    );
    let logs = [textEntry(1)];
    const view = render(<WidgetChat {...props} logs={logs} open={false} />);
    const log = view.container.querySelector<HTMLElement>('[role="log"]')!;
    const { model, restore } = scrollModel(log);
    const echoMessage = () => {
      logs = [...logs, textEntry(logs.length + 1)];
      model.height += 100;
      view.rerender(<WidgetChat {...props} logs={logs} open />);
    };
    const submit = async (value: string) => {
      await act(async () => {
        fireEvent.change(view.getByRole("textbox"), { target: { value } });
      });
      await act(async () => {
        fireEvent.submit(view.container.querySelector("form")!);
      });
    };
    try {
      view.rerender(<WidgetChat {...props} logs={logs} open />);
      model.scrollTo(300);

      // A failed send leaves the member where they were, and still reading.
      await submit("lost");
      await act(async () => respond(false));
      expect((view.getByRole("textbox") as HTMLTextAreaElement).value).toBe(
        "lost",
      );
      expect(model.top).toBe(300);
      echoMessage();
      expect(model.top).toBe(300);

      await submit("hello");
      if (echo === "before") echoMessage();
      await act(async () => respond(true));
      expect((view.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
      if (echo === "after") echoMessage();
      expect(model.gap).toBe(0);
    } finally {
      restore();
      view.unmount();
    }
  });
}

it("shows the queued count in its own element while messages wait, busy or not", () => {
  sessionStorage.clear();
  const queued = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      id: `q${i}`,
      sender: { kind: "user" },
      text: `message ${i}`,
    })) as unknown as import("../shared/types.ts").QueuedMessage[];
  const pill = () => view.container.querySelector(".app-widget-queue");
  const status = () =>
    view.container.querySelector(".app-widget-status")?.textContent;
  const view = render(
    <WidgetChat
      {...props}
      agent={{ ...agent, state: "thinking", queue: queued(2) }}
    />,
  );
  try {
    // Busy with two waiting: the count shows in its own element. The status
    // text stays empty, since the avatar and the Queue button show the work.
    expect(pill()).not.toBeNull();
    expect(pill()!.closest("form")).not.toBeNull();
    expect(pill()!.closest(".app-widget-status")).toBeNull();
    expect(pill()!.textContent).toContain("2");
    expect(status()).toBe("");

    // The count follows the queue.
    view.rerender(
      <WidgetChat
        {...props}
        agent={{ ...agent, state: "tool_executing", queue: queued(3) }}
      />,
    );
    expect(pill()!.textContent).toContain("3");
    expect(pill()!.textContent).not.toContain("2");

    // Idle with messages still waiting (before the flush): the count stays.
    view.rerender(
      <WidgetChat {...props} agent={{ ...agent, queue: queued(1) }} />,
    );
    expect(pill()!.textContent).toContain("1");
    expect(status()).toBe("");

    // Empty queue: no element at all.
    view.rerender(
      <WidgetChat {...props} agent={{ ...agent, state: "thinking" }} />,
    );
    expect(pill()).toBeNull();
    expect(status()).toBe("");
  } finally {
    view.unmount();
  }
});

// Task 9f2f337b: the widget delivers the queue now, as the full chat does: a
// Send now button by the queue count, and Ctrl/Cmd+Enter in the composer. The
// server interrupts the turn; the widget only asks.
const waiting = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: `w${i}`,
    sender: { kind: "user" },
    text: `waiting ${i}`,
  })) as unknown as import("../shared/types.ts").QueuedMessage[];

// A busy widget with `queue` waiting, on a mouse-and-keyboard computer unless
// `touch`. Records every API call. Call done() before the test ends.
async function steer(queue: number, touch = false) {
  sessionStorage.clear();
  const { primaryPointer } = await import("./test-support/pointer.ts");
  const undoPointer = primaryPointer(touch);
  const calls: { method: string; path: string; body: unknown }[] = [];
  setApiShim(async (method, path, body) => {
    calls.push({ method, path, body });
    return {};
  });
  const view = render(
    <WidgetChat
      {...props}
      agent={{ ...agent, state: "thinking", queue: waiting(queue) }}
    />,
  );
  // The device the case means, in both the green and the red run.
  expect(window.matchMedia("(pointer: coarse)").matches).toBe(touch);
  const box = () => view.getByRole("textbox") as HTMLTextAreaElement;
  const sendNowButton = () =>
    [...view.container.querySelectorAll("form button")].find(
      (button) => button.textContent === en["logView.queue.flushNow"],
    ) as HTMLButtonElement | undefined;
  const type = async (value: string) => {
    await act(async () => {
      fireEvent.change(box(), { target: { value } });
    });
  };
  const press = async (init: KeyboardEventInit) => {
    await act(async () => {
      fireEvent.keyDown(box(), { key: "Enter", ...init });
    });
  };
  const done = () => {
    view.unmount();
    undoPointer();
  };
  return { view, calls, box, sendNowButton, type, press, done };
}

it("shows Send now by the queue count only while messages wait; a click delivers this agent's queue and keeps the draft", async () => {
  const { view, calls, box, sendNowButton, type, done } = await steer(2);
  try {
    const button = sendNowButton();
    expect(button).toBeDefined();
    expect(button!.title).toBe(en["logView.queue.flushHint"]);
    await type("half a thought");
    await act(async () => {
      fireEvent.click(button!);
    });
    // One request, to this agent's send-now route. The button does not
    // submit the form: the draft stays and no message is posted.
    expect(calls).toEqual([
      { method: "POST", path: "/api/agents/one/send-now", body: undefined },
    ]);
    expect(box().value).toBe("half a thought");

    // Nothing waiting: no button.
    view.rerender(
      <WidgetChat {...props} agent={{ ...agent, state: "thinking" }} />,
    );
    expect(sendNowButton()).toBeUndefined();
  } finally {
    done();
  }
});

for (const [keys, modifier] of [
  ["Ctrl+Enter", { ctrlKey: true }],
  ["Cmd+Enter", { metaKey: true }],
] as const) {
  it(`${keys} with text posts the message with sendNow, and nothing else`, async () => {
    const { calls, box, type, press, done } = await steer(1);
    try {
      await type("correct course");
      await press(modifier);
      expect(calls).toHaveLength(1);
      expect(calls[0].path).toBe("/api/agents/one/messages");
      expect(calls[0].body).toMatchObject({
        text: "correct course",
        sendNow: true,
      });
      expect(box().value).toBe("");
    } finally {
      done();
    }
  });
}

it("plain Enter posts the message without sendNow; Shift+Enter posts nothing", async () => {
  const { calls, type, press, done } = await steer(1);
  try {
    await type("just queue it");
    await press({ shiftKey: true });
    expect(calls).toEqual([]);
    await press({});
    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe("/api/agents/one/messages");
    expect(calls[0].body).toMatchObject({ text: "just queue it" });
    expect(Object.keys(calls[0].body as object)).not.toContain("sendNow");
  } finally {
    done();
  }
});

it("Ctrl+Enter on an empty composer delivers the queue, and does nothing when nothing waits", async () => {
  const queued = await steer(1);
  try {
    await queued.press({ ctrlKey: true });
    expect(queued.calls).toEqual([
      { method: "POST", path: "/api/agents/one/send-now", body: undefined },
    ]);
  } finally {
    queued.done();
  }
  const empty = await steer(0);
  try {
    await empty.press({ ctrlKey: true });
    expect(empty.calls).toEqual([]);
  } finally {
    empty.done();
  }
});

it("Ctrl+Enter sends nothing while the IME composes or on a touch screen", async () => {
  const composing = await steer(1);
  try {
    await composing.type("mid word");
    await composing.press({ ctrlKey: true, isComposing: true });
    expect(composing.calls).toEqual([]);
  } finally {
    composing.done();
  }
  // A phone has the Send now button instead.
  const phone = await steer(1, true);
  try {
    await phone.type("from the phone");
    await phone.press({ ctrlKey: true });
    expect(phone.calls).toEqual([]);
    expect(phone.sendNowButton()).toBeDefined();
  } finally {
    phone.done();
  }
});

// The composer stays the member's while a send is in flight: the focus and
// what they type next survive it, whatever its outcome. In the app the widget
// holds the draft; over the Inbox the office's chat draft does (textDraft).
for (const host of ["app", "Inbox"] as const)
  for (const outcome of ["arrives", "fails"] as const)
    it(`keeps what the member types while a message is on its way (${host}, it ${outcome})`, async () => {
      sessionStorage.clear();
      const { useState } = await import("react");
      const posts: { text: string; clientMessageId: string }[] = [];
      const settle: { resolve: () => void; reject: () => void }[] = [];
      setApiShim((_method, _path, body) => {
        posts.push(body as (typeof posts)[number]);
        return new Promise((resolve, reject) =>
          settle.push({
            resolve: () => resolve({}),
            reject: () => reject(new Error("offline")),
          }),
        );
      });
      function Inbox() {
        const [text, onChange] = useState("");
        return (
          <WidgetChat
            {...props}
            boot={undefined}
            textDraft={{ text, onChange }}
          />
        );
      }
      const view = render(
        host === "app" ? <WidgetChat {...props} /> : <Inbox />,
      );
      try {
        const box = view.getByRole("textbox") as HTMLTextAreaElement;
        const type = (value: string) =>
          act(async () => {
            fireEvent.change(box, { target: { value } });
          });
        const enter = () =>
          act(async () => {
            fireEvent.keyDown(box, { key: "Enter" });
          });
        box.focus();
        await type("first message");
        await enter();
        expect(posts.map((p) => p.text)).toEqual(["first message"]);
        expect(box.value).toBe("");
        expect(box.disabled).toBe(false);
        expect(document.activeElement?.tagName).toBe("TEXTAREA");
        await type("second message");
        // One send at a time: this one waits in the composer.
        await enter();
        expect(posts.length).toBe(1);
        expect(box.value).toBe("second message");
        await act(async () => {
          if (outcome === "arrives") settle[0].resolve();
          else settle[0].reject();
        });
        // A failed text comes back, before the later words.
        expect(box.value).toMatch(
          outcome === "arrives"
            ? /^second message$/
            : /^first message\s+second message$/,
        );
        await enter();
        expect(posts.length).toBe(2);
        // New words are a new message, not a retry of the first.
        expect(posts[1].clientMessageId).not.toBe(posts[0].clientMessageId);
      } finally {
        view.unmount();
        sessionStorage.clear();
      }
    });

it("links the agent's name in the header to its office chat, in a new tab", () => {
  const view = render(<WidgetChat {...props} />);
  const link = view.container.querySelector<HTMLAnchorElement>(
    ".app-widget-header h1 a",
  );
  expect(link).not.toBeNull();
  expect(link!.textContent).toBe(agent.name);
  // The name is the whole title.
  expect(link!.closest("h1")!.textContent).toBe(agent.name);
  expect(link!.getAttribute("href")).toBe(`/agents/${agent.id}`);
  expect(link!.getAttribute("target")).toBe("_blank");
  expect(link!.getAttribute("rel")?.split(" ")).toContain("noopener");
  view.unmount();
});

// The server records an agent's sends in its own log (task 40b82508). The
// widget shows no card for such a record, and a record that arrives while the
// chat is closed (a scheduled send fires) does not mark the chat unread.
it("a recorded send neither shows in the widget chat nor marks it unread", async () => {
  sessionStorage.clear();
  const { StateCtx, initialState } = await import("./store.tsx");
  const iframesOn = iframesOff();
  setApiShim(async () => ({
    ...boot,
    appUrl: "https://hello.office.example",
    sessionExpiresAt: Date.now() + 1000000,
    chat: { agentId: agent.id, agentName: agent.name },
  }));
  type LogEntry = import("../shared/types.ts").LogEntry;
  const reply = (id: string): LogEntry => ({
    id,
    agentId: agent.id,
    timestamp: 1,
    kind: "text",
    content: `reply ${id}`,
  });
  const sent: LogEntry = {
    id: "o1",
    agentId: agent.id,
    timestamp: 2,
    kind: "agent_outbound",
    content: "RECORDED-SEND body",
    metadata: { recipient_agent_id: "two", recipient_agent_name: "Two" },
  };
  const tree = (logs: LogEntry[]) => (
    <StateCtx.Provider
      value={{
        ...initialState,
        agents: [agent],
        connected: true,
        logs: new Map([[agent.id, logs]]),
      }}
    >
      <AppWidgetPage boot={boot} />
    </StateCtx.Provider>
  );
  let view: ReturnType<typeof render> | undefined;
  try {
    await act(async () => {
      view = render(tree([reply("r1")]));
    });
    const launcher = view!.container.querySelector<HTMLButtonElement>(
      ".app-widget-launcher",
    )!;
    expect(launcher.getAttribute("aria-expanded")).toBe("false");
    // The unread dot is the launcher's one element besides the avatar.
    const dots = () =>
      Array.from(launcher.children).filter(
        (el) => !el.classList.contains("app-widget-avatar"),
      ).length;
    expect(dots()).toBe(0);
    view!.rerender(tree([reply("r1"), sent]));
    expect(dots()).toBe(0);
    expect(view!.container.textContent).toContain("reply r1");
    expect(view!.container.textContent).not.toContain("RECORDED-SEND");
    // Control: a visible entry does mark the closed chat unread.
    view!.rerender(tree([reply("r1"), sent, reply("r2")]));
    expect(dots()).toBe(1);
  } finally {
    view?.unmount();
    iframesOn();
  }
});

// Task 469e8886: a widget address names a page of the app. The frame opens
// there (never with the widget's own install hash), the frame may open a new
// office tab, and sign-in recovery comes back to the same page.
it("opens the frame at the page its address names, and keeps that page through sign-in", async () => {
  const { INSTALL_HASH } = await import("./app-install.ts");
  const appUrl = "https://hello.office.example";
  const before = window.location.pathname + window.location.search;
  const iframesOn = iframesOff();
  const assign = spyOn(window.location, "assign").mockImplementation(() => {});
  let live = true;
  setApiShim(async () => ({
    ...boot,
    appUrl,
    sessionExpiresAt: live ? Date.now() + 1000000 : null,
    chat: null,
  }));
  const mount = async (address: string) => {
    sessionStorage.clear();
    window.history.replaceState(null, "", address);
    let view: ReturnType<typeof render> | undefined;
    await act(async () => {
      view = render(<AppWidgetPage boot={boot} />);
    });
    return view!;
  };
  try {
    for (const [address, src] of [
      ["/hello/blog/post-1?x=1#top", appUrl + "/blog/post-1?x=1#top"],
      ["/hello/blog/post-1?x=1" + INSTALL_HASH, appUrl + "/blog/post-1?x=1"],
      ["/hello/?x=1", appUrl + "/?x=1"],
    ]) {
      const view = await mount(address);
      const frame = document.body.querySelector("iframe");
      const tokens = (frame?.getAttribute("sandbox") ?? "").split(/\s+/);
      expect({
        address,
        src: frame?.getAttribute("src"),
        // "Open without chat" opens the same page.
        direct: view.container
          .querySelector(".app-widget-dock a")
          ?.getAttribute("href"),
        // The new office tab must not inherit the frame's sandbox.
        escapes:
          tokens.includes("allow-popups") &&
          tokens.includes("allow-popups-to-escape-sandbox"),
        // The frame still cannot navigate the office tab.
        topNavigation: tokens.some((t) => t.startsWith("allow-top-navigation")),
        // A video's full-screen button works only when the frame's
        // permissions policy delegates full screen to the app.
        fullscreen: (frame?.getAttribute("allow") ?? "")
          .split(/[;\s]+/)
          .includes("fullscreen"),
      }).toEqual({
        address,
        src,
        direct: src,
        escapes: true,
        topNavigation: false,
        fullscreen: true,
      });
      view.unmount();
    }
    expect(assign).not.toHaveBeenCalled();

    live = false;
    const view = await mount("/hello/blog/post-1?x=1#top");
    expect(assign).toHaveBeenCalledTimes(1);
    const target = new URL(
      String(assign.mock.calls[0][0]),
      "https://office.example",
    );
    expect(target.pathname).toBe("/auth/app");
    expect(target.searchParams.get("mode")).toBe("wrapper");
    expect(target.searchParams.get("r")).toBe("/blog/post-1?x=1");
    view.unmount();
  } finally {
    assign.mockRestore();
    iframesOn();
    window.history.replaceState(null, "", before);
  }
});

// Task 4d7a21c1: a recheck that fails for a moment (no answer, a 5xx) keeps
// the app frame and the open chat; a definitive answer (404: removed, or no
// access) still closes both, and a first load that fails shows unavailable.
for (const failure of ["offline", "503", "404"] as const) {
  it(`a failed recheck (${failure}) keeps the frame and chat only when the failure is transient`, async () => {
    sessionStorage.clear();
    const { StateCtx, initialState } = await import("./store.tsx");
    const { ApiError } = await import("./api.ts");
    const iframesOn = iframesOff();
    let fail = false;
    setApiShim(async () => {
      if (fail) {
        if (failure === "offline") throw new TypeError("Failed to fetch");
        throw new ApiError(Number(failure), "x", "x");
      }
      return {
        ...boot,
        appUrl: "https://hello.office.example",
        sessionExpiresAt: Date.now() + 1000000,
        chat: { agentId: agent.id, agentName: agent.name },
      };
    });
    const recheck = () =>
      act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
    let view: ReturnType<typeof render> | undefined;
    try {
      await act(async () => {
        view = render(
          <StateCtx.Provider
            value={{ ...initialState, agents: [agent], connected: true }}
          >
            <AppWidgetPage boot={boot} />
          </StateCtx.Provider>,
        );
      });
      const seen = () => {
        const frame = document.body.querySelector("iframe");
        return {
          // Set on the first frame below: a new frame has no marker.
          frame: frame?.dataset.testMark ?? (frame ? "new" : "none"),
          src: frame?.getAttribute("src") ?? null,
          unavailable:
            view!.container.querySelector(".app-widget-unavailable") !== null,
          chat:
            view!.container
              .querySelector(".app-widget-launcher")
              ?.getAttribute("aria-expanded") ?? "none",
        };
      };
      const src = document.body.querySelector("iframe")!.getAttribute("src");
      document.body.querySelector("iframe")!.dataset.testMark = "first";
      await act(async () => {
        fireEvent.click(view!.container.querySelector(".app-widget-launcher")!);
      });
      const live = { frame: "first", src, unavailable: false, chat: "true" };
      // The condition the cases below depend on: a live frame, chat open.
      expect(seen()).toEqual(live);

      fail = true;
      await recheck();
      expect(seen()).toEqual(
        failure === "404"
          ? { frame: "none", src: null, unavailable: true, chat: "none" }
          : live,
      );

      fail = false;
      await recheck();
      // Transient: the same frame, chat still open. Definitive: a new frame,
      // and the chat comes back closed.
      expect(seen()).toEqual(
        failure === "404"
          ? { frame: "new", src, unavailable: false, chat: "false" }
          : live,
      );
    } finally {
      view?.unmount();
      iframesOn();
    }
  });
}

it("a first load that fails for a moment shows unavailable", async () => {
  sessionStorage.clear();
  const iframesOn = iframesOff();
  setApiShim(async () => {
    throw new TypeError("Failed to fetch");
  });
  let view: ReturnType<typeof render> | undefined;
  try {
    await act(async () => {
      view = render(<AppWidgetPage boot={boot} />);
    });
    expect({
      unavailable:
        view!.container.querySelector(".app-widget-unavailable") !== null,
      frame: document.body.querySelector("iframe") !== null,
    }).toEqual({ unavailable: true, frame: false });
  } finally {
    view?.unmount();
    iframesOn();
  }
});

// The widget reads the status again when the app session ends. An app session
// can last longer than a browser timer can wait (2^31 - 1 ms, about 24.8 days):
// a longer wait fires at once, so the widget must not read again at mount
// (task d9e8c5e4). A session that ends soon is still read again at its end.
it("waits for the end of a long app session, and reads the status again at the end of a short one", async () => {
  sessionStorage.clear();
  const iframesOn = iframesOff();
  const day = 24 * 60 * 60 * 1000;
  const wait = (ms: number) =>
    act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const cases = [
    [30 * day, 1],
    [40, 2],
  ] as const;
  for (const [lasts, reads] of cases) {
    let gets = 0;
    // One app session from the first read: the office answers the same end
    // on every read until it passes, then a new session's.
    let sessionExpiresAt = 0;
    setApiShim(async () => {
      gets++;
      if (gets === 1) sessionExpiresAt = Date.now() + lasts;
      else if (sessionExpiresAt <= Date.now()) sessionExpiresAt += 30 * day;
      return {
        ...boot,
        appUrl: "https://hello.office.example",
        sessionExpiresAt,
        chat: null,
      };
    });
    let view: ReturnType<typeof render> | undefined;
    try {
      await act(async () => {
        view = render(<AppWidgetPage boot={boot} />);
      });
      expect(document.body.querySelector("iframe")).not.toBeNull();
      await wait(150);
      expect({ lasts, gets }).toEqual({ lasts, gets: reads });
    } finally {
      view?.unmount();
      if (lasts === cases.at(-1)![0]) iframesOn();
    }
  }
});
