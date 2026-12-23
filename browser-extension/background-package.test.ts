// The extension's own package: its version and install type in the hello, and
// updates from the office.

import { beforeAll, test, expect } from "bun:test";
import {
  BROWSER_EXTENSION_PROTOCOL,
  CHROME_WEB_STORE_URL,
  EXTENSION_MIN_PROTOCOL,
  type Fields,
} from "../shared/browser-extension-protocol";
import {
  buildWorker,
  harness,
  listed,
  offers,
  settle,
} from "./background-fixture.ts";

beforeAll(buildWorker);

// Task 825bb286: the hello reports this extension's package, and the popup
// learns when the office has a newer one.
test("the hello reports the extension's package; a newer office package offers an update", async () => {
  // Not the real manifest version, so a hard-coded one fails.
  const fresh = await harness(true, true, {
    extensionVersion: "0.4.3",
    officePackage: "0.4.10",
  });
  // An office takes the hello in the minimum protocol; maxVersion tells a
  // newer office the highest one this extension speaks.
  expect(fresh.socket.sent[0]).toMatchObject({
    kind: "hello",
    version: EXTENSION_MIN_PROTOCOL,
    maxVersion: BROWSER_EXTENSION_PROTOCOL,
    package: "0.4.3",
  });
  // Precondition: ready was accepted.
  expect((await fresh.ui({ action: "state" })).state).toBe("connected");
  expect((await fresh.ui({ action: "state" })).update).toEqual({
    latest: "0.4.10",
  });
  for (const officePackage of ["0.4.3", "0.4.2", undefined]) {
    const h = await harness(true, true, {
      extensionVersion: "0.4.3",
      officePackage,
    });
    const state = await h.ui({ action: "state" });
    expect(state.state).toBe("connected");
    expect(state.update).toBeUndefined();
  }
});

// What a v2026.9.22 office takes from the extension after the hello, from
// git show v2026.9.22:server/browser-extension-bridge.ts and
// browser-extension-service.ts. Any other frame closes the connection there,
// and an invalid one refuses it.
const OLDEST_OFFICE_KINDS = [
  "offer",
  "agents",
  "result",
  "event",
  "pong",
  "unpair",
];
const oldestOfficeTakesOffer = (offer: Fields) => {
  const scope = offer.scope as Fields;
  return (
    typeof offer.assignment === "string" &&
    /^[a-f0-9-]{36}$/.test(offer.assignment) &&
    ((scope?.kind === "all" && Object.keys(scope).length === 1) ||
      (scope?.kind === "agent" &&
        typeof scope.agentId === "string" &&
        Object.keys(scope).length === 2)) &&
    [0, 15, 60, 240].includes(offer.durationMinutes as number)
  );
};

test("the newest extension offers a tab to a v2026.9.22 office and runs an action in it", async () => {
  const h = await harness(false, true, { oldestOffice: true });
  expect((await h.ui({ action: "state" })).state).toBe("connected");
  const { result, assignment } = await h.startOffer();
  const offer = offers(h.socket).at(-1)!;
  expect(oldestOfficeTakesOffer(offer)).toBe(true);
  h.command(1, "attach");
  await settle();
  const attached = h.socket.sent.findLast(
    (m) => m.kind === "result" && m.id === 1,
  )!;
  expect(attached.error).toBeUndefined();
  expect((attached.result as Fields).targetInfo).toMatchObject({
    type: "page",
    url: "https://example.com/",
  });
  // The v2026.9.22 frames: no offerOrigin, and metadata assignments carry
  // no agent for an all-agents scope.
  h.socket.receive({
    kind: "offered",
    generation: "generation-1",
    assignment,
    scope: offer.scope,
    durationMinutes: offer.durationMinutes,
    expiresAt: null,
  });
  await settle();
  expect((await result).error).toBeUndefined();
  h.socket.receive({
    kind: "metadata",
    generation: "generation-1",
    member: { id: "m", name: "Member" },
    agents: [{ id: "a", name: "Agent" }],
    assignments: [
      {
        id: assignment,
        scope: offer.scope,
        durationMinutes: offer.durationMinutes,
        expiresAt: null,
      },
    ],
  });
  await settle();
  expect(await listed(h)).toEqual([{ id: assignment, phase: "on" }]);
  h.command(2, "cdp", {
    method: "Runtime.evaluate",
    params: { expression: "1" },
  });
  await settle();
  expect(h.calls).toContain("Runtime.evaluate");
  const answer = h.socket.sent.findLast(
    (m) => m.kind === "result" && m.id === 2,
  )!;
  expect(answer.error).toBeUndefined();
  // The old office's heartbeat.
  h.socket.receive({ kind: "ping", generation: "generation-1" });
  await settle();
  expect(h.socket.sent.at(-1)).toEqual({
    kind: "pong",
    generation: "generation-1",
  });
  // Every frame after the hello is one the old office takes, in its
  // generation.
  const after = h.socket.sent.slice(1);
  expect(
    after
      .map((m) => m.kind)
      .filter((k) => !OLDEST_OFFICE_KINDS.includes(k as string)),
  ).toEqual([]);
  expect(after.filter((m) => m.generation !== "generation-1")).toEqual([]);
  expect(h.socket.readyState).toBe(1);
});

