// Chrome on Windows draws a background tab about once a second, so an agent's
// work on a tab that is not the active tab of the Agents window crawls (task
// 9db104c5). A client command keeps its page drawing with a 16 px screencast
// from its send until LIFT_LINGER_MS after its last answer. One screencast per
// page session (the tab or a popup), whatever number of commands hold it.
import { expect, spyOn, test } from "bun:test";
import {
  BrowserExtensionBridge,
  browserCredentialHash,
  LIFT_LINGER_MS,
} from "./browser-extension-bridge";
import {
  EXTENSION_KICK_PACKAGE,
  type ExtensionConnection,
} from "./browser-extension-connection";
import {
  fields,
  SCREENCAST_KICK_PARAMS,
  type Fields,
} from "../shared/browser-extension-protocol";

const START = "Page.startScreencast";
const STOP = "Page.stopScreencast";

function peer() {
  return {
    messages: [] as Fields[],
    closed: false,
    send(message: Fields) {
      this.messages.push(message);
    },
    close() {
      this.closed = true;
    },
  };
}

// The bridge clock only; the bare 30 s command timeouts never fire here.
function fakeClock() {
  let now = 0;
  const timers: { at: number; callback: () => void; done: boolean }[] = [];
  const flush = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  return {
    clock: {
      now: () => now,
      schedule(callback: () => void, ms: number) {
        const timer = { at: now + ms, callback, done: false };
        timers.push(timer);
        return () => {
          timer.done = true;
        };
      },
    },
    flush,
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = timers
          .filter((t) => !t.done && t.at <= end)
          .sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        now = next.at;
        next.done = true;
        next.callback();
        await flush();
      }
      now = end;
      await flush();
    },
  };
}

type Peer = ReturnType<typeof peer>;
type H = {
  time: ReturnType<typeof fakeClock>;
  connection: ExtensionConnection;
  extension: Peer;
  assignment: string;
  client: Peer;
  tab: { agent: ReturnType<ExtensionConnection["assign"]>; session: string };
};

// One offered tab "owned" with an agent client on it, as the extension at
// `pkg` reports in its hello (undefined: no hello seen).
async function office(pkg?: string | null): Promise<H> {
  const time = fakeClock();
  const credential = "draw-lease-credential";
  const extension = peer();
  const bridge = new BrowserExtensionBridge(
    {
      memberForCredentialHash: (hash) =>
        hash === browserCredentialHash(credential) ? "member" : undefined,
      mayUse: (member, agent) => member === "member" && agent === "agent",
    },
    time.clock,
  );
  const connection = bridge.connect(credential, extension);
  if (pkg !== undefined) connection.extensionPackage = pkg;
  const assignment = crypto.randomUUID();
  connection.receive({
    kind: "offer",
    durationMinutes: 0,
    generation: connection.generation,
    assignment,
    scope: { kind: "agent", agentId: "agent" },
  });
  connection.receive({
    kind: "result",
    generation: connection.generation,
    id: extension.messages.at(-1)!.id,
    result: {
      targetInfo: { targetId: "owned", type: "page", url: "https://a.test/" },
    },
  });
  await time.flush();
  const h = { time, connection, extension, assignment, client: peer() };
  const tab = await attach(h);
  return { ...h, tab };
}

// A client takes the grant and auto-attaches the browser session; the bridge
// reads the tab's frame tree. Returns the tab's session for this client.
async function attach(
  h: Pick<H, "connection" | "extension" | "client">,
): Promise<H["tab"]> {
  const agent = h.connection.assign("agent", h.client, true);
  const from = h.extension.messages.length;
  const work = agent.receive({
    id: 1,
    method: "Target.setAutoAttach",
    params: { autoAttach: true },
  });
  for (let i = 0; i < 50; i++) {
    const tree = h.extension.messages
      .slice(from)
      .find((m) => m.method === "cdp" && method(m) === "Page.getFrameTree");
    if (tree) {
      h.connection.receive({
        kind: "result",
        generation: h.connection.generation,
        id: tree.id,
        result: {
          frameTree: {
            frame: {
              id: "owned",
              loaderId: "loader",
              url: "https://a.test/",
              securityOrigin: "https://a.test",
              mimeType: "text/html",
            },
          },
        },
      });
      break;
    }
    await Promise.resolve();
  }
  await work;
  const attached = h.client.messages.findLast(
    (m) => m.method === "Target.attachedToTarget",
  )!;
  return {
    agent,
    session: fields(attached.params).sessionId as string,
  };
}

