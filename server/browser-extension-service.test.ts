import { test, expect, setSystemTime, spyOn } from "bun:test";
import type { ServerWebSocket } from "bun";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  BrowserExtensionService,
  EXTENSION_MAX_BYTES,
  type ExtensionWsData,
} from "./browser-extension-service";
import { BrowserExtensionStore } from "./browser-extension-store";
import { officeAuditStore } from "./audit-store";
import { fields, type Fields } from "../shared/browser-extension-protocol";

const origin = "chrome-extension://" + "a".repeat(32);
// An extension socket as the server opens one on the service.
function openSocket(service: BrowserExtensionService, from = origin) {
  const messages: Fields[] = [];
  let closed = false;
  let code: number | undefined;
  // A real socket keeps the code of its first close.
  const codes: (number | undefined)[] = [];
  const ws = {
    data: { kind: "extension", origin: from } as ExtensionWsData,
    send: (value: string) => {
      messages.push(JSON.parse(value));
    },
    close: (closeCode?: number) => {
      closed = true;
      code = closeCode;
      codes.push(closeCode);
      service.close(typed);
    },
  };
  const typed = ws as unknown as ServerWebSocket<ExtensionWsData>;
  service.open(typed);
  return {
    ws: typed,
    messages,
    closed: () => closed,
    code: () => code,
    codes,
  };
}
const hello = (fields: Fields) =>
  JSON.stringify({ kind: "hello", version: 4, ...fields });

