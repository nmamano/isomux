// The WebSocket relay's lifecycle, caps and refusals, driven directly (slice 6b).
//
// app-ws-relay.test.ts proves the chain works through the real office. This file
// proves the things that cannot be provoked from outside it: a cap that refuses
// on the third socket rather than the sixty-fifth, a revalidation timer that
// fires in milliseconds rather than half a minute, a browser that stops reading,
// and terminal signals arriving in the same tick.
//
// It still runs against a REAL office and a REAL app - the registry, the app
// session, the supervisor and the upstream socket are all genuine - and reaches
// inside at exactly one seam: the upgrade thunk hands back the relay object, so
// a test can play the part Bun would play. The alternative was faking the
// upstream, which would have tested the fake.

import { describe, it, expect, afterEach, beforeAll, spyOn } from "bun:test";
import type { ServerWebSocket } from "bun";
import {
  anOfficeWithAnApp,
  appHost,
  signIn,
  registerApp,
  grantMemberAppRoom,
  startFlatOffice,
} from "./app-host-test-kit.ts";
import type { TestServer } from "./harness.ts";
import { appRegistry } from "../app-registry.ts";
import { createHash } from "crypto";
import { APP_COOKIE_NAME, originAllowed } from "../app-auth.ts";
import {
  APP_BUSY_BODY,
  APP_UNREACHABLE_BODY,
  APP_WS_UPGRADE_FAILED_BODY,
  AUTH_REQUIRED_BODY,
} from "../app-host-responses.ts";
import {
  appRegistrationKey,
  closeStrangers,
  recheckOpenAppConnections,
  retireAppRegistration,
  _testResetAppLifecycles,
  _testSetAppAccessRecheckMs,
} from "../app-lifecycle.ts";
import type { PublicDoor } from "../app-public.ts";
import {
  STRANGER_WS_PER_APP,
  _testResetStrangerLimits,
  _testStrangersInFlight,
  takeStrangerPlace,
} from "../stranger-limits.ts";
import { dialAppUpstream } from "../app-ws-upstream.ts";
import {
  AppWsRelay,
  APP_WS_MAX_PROTOCOL_HEADER_BYTES,
  parseOfferedProtocols,
  relayWsToApp,
  _testResetWsRelay,
  _testWsSocketsOpen,
  type AppRelayWsData,
} from "../app-ws-relay.ts";

// The first boot of a process loads what every later one shares, and on a busy
// box that alone took the first case's 5 s.
beforeAll(async () => {
  await (await startFlatOffice(() => {})).stop();
}, 30_000);

let server: TestServer | null = null;
const stoppers: Array<() => void> = [];
afterEach(async () => {
  while (stoppers.length > 0) stoppers.pop()!();
  await server?.stop();
  server = null;
  // DRAIN BEFORE RESETTING, in that order. Stopping the office and the app kills
  // the upstream sockets, and each of those releases its permit on a later turn;
  // resetting the counters first would let those releases land afterwards and
  // drive the count negative, so the next test's cap would be wrong instead of
  // this one's teardown being wrong.
  await Bun.sleep(50);
  _testResetWsRelay();
  _testResetAppLifecycles();
  _testResetStrangerLimits();
});

// A stand-in for Bun's server socket, which is what the office would supply.
// Records everything the relay does to it, and lets a test dictate the two
// answers that drive the backpressure policy: what send() returns and what
// getBufferedAmount() reports.
interface FakeWs {
  ws: ServerWebSocket<AppRelayWsData>;
  sent: Array<string | Buffer>;
  closes: Array<{ code: number; reason: string }>;
  terminated: number;
  sendReturns: number | null;
  buffered: number;
}

function fakeWs(): FakeWs {
  const state: FakeWs = {
    sent: [],
    closes: [],
    terminated: 0,
    sendReturns: null,
    buffered: 0,
    ws: null as unknown as ServerWebSocket<AppRelayWsData>,
  };
  state.ws = {
    send(data: string | Buffer) {
      state.sent.push(data);
      if (state.sendReturns !== null) return state.sendReturns;
      return typeof data === "string" ? Buffer.byteLength(data) : data.length;
    },
    getBufferedAmount() {
      return state.buffered;
    },
    close(code: number, reason: string) {
      state.closes.push({ code, reason });
    },
    terminate() {
      state.terminated++;
    },
  } as unknown as ServerWebSocket<AppRelayWsData>;
  return state;
}

// A real WebSocket app on the port the registry allocated, RECORDING THE CLOSES
// IT SEES. That recording is the point: a relay-diagnosed fault has to reach both
// ends with the same code, and a test that only watches the browser leg passes
// while the app is being told something else entirely - which is exactly the
// defect this file used to hide.
function startApp(name: string): {
  closes: Array<{ code: number; reason: string }>;
} {
  const record = appRegistry.get(name);
  if (!record) throw new Error(`no registered app ${name}`);
  const closes: Array<{ code: number; reason: string }> = [];
  const srv = Bun.serve({
    port: record.port,
    hostname: "127.0.0.1",
    fetch(req, s) {
      if (s.upgrade(req)) return;
      return new Response("no");
    },
    websocket: {
      message(ws, m) {
        ws.send(m);
      },
      close(_ws, code, reason) {
        closes.push({ code, reason });
      },
    },
  });
  stoppers.push(() => void srv.stop(true));
  return { closes };
}