const method = (m: Fields) => fields(m.params).method;
const target = (m: Fields) => fields(m.params).sessionId;
// The screencast commands the extension got, in order.
const casts = (h: H) =>
  h.extension.messages.filter(
    (m) => m.method === "cdp" && [START, STOP].includes(method(m) as string),
  );
const starts = (h: H, session?: string) =>
  casts(h).filter((m) => method(m) === START && target(m) === session);
const stops = (h: H, session?: string) =>
  casts(h).filter((m) => method(m) === STOP && target(m) === session);

let nextId = 100;
// A client command; returns the message the extension got for it.
function send(
  h: H,
  session: string,
  cdp = "Runtime.evaluate",
  params: Fields = { expression: "1" },
  agent = h.tab.agent,
) {
  const id = nextId++;
  const from = h.extension.messages.length;
  const work = agent.receive({ id, sessionId: session, method: cdp, params });
  const sent = h.extension.messages
    .slice(from)
    .find((m) => m.method === "cdp" && method(m) === cdp);
  return { id, work, sent: sent! };
}
function answer(h: H, command: Fields, reply: Fields = { result: {} }) {
  h.connection.receive({
    kind: "result",
    generation: h.connection.generation,
    id: command.id,
    ...reply,
  });
}
function event(h: H, name: string, params: Fields, sessionId?: string) {
  h.connection.receive({
    kind: "event",
    generation: h.connection.generation,
    assignment: h.assignment,
    method: name,
    params,
    ...(sessionId === undefined ? {} : { sessionId }),
  });
}
function popup(h: H, session = "popup-session") {
  event(h, "popup", {
    sessionId: session,
    targetInfo: {
      type: "page",
      targetId: `${session}-target`,
      openerId: "owned",
      url: "https://a.test/popup",
    },
  });
}
// An iframe session under parent (undefined: the tab).
function frame(h: H, session: string, parent?: string) {
  event(
    h,
    "Target.attachedToTarget",
    {
      sessionId: session,
      targetInfo: { type: "iframe", targetId: `${session}-target` },
    },
    parent,
  );
}
const index = (h: H, m: Fields) => h.extension.messages.indexOf(m);

test("a command draws its tab from before its send until LIFT_LINGER_MS after the last answer, with one screencast for overlapping commands", async () => {
  const h = await office("0.10.10");
  try {
    const first = send(h, h.tab.session);
    expect(first.sent).toBeDefined();
    // On the tab's own session (no sessionId), before the command.
    expect(starts(h)).toHaveLength(1);
    expect(index(h, starts(h)[0])).toBeLessThan(index(h, first.sent));
    expect(fields(starts(h)[0].params).params).toEqual({
      ...SCREENCAST_KICK_PARAMS,
    });
    expect(starts(h)[0].assignment).toBe(h.assignment);
    // A pending command holds it for as long as Chrome runs it.
    await h.time.advance(10_000);
    expect(casts(h)).toHaveLength(1);

    const second = send(h, h.tab.session);
    answer(h, first.sent);
    await first.work;
    await h.time.advance(5 * LIFT_LINGER_MS);
    // The second command still holds the screencast.
    expect(casts(h)).toHaveLength(1);
    answer(h, second.sent);
    await second.work;
    await h.time.advance(LIFT_LINGER_MS - 1);
    expect(stops(h)).toHaveLength(0);

    // A command inside the linger reuses the screencast.
    const third = send(h, h.tab.session);
    expect(starts(h)).toHaveLength(1);
    answer(h, third.sent);
    await third.work;
    await h.time.advance(LIFT_LINGER_MS - 1);
    expect(stops(h)).toHaveLength(0);
    await h.time.advance(1);
    expect(stops(h)).toHaveLength(1);
    expect(casts(h)).toHaveLength(2);
    expect(stops(h)[0].assignment).toBe(h.assignment);

    // After the stop, the next command starts it again.
    const fourth = send(h, h.tab.session);
    expect(starts(h)).toHaveLength(2);
    expect(index(h, starts(h)[1])).toBeLessThan(index(h, fourth.sent));
    answer(h, fourth.sent);
    await fourth.work;
    await h.time.advance(60_000);
    expect(casts(h).map(method)).toEqual([START, STOP, START, STOP]);
  } finally {
    h.connection.close();
  }
});

