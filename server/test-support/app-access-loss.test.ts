// A person who loses access to an app keeps no connection to it (task
// deccd025), through the real office with real sockets on both sides.
//
// app-proxy.test.ts and app-ws-lifecycle.test.ts drive each relay alone. What
// only this file proves: every way to lose access reaches the open and the
// starting connections of that session, and nobody else's. The 30 s timer is
// longer than any test here, so a connection that ends was ended by the loss.

import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { connect } from "node:net";
import {
  NAVIGATION_HEADERS,
  TEST_APP_RESPONSE_HEADERS,
  WS_AUTH_REQUIRED,
  anAgentToken,
  anySandbox,
  appHost,
  expectPlaceholder,
  grantMemberAppRoom,
  raw,
  registerApp,
  secondOwner,
  signIn,
  startFlatOffice,
  withAppCookie,
  wsConnect,
} from "./app-host-test-kit.ts";
import type { TestServer } from "./harness.ts";
import { AUTH_REQUIRED_BODY } from "../app-host-responses.ts";
import {
  _testResetAppLifecycles,
  recheckOpenAppConnections,
} from "../app-lifecycle.ts";
import { _testRelayInFlight } from "../app-proxy.ts";
import { appRegistry } from "../app-registry.ts";
import { _testWsSocketsOpen } from "../app-ws-relay.ts";
import { _testSetSessionExpiry, acceptInvite, mintInvite } from "../auth.ts";
import { getUserByName, updateUserById } from "../users.ts";

const APP = "hello";

// The first boot of a process loads what every later one shares.
beforeAll(async () => {
  await (await startFlatOffice(() => {})).stop();
}, 30_000);

let server: TestServer | null = null;
let app: ReturnType<typeof Bun.serve> | null = null;
const hangUps: Array<() => void> = [];
afterEach(async () => {
  for (const hangUp of hangUps.splice(0)) hangUp();
  await app?.stop(true);
  app = null;
  await server?.stop();
  server = null;
  _testResetAppLifecycles();
});

async function until(what: string, cond: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`never happened: ${what}`);
    await Bun.sleep(5);
  }
}

// The app, as each browser (its `who` query) sees it: /stream pushes until its
// client goes, /held and a WebSocket wait for `release` before they answer.
function startApp() {
  const ended: string[] = [];
  const asked: string[] = [];
  const messages: string[] = [];
  const release = Promise.withResolvers<void>();
  app = Bun.serve<string>({
    port: appRegistry.get(APP)!.port,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    async fetch(req, s) {
      const { pathname, searchParams } = new URL(req.url);
      const who = searchParams.get("who") ?? "?";
      if (pathname === "/stream") {
        let going = true;
        const body = new ReadableStream<Uint8Array>({
          async pull(c) {
            c.enqueue(new TextEncoder().encode("data: secret\n\n"));
            await Bun.sleep(10);
          },
          cancel() {
            if (going) ended.push(who);
            going = false;
          },
        });
        return new Response(body, {
          headers: {
            ...TEST_APP_RESPONSE_HEADERS,
            "Content-Type": "text/event-stream",
          },
        });
      }
      asked.push(`${pathname} ${who}`);
      await release.promise;
      if (s.upgrade(req, { data: who })) return;
      return new Response("the page", { headers: TEST_APP_RESPONSE_HEADERS });
    },
    websocket: {
      message(ws, m) {
        messages.push(`${ws.data}: ${m}`);
        ws.send("private data");
      },
    },
  });
  return { ended, asked, messages, release: () => release.resolve() };
}

async function office() {
  const srv = await startFlatOffice((s) => (server = s));
  const label = await registerApp(srv, await anAgentToken(srv), APP);
  const page = startApp();
  const host = appHost(label);
  // A member who may open the app, in a signed-in browser.
  const browser = async (name: string) => {
    const { rawSessionId } = await srv.seedMember(name);
    grantMemberAppRoom(srv, name);
    return { rawSessionId, cookie: await signIn(srv, label, rawSessionId) };
  };
  // An open event stream: what arrived so far, and whether it ended.
  const stream = async (who: string, cookie: string | null) => {
    const state = { who, bytes: 0, closed: false };
    const socket = connect(srv.port, "127.0.0.1");
    hangUps.push(() => socket.destroy());
    let text = "";
    socket.on("data", (d) => {
      text += d.toString();
      state.bytes += d.length;
    });
    socket.on("error", () => {});
    socket.on("close", () => (state.closed = true));
    socket.write(
      [
        `GET /stream?who=${who} HTTP/1.1`,
        `Host: ${host}`,
        ...Object.entries(cookie === null ? {} : withAppCookie(cookie)).map(
          ([name, value]) => `${name}: ${value}`,
        ),
        "",
        "",
      ].join("\r\n"),
    );
    await until(`${who} streams`, () => text.includes("data: secret"));
    return state;
  };
  return { srv, label, host, page, browser, stream };
}

const userId = (name: string): string => getUserByName(name)!.id;