// Task 328ef745: the hello tells the office whether Chrome updates this
// extension, so the office does not ask the member to update it by hand.
test("the hello says install store exactly when Chrome updates the extension, also when getSelf answers late", async () => {
  for (const [installType, slowSelf, store] of [
    ["normal", false, true],
    ["admin", false, true],
    ["normal", true, true],
    ["development", false, false],
    ["development", true, false],
    ["reject", false, false],
  ] as const) {
    const h = await harness(true, true, { installType, slowSelf });
    const hello = h.socket.sent[0];
    // Precondition: the first frame is the hello, and ready was accepted.
    expect(hello.kind).toBe("hello");
    const state = await h.ui({ action: "state" });
    expect(state.state).toBe("connected");
    expect([installType, slowSelf, hello.install]).toEqual([
      installType,
      slowSelf,
      store ? "store" : undefined,
    ]);
    expect([installType, slowSelf, state.store === true]).toEqual([
      installType,
      slowSelf,
      store,
    ]);
  }
});

const LISTING =
  "https://chromewebstore.google.com/detail/isomux-browser/abcdefghijklmnopabcdefghijklmnop";
test("the popup state takes the office's store URL only when it is a store listing; any other value is ignored, not refused", async () => {
  const valid = await harness(true, true, { ready: { storeUrl: LISTING } });
  const state = await valid.ui({ action: "state" });
  expect(state.state).toBe("connected");
  expect(state.storeUrl).toBe(LISTING);
  for (const storeUrl of [
    LISTING.replace("https:", "http:"),
    LISTING.replace(
      "chromewebstore.google.com",
      "chromewebstore.google.com.evil.example",
    ),
    "https://evil.example/detail/x",
    5,
    undefined,
  ]) {
    const h = await harness(true, true, { ready: { storeUrl } });
    const s = await h.ui({ action: "state" });
    expect(s.state).toBe("connected");
    expect(h.socket.readyState).toBe(1);
    // Without a valid one, only the built-in listing (none today).
    expect([storeUrl, s.storeUrl]).toEqual([
      storeUrl,
      CHROME_WEB_STORE_URL ?? undefined,
    ]);
  }
});

// Task 2f43d351: while the office has a newer package, the extension reports
// newer files on disk, so the member can reload it from the office.
const filesSent = (socket: { sent: Fields[] }) =>
  socket.sent.filter((m) => m.kind === "files");