test("a frame command draws the page that holds the frame, the tab or a popup, and never sends a screencast to the frame", async () => {
  const h = await office("0.10.10");
  try {
    popup(h);
    frame(h, "tab-frame");
    frame(h, "popup-frame", "popup-session");
    const inTab = send(h, "tab-frame");
    expect(inTab.sent).toBeDefined();
    expect(target(inTab.sent)).toBe("tab-frame");
    expect(starts(h)).toHaveLength(1);
    const inPopup = send(h, "popup-frame");
    expect(target(inPopup.sent)).toBe("popup-frame");
    expect(starts(h, "popup-session")).toHaveLength(1);
    expect(casts(h)).toHaveLength(2);
    answer(h, inTab.sent);
    answer(h, inPopup.sent);
    await Promise.all([inTab.work, inPopup.work]);
    await h.time.advance(LIFT_LINGER_MS);
    expect(stops(h)).toHaveLength(1);
    expect(stops(h, "popup-session")).toHaveLength(1);
    for (const m of casts(h))
      expect(["tab-frame", "popup-frame"]).not.toContain(target(m));
  } finally {
    h.connection.close();
  }
});

test("a popup's screencast is its own, and a closed popup gets no stop", async () => {
  const h = await office("0.10.10");
  try {
    popup(h);
    const inTab = send(h, h.tab.session);
    const inPopup = send(h, "popup-session");
    expect(starts(h)).toHaveLength(1);
    expect(starts(h, "popup-session")).toHaveLength(1);
    // The popup's lift ends while the tab's holds: only the popup stops.
    answer(h, inPopup.sent);
    await inPopup.work;
    await h.time.advance(LIFT_LINGER_MS);
    expect(stops(h, "popup-session")).toHaveLength(1);
    expect(stops(h)).toHaveLength(0);

    // A popup that closes while its command runs or lingers.
    const again = send(h, "popup-session");
    expect(starts(h, "popup-session")).toHaveLength(2);
    event(h, "popupDetached", { sessionId: "popup-session" });
    await again.work;
    await h.time.advance(10 * LIFT_LINGER_MS);
    expect(stops(h, "popup-session")).toHaveLength(1);
    expect(starts(h, "popup-session")).toHaveLength(2);
    // The tab's lift is untouched.
    expect(stops(h)).toHaveLength(0);
    answer(h, inTab.sent);
    await inTab.work;
    await h.time.advance(LIFT_LINGER_MS);
    expect(stops(h)).toHaveLength(1);
  } finally {
    h.connection.close();
  }
});

for (const command of ["within the linger", "none"] as const)
  test(`after a debugger reattach, the screencast counts as off (next command: ${command})`, async () => {
    const h = await office("0.10.10");
    try {
      const before = send(h, h.tab.session);
      answer(h, before.sent);
      await before.work;
      expect(starts(h)).toHaveLength(1);
      // The extension reattaches the debugger: its screencast ended.
      event(h, "recovering", {});
      event(h, "recovered", {});
      h.client = peer();
      const next = await attach(h);
      // The enabling condition: still inside the first command's linger.
      await h.time.advance(LIFT_LINGER_MS / 2);
      expect(casts(h)).toHaveLength(1);
      if (command === "none") {
        await h.time.advance(10 * LIFT_LINGER_MS);
        // No stop for a screencast the reattach ended.
        expect(casts(h)).toHaveLength(1);
        return;
      }
      const after = send(h, next.session, undefined, undefined, next.agent);
      expect(after.sent).toBeDefined();
      expect(starts(h)).toHaveLength(2);
      expect(index(h, starts(h)[1])).toBeLessThan(index(h, after.sent));
      answer(h, after.sent);
      await after.work;
      await h.time.advance(LIFT_LINGER_MS);
      expect(casts(h).map(method)).toEqual([START, START, STOP]);
    } finally {
      h.connection.close();
    }
  });