describe("a person who loses access to an app", () => {
  it("has their open streams ended at once, however it was lost, and nobody else's", async () => {
    const o = await office();
    const { rawSessionId: owner } = await secondOwner();
    const signOut = (rawSessionId: string) =>
      o.srv.http("/auth/logout", { method: "POST", rawSessionId });
    const losses: Record<string, (rawSessionId: string) => unknown> = {
      SignedOut: signOut,
      NoRoom: () => updateUserById(userId("NoRoom"), { allowedRooms: [] }).ok,
      NoPack: () =>
        updateUserById(userId("NoPack"), {
          pack: { areas: { files: "write" }, agentCeiling: "web" },
        }).ok,
      // Nothing announces an expiry: the next pass (the timer's) finds it, and
      // the pass then runs inside itself.
      Expired: (rawSessionId) => {
        _testSetSessionExpiry(rawSessionId, { absoluteExpiresAt: 1 });
        recheckOpenAppConnections();
      },
      Removed: () =>
        o.srv.http("/api/users/Removed", {
          method: "DELETE",
          rawSessionId: owner,
        }),
    };

    const keeper = await o.browser("Keeper");
    const keepers = [await o.stream("Keeper", keeper.cookie)];
    // The signed-out member's other browser: a session of its own.
    const signedOut = await o.browser("SignedOut");
    const invite = await mintInvite({
      userId: userId("SignedOut"),
      createdBy: null,
      kind: "owner",
      ttlMs: 60_000,
      callerSessionIdHash: null,
    });
    if (!invite.ok) throw new Error(invite.error);
    const second = await acceptInvite(invite.rawToken, { userAgent: "test" });
    if (!second.ok) throw new Error(second.error);
    keepers.push(
      await o.stream(
        "OtherBrowser",
        await signIn(o.srv, o.label, second.rawSessionId),
      ),
    );

    // Two streams each, and all of them open before the first loss.
    const losers = [];
    for (const name of Object.keys(losses)) {
      const { rawSessionId, cookie } =
        name === "SignedOut" ? signedOut : await o.browser(name);
      losers.push({
        name,
        rawSessionId,
        streams: [await o.stream(name, cookie), await o.stream(name, cookie)],
      });
    }
    // A visitor of the app once it is public has no session to lose.
    anySandbox(o.srv);
    appRegistry.update(APP, { public: true, isolated: true });
    keepers.push(await o.stream("Visitor", null));

    const endedBefore: string[] = [];
    let open = keepers.length + 2 * losers.length;
    expect(_testRelayInFlight().total).toBe(open);
    for (const { name, rawSessionId, streams } of losers) {
      await losses[name]!(rawSessionId);
      await until(`the streams of ${name} end`, () =>
        streams.every((s) => s.closed),
      );
      endedBefore.push(name, name);
      open -= 2;
      // The app hears of it, and exactly these permits are back.
      await until(
        `the app sees ${name} go`,
        () => o.page.ended.length >= endedBefore.length,
      );
      expect(o.page.ended).toEqual(endedBefore);
      expect(_testRelayInFlight().total).toBe(open);
    }

    // Everybody else still gets what the app pushes.
    const had = keepers.map((k) => k.bytes);
    await until("the others go on", () =>
      keepers.every((k, i) => k.bytes > had[i]!),
    );
    expect(keepers.filter((k) => k.closed)).toEqual([]);
  }, 20_000);

  it("gets neither the page nor the socket that was still starting", async () => {
    const o = await office();
    const { rawSessionId: owner } = await secondOwner();
    const start = (who: string, cookie: string) => ({
      page: raw(o.srv.port, {
        host: o.host,
        path: `/held?who=${who}`,
        headers: { ...NAVIGATION_HEADERS, ...withAppCookie(cookie) },
      }),
      socket: wsConnect(o.srv.port, {
        host: o.host,
        path: `/ws?who=${who}`,
        cookie,
      }),
    });
    const kept = start("Keeper", (await o.browser("Keeper")).cookie);
    const lost = start("Removed", (await o.browser("Removed")).cookie);
    await until("the app holds all four", () => o.page.asked.length === 4);
    const removed = await o.srv.http("/api/users/Removed", {
      method: "DELETE",
      rawSessionId: owner,
    });
    expect(removed.status).toBeLessThan(300);

    // The page is refused at the loss, while the app still holds it.
    const page = await Promise.race([
      lost.page.then((r) => [r.status, r.body]),
      Bun.sleep(1000).then(() => "still waits for the app"),
    ]);
    o.page.release();
    const socket = await lost.socket;
    if (socket.ok) {
      hangUps.push(() => socket.client.drop());
      socket.client.send("hello");
      await until("the app gets it", () => o.page.messages.length > 0);
    }
    expect({
      page,
      socketOpened: socket.ok,
      toTheApp: [...o.page.messages],
    }).toEqual({
      page: [401, AUTH_REQUIRED_BODY],
      socketOpened: false,
      toTheApp: [],
    });
    if (!socket.ok)
      expectPlaceholder(socket.response, WS_AUTH_REQUIRED, "after the dial");

    expect((await kept.page).body).toBe("the page");
    const keptSocket = await kept.socket;
    if (!keptSocket.ok)
      throw new Error(`the keeper: ${keptSocket.response.status}`);
    hangUps.push(() => keptSocket.client.drop());
    keptSocket.client.send("hello");
    expect(await keptSocket.client.next()).toEqual({
      kind: "text",
      text: "private data",
    });
    expect(o.page.messages).toEqual(["Keeper: hello"]);
    // The refused dial gives its place back: one socket is left.
    await until("one place is held", () => _testWsSocketsOpen().total === 1);
    expect(_testRelayInFlight().total).toBe(0);
  }, 10_000);
});