const ping = async (
  socket: { receive(m: Fields): void },
  generation: string,
) => {
  socket.receive({ kind: "ping", generation });
  for (let i = 0; i < 10; i++) await settle();
};
test("the extension reports newer files on disk once per version and connection", async () => {
  const h = await harness(true, true, {
    extensionVersion: "0.6.0",
    officePackage: "0.7.0",
    reload: true,
    disk: "0.6.0",
  });
  await ping(h.socket, "generation-1");
  // Precondition: the disk was read; it has no newer files yet.
  expect(h.diskReads()).toBeGreaterThan(0);
  expect(filesSent(h.socket)).toEqual([]);
  h.setDisk("0.7.0");
  await ping(h.socket, "generation-1");
  await ping(h.socket, "generation-1");
  expect(filesSent(h.socket)).toEqual([
    { kind: "files", generation: "generation-1", package: "0.7.0" },
  ]);
  h.setDisk("0.7.1");
  await ping(h.socket, "generation-1");
  expect(filesSent(h.socket).map((m) => m.package)).toEqual(["0.7.0", "0.7.1"]);
  expect(h.reloads()).toBe(0);
  // A new connection reports them again, from ready.
  const next = await h.reconnect();
  next.onopen?.();
  next.receive({
    kind: "ready",
    version: 4,
    generation: "generation-2",
    debuggerRecovery: true,
    package: "0.7.0",
    reload: true,
  });
  for (let i = 0; i < 10; i++) await settle();
  expect(filesSent(next)).toEqual([
    { kind: "files", generation: "generation-2", package: "0.7.1" },
  ]);
});

test("the extension reports no files when the office does not want them or the disk has none newer", async () => {
  const cases: Array<{
    name: string;
    officePackage: string;
    reload: boolean;
    disk: string;
    reads: boolean;
  }> = [
    // An office without the reload flag would refuse the message.
    {
      name: "no reload flag",
      officePackage: "0.7.0",
      reload: false,
      disk: "0.7.0",
      reads: false,
    },
    // Up to date with the office: no read every ping.
    {
      name: "office not newer",
      officePackage: "0.6.0",
      reload: true,
      disk: "0.7.0",
      reads: false,
    },
    {
      name: "read fails",
      officePackage: "0.7.0",
      reload: true,
      disk: "fail",
      reads: true,
    },
    {
      name: "not JSON",
      officePackage: "0.7.0",
      reload: true,
      disk: "bad",
      reads: true,
    },
    // Five parts: Chrome refuses it, though it compares newer.
    {
      name: "invalid version",
      officePackage: "0.7.0",
      reload: true,
      disk: "1.0.0.0.0",
      reads: true,
    },
    {
      name: "older on disk",
      officePackage: "0.7.0",
      reload: true,
      disk: "0.5.9",
      reads: true,
    },
  ];
  for (const c of cases) {
    const h = await harness(true, true, {
      extensionVersion: "0.6.0",
      officePackage: c.officePackage,
      reload: c.reload,
      disk: c.disk,
    });
    await ping(h.socket, "generation-1");
    await ping(h.socket, "generation-1");
    expect({ name: c.name, read: h.diskReads() > 0 }).toEqual({
      name: c.name,
      read: c.reads,
    });
    expect({ name: c.name, files: filesSent(h.socket) }).toEqual({
      name: c.name,
      files: [],
    });
    // The connection stays.
    expect((await h.ui({ action: "state" })).state).toBe("connected");
    expect(h.sockets.length).toBe(1);
  }
});

test("a reload from the office reloads the extension only while newer files are on disk", async () => {
  const h = await harness(true, true, {
    extensionVersion: "0.6.0",
    officePackage: "0.7.0",
    reload: true,
    disk: "0.7.0",
  });
  await ping(h.socket, "generation-1");
  // Precondition: the newer files were reported.
  expect(filesSent(h.socket)).toHaveLength(1);
  const reload = async (generation: string) => {
    h.socket.receive({ kind: "reload", generation });
    for (let i = 0; i < 10; i++) await settle();
  };
  // The member put the running version back before the click arrived.
  h.setDisk("0.6.0");
  await reload("generation-1");
  expect(h.reloads()).toBe(0);
  h.setDisk("fail");
  await reload("generation-1");
  expect(h.reloads()).toBe(0);
  h.setDisk("0.7.0");
  await reload("generation-0");
  expect(h.reloads()).toBe(0);
  await reload("generation-1");
  expect(h.reloads()).toBe(1);
});