test("socket payload limits precede redemption; heartbeat loss rejects work without replay", async () => {
  const dir = mkdtempSync(join(tmpdir(), "browser-service-"));
  const store = new BrowserExtensionStore(join(dir, "connections.json"));
  const service = new BrowserExtensionService(store, {
    memberExists: () => true,
    mayUse: () => true,
  });
  const socket = () => openSocket(service);
  try {
    const pair = store.pair("member");
    const obsolete = socket();
    service.message(
      obsolete.ws,
      JSON.stringify({ kind: "hello", version: 3, code: pair.code }),
    );
    expect(obsolete.closed()).toBe(true);
    expect(store.paired("member")).toBe(false);
    expect(
      obsolete.messages.some((m) => m.kind === "ready" || m.kind === "command"),
    ).toBe(false);
    const oversized = socket();
    service.message(
      oversized.ws,
      hello({ code: pair.code, padding: "x".repeat(4096) }),
    );
    expect(oversized.closed()).toBe(true);
    expect(store.paired("member")).toBe(false);
    const first = socket();
    service.message(first.ws, hello({ code: pair.code }));
    const credential = first.messages.find(
      (message) => message.kind === "paired",
    )!.credential;
    const connection = first.ws.data.connection!;
    expect(connection).toBeDefined();
    const assignment = crypto.randomUUID();
    connection.receive({
      kind: "offer",
      durationMinutes: 0,
      generation: connection.generation,
      assignment,
      scope: { kind: "agent", agentId: "agent" },
    });
    expect(first.messages.some((message) => message.method === "attach")).toBe(
      true,
    );
    service.heartbeat(first.ws);
    expect(first.messages.at(-1)!.kind).toBe("ping");
    // 46 s with no message from the extension.
    setSystemTime(new Date(Date.now() + 46_000));
    try {
      service.heartbeat(first.ws);
    } finally {
      setSystemTime();
    }
    expect(connection.offered("agent")).toBeUndefined();
    expect(first.closed()).toBe(true);
    const fresh = socket();
    service.message(fresh.ws, hello({ credential }));
    expect(fresh.ws.data.connection!.generation).not.toBe(
      connection.generation,
    );
    expect(fresh.messages.some((message) => message.kind === "command")).toBe(
      false,
    );
    service.message(fresh.ws, "x".repeat(EXTENSION_MAX_BYTES + 1));
    expect(fresh.closed()).toBe(true);
  } finally {
    service.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

// A non-browser client can forge the Origin, so the code or credential is the
// control: a wrong one costs the socket, and the member's code and live
// connection stay usable.
test("a wrong code or credential closes its socket and leaves the member's pairing alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "browser-guess-"));
  const store = new BrowserExtensionStore(join(dir, "connections.json"));
  const service = new BrowserExtensionService(store, {
    memberExists: () => true,
    mayUse: () => true,
  });
  const socket = () => openSocket(service);
  const wrong = "A".repeat(43);
  try {
    const first = store.pair("member");
    const pairing = socket();
    service.message(pairing.ws, hello({ code: first.code }));
    const live = pairing.ws.data.connection;
    expect(live).toBeDefined();
    const pending = store.pair("member");
    for (const guess of [{ code: wrong }, { credential: wrong }]) {
      const guesser = socket();
      service.message(guesser.ws, hello(guess));
      expect(guesser.closed()).toBe(true);
      expect(guesser.ws.data.connection).toBeUndefined();
      expect(guesser.messages.map((m) => m.kind)).toEqual(["refused"]);
    }
    expect(pairing.closed()).toBe(false);
    expect(
      service.bridge.forCredentialHash(pairing.ws.data.credentialHash!),
    ).toBe(live);
    const second = socket();
    service.message(second.ws, hello({ code: pending.code }));
    expect(second.ws.data.connection).toBeDefined();
    expect(store.browsers("member")).toHaveLength(2);
  } finally {
    service.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("metadata uses current records; unpair is bound to authenticated generation and origin", async () => {
  const dir = mkdtempSync(join(tmpdir(), "browser-metadata-"));
  const store = new BrowserExtensionStore(join(dir, "connections.json"));
  let member = true,
    permitted = true,
    name = "A\nname\u202e";
  const service = new BrowserExtensionService(store, {
    memberExists: () => member,
    mayUse: () => permitted,
    memberName: () => "Member\u0000",
    agentName: () => name,
    agents: () => ["a"],
  });
  const messages: Fields[] = [];
  const ws = {
    data: {
      kind: "extension",
      origin,
    } as ExtensionWsData,
    send: (text: string) => messages.push(JSON.parse(text)),
    close: () =>
      service.close(ws as unknown as ServerWebSocket<ExtensionWsData>),
  };
  const socket = ws as unknown as ServerWebSocket<ExtensionWsData>;
  try {
    const { code } = store.pair("m");
    service.open(socket);
    service.message(socket, hello({ code }));
    const connection = ws.data.connection!;
    const assignment = crypto.randomUUID();
    connection.receive({
      kind: "offer",
      durationMinutes: 0,
      generation: connection.generation,
      assignment,
      scope: { kind: "agent", agentId: "a" },
    });
    const attach = messages.at(-1)!;
    connection.receive({
      kind: "result",
      generation: connection.generation,
      id: attach.id,
      result: {
        targetInfo: {
          targetId: "owned",
          type: "page",
          url: "https://example.com/",
        },
      },
    });
    await Promise.resolve();
    let ended = false;
    connection.assign("a", {
      send() {},
      close() {
        ended = true;
      },
    });
    const metadata = () =>
      messages.filter((m) => m.kind === "metadata").at(-1)!;
    expect(metadata()).toEqual({
      kind: "metadata",
      generation: connection.generation,
      member: { id: "m", name: "Member" },
      agents: [{ id: "a", name: "Aname" }],
      members: [],
      assignments: [
        {
          id: expect.any(String),
          scope: { kind: "agent", agentId: "a" },
          agent: { id: "a", name: "Aname" },
          durationMinutes: 0,
          expiresAt: null,
        },
      ],
    });
    name = "Renamed";
    service.revalidate();
    expect(
      (metadata().assignments as { agent: { name: string } }[])[0].agent.name,
    ).toBe("Renamed");
    permitted = false;
    service.revalidate();
    expect(ended).toBe(true);
    expect(metadata().assignments).toEqual([]);
    // A forged generation cannot revoke even its own member's pairing.
    service.message(
      socket,
      JSON.stringify({ kind: "unpair", generation: "stale" }),
    );
    expect(store.paired("m")).toBe(true);
    expect(messages.some((m) => m.kind === "unpaired")).toBe(false);
    const credential = String(
      messages.find((m) => m.kind === "paired")!.credential,
    );
    const reconnect = () => {
      ws.data = {
        kind: "extension",
        origin,
      };
      service.open(socket);
      service.message(socket, hello({ credential }));
    };
    reconnect();
    ws.data.origin = "chrome-extension://" + "b".repeat(32);
    service.message(
      socket,
      JSON.stringify({
        kind: "unpair",
        generation: ws.data.connection!.generation,
      }),
    );
    expect(store.paired("m")).toBe(true);
    reconnect();
    service.message(
      socket,
      JSON.stringify({
        kind: "unpair",
        generation: ws.data.connection!.generation,
      }),
    );
    expect(store.paired("m")).toBe(false);
    expect(messages.some((m) => m.kind === "unpaired")).toBe(true);
    const fresh = store.pair("m");
    member = false;
    ws.data = {
      kind: "extension",
      origin,
    };
    const count = messages.filter((m) => m.kind === "metadata").length;
    service.open(socket);
    service.message(socket, hello({ code: fresh.code }));
    expect(messages.filter((m) => m.kind === "metadata")).toHaveLength(count);
  } finally {
    service.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("popup unpair from one of two browsers revokes only that browser and keeps a pending code", () => {
  const dir = mkdtempSync(join(tmpdir(), "browser-two-unpair-"));
  const store = new BrowserExtensionStore(join(dir, "connections.json"));
  const service = new BrowserExtensionService(store, {
    memberExists: () => true,
    mayUse: () => true,
  });
  const socket = (code: string) => {
    const opened = openSocket(service);
    service.message(opened.ws, hello({ code }));
    return opened;
  };
  try {
    const laptop = socket(store.pair("m", "Laptop").code);
    const desk = socket(store.pair("m", "Desk").code);
    const hash = (s: typeof laptop) => s.ws.data.credentialHash!;
    // Precondition: two browsers of one member, both connected.
    expect(
      [laptop, desk].map((s) => s.messages.map((m) => m.kind).slice(0, 2)),
    ).toEqual([
      ["paired", "ready"],
      ["paired", "ready"],
    ]);
    expect(service.bridge.connections("m")).toEqual([
      laptop.ws.data.connection!,
      desk.ws.data.connection!,
    ]);
    expect(service.status("m").browsers.map((b) => [b.name, b.online])).toEqual(
      [
        ["Laptop", true],
        ["Desk", true],
      ],
    );
    const pending = store.pair("m");
    service.message(
      laptop.ws,
      JSON.stringify({
        kind: "unpair",
        generation: laptop.ws.data.connection!.generation,
      }),
    );
    expect(laptop.messages.at(-1)).toMatchObject({ kind: "unpaired" });
    expect(laptop.closed()).toBe(true);
    expect(store.memberForHash(hash(laptop))).toBeUndefined();
    expect(store.memberForHash(hash(desk))).toBe("m");
    expect(desk.closed()).toBe(false);
    expect(service.bridge.connections("m")).toEqual([desk.ws.data.connection!]);
    expect(service.status("m").browsers.map((b) => [b.name, b.online])).toEqual(
      [["Desk", true]],
    );
    // Popup unpair revokes one browser; the pending code still pairs.
    const third = socket(pending.code);
    expect(third.messages.map((m) => m.kind).slice(0, 2)).toEqual([
      "paired",
      "ready",
    ]);
    expect(store.browsers("m").map((b) => b.name)).toEqual([
      "Desk",
      "Browser 1",
    ]);
  } finally {
    service.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Task 825bb286: each hello reports the extension's package, and the member's
// status marks a browser out of date against the office's package. An
// extension from before 0.4.5 reports none.
test("a hello records the extension package; status marks an older or missing one out of date", () => {
  const dir = mkdtempSync(join(tmpdir(), "browser-package-"));
  const store = new BrowserExtensionStore(join(dir, "connections.json"));
  const access = { memberExists: () => true, mayUse: () => true };
  const service = new BrowserExtensionService(store, access);
  try {
    const latest = service.status("m").version;
    const connect = (name: string, extra: Fields) => {
      const opened = openSocket(service);
      service.message(
        opened.ws,
        hello({ code: store.pair("m", name).code, ...extra }),
      );
      return opened;
    };
    const current = connect("Current", { package: latest });
    const old = connect("Old", {});
    const older = connect("Older", { package: "0.0.1" });
    // Precondition: all three are connected.
    for (const s of [current, old, older])
      expect(s.ws.data.connection).toBeDefined();
    // ready names the office's package, so an extension can see it is behind.
    expect(current.messages.find((m) => m.kind === "ready")!.package).toBe(
      latest,
    );
    const view = () =>
      service.status("m").browsers.map((b) => [b.name, b.package, b.outdated]);
    expect(view()).toEqual([
      ["Current", latest, false],
      ["Old", null, true],
      ["Older", "0.0.1", true],
    ]);
    // A malformed package is a bad hello: refused before the code is redeemed.
    for (const bad of ["0.4.x", 4, "", "1.2.3.4.5", "v0.4.5"]) {
      const s = openSocket(service);
      service.message(
        s.ws,
        hello({ code: store.pair("m", "Bad").code, package: bad }),
      );
      expect(s.closed()).toBe(true);
      expect(s.messages.map((m) => m.kind)).toEqual(["refused"]);
    }
    expect(store.browsers("m")).toHaveLength(3);
    // The updated extension reconnects with its new package.
    const credential = String(
      old.messages.find((m) => m.kind === "paired")!.credential,
    );
    old.ws.close();
    const updated = openSocket(service);
    service.message(updated.ws, hello({ credential, package: latest }));
    expect(updated.ws.data.connection).toBeDefined();
    expect(view()[1]).toEqual(["Old", latest, false]);
    // After an office restart nothing is known until each browser connects
    // again: no package, and not out of date.
    const restarted = new BrowserExtensionService(store, access);
    try {
      expect(
        restarted
          .status("m")
          .browsers.map((b) => [b.name, b.package === undefined, b.outdated]),
      ).toEqual([
        ["Current", true, false],
        ["Old", true, false],
        ["Older", true, false],
      ]);
    } finally {
      restarted.stop();
    }
  } finally {
    service.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Task 328ef745: a hello with install "store" marks a browser that Chrome
// updates, for this server run. The store listing goes to the pane and to the
// extension only when there is one.
const LISTING =
  "https://chromewebstore.google.com/detail/isomux-browser/abcdefghijklmnopabcdefghijklmnop";
test("a hello's install store marks the browser this run; status and ready carry the store listing only when there is one", () => {
  const dir = mkdtempSync(join(tmpdir(), "browser-install-"));
  const store = new BrowserExtensionStore(join(dir, "connections.json"));
  const access = { memberExists: () => true, mayUse: () => true };
  const listed = new BrowserExtensionService(store, access, {
    storeUrl: LISTING,
  });
  // Not the built-in listing, so the test holds after the first listing.
  const unlisted = new BrowserExtensionService(store, access, {
    storeUrl: null,
  });
  try {
    const connect = (
      service: BrowserExtensionService,
      name: string,
      extra: Fields,
    ) => {
      const opened = openSocket(service);
      service.message(
        opened.ws,
        hello({ code: store.pair("m", name).code, ...extra }),
      );
      return opened;
    };
    // Every browser is out of date, so outdatedBrowsers lists them all.
    const old = { package: "0.0.1" };
    const kiosk = connect(listed, "Kiosk", { ...old, install: "store" });
    const desk = connect(listed, "Desk", old);
    // Any other install value is ignored, not refused.
    const other = connect(listed, "Other", { ...old, install: "normal" });
    const odd = connect(listed, "Odd", { ...old, install: 5 });
    for (const s of [kiosk, desk, other, odd])
      expect(s.ws.data.connection).toBeDefined();
    const view = (service: BrowserExtensionService) =>
      service.status("m").browsers.map((b) => [b.name, b.store === true]);
    expect(view(listed)).toEqual([
      ["Kiosk", true],
      ["Desk", false],
      ["Other", false],
      ["Odd", false],
    ]);
    expect(listed.outdatedBrowsers("m")).toEqual([
      { name: "Kiosk", store: true },
      { name: "Desk", store: false },
      { name: "Other", store: false },
      { name: "Odd", store: false },
    ]);
    expect(listed.status("m").storeUrl).toBe(LISTING);
    expect(kiosk.messages.find((m) => m.kind === "ready")!.storeUrl).toBe(
      LISTING,
    );
    // The latest hello counts: the same browser, now without install.
    const credential = String(
      kiosk.messages.find((m) => m.kind === "paired")!.credential,
    );
    kiosk.ws.close();
    const again = openSocket(listed);
    listed.message(again.ws, hello({ credential, ...old }));
    expect(again.ws.data.connection).toBeDefined();
    expect(view(listed)[0]).toEqual(["Kiosk", false]);

    // No listing: neither status nor ready names one.
    const plain = connect(unlisted, "Plain", { install: "store" });
    expect(plain.ws.data.connection).toBeDefined();
    expect("storeUrl" in unlisted.status("m")).toBe(false);
    expect("storeUrl" in plain.messages.find((m) => m.kind === "ready")!).toBe(
      false,
    );
    // Another server run knows nothing until each browser connects again.
    expect(view(unlisted).filter(([name]) => name !== "Plain")).toEqual([
      ["Kiosk", false],
      ["Desk", false],
      ["Other", false],
      ["Odd", false],
    ]);
    expect(view(unlisted).at(-1)).toEqual(["Plain", true]);
  } finally {
    listed.stop();
    unlisted.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("missing extension package fails closed instead of serving the app shell", async () => {
  const { browserExtensionHandlers } =
    await import("./routes/handlers/browser-extension");
  const store = new BrowserExtensionStore(
    "/nonexistent/browser-connections.json",
  );
  const service = new BrowserExtensionService(store, {
    memberExists: () => true,
    mayUse: () => true,
  });
  const handler = browserExtensionHandlers(
    service,
    "/nonexistent/isomux-extension.zip",
  )["browser.download"];
  const result = await handler({} as Parameters<typeof handler>[0]);
  expect(result).toMatchObject({
    kind: "error",
    status: 404,
    code: "extension_unavailable",
  });
});

// Task f63edd81: the browser lost control of every tab, and stayed off until
// the member paired again, after one extension message the service could not
// take. Two tabs, each with an agent client that has its session.
async function twoTabs(service: BrowserExtensionService, code: string) {
  const socket = openSocket(service);
  service.message(socket.ws, hello({ code }));
  const connection = socket.ws.data.connection!;
  const generation = connection.generation;
  // Every frame sent, for the tests that count them.
  const frames: { message: Fields; bytes: number }[] = [];
  const send = (message: Fields) => {
    const text = JSON.stringify({ generation, ...message });
    frames.push({ message, bytes: Buffer.byteLength(text) });
    service.message(socket.ws, text);
  };
  const commandFor = async (assignment: string, method: string) => {
    for (let i = 0; i < 50; i++) {
      const sent = socket.messages.find(
        (m) =>
          m.kind === "command" &&
          m.assignment === assignment &&
          fields(m.params).method === method &&
          !answered.has(m.id as number),
      );
      if (sent) {
        answered.add(sent.id as number);
        return sent;
      }
      await Promise.resolve();
    }
    throw new Error(`${method} did not reach the extension`);
  };
  const answered = new Set<number>();
  const tabs = [];
  for (const [agent, target] of [
    ["agent", "tab-1"],
    ["other-agent", "tab-2"],
  ]) {
    const assignment = crypto.randomUUID();
    send({
      kind: "offer",
      durationMinutes: 0,
      assignment,
      scope: { kind: "agent", agentId: agent },
    });
    send({
      kind: "result",
      id: socket.messages.at(-1)!.id,
      result: {
        targetInfo: { targetId: target, type: "page", url: "https://a.test/" },
      },
    });
    await Promise.resolve();
    const client = {
      messages: [] as Fields[],
      closed: false,
      send(message: Fields) {
        this.messages.push(message);
      },
      close() {
        this.closed = true;
      },
    };
    const peer = connection.assign(agent, client);
    const attaching = peer.receive({
      id: 1,
      method: "Target.setAutoAttach",
      params: { autoAttach: true },
    });
    const tree = await commandFor(assignment, "Page.getFrameTree");
    send({
      kind: "result",
      id: tree.id,
      result: {
        frameTree: {
          frame: {
            id: target,
            loaderId: "loader",
            url: "https://a.test/",
            securityOrigin: "https://a.test",
            mimeType: "text/html",
          },
        },
      },
    });
    await attaching;
    const sessionId = fields(
      client.messages.find((m) => m.method === "Target.attachedToTarget")!
        .params,
    ).sessionId;
    tabs.push({ agent, assignment, client, peer, sessionId });
  }
  // Precondition: both tabs are attached and the connection is live.
  expect(tabs.every((t) => typeof t.sessionId === "string")).toBe(true);
  expect(socket.closed()).toBe(false);
  return { socket, connection, send, frames, commandFor, tabs };
}
function serviceFixture(
  prefix: string,
  access: Partial<
    ConstructorParameters<typeof BrowserExtensionService>[1]
  > = {},
) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const store = new BrowserExtensionStore(join(dir, "connections.json"));
  const service = new BrowserExtensionService(store, {
    memberExists: () => true,
    mayUse: () => true,
    ...access,
  });
  return {
    store,
    service,
    // The store's next writes fail until the returned function runs.
    failWrites: () => {
      const blocker = join(dir, "connections.json.tmp");
      mkdirSync(blocker);
      return () => rmSync(blocker, { recursive: true });
    },
    done: () => {
      service.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
// The [browser-extension] lines logged while run() runs.
async function logged(run: () => Promise<void> | void) {
  const lines: Fields[] = [];
  const info = spyOn(console, "info").mockImplementation((...args) => {
    const text = String(args[0]);
    if (text.startsWith("[browser-extension] "))
      lines.push(JSON.parse(text.slice("[browser-extension] ".length)));
  });
  try {
    await run();
  } finally {
    info.mockRestore();
  }
  return lines;
}
const padding = (marker: string) =>
  marker + "x".repeat(EXTENSION_MAX_BYTES + 1);

test("an answer over the size cap fails only its own command; the browser and the other tab stay on", async () => {
  const f = serviceFixture("browser-too-large-");
  try {
    const h = await twoTabs(f.service, f.store.pair("member").code);
    const [one, two] = h.tabs;
    const work = h.tabs.map((t) =>
      t.peer.receive({
        id: 5,
        method: "Runtime.evaluate",
        sessionId: t.sessionId,
        params: { expression: "document.body.innerText" },
      }),
    );
    const first = await h.commandFor(one.assignment, "Runtime.evaluate");
    const second = await h.commandFor(two.assignment, "Runtime.evaluate");
    const lines = await logged(async () => {
      h.send({
        kind: "result",
        id: first.id,
        result: { result: { value: padding("https://secret.test/") } },
      });
      h.send({ kind: "result", id: second.id, result: { result: {} } });
      await Promise.all(work);
    });
    expect(h.socket.messages.some((m) => m.kind === "refused")).toBe(false);
    expect(h.socket.closed()).toBe(false);
    expect(h.socket.ws.data.connection).toBe(h.connection);
    // Tab 1's command failed and is counted; its grant stays.
    expect(one.client.messages.find((m) => m.id === 5)!.error).toBeDefined();
    expect(h.connection.answersTooLarge(one.assignment)).toBe(1);
    expect(h.connection.pendingCount(one.assignment)).toBe(0);
    expect(h.connection.offered("agent")).toBe(one.assignment);
    expect(one.client.closed).toBe(false);
    // Tab 2's answer arrived after it.
    expect(two.client.messages.find((m) => m.id === 5)).toMatchObject({
      result: {},
    });
    expect(h.connection.answersTooLarge(two.assignment)).toBe(0);
    // The log names the size, never the content.
    const line = lines.find((l) => l.reason === "too_large");
    expect(line).toMatchObject({ kind: "result", id: first.id });
    expect(line!.bytes).toBeGreaterThan(EXTENSION_MAX_BYTES);
    expect(JSON.stringify(lines)).not.toContain("secret.test");
    expect(lines.some((l) => l.reason === "connection_ended")).toBe(false);
  } finally {
    f.done();
  }
});

// Task a42c729b: an oversized event loses its large strings and goes through
// as any event; only one that stays over the cap ends its grant.
const EVENT_STRING_CAP = 64 * 1024;
// The events the client of tab got with this method.
const delivered = (tab: { client: { messages: Fields[] } }, method: string) =>
  tab.client.messages.filter((m) => m.method === method);
// The next command on tab still reaches the extension and comes back.
async function commandWorks(
  h: Awaited<ReturnType<typeof twoTabs>>,
  tab: Awaited<ReturnType<typeof twoTabs>>["tabs"][number],
  id: number,
) {
  const work = tab.peer.receive({
    id,
    method: "Runtime.evaluate",
    sessionId: tab.sessionId,
    params: { expression: "1" },
  });
  const sent = await h.commandFor(tab.assignment, "Runtime.evaluate");
  h.send({ kind: "result", id: sent.id, result: { result: { value: 1 } } });
  await work;
  expect(tab.client.messages.find((m) => m.id === id)).toMatchObject({
    result: { result: { value: 1 } },
  });
}
// The tab's grant and client are still on, and no grant ended.
function stillOn(
  h: Awaited<ReturnType<typeof twoTabs>>,
  lines: Fields[],
  tab: Awaited<ReturnType<typeof twoTabs>>["tabs"][number],
) {
  expect(h.socket.closed()).toBe(false);
  expect(h.connection.offered(tab.agent)).toBe(tab.assignment);
  expect(tab.client.closed).toBe(false);
  expect(lines.some((l) => l.reason === "grant_released")).toBe(false);
}

test("an event over the size cap reaches its client with its long strings cut; the grant stays", async () => {
  const f = serviceFixture("browser-too-large-event-");
  try {
    const h = await twoTabs(f.service, f.store.pair("member").code);
    const [one, two] = h.tabs;
    const value = padding("https://secret.test/");
    const lines = await logged(() =>
      h.send({
        kind: "event",
        assignment: one.assignment,
        method: "Runtime.consoleAPICalled",
        params: { type: "log", args: [{ type: "string", value }] },
      }),
    );
    stillOn(h, lines, one);
    const [got] = delivered(one, "Runtime.consoleAPICalled");
    const cut = (fields(got.params).args as Fields[])[0].value as string;
    // The start of the string, no longer than the cap.
    expect(cut.length).toBeGreaterThan(0);
    expect(cut.length).toBeLessThanOrEqual(EVENT_STRING_CAP);
    expect(value.startsWith(cut)).toBe(true);
    expect(fields(got.params).type).toBe("log");
    expect(delivered(two, "Runtime.consoleAPICalled")).toEqual([]);
    // The log names the size and what happened, never the content.
    const line = lines.find((l) => l.reason === "too_large");
    expect(line).toMatchObject({
      kind: "event",
      method: "Runtime.consoleAPICalled",
      assignment: one.assignment,
      action: "trimmed",
    });
    expect(line!.bytes).toBeGreaterThan(EXTENSION_MAX_BYTES);
    expect(JSON.stringify(lines)).not.toContain("secret.test");
    await commandWorks(h, one, 6);
  } finally {
    f.done();
  }
});

test("a request event over the size cap reaches its client without its body", async () => {
  const f = serviceFixture("browser-too-large-body-");
  try {
    const h = await twoTabs(f.service, f.store.pair("member").code);
    const [one] = h.tabs;
    // Chrome sends the body twice: as text and as base64 parts.
    const parts = Array.from({ length: 1000 }, () => ({
      bytes: "y".repeat(1000),
    }));
    const url = "https://a.test/api/save";
    const lines = await logged(() =>
      h.send({
        kind: "event",
        assignment: one.assignment,
        method: "Network.requestWillBeSent",
        params: {
          requestId: "req-1",
          loaderId: "loader",
          frameId: "tab-1",
          type: "XHR",
          documentURL: "https://a.test/",
          request: {
            url,
            method: "POST",
            headers: {},
            hasPostData: true,
            postData: padding("z"),
            postDataEntries: parts,
          },
        },
      }),
    );
    stillOn(h, lines, one);
    const [got] = delivered(one, "Network.requestWillBeSent");
    const params = fields(got.params);
    expect(params.requestId).toBe("req-1");
    const request = fields(params.request);
    expect(request.url).toBe(url);
    expect(request.method).toBe("POST");
    expect(request.hasPostData).toBe(true);
    expect("postData" in request).toBe(false);
    expect("postDataEntries" in request).toBe(false);
    expect(lines.find((l) => l.reason === "too_large")).toMatchObject({
      method: "Network.requestWillBeSent",
      action: "trimmed",
    });
    await commandWorks(h, one, 6);
  } finally {
    f.done();
  }
});

test("a navigation to a data: URL over the size cap reaches its client with the URL cut", async () => {
  const f = serviceFixture("browser-too-large-data-url-");
  try {
    const h = await twoTabs(f.service, f.store.pair("member").code);
    const [one] = h.tabs;
    const url = "data:text/html;base64," + "A".repeat(EXTENSION_MAX_BYTES + 1);
    const lines = await logged(() =>
      h.send({
        kind: "event",
        assignment: one.assignment,
        method: "Page.frameNavigated",
        params: {
          frame: {
            id: "tab-1",
            loaderId: "loader-2",
            url,
            securityOrigin: "://",
            mimeType: "text/html",
          },
          type: "Navigation",
        },
      }),
    );
    stillOn(h, lines, one);
    const [got] = delivered(one, "Page.frameNavigated");
    const frame = fields(fields(got.params).frame);
    expect(frame.id).toBe("tab-1");
    expect(frame.loaderId).toBe("loader-2");
    const cut = frame.url as string;
    expect(cut.startsWith("data:text/html;base64,A")).toBe(true);
    expect(cut.length).toBeLessThanOrEqual(EVENT_STRING_CAP);
    expect(url.startsWith(cut)).toBe(true);
    await commandWorks(h, one, 6);
  } finally {
    f.done();
  }
});

// Task 42b421d9: how much a page sent, for a grant that ended in trouble.
test("a grant's end logs the bytes of its own events and answers, a cut event at its full size", async () => {
  const f = serviceFixture("browser-received-bytes-");
  try {
    const h = await twoTabs(f.service, f.store.pair("member").code);
    const [one, two] = h.tabs;
    const log = (assignment: string, value: string) =>
      h.send({
        kind: "event",
        assignment,
        method: "Runtime.consoleAPICalled",
        params: { type: "log", args: [{ type: "string", value }] },
      });
    // Two bytes each on the wire, one in a JavaScript length.
    log(one.assignment, "é".repeat(1000));
    log(one.assignment, padding("cut"));
    log(two.assignment, "other");
    await commandWorks(h, one, 6);
    const lines = await logged(() => {
      for (const tab of h.tabs)
        h.send({
          kind: "event",
          assignment: tab.assignment,
          method: "detached",
          params: {},
        });
    });
    for (const tab of h.tabs) {
      const answers = h.socket.messages
        .filter((m) => m.kind === "command" && m.assignment === tab.assignment)
        .map((m) => m.id);
      const own = h.frames.filter(
        ({ message: m }) =>
          (m.kind === "event" && m.assignment === tab.assignment) ||
          (m.kind === "result" && answers.includes(m.id)),
      );
      const of = (some: typeof own) => [
        some.length,
        some.reduce((sum, frame) => sum + frame.bytes, 0),
      ];
      const kind = (name: string) =>
        own.filter(
          ({ message: m }) => (m.kind === "result") === (name === "result"),
        );
      const consoleEvents = kind("event").filter(
        ({ message: m }) => m.method === "Runtime.consoleAPICalled",
      );
      expect(kind("result").length).toBeGreaterThan(0);
      const line = lines.find(
        (l) => l.reason === "grant_released" && l.assignment === tab.assignment,
      )!;
      expect(line.receivedBytes).toBe(of(own)[1]);
      // "detached" is the extension's own event, not a CDP one.
      expect(line.receivedBy).toEqual({
        "Runtime.consoleAPICalled": of(consoleEvents),
        answers: of(kind("result")),
        other: [1, of(own)[1] - of(consoleEvents)[1] - of(kind("result"))[1]],
      });
    }
  } finally {
    f.done();
  }
});

// The released line of a grant for which the extension sent these events.
async function releasedAfter(events: { method: unknown; size: number }[]) {
  const f = serviceFixture("browser-received-by-");
  try {
    const h = await twoTabs(f.service, f.store.pair("member").code);
    const { assignment } = h.tabs[0];
    const lines = await logged(() => {
      for (const { method, size } of events)
        h.send({
          kind: "event",
          assignment,
          method,
          params: { text: "x".repeat(size) },
        });
      // The enabling condition: every event came to a live grant.
      expect(h.connection.offered("agent")).toBe(assignment);
      h.send({ kind: "event", assignment, method: "detached", params: {} });
    });
    const line = lines.find((l) => l.reason === "grant_released")!;
    expect(line.assignment).toBe(assignment);
    return line as Fields & { receivedBy: Record<string, [number, number]> };
  } finally {
    f.done();
  }
}

test("a grant's end names only the eight methods with the most bytes, by bytes and not by count", async () => {
  const large = [..."ABCDEFGH"].map((c, i) => ({
    method: `Page.large${c}`,
    size: 20_000 + i * 1000,
  }));
  const many = Array.from({ length: 50 }, () => ({
    method: "Page.small",
    size: 1,
  }));
  const { receivedBy } = await releasedAfter([...many, ...large]);
  expect(Object.keys(receivedBy)).toEqual(large.map((e) => e.method).reverse());
});

test("a grant's end never logs a method name that is not a CDP one; its bytes count as other", async () => {
  const names = [
    "secret page text",
    "Page.secret text",
    "https://secret.test/",
    "Page.secret\nPage.secret",
    "Page." + "secret".repeat(20),
    "secret",
    { secret: "secret" },
  ];
  const line = await releasedAfter(
    names.map((method) => ({ method, size: 3000 })),
  );
  // The detached event is the one more.
  expect(line.receivedBy.other[0]).toBe(names.length + 1);
  expect(line.receivedBy.other[1]).toBeGreaterThan(names.length * 3000);
  expect(JSON.stringify(line)).not.toContain("secret");
});

test("an extension that invents method names cannot grow a grant's list without end, and a listed method still counts", async () => {
  const letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
  const invented = letters.flatMap((a) =>
    letters.map((b) => ({ method: `Made.up${a}${b}`, size: 1 })),
  );
  const real = { method: "Page.frameNavigated", size: 100_000 };
  const { receivedBy } = await releasedAfter([real, ...invented, real]);
  expect(receivedBy["Page.frameNavigated"][0]).toBe(2);
  expect(receivedBy.other[0]).toBeGreaterThan(invented.length / 2);
});

test("an event still over the size cap after the cut releases only its tab", async () => {
  const f = serviceFixture("browser-too-large-event-ended-");
  try {
    const h = await twoTabs(f.service, f.store.pair("member").code);
    const [one, two] = h.tabs;
    // Many short strings: none is long enough to cut.
    const args = Array.from(
      { length: Math.ceil(EXTENSION_MAX_BYTES / 1000) + 10 },
      () => ({
        type: "string",
        value: "https://secret.test/" + "x".repeat(980),
      }),
    );
    const lines = await logged(() =>
      h.send({
        kind: "event",
        assignment: one.assignment,
        method: "Runtime.consoleAPICalled",
        params: { type: "log", args },
      }),
    );
    expect(h.socket.messages.some((m) => m.kind === "refused")).toBe(false);
    expect(h.socket.closed()).toBe(false);
    expect(h.connection.offered("agent")).toBeUndefined();
    expect(one.client.closed).toBe(true);
    expect(delivered(one, "Runtime.consoleAPICalled")).toEqual([]);
    expect(h.connection.offered("other-agent")).toBe(two.assignment);
    expect(two.client.closed).toBe(false);
    expect(lines.find((l) => l.reason === "too_large")).toMatchObject({
      method: "Runtime.consoleAPICalled",
      assignment: one.assignment,
      action: "ended",
    });
    expect(
      lines.find(
        (l) => l.reason === "grant_released" && l.assignment === one.assignment,
      ),
    ).toMatchObject({ cause: "too_large" });
    expect(
      lines.some(
        (l) => l.reason === "grant_released" && l.assignment === two.assignment,
      ),
    ).toBe(false);
    expect(JSON.stringify(lines)).not.toContain("secret.test");
    await commandWorks(h, two, 6);
  } finally {
    f.done();
  }
});

test("a message that does not parse ends the connection with a code the extension recovers from", async () => {
  const f = serviceFixture("browser-bad-message-");
  try {
    const { code } = f.store.pair("member");
    let socket!: ReturnType<typeof openSocket>;
    const opened = await logged(() => {
      socket = openSocket(f.service);
      f.service.message(socket.ws, hello({ code }));
    });
    const generation = socket.ws.data.connection!.generation;
    const lines = await logged(() =>
      f.service.message(socket.ws, '{"kind":"result","id":'),
    );
    expect(socket.closed()).toBe(true);
    // 4003 with refused makes the extension stop until the member pairs again.
    expect(socket.code()).toBe(1008);
    expect(socket.messages.some((m) => m.kind === "refused")).toBe(false);
    expect(f.store.paired("member")).toBe(true);
    expect(opened.find((l) => l.reason === "connection_opened")).toMatchObject({
      generation,
      auth: "code",
    });
    expect(lines.find((l) => l.reason === "connection_ended")).toMatchObject({
      generation,
      cause: "bad_message",
      bytes: 22,
    });
    // The extension reconnects with its credential.
    const credential = socket.messages.find((m) => m.kind === "paired")!
      .credential as string;
    const again = openSocket(f.service);
    const reopened = await logged(() =>
      f.service.message(again.ws, hello({ credential })),
    );
    expect(again.ws.data.connection).toBeDefined();
    expect(
      reopened.find((l) => l.reason === "connection_opened"),
    ).toMatchObject({ auth: "credential" });
  } finally {
    f.done();
  }
});

test("any message from the extension keeps the connection alive; silence ends it with a logged cause", async () => {
  const f = serviceFixture("browser-heartbeat-");
  const start = Date.now();
  setSystemTime(new Date(start));
  try {
    const socket = openSocket(f.service);
    f.service.message(socket.ws, hello({ code: f.store.pair("member").code }));
    const generation = socket.ws.data.connection!.generation;
    // Results and events, but no pong, for 40 s.
    setSystemTime(new Date(start + 40_000));
    f.service.message(
      socket.ws,
      JSON.stringify({ kind: "agents", generation }),
    );
    setSystemTime(new Date(start + 60_000));
    f.service.heartbeat(socket.ws);
    expect(socket.closed()).toBe(false);
    // Then nothing for 46 s.
    setSystemTime(new Date(start + 86_000));
    const lines = await logged(() => f.service.heartbeat(socket.ws));
    expect(socket.closed()).toBe(true);
    const ended = lines.find((l) => l.reason === "connection_ended");
    expect(ended).toMatchObject({ generation, cause: "pong_overdue" });
    expect(ended!.msSinceLastMessage).toBe(46_000);
  } finally {
    setSystemTime();
    f.done();
  }
});

test("a socket that closes logs its code and reason", async () => {
  const f = serviceFixture("browser-socket-closed-");
  try {
    const socket = openSocket(f.service);
    f.service.message(socket.ws, hello({ code: f.store.pair("member").code }));
    const generation = socket.ws.data.connection!.generation;
    // Bun closes a frame over its payload limit with 1009 itself.
    const lines = await logged(() =>
      f.service.close(socket.ws, 1009, "Message too big"),
    );
    expect(lines.find((l) => l.reason === "connection_ended")).toMatchObject({
      generation,
      cause: "socket_closed",
      code: 1009,
    });
  } finally {
    f.done();
  }
});

// Task e95cef18: after a network change the extension reconnects before the
// office sees the old socket close. That hello replaces the old connection:
// a refusal would make the extension stop until the member pairs again.
test("a hello for a live credential replaces its connection, and the old ON offer can resume", async () => {
  const f = serviceFixture("browser-replace-");
  try {
    const h = await twoTabs(f.service, f.store.pair("member").code);
    const [one] = h.tabs;
    const credential = h.socket.messages.find((m) => m.kind === "paired")!
      .credential as string;
    const hash = h.socket.ws.data.credentialHash!;
    const handle = f.service.bridge.targets(undefined, one.agent)[0].target;
    // Precondition: the first connection is live with the agent's ON tab.
    expect(f.service.bridge.forCredentialHash(hash)).toBe(h.connection);
    expect(h.connection.offered(one.agent)).toBe(one.assignment);
    expect(f.service.bridge.offline(handle, one.agent)).toBeUndefined();

    // Another extension origin with the same credential is refused and does
    // not touch the live connection.
    const foreign = openSocket(
      f.service,
      "chrome-extension://" + "b".repeat(32),
    );
    f.service.message(foreign.ws, hello({ credential }));
    expect(foreign.messages.map((m) => m.kind)).toEqual(["refused"]);
    expect(h.socket.closed()).toBe(false);
    expect(f.service.bridge.forCredentialHash(hash)).toBe(h.connection);

    const again = openSocket(f.service);
    const lines = await logged(() =>
      f.service.message(again.ws, hello({ credential })),
    );
    const replacement = again.ws.data.connection;
    expect(replacement).toBeDefined();
    expect(replacement).not.toBe(h.connection);
    expect(again.messages.map((m) => m.kind)).toContain("ready");
    expect(again.messages.some((m) => m.kind === "refused")).toBe(false);
    expect(again.closed()).toBe(false);
    expect(f.service.bridge.forCredentialHash(hash)).toBe(replacement);
    expect(f.service.bridge.connections("member")).toHaveLength(1);
    expect(f.store.paired("member")).toBe(true);
    // The old socket is closed as a loss the extension reconnects after: no
    // refused message and no 4003.
    expect(h.socket.closed()).toBe(true);
    expect(h.socket.code()).not.toBe(4003);
    expect(h.socket.messages.some((m) => m.kind === "refused")).toBe(false);
    expect(
      lines.some(
        (l) =>
          l.reason === "connection_ended" &&
          l.generation === h.connection.generation,
      ),
    ).toBe(true);
    // The old grant ended, and its offer waits to come back with its target.
    expect(one.client.closed).toBe(true);
    expect(f.service.bridge.offline(handle, one.agent)).toBeDefined();

    // The extension sends the ON offer again on the new connection.
    const generation = replacement!.generation;
    const send = (message: Fields) =>
      f.service.message(again.ws, JSON.stringify({ generation, ...message }));
    const before = again.messages.length;
    send({
      kind: "offer",
      durationMinutes: 0,
      assignment: one.assignment,
      scope: { kind: "agent", agentId: one.agent },
      expiresAt: null,
      offerOrigin: "https://a.test",
    });
    const attach = again.messages
      .slice(before)
      .find((m) => m.kind === "command" && m.assignment === one.assignment);
    expect(attach).toBeDefined();
    send({
      kind: "result",
      id: attach!.id,
      result: {
        targetInfo: { targetId: "tab-1", type: "page", url: "https://a.test/" },
      },
    });
    await Promise.resolve();
    expect(replacement!.offered(one.agent)).toBe(one.assignment);
    expect(
      f.service.bridge.targets(undefined, one.agent).map((t) => t.target),
    ).toEqual([handle]);
    expect(f.service.bridge.offline(handle, one.agent)).toBeUndefined();
    // The old socket's late events do not end the new connection.
    f.service.heartbeat(h.socket.ws);
    f.service.close(h.socket.ws, 1006);
    expect(f.service.bridge.forCredentialHash(hash)).toBe(replacement);
    expect(again.closed()).toBe(false);
  } finally {
    f.done();
  }
});

// Task 3f42f02e: a Chrome that pairs again sends the credential it held.
test("a hello that pairs again renews its browser, and the old credential's open socket ends as a loss", async () => {
  const f = serviceFixture("browser-pair-again-");
  const pairs = () =>
    officeAuditStore()
      .list({ actorId: "m" })
      .items.filter((e) => e.operation === "browserExtension.pair");
  try {
    const pair = (name: string, fields: Fields = {}) => {
      const socket = openSocket(f.service);
      f.service.message(
        socket.ws,
        hello({ code: f.store.pair("m", name).code, ...fields }),
      );
      return {
        ...socket,
        credential: socket.messages.find((m) => m.kind === "paired")!
          .credential as string,
      };
    };
    const old = pair("Laptop");
    const desk = pair("Desk");
    const [row] = f.service.status("m").browsers;
    const audited = pairs().length;
    let again!: ReturnType<typeof pair>;
    const lines = await logged(() => {
      again = pair("Laptop", { previous: old.credential });
    });
    expect(again.messages.map((m) => m.kind).slice(0, 2)).toEqual([
      "paired",
      "ready",
    ]);
    expect(
      f.service.status("m").browsers.map((b) => [b.id, b.name, b.online]),
    ).toEqual([
      [row.id, "Laptop", true],
      [f.store.browsers("m")[1].id, "Desk", true],
    ]);
    // A refusal here could make the extension block the new pairing.
    expect(old.codes[0]).toBe(1000);
    expect(old.messages.some((m) => m.kind === "refused")).toBe(false);
    expect(lines.filter((l) => l.reason === "connection_ended")).toMatchObject([
      { cause: "replaced" },
    ]);
    expect([again.closed(), desk.closed()]).toEqual([false, false]);
    expect(pairs()).toHaveLength(audited + 1);
    expect(pairs().filter((e) => e.targets.includes(row.id))).toHaveLength(2);
    // The old credential is no longer paired.
    const ghost = openSocket(f.service);
    f.service.message(ghost.ws, hello({ credential: old.credential }));
    expect(ghost.messages.map((m) => m.kind)).toEqual(["refused"]);
  } finally {
    f.done();
  }
});

// Task 3f42f02e: refused and 4003 stop the extension until the member pairs
// again, so a fault of the office itself must not send them.
test("an office fault after a good code or credential ends the socket with a code the extension recovers from", async () => {
  let fault: "paired" | "agents" | undefined;
  const fail = (at: typeof fault) => {
    if (fault === at) throw new Error("office fault");
  };
  const f = serviceFixture("browser-hello-fault-", {
    paired: () => fail("paired"),
    memberName: () => "Member",
    agentName: () => "Agent",
    agents: () => {
      fail("agents");
      return [];
    },
  });
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const faulted = (at: typeof fault, fields: Fields) => {
      fault = at;
      warn.mockClear();
      const socket = openSocket(f.service);
      f.service.message(socket.ws, hello(fields));
      fault = undefined;
      expect([at, socket.codes[0]]).toEqual([at, 1008]);
      expect(socket.messages.some((m) => m.kind === "refused")).toBe(false);
      const warned = warn.mock.calls.map((call) => call.join(" "));
      expect(warned).toHaveLength(1);
      expect(warned[0]).toContain("hello_error");
      expect(warned[0]).toContain("office fault");
      return socket;
    };
    // The credential reaches the extension before anything that can fail, so
    // each of them can connect with it afterwards.
    for (const at of ["paired", "agents"] as const) {
      const credential = faulted(at, {
        code: f.store.pair("m").code,
      }).messages.find((m) => m.kind === "paired")?.credential as string;
      expect(credential).toBeDefined();
      faulted("agents", { credential });
      const back = openSocket(f.service);
      f.service.message(back.ws, hello({ credential }));
      expect(back.ws.data.connection).toBeDefined();
      expect(back.closed()).toBe(false);
    }
    // A good code whose pairing the office cannot save is no bad code.
    const paired = f.store.browsers("m").length;
    const { code } = f.store.pair("m");
    const mend = f.failWrites();
    warn.mockClear();
    const unsaved = openSocket(f.service);
    f.service.message(unsaved.ws, hello({ code }));
    mend();
    expect(unsaved.codes[0]).toBe(1008);
    expect(unsaved.messages).toEqual([]);
    expect(warn.mock.calls.join(" ")).toContain("hello_error");
    expect(f.store.browsers("m")).toHaveLength(paired);
  } finally {
    warn.mockRestore();
    f.done();
  }
});

test("a refused hello is terminal and logs only which check failed, once a minute for each check", async () => {
  let exists = true;
  const f = serviceFixture("browser-refused-hello-", {
    memberExists: () => exists,
  });
  const start = Date.now();
  setSystemTime(new Date(start));
  try {
    const paired = openSocket(f.service);
    f.service.message(paired.ws, hello({ code: f.store.pair("m").code }));
    const credential = paired.messages.find((m) => m.kind === "paired")!
      .credential as string;
    f.service.close(paired.ws);
    const wrong = "A".repeat(43);
    const refusals: [string, Fields, string?][] = [
      ["version", { version: 3, credential }],
      ["origin", { credential }, "https://evil.test"],
      ["package", { credential, package: "evil-text" }],
      ["code", { code: wrong }],
      ["credential", { credential: wrong }],
      // The credential is still in the store, but its member is gone.
      ["member", { credential }],
    ];
    const refuse = (list: typeof refusals) =>
      logged(() => {
        for (const [check, fields, from] of list) {
          exists = check !== "member";
          const socket = openSocket(f.service, from);
          f.service.message(socket.ws, hello(fields));
          expect([check, socket.code()]).toEqual([check, 4003]);
          expect(socket.messages.map((m) => m.kind)).toEqual(["refused"]);
        }
      });
    const checks = (lines: Fields[]) =>
      lines.filter((l) => l.reason === "hello_refused").map((l) => l.check);
    const all = refusals.map(([check]) => check);
    const lines = await refuse(refusals);
    expect(checks(lines)).toEqual(all);
    for (const text of [credential, wrong, "evil"])
      expect(JSON.stringify(lines)).not.toContain(text);
    setSystemTime(new Date(start + 59_000));
    expect(checks(await refuse(refusals))).toEqual([]);
    setSystemTime(new Date(start + 61_000));
    expect(checks(await refuse([...refusals, ...refusals]))).toEqual(all);
  } finally {
    setSystemTime();
    f.done();
  }
});

// Task c7917a93: every agent update re-checks the extension connections. A
// synchronous burst of updates (one usage reading reaches every agent of the
// account) costs one revalidate, and it runs in a microtask: before any timer
// or socket message, so an access cut lands as early as it did when each
// update revalidated at once.
test("revalidateSoon: a synchronous burst gives one revalidate, in a microtask, and one during it gives another", async () => {
  const dir = mkdtempSync(join(tmpdir(), "browser-service-"));
  const store = new BrowserExtensionStore(join(dir, "connections.json"));
  const service = new BrowserExtensionService(store, {
    memberExists: () => true,
    mayUse: () => true,
  });
  let calls = 0;
  let again = false;
  const real = service.revalidate.bind(service);
  const spy = spyOn(service, "revalidate").mockImplementation(() => {
    calls++;
    if (again) {
      again = false;
      service.revalidateSoon();
    }
    real();
  });
  try {
    // A timer queued before the burst runs after its revalidate.
    let atTimer = -1;
    const timer = new Promise<void>((resolve) =>
      setTimeout(() => {
        atTimer = calls;
        resolve();
      }, 0),
    );
    for (let i = 0; i < 50; i++) service.revalidateSoon();
    expect(calls).toBe(0);
    await Promise.resolve();
    expect(calls).toBe(1);
    await timer;
    expect(atTimer).toBe(1);
    // A revalidateSoon during the revalidate is not lost.
    again = true;
    service.revalidateSoon();
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toBe(3);
    // Nothing more is queued.
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(3);
  } finally {
    spy.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});

// The queued revalidate runs in a microtask, where nothing above it catches:
// Bun ends the process on an exception there. A revalidate that throws (a
// store write that fails, a policy read that throws) must not stop the
// office, and the next burst still revalidates.
test("revalidateSoon: a revalidate that throws does not escape the microtask, and the next burst revalidates", async () => {
  const dir = mkdtempSync(join(tmpdir(), "browser-service-"));
  const store = new BrowserExtensionStore(join(dir, "connections.json"));
  const service = new BrowserExtensionService(store, {
    memberExists: () => true,
    mayUse: () => true,
  });
  let calls = 0;
  const spy = spyOn(service, "revalidate").mockImplementation(() => {
    calls++;
    if (calls === 1) throw new Error("store write failed");
  });
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const error = spyOn(console, "error").mockImplementation(() => {});
  try {
    service.revalidateSoon();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(1);
    service.revalidateSoon();
    await Promise.resolve();
    expect(calls).toBe(2);
  } finally {
    spy.mockRestore();
    warn.mockRestore();
    error.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});