// An app that speaks the handshake by hand and then answers NOTHING - no echo of
// a close, no frames. It exists to hold the app leg physically open after the
// office has initiated a close, which is the window the socket cap has to keep
// counting through. A Bun app cannot do this: it answers a close immediately.
function startSilentApp(
  name: string,
  opts: { closeOnConnect?: boolean; greeting?: string } = {},
): void {
  const record = appRegistry.get(name);
  if (!record) throw new Error(`no registered app ${name}`);
  const srv = Bun.listen<undefined>({
    hostname: "127.0.0.1",
    port: record.port,
    socket: {
      data(socket, chunk) {
        const head = Buffer.from(chunk).toString("latin1");
        if (!head.startsWith("GET ")) return; // ignore frames entirely
        const key = /sec-websocket-key:\s*(\S+)/i.exec(head)?.[1] ?? "";
        const accept = createHash("sha1")
          .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
          .digest("base64");
        const parts: Buffer[] = [
          Buffer.from(
            `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
            "latin1",
          ),
        ];
        if (opts.greeting !== undefined) {
          const text = Buffer.from(opts.greeting, "utf8");
          parts.push(Buffer.from([0x81, text.length]), text);
        }
        if (opts.closeOnConnect) {
          const payload = Buffer.concat([
            Buffer.from([0x0f, 0xa1]), // 4001
            Buffer.from("app done", "utf8"),
          ]);
          parts.push(
            Buffer.concat([Buffer.from([0x88, payload.length]), payload]),
          );
        }
        socket.write(Buffer.concat(parts));
      },
    },
  });
  stoppers.push(() => srv.stop(true));
}

interface Opened {
  relay: AppWsRelay;
  browser: FakeWs;
}

// One relayed socket, opened the way production opens it (through
// relayWsToApp), with the browser leg played by a fake. `seams` are the same
// test-only overrides the HTTP relay has.
async function open(
  srv: TestServer,
  name: string,
  cookie: string,
  seams: Parameters<typeof relayWsToApp>[1] extends infer T
    ? Partial<Omit<T, "app" | "host" | "apps" | "supervisor" | "upgrade">>
    : never = {},
): Promise<{ ok: true; opened: Opened } | { ok: false; response: Response }> {
  const app = appRegistry.get(name);
  if (!app) throw new Error(`no registered app ${name}`);
  const host = appHost(app.hostLabel);
  const req = new Request(`http://${host}/socket`, {
    headers: {
      Host: host,
      Upgrade: "websocket",
      Connection: "Upgrade",
      Cookie: `${APP_COOKIE_NAME}=${cookie}`,
    },
  });
  let captured: AppWsRelay | null = null;
  const response = await relayWsToApp(req, {
    app,
    host,
    apps: appRegistry.list(),
    supervisor: srv.appSupervisor,
    canAccess: () => true,
    memberName: () => "Member",
    proxySecret: () => `proxy-secret-${app.name}`,
    upgrade: (_req, data) => {
      captured = data.relay;
      return true;
    },
    ...seams,
  });
  if (response !== undefined) return { ok: false, response };
  if (captured === null) throw new Error("upgrade was never called");
  const browser = fakeWs();
  (captured as AppWsRelay).attachBrowser(browser.ws);
  return { ok: true, opened: { relay: captured, browser } };
}

async function office(name = "hello") {
  const rig = await anOfficeWithAnApp((srv) => {
    server = srv;
  }, name);
  const app = startApp(name);
  const cookie = await signIn(rig.srv, rig.label, rig.rawSessionId);
  return { ...rig, cookie, app };
}

async function until(cond: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("condition never became true");
    await Bun.sleep(5);
  }
}

describe("app-ws relay: the socket caps", () => {
  it("closes an open socket once its room-derived access is revoked, and leaves a healthy one alone", async () => {
    const { srv, cookie } = await office();
    let allowed = true;
    const result = await open(srv, "hello", cookie, {
      canAccess: () => allowed,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { relay, browser } = result.opened;
    // A recheck of a socket that is still allowed changes nothing: it stays
    // open and keeps relaying. The office runs this on every session and access
    // change, so a recheck that closed healthy sockets would cut every app
    // socket in the office on any member's room edit.
    recheckOpenAppConnections();
    relay.onUpstreamMessage({ kind: "text", text: "still here" });
    expect({ closes: browser.closes, sent: browser.sent }).toEqual({
      closes: [],
      sent: ["still here"],
    });
    // The same call, with access gone, closes it.
    allowed = false;
    recheckOpenAppConnections();
    expect(browser.closes).toEqual([{ code: 1008, reason: "session ended" }]);
  });

  it("rechecks on its own timer, with no office event to prompt it", async () => {
    // An idle socket is otherwise immortal: nothing else asks whether it may
    // still exist when the revocation fires no event (an expiry, say).
    _testSetAppAccessRecheckMs(20);
    const { srv, cookie } = await office();
    let allowed = true;
    const result = await open(srv, "hello", cookie, {
      canAccess: () => allowed,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    allowed = false;
    await until(() => result.opened.browser.closes.length > 0);
    expect(result.opened.browser.closes).toEqual([
      { code: 1008, reason: "session ended" },
    ]);
  });

  it("stops that timer when the last socket has ended", async () => {
    // A socket that stays on the list is held, and asked, until the restart.
    const period = 20_007;
    _testSetAppAccessRecheckMs(period);
    const started = spyOn(globalThis, "setInterval");
    const stopped = spyOn(globalThis, "clearInterval");
    try {
      const { srv, cookie } = await office();
      const first = await open(srv, "hello", cookie, {});
      const second = await open(srv, "hello", cookie, {});
      if (!first.ok || !second.ok) throw new Error("a socket was refused");
      const timers = started.mock.results.filter(
        (_, i) => started.mock.calls[i]![1] === period,
      );
      expect(timers.length).toBe(1);
      const isStopped = () =>
        stopped.mock.calls.some(([timer]) => timer === timers[0]!.value);
      first.opened.relay.browserClosed(1000, "done");
      expect(isStopped()).toBe(false);
      second.opened.relay.browserClosed(1000, "done");
      expect(isStopped()).toBe(true);
    } finally {
      started.mockRestore();
      stopped.mockRestore();
    }
  });

  it("refuses past the per-app cap and frees the slot when a socket ends", async () => {
    const { srv, cookie } = await office();
    const seams = { maxPerApp: 2, maxTotal: 8 };
    const first = await open(srv, "hello", cookie, seams);
    const second = await open(srv, "hello", cookie, seams);
    expect(first.ok && second.ok).toBe(true);
    expect(_testWsSocketsOpen()).toEqual({ total: 2, perApp: 2 });

    const third = await open(srv, "hello", cookie, seams);
    expect(third.ok).toBe(false);
    if (!third.ok) {
      expect(third.response.status).toBe(429);
      expect(await third.response.text()).toBe(APP_BUSY_BODY);
    }
    // The refusal did not take a slot of its own, which is the accounting bug a
    // cap normally has: it refuses and leaks.
    expect(_testWsSocketsOpen()).toEqual({ total: 2, perApp: 2 });

    if (first.ok) first.opened.relay.browserClosed(1000, "done");
    await until(() => _testWsSocketsOpen().total === 1);
    const fourth = await open(srv, "hello", cookie, seams);
    expect(fourth.ok).toBe(true);
  });

  it("refuses past the office-wide cap across different apps", async () => {
    const { srv, cookie, token } = await office();
    const otherLabel = await registerApp(srv, token, "other");
    startApp("other");
    const otherMember = await srv.seedMember("Two");
    grantMemberAppRoom(srv, otherMember.username);
    const otherCookie = await signIn(srv, otherLabel, otherMember.rawSessionId);
    const seams = { maxPerApp: 8, maxTotal: 2 };
    expect((await open(srv, "hello", cookie, seams)).ok).toBe(true);
    expect((await open(srv, "other", otherCookie, seams)).ok).toBe(true);
    // The pool is office-wide: a third socket is refused even though neither app
    // is anywhere near its own cap.
    const third = await open(srv, "hello", cookie, seams);
    expect(third.ok).toBe(false);
    if (!third.ok) expect(third.response.status).toBe(429);
  });

  // BOTH genuine terminal entry points, injected in the same tick, in both
  // orders of arrival. The earlier version of this test called browserClosed
  // twice and never injected an upstream close at all - so it was named for a
  // race it did not run, and the real upstream close only arrived later as an
  // incidental socket event.
  for (const first of ["upstream", "browser"] as const) {
    it(`releases exactly once when both legs die in the same tick (${first} first)`, async () => {
      const { srv, cookie } = await office();
      const result = await open(srv, "hello", cookie, { maxTotal: 4 });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(_testWsSocketsOpen().total).toBe(1);
      const relay = result.opened.relay;
      const upstreamClose = () =>
        relay.onUpstreamClose({
          code: 1000,
          reason: "app done",
          abnormal: false,
          detail: null,
        });
      const browserClose = () => relay.browserClosed(1006, "");
      if (first === "upstream") {
        upstreamClose();
        browserClose();
      } else {
        browserClose();
        upstreamClose();
      }
      // And a third signal for good measure: a relay that released per signal
      // would go negative here, and the NEXT test's cap would fail instead of
      // this one.
      relay.browserClosed(1000, "again");
      await until(() => _testWsSocketsOpen().total === 0);
      expect(_testWsSocketsOpen()).toEqual({ total: 0, perApp: 0 });
    });
  }
});

describe("app-ws relay: the cap counts SOCKETS, not relay objects", () => {
  // The invariant these three exist for: a permit released when a close is
  // INITIATED would let a replacement take the slot while the old sockets are
  // still physically up, and a repeated fault could then hold more than the
  // ruled 64/32 real sockets under a cap of 64/32. Each case below occupies the
  // only slot, initiates a close, proves a replacement is REFUSED while a leg
  // has not reported, and then frees exactly one slot with the terminal
  // callback.

  it("keeps the slot while the app leg has not ended (relay-diagnosed fault)", async () => {
    const { srv, cookie } = await office();
    // Silent app: it will never answer our close, so the app leg stays up until
    // slice 6a's close-handshake budget expires - a deterministic window.
    while (stoppers.length > 0) stoppers.pop()!();
    startSilentApp("hello");
    const seams = {
      maxPerApp: 1,
      bufferMaxBytes: 4096,
      upstreamLimits: { closeHandshakeMs: 400 },
    };
    const first = await open(srv, "hello", cookie, seams);
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    first.opened.browser.buffered = 4000;
    first.opened.relay.onUpstreamMessage({
      kind: "text",
      text: "x".repeat(200),
    });
    expect(first.opened.browser.closes[0].code).toBe(1011);

    // BOTH legs are still up. The slot is not free, and a replacement is
    // refused rather than admitted alongside two live sockets.
    expect(_testWsSocketsOpen()).toEqual({ total: 1, perApp: 1 });
    const denied = await open(srv, "hello", cookie, seams);
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.response.status).toBe(429);

    // The browser leg reports first: still not free, because the app leg is up.
    first.opened.relay.browserClosed(1011, "browser stopped reading");
    expect(_testWsSocketsOpen().total).toBe(1);
    const stillDenied = await open(srv, "hello", cookie, seams);
    expect(stillDenied.ok).toBe(false);

    // Only when the app leg finally ends does the slot come back - exactly one.
    await until(() => _testWsSocketsOpen().total === 0, 4000);
    const replacement = await open(srv, "hello", cookie, seams);
    expect(replacement.ok).toBe(true);
    expect(_testWsSocketsOpen()).toEqual({ total: 1, perApp: 1 });
  });

  it("keeps the slot while the browser leg has not ended (app closed first, runtime attaches inside upgrade())", async () => {
    // The app closes the moment it connects, so the app leg ends at once and
    // the browser leg is the one still outstanding.
    //
    // The upgrade seam attaches inside the call, because that is what Bun does
    // (measured): `server.upgrade()` runs the socket's `open` handler. With
    // an app that greets and closes before the upgrade, that means attachBrowser
    // flushes the greeting, applies the recorded close and finishes the relay
    // while upgrade() has not yet returned. If the browser leg were marked live
    // only AFTER the call, that finish would see no browser leg, hand the permit
    // back while the browser's close handshake was still live, and set the flag
    // on a leg that no longer had a permit behind it. Attaching here rather than
    // after upgrade() returns makes that ordering deterministic, not a race.
    const { srv, cookie } = await office();
    while (stoppers.length > 0) stoppers.pop()!();
    startSilentApp("hello", { closeOnConnect: true });

    const app = appRegistry.get("hello")!;
    const host = appHost(app.hostLabel);
    const req = new Request(`http://${host}/socket`, {
      headers: {
        Host: host,
        Upgrade: "websocket",
        Connection: "Upgrade",
        Cookie: `${APP_COOKIE_NAME}=${cookie}`,
      },
    });
    const browser = fakeWs();
    let relay: AppWsRelay | null = null;
    const response = await relayWsToApp(req, {
      app,
      host,
      apps: appRegistry.list(),
      supervisor: srv.appSupervisor,
      canAccess: () => true,
      memberName: () => "Member",
      proxySecret: () => `proxy-secret-${app.name}`,
      maxPerApp: 1,
      upgrade: (_r, data) => {
        relay = data.relay;
        // Synchronously, before returning - what Bun does.
        data.relay.attachBrowser(browser.ws);
        return true;
      },
    });
    expect(response).toBeUndefined();
    // The app's own close reached the browser leg...
    expect(browser.closes[0]).toEqual({ code: 4001, reason: "app done" });
    // ...and that leg has NOT reported back, so the slot is still occupied and a
    // replacement is refused.
    expect(_testWsSocketsOpen()).toEqual({ total: 1, perApp: 1 });
    const denied = await open(srv, "hello", cookie, { maxPerApp: 1 });
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.response.status).toBe(429);
    // Only the real close callback frees it, and exactly once.
    (relay as unknown as AppWsRelay).browserClosed(4001, "app done");
    await until(() => _testWsSocketsOpen().total === 0);
    expect(_testWsSocketsOpen()).toEqual({ total: 0, perApp: 0 });
  });

  it("holds nothing when the runtime refuses the upgrade, and nothing when it throws", async () => {
    const { srv, cookie } = await office();
    for (const mode of ["refuse", "throw"] as const) {
      const app = appRegistry.get("hello")!;
      const host = appHost(app.hostLabel);
      const req = new Request(`http://${host}/socket`, {
        headers: {
          Host: host,
          Upgrade: "websocket",
          Connection: "Upgrade",
          Cookie: `${APP_COOKIE_NAME}=${cookie}`,
        },
      });
      const response = await relayWsToApp(req, {
        app,
        host,
        apps: appRegistry.list(),
        supervisor: srv.appSupervisor,
        canAccess: () => true,
        memberName: () => "Member",
        proxySecret: () => `proxy-secret-${app.name}`,
        upgrade: () => {
          if (mode === "throw") throw new Error("runtime seam blew up");
          return false;
        },
      });
      expect(response).toBeDefined();
      expect({
        mode,
        status: response!.status,
        body: await response!.text(),
      }).toEqual({ mode, status: 500, body: APP_WS_UPGRADE_FAILED_BODY });
      // There is no browser leg, so the slot comes back as soon as the app leg
      // ends - and it must come back, including through the throwing seam.
      await until(() => _testWsSocketsOpen().total === 0, 4000);
    }
  });

  it("frees nothing at all while a browser-initiated close is in flight", async () => {
    const { srv, cookie } = await office();
    while (stoppers.length > 0) stoppers.pop()!();
    startSilentApp("hello");
    const seams = { maxPerApp: 1, upstreamLimits: { closeHandshakeMs: 400 } };
    const first = await open(srv, "hello", cookie, seams);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    // The browser hangs up. Its leg is gone, but the app leg is mid-close.
    first.opened.relay.browserClosed(1000, "bye");
    expect(_testWsSocketsOpen().total).toBe(1);
    const denied = await open(srv, "hello", cookie, seams);
    expect(denied.ok ? "admitted" : denied.response.status).toBe(429);
    await until(() => _testWsSocketsOpen().total === 0, 4000);
  });
});

describe("app-ws relay: backpressure on the browser leg", () => {
  it("treats a dropped message as fatal, but not an empty one", async () => {
    const { srv, cookie } = await office();
    const dropped = await open(srv, "hello", cookie, {});
    expect(dropped.ok).toBe(true);
    if (!dropped.ok) return;
    // 0 from send() is Bun saying it DISCARDED the message (measured, past its
    // own backpressure limit). A relay that carries on has a hole in the stream.
    dropped.opened.browser.sendReturns = 0;
    dropped.opened.relay.onUpstreamMessage({ kind: "text", text: "lost" });
    expect(dropped.opened.browser.closes).toEqual([
      { code: 1011, reason: "browser stopped reading" },
    ]);

    const empty = await open(srv, "hello", cookie, {});
    expect(empty.ok).toBe(true);
    if (!empty.ok) return;
    // An EMPTY message also returns 0 and is not a drop. Without the size guard
    // this would kill every connection an app sends an empty frame on.
    empty.opened.browser.sendReturns = 0;
    empty.opened.relay.onUpstreamMessage({ kind: "text", text: "" });
    expect({
      sent: empty.opened.browser.sent,
      closes: empty.opened.browser.closes,
    }).toEqual({ sent: [""], closes: [] });
  });

  it("closes 1011 when the app stops reading, and the ceiling really refuses", async () => {
    const { srv, cookie } = await office();
    const result = await open(srv, "hello", cookie, {
      // A queue too small to hold much: the data ceiling is queueMax minus the
      // control reserve, so a few hundred bytes fill it.
      upstreamLimits: { queueMaxBytes: 2048, controlReserveBytes: 1024 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { relay, browser } = result.opened;
    // BYTE-BUDGETED, and it THROWS if the ceiling never refuses (slice 6a's
    // post-incident pattern): a mutation that removes the cap turns this loop
    // into an unbounded allocator otherwise, and the budget is what makes the
    // failure instant instead of an OOM.
    const chunk = "z".repeat(1000);
    let written = 0;
    while (browser.closes.length === 0) {
      relay.browserMessage(chunk);
      written += chunk.length;
      if (written > 5_000_000) {
        throw new Error("the upstream queue ceiling never refused a write");
      }
    }
    expect(browser.closes[0]).toEqual({
      code: 1011,
      reason: "app stopped reading",
    });
  });
});

describe("app-ws relay: the window before the socket opens", () => {
  // An app that writes its 101 AND a data frame in ONE write, so the frame
  // shares the TCP read that ends the handshake. That is what makes this test
  // deterministic rather than a race: slice 6a hands those leftover bytes to the
  // connection inside begin(), which runs BEFORE the dial's promise continuation
  // - so they are guaranteed to arrive while no relay object exists yet.
  function startGreetingApp(
    name: string,
    payloadBytes: number,
  ): { ended(): number } {
    const record = appRegistry.get(name)!;
    let ended = 0;
    const srv = Bun.listen<undefined>({
      hostname: "127.0.0.1",
      port: record.port,
      socket: {
        data(socket, chunk) {
          const head = Buffer.from(chunk).toString("latin1");
          const key = /sec-websocket-key:\s*(\S+)/i.exec(head)?.[1] ?? "";
          const accept = createHash("sha1")
            .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
            .digest("base64");
          const payload = Buffer.alloc(payloadBytes, 0x61);
          // An UNMASKED text frame: server-to-client frames carry no mask.
          const header = Buffer.alloc(4);
          header[0] = 0x81;
          header[1] = 126;
          header.writeUInt16BE(payload.length, 2);
          socket.write(
            Buffer.concat([
              Buffer.from(
                `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
                "latin1",
              ),
              header,
              payload,
            ]),
          );
        },
        close() {
          ended++;
        },
      },
    });
    stoppers.push(() => srv.stop(true));
    return { ended: () => ended };
  }

  it("refuses BEFORE the upgrade when the app floods the pre-open buffer", async () => {
    const { srv, cookie } = await office("hello");
    // Replace the echo app with one that greets past the ceiling in its first
    // write. 2KB of payload against a 1KB ceiling.
    while (stoppers.length > 0) stoppers.pop()!();
    const app = startGreetingApp("hello", 2048);

    // The close-handshake budget is seamed short: this app never answers a
    // close, so the app leg lives until that budget expires - and waiting the
    // production two seconds for it is how this test used to race the default
    // `until` timeout and flake.
    const result = await open(srv, "hello", cookie, {
      bufferMaxBytes: 1024,
      upstreamLimits: { closeHandshakeMs: 200 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      // 503, NOT the cap's 429 - the two share a body and differ only by status,
      // so both are pinned here, together, where the distinction is visible.
      expect({
        status: result.response.status,
        body: await result.response.text(),
      }).toEqual({ status: 503, body: APP_BUSY_BODY });
    }
    // No socket was opened and the connection to the app was closed rather than
    // left holding bytes nobody will read - but the slot stays occupied until
    // that connection has actually ended, which for an app that never answers a
    // close is slice 6a's close-handshake budget.
    expect(_testWsSocketsOpen().total).toBe(1);
    await until(() => app.ended() > 0, 4000);
    await until(() => _testWsSocketsOpen().total === 0, 4000);
  });

  it("releases exactly once when the browser vanishes before it ever opens", async () => {
    // Measured on Bun 1.3.11: `open` fires SYNCHRONOUSLY inside server.upgrade()
    // and fires even for a socket that has already been reset (observed order:
    // open -> upgrade() returns -> close(1006)). So a stranded permit is not
    // reachable through the runtime. This drives the defensive path anyway - a
    // relay that was upgraded and never attached - because the day that ordering
    // changes, this is the accounting that would silently drift.
    const { srv, cookie } = await office();
    const app = appRegistry.get("hello")!;
    const host = appHost(app.hostLabel);
    const req = new Request(`http://${host}/socket`, {
      headers: {
        Host: host,
        Upgrade: "websocket",
        Connection: "Upgrade",
        Cookie: `${APP_COOKIE_NAME}=${cookie}`,
      },
    });
    let captured: AppWsRelay | null = null;
    const response = await relayWsToApp(req, {
      app,
      host,
      apps: appRegistry.list(),
      supervisor: srv.appSupervisor,
      canAccess: () => true,
      memberName: () => "Member",
      proxySecret: () => `proxy-secret-${app.name}`,
      upgrade: (_r, data) => {
        captured = data.relay;
        return true;
      },
    });
    expect(response).toBeUndefined();
    expect(_testWsSocketsOpen().total).toBe(1);
    // No attachBrowser: the socket died between the 101 and the callback.
    (captured as unknown as AppWsRelay).browserClosed(1006, "");
    await until(() => _testWsSocketsOpen().total === 0);
    // And a second terminal signal on the same relay does not double-release.
    (captured as unknown as AppWsRelay).browserClosed(1000, "again");
    expect(_testWsSocketsOpen()).toEqual({ total: 0, perApp: 0 });
  });

  it("refuses an app retired after the dial settled but before the relay resumed", async () => {
    // The dial stops watching for a retirement once it settles, and the relay
    // object does not exist yet, so a retirement in that gap reaches nobody. The
    // real dial runs; the app is retired between its answer and the relay's
    // continuation.
    const { srv, cookie, app } = await office();
    const record = appRegistry.get("hello")!;
    let dialOk: boolean | null = null;
    const result = await open(srv, "hello", cookie, {
      dial: async (opts) => {
        const dial = await dialAppUpstream(opts);
        dialOk = dial.ok;
        retireAppRegistration(record);
        return dial;
      },
    });
    expect(dialOk as boolean | null).toBe(true);
    if (result.ok) result.opened.relay.browserClosed(1000, "test cleanup");
    expect(
      result.ok
        ? { upgraded: true }
        : {
            status: result.response.status,
            body: await result.response.text(),
          },
    ).toEqual({ status: 502, body: APP_UNREACHABLE_BODY });
    // The app's connection is ended, not left open to a retired registration,
    // and the slot comes back.
    await until(() => app.closes.length > 0);
    await until(() => _testWsSocketsOpen().total === 0);
    expect(_testWsSocketsOpen()).toEqual({ total: 0, perApp: 0 });
  });
});

describe("app-ws relay: a diagnosed fault reaches BOTH ends the same way", () => {
  // The defect this whole describe exists for: the relay used to tell the
  // browser the ruled code and tell the app a flat 1001 "going away" - so an app
  // whose client sent an oversized message learned that the office was shutting
  // down. Every case below asserts the APP's own close, not just the browser's.
  it("tells the app 1009 when the browser sends an oversized message", async () => {
    const { srv, cookie, app } = await office();
    const result = await open(srv, "hello", cookie, {
      upstreamLimits: { maxMessageBytes: 64 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    result.opened.relay.browserMessage("y".repeat(65));
    expect(result.opened.browser.closes).toEqual([
      { code: 1009, reason: "message too large" },
    ]);
    await until(() => app.closes.length > 0);
    expect(app.closes[0]).toEqual({ code: 1009, reason: "message too large" });
  });

  it("tells the app 1011 when the browser stops reading, before handing the runtime more than the ceiling", async () => {
    const { srv, cookie, app } = await office();
    const result = await open(srv, "hello", cookie, { bufferMaxBytes: 4096 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The runtime says it is holding almost the whole ceiling already.
    result.opened.browser.buffered = 4000;
    result.opened.relay.onUpstreamMessage({
      kind: "text",
      text: "x".repeat(200),
    });
    // Checked BEFORE the send, so the message never reached the runtime at all.
    expect(result.opened.browser.sent).toEqual([]);
    expect(result.opened.browser.closes).toEqual([
      { code: 1011, reason: "browser stopped reading" },
    ]);
    await until(() => app.closes.length > 0);
    // 1011, not 1013: measured, Bun's server turns a peer close carrying
    // 1012-1014 or 3000-3999 into 1006 with no reason, so the semantically
    // perfect code is the one code that cannot be delivered here.
    expect(app.closes[0]).toEqual({
      code: 1011,
      reason: "browser stopped reading",
    });
  });

  it("tells the app 1008 when the session behind the socket is revoked", async () => {
    // Signing out kills the office session; the app session is bound to it by
    // hash. The timer is pushed out of the way, so the close proves the office
    // rechecks open sockets on the sign-out itself.
    const { srv, cookie, app, rawSessionId } = await office();
    const result = await open(srv, "hello", cookie, {});
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    await srv.http("/auth/logout", { method: "POST", rawSessionId });
    await until(() => app.closes.length > 0);
    expect(app.closes[0]).toEqual({ code: 1008, reason: "session ended" });
    expect(result.opened.browser.closes[0]).toEqual({
      code: 1008,
      reason: "session ended",
    });
  });
});

describe("app-ws relay: the pure rules", () => {
  it("parses a subprotocol offer strictly", () => {
    expect(parseOfferedProtocols(null)).toEqual([]);
    expect(parseOfferedProtocols("chat")).toEqual(["chat"]);
    expect(parseOfferedProtocols("chat, superchat")).toEqual([
      "chat",
      "superchat",
    ]);
    // The size bound, at the boundary: one byte under is a list, one byte over
    // is refused. A token can be syntactically perfect and still be absurd, and
    // an absurd one would otherwise be forwarded into slice 6a's upgrade
    // request and refused there, after a permit and a dial.
    const atBound = "a".repeat(APP_WS_MAX_PROTOCOL_HEADER_BYTES);
    expect(parseOfferedProtocols(atBound)).toEqual([atBound]);
    expect(
      parseOfferedProtocols("a".repeat(APP_WS_MAX_PROTOCOL_HEADER_BYTES + 1)),
    ).toBe(null);
    // Also over the bound as a LIST of legal tokens, not one long one.
    expect(
      parseOfferedProtocols(
        Array.from(
          { length: 200 },
          (_, i) => `chat-${i}-${"x".repeat(20)}`,
        ).join(", "),
      ),
    ).toBe(null);
    // Every malformed shape is `null`, i.e. refuse - never "no offer", because
    // Bun would then answer with a value nothing validated.
    for (const bad of [
      "",
      "   ",
      "chat, chat",
      "not a token",
      "chat,,x",
      "chat, ",
      "ch@t",
      "chat\r\nX-Evil: 1",
    ]) {
      expect({ bad, parsed: parseOfferedProtocols(bad) }).toEqual({
        bad,
        parsed: null,
      });
    }
  });

  it("allows an absent Origin and exactly one present value", () => {
    expect(originAllowed(null, "hello.office.example")).toBe(true);
    expect(
      originAllowed("https://hello.office.example", "hello.office.example"),
    ).toBe(true);
    for (const bad of [
      "http://hello.office.example",
      "https://hello.office.example:443",
      "https://hello.office.example/",
      "https://office.example",
      "https://evil.test",
      "null",
      "",
    ]) {
      expect({ bad, ok: originAllowed(bad, "hello.office.example") }).toEqual({
        bad,
        ok: false,
      });
    }
  });
});

// Nobody is told of a session that expires, or of an app that stops, during the
// dial, so the relay asks once more before the upgrade (task deccd025).
describe("app-ws relay: access lost during the dial, with no event", () => {
  const member = (now: boolean) => {
    let settled = false;
    return {
      settle: () => void (settled = true),
      seams: { canAccess: () => !settled || now },
    };
  };
  // `proof`: whether the door asks for a new proof, and what it then says.
  const stranger = (now: PublicDoor, proof?: PublicDoor) => {
    let door: PublicDoor = "open";
    return {
      settle: () => void (door = now),
      seams: {
        canAccess: () => false,
        stranger: {
          door: () => door,
          prove: () =>
            proof === undefined
              ? null
              : Promise.resolve().then(() => void (door = proof)),
        },
      },
    };
  };
  for (const [who, make, refusal] of [
    ["a member with no access now", () => member(false), "401"],
    ["a member", () => member(true), null],
    ["a stranger at a shut door", () => stranger("closed"), "502"],
    ["a stranger whose app stopped", () => stranger("down"), "502"],
    // The dial can outlast a proof. That alone cuts nobody off.
    ["a stranger with an old proof", () => stranger("down", "open"), null],
  ] as const)
    it(`${refusal ? `refuses ${who}` : `opens for ${who}`}`, async () => {
      const { srv, cookie, app } = await office();
      const { settle, seams } = make();
      const result = await open(srv, "hello", cookie, {
        ...seams,
        dial: async (opts) => {
          const dialled = await dialAppUpstream(opts);
          settle();
          return dialled;
        },
      });
      if (refusal === null) {
        if (!result.ok) throw new Error(`refused: ${result.response.status}`);
        await Bun.sleep(5);
        const { relay, browser } = result.opened;
        relay.onUpstreamMessage({ kind: "text", text: "hi" });
        expect([browser.closes, browser.sent]).toEqual([[], ["hi"]]);
        return;
      }
      expect(
        result.ok
          ? "opened"
          : [result.response.status, await result.response.text()],
      ).toEqual(
        refusal === "401"
          ? [401, AUTH_REQUIRED_BODY]
          : [502, APP_UNREACHABLE_BODY],
      );
      // The app's side ends too, and the place comes back.
      await until(() => _testWsSocketsOpen().total === 0);
      await until(() => app.closes.length === 1);
      expect(_testStrangersInFlight("ws").total).toBe(0);
    });

  // The app's close shares the handshake's read, so it arrives before a relay
  // exists to hear it. A refusal must still count the app's side as gone, or
  // the place is held until the office restarts.
  for (const [what, seams, status, body] of [
    ["too much sent", { bufferMaxBytes: 4 }, 503, APP_BUSY_BODY],
    ["access lost", {}, 401, AUTH_REQUIRED_BODY],
  ] as const)
    it(`gives the place back when the app had already closed (${what})`, async () => {
      const { srv, cookie } = await office();
      while (stoppers.length > 0) stoppers.pop()!();
      startSilentApp("hello", { greeting: "welcome", closeOnConnect: true });
      let settled = false;
      const result = await open(srv, "hello", cookie, {
        ...seams,
        canAccess: () => status !== 401 || !settled,
        dial: async (opts) => {
          const dialled = await dialAppUpstream(opts);
          settled = true;
          return dialled;
        },
      });
      expect(
        result.ok
          ? "opened"
          : [result.response.status, await result.response.text()],
      ).toEqual([status, body]);
      await until(() => _testWsSocketsOpen().total === 0);
    });
});

// Someone let in by the door of a public app (task 505d8d4f). There is no
// session to ask again: the door is asked instead.
describe("app-ws relay: a stranger", () => {
  const strangers = () => _testStrangersInFlight("ws");
  const NONE = { total: 0, apps: 0 };
  const closedByOffice = [{ code: 1008, reason: expect.any(String) }];

  for (const now of ["closed", "down"] as const)
    it(`stays while the door is open and is closed when it is ${now}`, async () => {
      const { srv } = await office();
      let answer: PublicDoor = "open";
      const result = await open(srv, "hello", "", {
        stranger: { door: () => answer },
        // No session is asked: these would refuse one.
        canAccess: () => false,
        memberName: () => null,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const { relay, browser } = result.opened;
      recheckOpenAppConnections();
      relay.onUpstreamMessage({ kind: "text", text: "still here" });
      expect([browser.closes, browser.sent]).toEqual([[], ["still here"]]);
      answer = now;
      recheckOpenAppConnections();
      expect(browser.closes).toEqual(closedByOffice);
    });

  // Task b7fb422c: for an app with a runner of its own, the door has no answer
  // before the proof.
  for (const [what, proved, closes] of [
    ["stays when the proof holds", true, []],
    ["is closed when it does not", false, closedByOffice],
  ] as const)
    it(`waits for a new proof at the recheck, and ${what}`, async () => {
      const { srv } = await office();
      let fresh = true;
      let settle = () => {};
      const result = await open(srv, "hello", "", {
        stranger: {
          door: () => (fresh ? "open" : "down"),
          prove: () =>
            fresh
              ? null
              : new Promise<void>((done) => {
                  settle = () => {
                    fresh = proved;
                    done();
                  };
                }),
        },
      });
      if (!result.ok) throw new Error("the socket was refused");
      const { relay, browser } = result.opened;
      fresh = false;
      recheckOpenAppConnections();
      await Bun.sleep(5);
      expect(browser.closes).toEqual([]);
      settle();
      await Bun.sleep(5);
      expect(browser.closes).toEqual([...closes]);
      if (!proved) return;
      relay.onUpstreamMessage({ kind: "text", text: "still here" });
      expect(browser.sent).toEqual(["still here"]);
    });

  it("is closed in the same turn by a closed door, with no proof asked", async () => {
    const { srv } = await office();
    let answer: PublicDoor = "open";
    let asked = 0;
    const result = await open(srv, "hello", "", {
      stranger: {
        door: () => answer,
        prove: () => (asked++, answer === "open" ? null : Promise.resolve()),
      },
    });
    if (!result.ok) throw new Error("the socket was refused");
    answer = "closed";
    asked = 0;
    recheckOpenAppConnections();
    expect(result.opened.browser.closes).toEqual(closedByOffice);
    expect(asked).toBe(0);
  });

  it("is closed at once when the app is made private, and a member is not", async () => {
    const { srv, cookie } = await office();
    const stranger = await open(srv, "hello", "", {
      stranger: { door: () => "open" },
    });
    const member = await open(srv, "hello", cookie);
    if (!stranger.ok || !member.ok) throw new Error("a socket was refused");
    expect(strangers()).toEqual({ total: 1, apps: 1 });
    closeStrangers(appRegistry.get("hello")!);
    expect(stranger.opened.browser.closes).toEqual(closedByOffice);
    expect(member.opened.browser.closes).toEqual([]);
    // The place follows the sockets, as the permit does.
    stranger.opened.relay.browserClosed(1008, "");
    await until(() => strangers().total === 0);
    expect(_testWsSocketsOpen().total).toBe(1);
  });

  // The door said open before the dial, and nobody asks it again before the
  // first recheck.
  for (const when of ["before", "after"] as const)
    it(`is refused when the app is made private during the dial (${when} it settles)`, async () => {
      const { srv, app } = await office();
      const record = appRegistry.get("hello")!;
      let dialled = false;
      const result = await open(srv, "hello", "", {
        stranger: { door: () => "open" },
        dial: async (opts) => {
          if (when === "before") closeStrangers(record);
          const dial = await dialAppUpstream(opts);
          dialled = dial.ok;
          if (when === "after") closeStrangers(record);
          return dial;
        },
      });
      expect(result.ok ? "opened" : result.response.status).toBe(502);
      if (when === "after") expect(dialled).toBe(true);
      if (dialled) await until(() => app.closes.length > 0);
      await until(() => _testWsSocketsOpen().total === 0);
      expect(strangers()).toEqual(NONE);
    });

  // As in the HTTP relay (app-proxy.test.ts).
  it("writes one log line for an app that does not answer, whatever they try", async () => {
    const rig = await anOfficeWithAnApp((srv) => {
      server = srv;
    }, "hello");
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      const seams = { stranger: { door: () => "open" as const } };
      for (let i = 0; i < 3; i++) {
        const refused = await open(rig.srv, "hello", "", seams);
        expect(refused.ok ? "opened" : refused.response.status).toBe(502);
      }
      expect(log.mock.calls).toHaveLength(1);
    } finally {
      log.mockRestore();
    }
  });

  it("is refused past the strangers' places while a member still gets in", async () => {
    const { srv, cookie } = await office();
    const key = appRegistrationKey(appRegistry.get("hello")!);
    const places = Array.from({ length: STRANGER_WS_PER_APP }, () =>
      takeStrangerPlace("ws", key),
    );
    expect(places.every((p) => p !== null)).toBe(true);
    const seams = { stranger: { door: () => "open" as const } };
    const refused = await open(srv, "hello", "", seams);
    expect(refused.ok).toBe(false);
    if (!refused.ok)
      expect([refused.response.status, await refused.response.text()]).toEqual([
        429,
        APP_BUSY_BODY,
      ]);
    expect((await open(srv, "hello", cookie)).ok).toBe(true);
    places[0]!.release();
    expect((await open(srv, "hello", "", seams)).ok).toBe(true);
  });
});

// Task 4b3adf60: an app never gets a socket without its proxy secret. The
// header itself, and that it is the app's own, are pinned through the real
// chain in app-member-headers.test.ts.
describe("app-ws relay: the proxy secret", () => {
  it("refuses the upgrade without reaching the app when the secret cannot be computed", async () => {
    const rig = await anOfficeWithAnApp((srv) => {
      server = srv;
    });
    const record = appRegistry.get("hello");
    if (!record) throw new Error("no registered app hello");
    let reached = 0;
    const app = Bun.serve({
      port: record.port,
      hostname: "127.0.0.1",
      fetch(req, s) {
        reached++;
        if (s.upgrade(req)) return;
        return new Response("no");
      },
      websocket: { message() {} },
    });
    stoppers.push(() => void app.stop(true));
    const cookie = await signIn(rig.srv, rig.label, rig.rawSessionId);

    // The enabling case: the same socket opens with a secret to send.
    const opened = await open(rig.srv, "hello", cookie);
    expect(opened.ok).toBe(true);
    await until(() => reached === 1);
    if (opened.ok) opened.opened.relay.browserClosed(1000, "done");
    await until(() => _testWsSocketsOpen().total === 0);
    const reachedWithSecret = reached;

    const refused = await open(rig.srv, "hello", cookie, {
      proxySecret: () => {
        throw new Error("fake key unreadable");
      },
    });
    // ok: the relay handed the socket to the runtime.
    if (refused.ok) refused.opened.relay.browserClosed(1000, "done");
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.response.status).toBeGreaterThanOrEqual(500);
      expect(await refused.response.text()).not.toContain(
        "fake key unreadable",
      );
    }
    expect(reached).toBe(reachedWithSecret);
    expect(_testWsSocketsOpen()).toEqual({ total: 0, perApp: 0 });
  });
});
