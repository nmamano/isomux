// The fake browser socket, tab offers and clients of the extension bridge
// tests (../browser-extension-bridge*.test.ts).

import { spyOn } from "bun:test";
import {
  BrowserExtensionBridge,
  browserCredentialHash,
} from "../browser-extension-bridge";
import { fields, type Fields } from "../../shared/browser-extension-protocol";

export function peer() {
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
export async function harness(
  retainGrant = false,
  clock?: ConstructorParameters<typeof BrowserExtensionBridge>[1],
) {
  let authorized = true;
  const credential = "test-browser-credential";
  const extension = peer();
  const bridge = new BrowserExtensionBridge(
    {
      memberForCredentialHash: (hash) =>
        hash === browserCredentialHash(credential) && authorized
          ? "member"
          : undefined,
      mayUse: (member, agent) =>
        authorized &&
        member === "member" &&
        ["agent", "other-agent"].includes(agent),
    },
    clock,
  );
  const connection = bridge.connect(credential, extension);
  const client = peer();
  await offer(connection, extension.messages, "agent", "owned");
  const agent = connection.assign("agent", client, retainGrant);
  return {
    bridge,
    connection,
    client,
    agent,
    extension,
    credential,
    revoke: () => {
      authorized = false;
    },
  };
}
export async function offer(
  connection: import("../browser-extension-connection").ExtensionConnection,
  messages: Fields[],
  agent: string,
  targetId: string,
  url = "https://example.com/",
) {
  const assignment = crypto.randomUUID();
  connection.receive({
    kind: "offer",
    durationMinutes: 0,
    generation: connection.generation,
    assignment,
    scope: { kind: "agent", agentId: agent },
  });
  const command = messages.at(-1)!;
  connection.receive({
    kind: "result",
    generation: connection.generation,
    id: command.id,
    result: {
      targetInfo: { targetId, type: "page", url },
    },
  });
  await Promise.resolve();
  return assignment;
}

// Chrome's frame tree of the tab: its main frame id, or an error.
export function answerFrameTree(
  connection: import("../browser-extension-connection").ExtensionConnection,
  command: Fields,
  mainFrame: string | { error: string },
  url = "https://example.com/",
) {
  connection.receive({
    kind: "result",
    generation: connection.generation,
    id: command.id,
    ...(typeof mainFrame === "string"
      ? {
          result: {
            frameTree: {
              frame: {
                id: mainFrame,
                loaderId: "loader",
                url,
                securityOrigin: new URL(url).origin,
                mimeType: "text/html",
              },
            },
          },
        }
      : { error: { code: -32000, message: mainFrame.error } }),
  });
}
// Playwright's first command on the browser session. Chrome announces the
// tab only once the bridge has its main frame id, which this answers. The
// main frame id of a tab Chrome did not activate from a prerender is its
// target id.
export async function autoAttachBrowser(
  connection: import("../browser-extension-connection").ExtensionConnection,
  extension: Fields[],
  agent: { receive(message: unknown): Promise<void> },
  mainFrame: string | { error: string },
  id = 1,
  url?: string,
) {
  const from = extension.length;
  let settled = false;
  const work = agent
    .receive({
      id,
      method: "Target.setAutoAttach",
      params: { autoAttach: true },
    })
    .finally(() => {
      settled = true;
    });
  for (let i = 0; i < 50 && !settled; i++) {
    const sent = extension
      .slice(from)
      .find(
        (m) =>
          m.kind === "command" &&
          m.method === "cdp" &&
          fields(m.params).method === "Page.getFrameTree",
      );
    if (sent) {
      answerFrameTree(connection, sent, mainFrame, url);
      break;
    }
    await Promise.resolve();
  }
  await work;
}

export async function create(
  h: Awaited<ReturnType<typeof harness>>,
  mainFrame: string | { error: string } = "owned",
) {
  await autoAttachBrowser(
    h.connection,
    h.extension.messages,
    h.agent,
    mainFrame,
  );
  const attached = h.client.messages.find(
    (msg) => msg.method === "Target.attachedToTarget",
  )!;
  return {
    sessionId: fields(attached.params).sessionId,
    assignment: h.connection.offered("agent")!,
  };
}

// A second offered tab, "other-owned", with its own agent client attached.
export async function secondTab(h: Awaited<ReturnType<typeof harness>>) {
  const assignment = await offer(
    h.connection,
    h.extension.messages,
    "other-agent",
    "other-owned",
  );
  const client = peer();
  const agent = h.connection.assign("other-agent", client);
  await autoAttachBrowser(
    h.connection,
    h.extension.messages,
    agent,
    "other-owned",
  );
  const attached = client.messages.find(
    (msg) => msg.method === "Target.attachedToTarget",
  )!;
  return {
    assignment,
    client,
    agent,
    sessionId: fields(attached.params).sessionId,
  };
}
// The [browser-extension] lines logged while run() runs.
export async function bridgeLog(run: () => unknown) {
  const lines: Fields[] = [];
  const info = spyOn(console, "info").mockImplementation((text) => {
    const line = String(text);
    if (line.startsWith("[browser-extension] "))
      lines.push(JSON.parse(line.slice("[browser-extension] ".length)));
  });
  try {
    await run();
  } finally {
    info.mockRestore();
  }
  return lines;
}

// One fake timeline for the bridge clock (the kicks) and the bridge's bare
// 30 s command timeout, so a test can run both in order.
export function fakeTimeline() {
  const native = globalThis.setTimeout;
  let now = 0;
  const timers: { at: number; callback: () => void; done: boolean }[] = [];
  const add = (callback: () => void, ms: number) => {
    const timer = { at: now + ms, callback, done: false };
    timers.push(timer);
    return timer;
  };
  const spy = spyOn(globalThis, "setTimeout").mockImplementation(((
    callback: () => void,
    ms: number,
  ) => {
    // The timeout callback is a no-op once its command settled.
    if (ms === 30_000) add(callback, ms);
    return native(ms === 30_000 ? () => {} : callback, ms);
  }) as typeof setTimeout);
  const flush = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  return {
    clock: {
      now: () => now,
      schedule: (callback: () => void, ms: number) => {
        const timer = add(callback, ms);
        return () => {
          timer.done = true;
        };
      },
    },
    flush,
    async advanceTo(end: number) {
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
    },
    restore: () => spy.mockRestore(),
  };
}