for (const [pkg, lifts] of [
  ["0.7.1", false],
  [null, false],
  [EXTENSION_KICK_PACKAGE, true],
  ["0.10.10", true],
  [undefined, true],
] as const)
  test(`an extension that reports ${String(pkg)} ${lifts ? "gets" : "gets no"} command screencasts`, async () => {
    const h = await office(pkg);
    try {
      const command = send(h, h.tab.session);
      // The enabling condition: the command went out.
      expect(command.sent).toBeDefined();
      answer(h, command.sent);
      await command.work;
      await h.time.advance(10 * LIFT_LINGER_MS);
      expect(casts(h).map(method)).toEqual(lifts ? [START, STOP] : []);
    } finally {
      h.connection.close();
    }
  });

test("a refused screencast start is logged and leaves later commands lifted", async () => {
  const h = await office("0.10.10");
  const lines: Fields[] = [];
  const info = spyOn(console, "info").mockImplementation((text) => {
    const line = String(text);
    if (line.startsWith("[browser-extension] "))
      lines.push(JSON.parse(line.slice("[browser-extension] ".length)));
  });
  try {
    const first = send(h, h.tab.session);
    expect(starts(h)).toHaveLength(1);
    answer(h, starts(h)[0], {
      error: { message: "Browser control ended or debugger detached" },
    });
    await h.time.flush();
    // The refusal reaches no client.
    expect(h.client.messages.some((m) => m.id === starts(h)[0].id)).toBe(false);
    const refused = lines.filter((l) => l.reason === "draw_kick_failed");
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({
      generation: h.connection.generation,
      assignment: h.assignment,
    });
    answer(h, first.sent);
    await first.work;
    await h.time.advance(LIFT_LINGER_MS);
    const second = send(h, h.tab.session);
    answer(h, second.sent);
    await second.work;
    await h.time.advance(LIFT_LINGER_MS);
    expect(casts(h).map(method)).toEqual([START, STOP, START, STOP]);
  } finally {
    info.mockRestore();
    h.connection.close();
  }
});

for (const when of ["pending", "lingering"] as const)
  test(`a grant released while its command is ${when} sends no screencast command after the release`, async () => {
    const h = await office("0.10.10");
    try {
      const command = send(h, h.tab.session);
      if (when === "lingering") {
        answer(h, command.sent);
        await command.work;
      }
      expect(casts(h)).toHaveLength(1);
      event(h, "detached", {});
      const detach = h.extension.messages.findIndex(
        (m) => m.method === "detach",
      );
      // The enabling condition: the grant was released.
      expect(detach).toBeGreaterThan(-1);
      await h.time.advance(10 * LIFT_LINGER_MS);
      expect(h.extension.messages.slice(detach + 1)).toHaveLength(0);
    } finally {
      h.connection.close();
    }
  });

test("commands the bridge answers itself, and refused ones, send no screencast", async () => {
  const h = await office("0.10.10");
  try {
    const from = h.extension.messages.length;
    const first = nextId;
    for (const [cdp, session] of [
      ["Target.getTargets", undefined],
      ["Browser.getVersion", undefined],
      ["Target.getTargetInfo", h.tab.session],
      // Not a page command: refused before it reaches Chrome.
      [START, h.tab.session],
    ] as const)
      await h.tab.agent.receive({
        id: nextId++,
        method: cdp,
        params: {},
        ...(session === undefined ? {} : { sessionId: session }),
      });
    // The enabling condition: each got its answer.
    expect(
      h.client.messages.filter((m) => (m.id as number) >= first),
    ).toHaveLength(4);
    await h.time.advance(10 * LIFT_LINGER_MS);
    expect(h.extension.messages.slice(from)).toHaveLength(0);
  } finally {
    h.connection.close();
  }
});
