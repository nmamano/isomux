// The HTTP relay, against a real upstream on a real loopback socket (phase 3,
// slice 5).
//
// Everything here drives `relayToApp` directly, with a scratch server on an
// EPHEMERAL port standing in for the app. That is deliberate: the questions
// this file asks - does a gzip response come out intact, does a client hanging
// up reach the app, does a stopped app get a connection - are about the relay
// itself, and answering them through the registry would mean binding ports in
// the production 21000-21999 window for no extra coverage. The end-to-end pins
// that DO need the whole office live in app-host-relay.test.ts.
//
// The strongest assertions in the file are the negative ones: what the app is
// NOT handed (the office's cookies, a client's X-Forwarded-*), and the socket
// that is NOT opened when an app is not running.

import { describe, it, expect, afterEach, spyOn } from "bun:test";
import { createServer, type Server as NetServer } from "net";
import {
  gzipSync,
  brotliCompressSync,
  deflateSync,
  zstdCompressSync,
} from "zlib";
import {
  relayToApp,
  type AppMember,
  type RelayContext,
  _testRelayInFlight,
  _testResetRelay,
  APP_RELAY_MAX_CONCURRENT_PER_APP,
} from "../app-proxy.ts";
import {
  APP_BODY_TOO_LARGE_BODY,
  APP_BUSY_BODY,
  APP_STOPPED_BODY,
  APP_UNREACHABLE_BODY,
  AUTH_REQUIRED_BODY,
} from "../app-host-responses.ts";
import { createFakeAppSupervisor } from "./fake-app-supervisor.ts";
import type { AppRuntime } from "../app-supervisor.ts";
import type { AppRecord } from "../../shared/types.ts";
import {
  _testSetAppRegistrationGeneration,
  appRegistry,
  type AppRegistry,
} from "../app-registry.ts";
import { buildPublicOrigin, officeSessionCookieNames } from "../auth.ts";
import { appViewScript } from "../app-view-script.ts";
import {
  _testResetAppLifecycles,
  appRegistrationKey,
  closeStrangers,
  recheckOpenAppConnections,
  retireAppRegistration,
  _testSetAppAccessRecheckMs,
} from "../app-lifecycle.ts";
import {
  STRANGER_HTTP_PER_APP,
  _testResetStrangerLimits,
  _testStrangersInFlight,
  takeStrangerPlace,
} from "../stranger-limits.ts";
import { exclusiveTestPort } from "./test-port.ts";

const APP_HOST = "hello.office.example";

// What the scratch upstream saw, so a test can assert on the request the APP
// got rather than only on the response the browser got.
interface SeenRequest {
  method: string;
  path: string;
  headers: Record<string, string | undefined>;
  body: string;
}

interface Upstream {
  port: number;
  seen: SeenRequest[];
  // Requests whose handler observed an abort - the only proof that a client
  // hanging up reached the app rather than being swallowed by the relay.
  aborted: string[];
  stop(): Promise<void>;
}

const GZIP_TEXT = "compressed ".repeat(40);

function startUpstream(): Upstream {
  const seen: SeenRequest[] = [];
  const aborted: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname;
      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of req.headers) headers[k.toLowerCase()] = v;
      const wantsBody = req.method !== "GET" && req.method !== "HEAD";
      const body = wantsBody ? await req.text() : "";
      seen.push({ method: req.method, path, headers, body });

      switch (path) {
        case "/echo":
          return new Response(body, {
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          });
        case "/gzip": {
          const gz = gzipSync(Buffer.from(GZIP_TEXT));
          return new Response(gz, {
            headers: {
              "Content-Encoding": "gzip",
              "Content-Length": String(gz.length),
              "Content-Type": "text/plain",
            },
          });
        }
        case "/head-gzip":
          // HEAD metadata describes the GET representation. There is no body,
          // so nothing was decoded and nothing may be rewritten.
          return new Response(null, {
            headers: {
              "Content-Encoding": "gzip",
              "Content-Length": "12345",
              "Content-Type": "text/html",
            },
          });
        case "/304":
          return new Response(null, {
            status: 304,
            headers: {
              ETag: '"v1"',
              "Content-Encoding": "gzip",
              "Content-Length": "4321",
            },
          });
        case "/204":
          return new Response(null, { status: 204 });
        case "/cookies": {
          const h = new Headers();
          // Two field lines, the first with an Expires date - which contains a
          // comma, so a relay that folds them into one string produces one
          // malformed cookie instead of two good ones.
          h.append(
            "Set-Cookie",
            "sid=abc; Expires=Wed, 09 Jun 2027 10:18:14 GMT; Path=/",
          );
          h.append("Set-Cookie", "theme=dark; Path=/; SameSite=Lax");
          return new Response("ok", { headers: h });
        }
        case "/redirect":
          return new Response(null, {
            status: 302,
            headers: { Location: "/somewhere-else" },
          });
        case "/hop":
          return new Response("ok", {
            headers: {
              Connection: "X-Private, keep-alive",
              "X-Private": "secret",
              "Keep-Alive": "timeout=5",
              "Proxy-Authenticate": "Basic",
              "X-Public": "fine",
            },
          });
        case "/slow-headers":
          await Bun.sleep(2000);
          return new Response("late");
        case "/stall": {
          const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
              controller.enqueue(new TextEncoder().encode("first\n"));
              // ...and then nothing, ever. The client is still attached and
              // the connection is alive: exactly what abort propagation cannot
              // see.
              await new Promise(() => {});
            },
          });
          return new Response(stream);
        }
        case "/sse": {
          const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
              req.signal.addEventListener("abort", () => aborted.push(path));
              try {
                for (let i = 0; i < 100; i++) {
                  controller.enqueue(
                    new TextEncoder().encode(`data: ${i}\n\n`),
                  );
                  await Bun.sleep(30);
                }
                controller.close();
              } catch {
                // The consumer went away mid-stream; nothing to do.
              }
            },
            cancel() {
              aborted.push(path);
            },
          });
          return new Response(stream, {
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        default:
          return new Response("ok", {
            headers: { "Content-Type": "text/plain" },
          });
      }
    },
  });
  return {
    port: server.port as number,
    seen,
    aborted,
    stop: () => server.stop(true),
  };
}

// A literal record, so it carries the registration generation the registry
// would have given it (the server-held identity is never read off the record).
function appRecord(port: number, over: Partial<AppRecord> = {}): AppRecord {
  const record: AppRecord = {
    name: "hello",
    hostLabel: "hello",
    hostGen: 1,
    port,
    command: "bun run serve.ts",
    cwd: "/tmp",
    dataDir: "/tmp/hello",
    userId: "u1",
    username: "Morgan",
    createdBy: "Morgan",
    createdAt: 1,
    ...over,
  };
  _testSetAppRegistrationGeneration(record, record.hostGen);
  return record;
}

// The relay under test, with a supervisor that says what the test wants it to
// say. `state` is what systemd would report for the app.
function relay(
  req: Request,
  opts: {
    app: AppRecord;
    state?: AppRuntime["state"] | "missing";
    supervisorThrows?: boolean;
    peer?: () => string | null | undefined;
    ttfbMs?: number;
    stallMs?: number;
    maxPerApp?: number;
    maxTotal?: number;
    proxySecret?: () => string;
    member?: AppMember | null;
    stranger?: boolean;
    access?: RelayContext["access"];
    maxStrangerBody?: number;
    fetch?: typeof fetch;
    // The uid that runs the app; no socket on the box is then the app's.
    appUid?: number;
  },
): Promise<Response> {
  const fake = createFakeAppSupervisor();
  if (opts.state !== "missing") {
    fake.setRuntime(opts.app.name, {
      state: opts.state ?? "running",
      restartCount: 0,
    });
  }
  const supervisor = opts.supervisorThrows
    ? {
        ...fake,
        states: () => {
          throw new Error("systemctl unavailable");
        },
      }
    : fake;
  const { appUid } = opts;
  return relayToApp(req, {
    app: opts.app,
    host: APP_HOST,
    apps: [opts.app],
    supervisor:
      appUid === undefined
        ? supervisor
        : { ...supervisor, appUid: () => appUid },
    readSocketTable: () => "header\n",
    peer: opts.peer,
    ttfbMs: opts.ttfbMs,
    stallMs: opts.stallMs,
    maxPerApp: opts.maxPerApp,
    maxTotal: opts.maxTotal,
    member: opts.member,
    stranger: opts.stranger,
    access: opts.access,
    maxStrangerBody: opts.maxStrangerBody,
    proxySecret: opts.proxySecret ?? (() => `proxy-secret-${opts.app.name}`),
    fetch: opts.fetch,
  });
}

function get(path: string, init: RequestInit = {}): Request {
  return new Request(`https://${APP_HOST}${path}`, init);
}

let up: Upstream | null = null;
const SETTLE_DEADLINE_MS = 1_000;

// Bounded polling for a state the relay reaches asynchronously (a permit
// released after a cancel, an abort seen by the app). The deadline only
// diagnoses a state that never comes; it never decides a pass.
async function settlesTo<T>(read: () => T, expected: T): Promise<void> {
  const deadline = Date.now() + SETTLE_DEADLINE_MS;
  while (Date.now() < deadline) {
    if (Bun.deepEquals(read(), expected)) return;
    await Bun.sleep(5);
  }
  expect(read()).toEqual(expected);
}

const NO_PERMITS = { total: 0, perApp: 0 };

afterEach(async () => {
  await up?.stop();
  up = null;
  _testResetRelay();
  _testResetAppLifecycles();
  _testResetStrangerLimits();
});

describe("relay: the app's bytes", () => {
  it("streams a POST body with the framing the client used", async () => {
    // A STREAM body, as the server hands the relay for an ordinary upload. With
    // the client's Content-Length the app gets that length; without one it gets
    // chunked framing. A relay that buffered the upload would still deliver the
    // bytes, but would re-frame the chunked one with a length.
    up = startUpstream();
    const app = appRecord(up.port);
    const stream = (...parts: string[]) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const part of parts)
            controller.enqueue(new TextEncoder().encode(part));
          controller.close();
        },
      });
    const payload = "x".repeat(5000);
    const fixed = await relay(
      get("/echo", {
        method: "POST",
        body: stream(payload),
        headers: {
          "Content-Type": "text/plain",
          "Content-Length": String(payload.length),
        },
      }),
      { app },
    );
    expect(fixed.status).toBe(200);
    expect(await fixed.text()).toBe(payload);
    const chunked = await relay(
      get("/echo", { method: "POST", body: stream("chunk-one;", "chunk-two") }),
      { app },
    );
    expect(chunked.status).toBe(200);
    expect(await chunked.text()).toBe("chunk-one;chunk-two");
    expect(
      up.seen.map((s) => ({
        length: s.headers["content-length"],
        encoding: s.headers["transfer-encoding"],
      })),
    ).toEqual([
      { length: String(payload.length), encoding: undefined },
      { length: undefined, encoding: "chunked" },
    ]);
  });

  it("does not follow a redirect", async () => {
    up = startUpstream();
    const res = await relay(get("/redirect"), { app: appRecord(up.port) });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/somewhere-else");
    // One request: the relay did not chase it.
    expect(up.seen.map((s) => s.path)).toEqual(["/redirect"]);
  });

  it("keeps two Set-Cookie lines separate, comma and all", async () => {
    up = startUpstream();
    const res = await relay(get("/cookies"), { app: appRecord(up.port) });
    expect(res.headers.getSetCookie()).toEqual([
      "sid=abc; Expires=Wed, 09 Jun 2027 10:18:14 GMT; Path=/",
      "theme=dark; Path=/; SameSite=Lax",
    ]);
  });
});

describe("relay: what the app is not handed", () => {
  it("strips every isomux credential cookie and keeps the app's own", async () => {
    up = startUpstream();
    const app = appRecord(up.port);
    await relay(
      get("/plain", {
        headers: {
          Cookie: [
            "__Host-isomux_app=APPTOKEN",
            "__Host-isomux_session=OFFICETOKEN",
            "isomux_session=LEGACYTOKEN",
            // This office's own names, and another office's on the same host.
            `${officeSessionCookieNames().host}=OWNHOST`,
            `${officeSessionCookieNames().plain}=OWNPLAIN`,
            "__Host-isomux_session_0123456789ab=OTHERHOST",
            "isomux_session_0123456789ab=OTHERPLAIN",
            // A pending company sign-in (task ab6183d8).
            "__Host-isomux_company_sign_in_0123456789ab=SEALED",
            "isomux_company_sign_in_0123456789ab=SEALEDPLAIN",
            "isomux_session_id=theirs",
            "ISOMUX_SESSION=theirs-too",
            "isomux_session_0123456789abc=thirteen",
            "isomux_session_0123456789AB=upper",
            "my__Host-isomux_app=nope",
            "theme=dark",
          ].join("; "),
        },
      }),
      { app },
    );
    // Only isomux credentials: no Cookie header at all, not an empty one.
    await relay(
      get("/plain", {
        headers: {
          Cookie: `__Host-isomux_app=APPTOKEN; ${officeSessionCookieNames().host}=OWNHOST`,
        },
      }),
      { app },
    );
    expect(up.seen.map((s) => s.headers["cookie"] ?? null)).toEqual([
      "isomux_session_id=theirs; ISOMUX_SESSION=theirs-too; isomux_session_0123456789abc=thirteen; isomux_session_0123456789AB=upper; my__Host-isomux_app=nope; theme=dark",
      null,
    ]);
  });

  it("drops hop-by-hop headers and everything Connection names, both ways", async () => {
    // The runtime forwards every one of these itself (measured on Bun 1.4.2),
    // so each absence below is the relay's doing.
    up = startUpstream();
    const res = await relay(
      get("/hop", {
        headers: {
          Connection: "X-Secret-Hop, keep-alive",
          "X-Secret-Hop": "must not arrive",
          "Keep-Alive": "timeout=5",
          TE: "trailers",
          Trailer: "X-Thing",
          Upgrade: "h2c",
          "Proxy-Authorization": "Basic abc",
          "X-Ordinary": "arrives",
        },
      }),
      { app: appRecord(up.port) },
    );
    const seen = up.seen[0].headers;
    expect({
      secretHop: seen["x-secret-hop"],
      keepAlive: seen["keep-alive"],
      te: seen["te"],
      trailer: seen["trailer"],
      upgrade: seen["upgrade"],
      proxyAuth: seen["proxy-authorization"],
      ordinary: seen["x-ordinary"],
    }).toEqual({
      secretHop: undefined,
      keepAlive: undefined,
      te: undefined,
      trailer: undefined,
      upgrade: undefined,
      proxyAuth: undefined,
      ordinary: "arrives",
    });
    // ...and the app's own hop-by-hop headers stay off the browser's response.
    expect({
      priv: res.headers.get("x-private"),
      keepAlive: res.headers.get("keep-alive"),
      proxyAuth: res.headers.get("proxy-authenticate"),
      pub: res.headers.get("x-public"),
    }).toEqual({
      priv: null,
      keepAlive: null,
      proxyAuth: null,
      pub: "fine",
    });
  });

  it("owns the forwarding headers and names only the real peer", async () => {
    // Every request carries a client's forged forwarding headers. The relay
    // writes its own Host, proto and forwarded host, and X-Forwarded-For only
    // from the socket peer: unwrapped from the IPv4-mapped form Bun reports
    // for a dual-stack loopback peer, a real IPv6 peer written bare (brackets
    // belong to the `Forwarded` grammar), and no header at all when there is
    // no peer to name.
    up = startUpstream();
    const app = appRecord(up.port);
    const cases: {
      peer: () => string | null;
      xff: string | undefined;
    }[] = [
      { peer: () => "203.0.113.7", xff: "203.0.113.7" },
      { peer: () => "::ffff:127.0.0.1", xff: "127.0.0.1" },
      { peer: () => "2001:db8::1", xff: "2001:db8::1" },
      { peer: () => null, xff: undefined },
      {
        peer: () => {
          throw new Error("socket gone");
        },
        xff: undefined,
      },
    ];
    for (const { peer } of cases) {
      const res = await relay(
        get("/plain", {
          headers: {
            Host: "impostor.example",
            "X-Forwarded-For": "9.9.9.9",
            "X-Forwarded-Proto": "http",
            "X-Forwarded-Host": "impostor.example",
            Forwarded: "for=9.9.9.9;host=impostor.example",
          },
        }),
        { app, peer },
      );
      expect(res.status).toBe(200);
    }
    expect(
      up.seen.map(({ headers }) => ({
        host: headers["host"],
        xff: headers["x-forwarded-for"],
        proto: headers["x-forwarded-proto"],
        xfh: headers["x-forwarded-host"],
        forwarded: headers["forwarded"],
      })),
    ).toEqual(
      cases.map(({ xff }) => ({
        host: APP_HOST,
        xff,
        proto: "https",
        xfh: APP_HOST,
        forwarded: undefined,
      })),
    );
  });
});

// The app's proxy secret (task 4b3adf60): the relay sends the one the context
// gives for this app on every request, and sends nothing when it has none to
// give. The whole chain (the value equals the app's environment, one app's
// value never reaches another) is in app-member-headers.test.ts.
describe("relay: the proxy secret", () => {
  it("sets the app's secret on every request, member or not, over a client's copy", async () => {
    up = startUpstream();
    const app = appRecord(up.port);
    for (const member of [null, { id: "u-member", name: "Morgan" }]) {
      const res = await relay(
        get("/plain", {
          headers: {
            "X-Isomux-Proxy-Secret": "client-copy",
            "x-isomux-proxy-secret-2": "client-copy",
          },
        }),
        { app, member, proxySecret: () => "fake-proxy-secret-hello" },
      );
      expect(res.status).toBe(200);
    }
    expect(
      up.seen.map(({ headers }) =>
        Object.fromEntries(
          Object.entries(headers).filter(([name]) =>
            name.startsWith("x-isomux-proxy"),
          ),
        ),
      ),
    ).toEqual([
      { "x-isomux-proxy-secret": "fake-proxy-secret-hello" },
      { "x-isomux-proxy-secret": "fake-proxy-secret-hello" },
    ]);
  });

  it("answers 502 without a connection when the secret cannot be computed", async () => {
    let count = 0;
    const server: NetServer = createServer((socket) => {
      count++;
      socket.destroy();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    try {
      const app = appRecord((server.address() as { port: number }).port);
      const res = await relay(get("/plain"), {
        app,
        proxySecret: () => {
          throw new Error("fake key unreadable");
        },
      });
      expect(res.status).toBe(502);
      expect(await res.text()).not.toContain("fake key unreadable");
      // The app never saw a request without its secret.
      expect(count).toBe(0);
      expect(_testRelayInFlight()).toEqual(NO_PERMITS);
    } finally {
      server.close();
    }
  });
});

describe("relay: content encoding", () => {
  // Exercise the relay against real bytes, including coding lists that a
  // runtime might decode partly. This must pass on installed Bun 1.3.11 and
  // the new 1.4.2 pin without a version-dependent decoder list.
  it("preserves aliases, case, stacked codings and unknown codings byte for byte", async () => {
    const raw = Buffer.from("payload ".repeat(20));
    const gzip = gzipSync(raw);
    const brotli = brotliCompressSync(raw);
    const cases: { header: string; body: Buffer<ArrayBuffer> }[] = [
      { header: "gzip", body: gzip },
      { header: "deflate", body: deflateSync(raw) },
      { header: "br", body: brotli },
      { header: "zstd", body: zstdCompressSync(raw) },
      { header: " gzip ", body: gzip },
      { header: "GZIP", body: gzip },
      { header: "Gzip", body: gzip },
      { header: "x-gzip", body: gzip },
      { header: "Deflate", body: deflateSync(raw) },
      { header: "BR", body: brotli },
      { header: "identity", body: raw },
      { header: "identity, gzip", body: gzip },
      { header: "gzip, identity", body: gzip },
      { header: "gzip, br", body: brotliCompressSync(gzip) },
      { header: "br, gzip", body: gzipSync(brotli) },
      { header: "foo", body: raw },
      { header: "foo, gzip", body: gzip },
      { header: "gzip, foo", body: gzip },
    ];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const entry = cases[Number(new URL(req.url).pathname.slice(1))];
        return new Response(new Uint8Array(entry.body), {
          headers: {
            "Content-Encoding": entry.header,
            "Content-Length": String(entry.body.length),
          },
        });
      },
    });
    try {
      for (let i = 0; i < cases.length; i++) {
        const entry = cases[i];
        const res = await relay(get(`/${i}`), { app: appRecord(server.port!) });
        expect(res.status).toBe(200);
        expect(res.headers.get("content-encoding")).toBe(entry.header.trim());
        expect(res.headers.get("content-length")).toBe(
          String(entry.body.length),
        );
        expect(Buffer.from(await res.arrayBuffer())).toEqual(entry.body);
      }
    } finally {
      void server.stop(true);
    }
  });

  it("lets the downstream HTTP client decode the app response", async () => {
    up = startUpstream();
    const app = appRecord(up.port);
    const downstream = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => relay(get("/gzip"), { app }),
    });
    try {
      const res = await fetch(`http://127.0.0.1:${downstream.port}/`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-encoding")).toBe("gzip");
      expect(await res.text()).toBe(GZIP_TEXT);
    } finally {
      void downstream.stop(true);
    }
  });

  it("keeps the metadata of a bodyless HEAD and 304, which describe a body they never carried", async () => {
    up = startUpstream();
    const app = appRecord(up.port);
    const head = await relay(get("/head-gzip", { method: "HEAD" }), { app });
    expect({
      status: head.status,
      encoding: head.headers.get("content-encoding"),
      length: head.headers.get("content-length"),
      type: head.headers.get("content-type"),
      body: await head.text(),
    }).toEqual({
      status: 200,
      encoding: "gzip",
      length: "12345",
      type: "text/html",
      body: "",
    });
    // A 304 updates a cached representation: its encoding describes what the
    // browser already holds. Content-Length is NOT asserted: the runtime
    // rewrites it to 0 on a bodyless status whatever the relay sets.
    const notModified = await relay(get("/304"), { app });
    expect({
      status: notModified.status,
      etag: notModified.headers.get("etag"),
      encoding: notModified.headers.get("content-encoding"),
    }).toEqual({ status: 304, etag: '"v1"', encoding: "gzip" });
  });
});

describe("relay: refusing before connecting", () => {
  // The locked constraint, in its strongest form: a raw listener that counts
  // TCP CONNECTIONS, not HTTP requests. A stopped app's port can be squatted by
  // any local process, so the relay must not open a socket to find out.
  it("refuses every state that is not proof the app is up, without a connection", async () => {
    let count = 0;
    const server: NetServer = createServer((socket) => {
      count++;
      socket.destroy();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    try {
      const app = appRecord((server.address() as { port: number }).port);
      const cases: {
        state?: AppRuntime["state"] | "missing";
        supervisorThrows?: boolean;
      }[] = [
        { state: "stopped" },
        { state: "failed" },
        { state: "starting" },
        { state: "unknown" },
        { state: "missing" },
        // The supervisor itself cannot answer.
        { supervisorThrows: true },
      ];
      for (const opts of cases) {
        const res = await relay(get("/plain"), { app, ...opts });
        expect({ ...opts, status: res.status, body: await res.text() }).toEqual(
          { ...opts, status: 503, body: APP_STOPPED_BODY },
        );
      }
      expect(count).toBe(0);
      expect(_testRelayInFlight()).toEqual(NO_PERMITS);
    } finally {
      server.close();
    }
  });
});

describe("relay: failures", () => {
  it("answers 502 when the app cannot be reached or its headers do not arrive in time", async () => {
    // A port nothing listens on, and no other process can take: the
    // connection is refused - the shape of a running unit whose process just
    // died.
    const closedPort = exclusiveTestPort();
    const refused = await relay(get("/plain"), { app: appRecord(closedPort) });
    expect(refused.status).toBe(502);
    expect(await refused.text()).toBe(APP_UNREACHABLE_BODY);
    expect(_testRelayInFlight()).toEqual(NO_PERMITS);

    up = startUpstream();
    const slow = await relay(get("/slow-headers"), {
      app: appRecord(up.port),
      ttfbMs: 150,
    });
    expect(slow.status).toBe(502);
    expect(await slow.text()).toBe(APP_UNREACHABLE_BODY);
    expect(_testRelayInFlight()).toEqual(NO_PERMITS);
  });

  it("does not cut a stream off at the header deadline", async () => {
    // The TTFB timer is cleared when headers arrive: an SSE stream running long
    // past it is the feature, not a timeout. Keep reading until well after the
    // deadline: the first chunk can come out of the stream's own queue and
    // would survive an abort that killed everything behind it. The headers
    // arriving well inside the deadline is a precondition, asserted so that a
    // loaded box fails here rather than as a fake stream defect (15e23dd3).
    const ttfbMs = 1500;
    const mustStreamPastMs = ttfbMs + 250;
    const started = performance.now();
    up = startUpstream();
    const res = await relay(get("/sse"), {
      app: appRecord(up.port),
      ttfbMs,
    });
    const headersAtMs = performance.now() - started;
    expect(res.status).toBe(200);
    expect(headersAtMs).toBeLessThan(ttfbMs / 2);
    const reader = res.body!.getReader();
    let chunksRead = 0;
    while (performance.now() - started < mustStreamPastMs) {
      let readError: string | undefined;
      const chunk = await reader.read().catch((error: unknown) => {
        readError = String(error);
        return { done: true, value: undefined };
      });
      expect({ done: chunk.done, error: readError }).toEqual({
        done: false,
        error: undefined,
      });
      chunksRead++;
    }
    expect(chunksRead).toBeGreaterThan(0);
    expect(performance.now() - started).toBeGreaterThan(ttfbMs);
    await reader.cancel();
  });

  it("does not punish a slow client for the app's patience", async () => {
    // BACKPRESSURE, not a stall: the app produced a chunk and nobody has read
    // it yet. A guard that runs while the chunk sits in the queue would abort a
    // healthy app for the crime of being read slowly - and, since no read is
    // outstanding to notice the abort, would strand the permit too. Proving a
    // timer does NOT fire takes waiting past it: four stall windows here.
    up = startUpstream();
    const res = await relay(get("/sse"), {
      app: appRecord(up.port),
      stallMs: 150,
    });
    expect(res.status).toBe(200);
    await Bun.sleep(600);
    expect(up.aborted).toEqual([]);
    expect(_testRelayInFlight().total).toBe(1);
    // ...and the stream is still perfectly usable when the client gets around
    // to it.
    const reader = res.body!.getReader();
    const chunk = await reader.read();
    expect(chunk.done).toBe(false);
    await reader.cancel();
    await settlesTo(_testRelayInFlight, NO_PERMITS);
  });

  it("tears down a started response that goes silent", async () => {
    up = startUpstream();
    const res = await relay(get("/stall"), {
      app: appRecord(up.port),
      stallMs: 200,
    });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe("first\n");
    // The app is alive, the client is attached, and nothing is coming: the one
    // failure abort propagation cannot see.
    expect(
      await reader.read().then(
        () => "resolved",
        () => "rejected",
      ),
    ).toBe("rejected");
    expect(_testRelayInFlight()).toEqual(NO_PERMITS);
  });

  it("answers 502, not a 200 with a dead body, when the abort lands after the headers", async () => {
    // The headers are in, but the relay's continuation has not run yet, and
    // something aborts the upstream request in that gap. Whatever aborted it, the
    // client gets what it would have got a moment earlier. A real fetch cannot be
    // held in that gap on demand, so this fake answers only once its signal has
    // aborted: the relay resumes after the abort.
    const sources: Array<{
      source: string;
      ttfbMs?: number;
      inGap: (app: AppRecord, client: AbortController) => void;
    }> = [
      { source: "header deadline", ttfbMs: 1, inGap: () => {} },
      { source: "client hang-up", inGap: (_app, client) => client.abort() },
      { source: "app retired", inGap: (app) => retireAppRegistration(app) },
    ];
    for (const { source, ttfbMs, inGap } of sources) {
      const app = appRecord(1);
      const client = new AbortController();
      let calls = 0;
      let abortedWhenAnswered = false;
      let bodyCancelled = false;
      const fakeFetch = ((_input: unknown, init?: RequestInit) => {
        calls++;
        const signal = init!.signal!;
        inGap(app, client);
        return new Promise<Response>((resolve) => {
          const answer = (): void => {
            abortedWhenAnswered = signal.aborted;
            const body = new ReadableStream<Uint8Array>({
              cancel() {
                bodyCancelled = true;
              },
            });
            resolve(new Response(body, { status: 200 }));
          };
          if (signal.aborted) answer();
          else signal.addEventListener("abort", answer, { once: true });
        });
      }) as unknown as typeof fetch;
      const res = await relay(
        new Request(`https://${APP_HOST}/plain`, { signal: client.signal }),
        { app, ttfbMs, fetch: fakeFetch },
      );
      // The fake body never ends: a 200 is cancelled, not read, so the red run
      // reports the status instead of timing out.
      const body =
        res.status === 502 ? await res.text() : await res.body?.cancel();
      expect({
        source,
        calls,
        abortedWhenAnswered,
        status: res.status,
        body,
      }).toEqual({
        source,
        calls: 1,
        abortedWhenAnswered: true,
        status: 502,
        body: APP_UNREACHABLE_BODY,
      });
      await settlesTo(() => ({ source, bodyCancelled }), {
        source,
        bodyCancelled: true,
      });
      expect(_testRelayInFlight()).toEqual(NO_PERMITS);
    }
  });
});

describe("relay: the client going away", () => {
  it("reaches the app when the client cancels the response", async () => {
    up = startUpstream();
    const res = await relay(get("/sse"), { app: appRecord(up.port) });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    expect((await reader.read()).done).toBe(false);
    expect(_testRelayInFlight()).toEqual({ total: 1, perApp: 1 });
    await reader.cancel();
    await settlesTo(() => up!.aborted.includes("/sse"), true);
    await settlesTo(_testRelayInFlight, NO_PERMITS);
  });

  it("does no upstream work for a client that is already gone", async () => {
    // The socket can die between the office receiving the request and the relay
    // reaching this point - a state lookup and a permit later. `abort` has
    // already fired by then, and addEventListener does not replay it.
    up = startUpstream();
    const ac = new AbortController();
    ac.abort();
    const res = await relay(
      new Request(`https://${APP_HOST}/plain`, { signal: ac.signal }),
      { app: appRecord(up.port) },
    );
    expect(res.status).toBe(502);
    expect(await res.text()).toBe(APP_UNREACHABLE_BODY);
    // Whatever the runtime does with an aborted fetch, the app was never asked
    // to do anything, and the permit came back.
    expect(up.seen).toEqual([]);
    expect(_testRelayInFlight()).toEqual(NO_PERMITS);
  });

  it("reaches the app when the request itself is aborted", async () => {
    up = startUpstream();
    const ac = new AbortController();
    const res = await relay(
      new Request(`https://${APP_HOST}/sse`, { signal: ac.signal }),
      { app: appRecord(up.port) },
    );
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    expect((await reader.read()).done).toBe(false);
    ac.abort();
    expect(
      await reader.read().then(
        () => "resolved",
        () => "rejected",
      ),
    ).toBe("rejected");
    await settlesTo(() => up!.aborted.includes("/sse"), true);
    await settlesTo(_testRelayInFlight, NO_PERMITS);
  });
});

describe("relay: concurrency permits", () => {
  it("releases on every way out", async () => {
    up = startUpstream();
    const app = appRecord(up.port);
    // Normal EOF.
    const normal = await relay(get("/plain"), { app });
    expect(normal.status).toBe(200);
    await normal.text();
    expect(_testRelayInFlight()).toEqual(NO_PERMITS);
    // A null-body response releases without waiting for a stream that will
    // never come, and still carries its status.
    const noContent = await relay(get("/204"), { app });
    expect({ status: noContent.status, body: await noContent.text() }).toEqual({
      status: 204,
      body: "",
    });
    expect(_testRelayInFlight()).toEqual(NO_PERMITS);
    await relay(get("/head-gzip", { method: "HEAD" }), { app });
    expect(_testRelayInFlight()).toEqual(NO_PERMITS);
    // A refusal that never took one at all.
    expect((await relay(get("/plain"), { app, state: "stopped" })).status).toBe(
      503,
    );
    expect(_testRelayInFlight()).toEqual(NO_PERMITS);
  });

  it("refuses over the shared total even when the app has room", async () => {
    up = startUpstream();
    const a = appRecord(up.port);
    const b = appRecord(up.port, { hostLabel: "other", hostGen: 1 });
    const limits = { maxPerApp: 4, maxTotal: 2 };
    const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
    for (const app of [a, b]) {
      const res = await relay(get("/sse"), { app, ...limits });
      expect(res.status).toBe(200);
      const reader = res.body!.getReader();
      await reader.read();
      readers.push(reader);
    }
    // One open stream holds exactly one permit.
    expect(_testRelayInFlight()).toEqual({ total: 2, perApp: 1 });
    // Neither app is anywhere near its own cap; the office as a whole is full.
    const refused = await relay(get("/plain"), { app: a, ...limits });
    expect(refused.status).toBe(429);
    expect(await refused.text()).toBe(APP_BUSY_BODY);
    // A refusal takes nothing: the counters are exactly where they were.
    expect(_testRelayInFlight()).toEqual({ total: 2, perApp: 1 });
    for (const reader of readers) await reader.cancel();
    await settlesTo(_testRelayInFlight, NO_PERMITS);
  });

  it("refuses over the per-app cap and admits again once one finishes", async () => {
    up = startUpstream();
    const app = appRecord(up.port);
    const open = await Promise.all(
      Array.from({ length: APP_RELAY_MAX_CONCURRENT_PER_APP }, async () => {
        const res = await relay(get("/sse"), { app });
        expect(res.status).toBe(200);
        const reader = res.body!.getReader();
        await reader.read();
        return reader;
      }),
    );
    expect(_testRelayInFlight().perApp).toBe(APP_RELAY_MAX_CONCURRENT_PER_APP);
    const refused = await relay(get("/plain"), { app });
    expect(refused.status).toBe(429);
    expect(await refused.text()).toBe(APP_BUSY_BODY);

    await open.pop()!.cancel();
    await settlesTo(_testRelayInFlight, {
      total: APP_RELAY_MAX_CONCURRENT_PER_APP - 1,
      perApp: APP_RELAY_MAX_CONCURRENT_PER_APP - 1,
    });
    const admitted = await relay(get("/plain"), { app });
    expect(admitted.status).toBe(200);
    await admitted.text();
    await Promise.all(open.map((reader) => reader.cancel()));
    await settlesTo(_testRelayInFlight, NO_PERMITS);
  });

  it("counts by registration identity, so a reused name gets its own bucket", async () => {
    up = startUpstream();
    // Same name and public origin, next registration: a deleted app
    // re-registered while an older response is still unwinding. The two must
    // not share a counter, or the dead app's release would decrement the live
    // app's bucket.
    const gen1 = appRecord(up.port);
    const gen2 = appRecord(up.port);
    _testSetAppRegistrationGeneration(gen2, 2);
    const first = await relay(get("/sse"), { app: gen1 });
    expect(first.status).toBe(200);
    const firstReader = first.body!.getReader();
    await firstReader.read();
    const second = await relay(get("/sse"), { app: gen2 });
    expect(second.status).toBe(200);
    const secondReader = second.body!.getReader();
    await secondReader.read();
    expect(_testRelayInFlight()).toEqual({ total: 2, perApp: 1 });
    await firstReader.cancel();
    await settlesTo(_testRelayInFlight, { total: 1, perApp: 1 });
    await secondReader.cancel();
    await settlesTo(_testRelayInFlight, NO_PERMITS);
  });

  it("retires a live stream synchronously, before its name and port can be reused", async () => {
    // The delete path retires the registration and then frees the name and
    // port in the same turn. The old response must be gone by then - permit
    // back, browser stream aborted, connection to the old port closed - while
    // the app on that port is still running.
    up = startUpstream();
    const retired = appRecord(up.port);
    const oldResponse = await relay(get("/sse"), { app: retired });
    expect(oldResponse.status).toBe(200);
    const oldReader = oldResponse.body!.getReader();
    expect((await oldReader.read()).done).toBe(false);
    expect(_testRelayInFlight()).toEqual({ total: 1, perApp: 1 });

    retireAppRegistration(retired);
    expect(_testRelayInFlight()).toEqual(NO_PERMITS);
    const ended = await oldReader.read().then(
      () => null,
      (error: unknown) => (error as Error).name,
    );
    expect(ended).toBe("AbortError");
    await settlesTo(() => up!.aborted.includes("/sse"), true);
  });
});

// The caller is asked again for as long as the request lives (task deccd025).
// app-access-loss.test.ts has the ways to lose access, through the office.
describe("relay: a member's access", () => {
  // The registry the relay reads, and how often it was read.
  function registry(apps: () => AppRecord[]) {
    const state = { reads: 0 };
    const list = () => (state.reads++, apps());
    return { state, registry: { ...appRegistry, list } as AppRegistry };
  }
  const streamEnd = (reader: ReadableStreamDefaultReader<Uint8Array>) =>
    (async () => {
      while (!(await reader.read()).done);
      return "finished";
    })().catch((error: unknown) => (error as Error).name);

  it("reads the registry once for a pass over every open response, and not at all for a request that is let through", async () => {
    up = startUpstream();
    const app = appRecord(up.port);
    const { state, registry: reg } = registry(() => [app]);
    let asked = 0;
    const access = { allowed: () => (asked++, true), registry: reg };
    const page = await relay(get("/plain"), { app, access });
    expect(await page.text()).toBe("ok");
    const readers = [];
    for (let i = 0; i < 3; i++) {
      const res = await relay(get("/sse"), { app, access });
      readers.push(res.body!.getReader());
      await readers[i]!.read();
    }
    // One ask for each, before its answer went out.
    expect([asked, state.reads]).toEqual([4, 0]);
    recheckOpenAppConnections();
    expect([asked, state.reads]).toEqual([7, 1]);
    for (const reader of readers)
      expect((await reader.read()).done).toBe(false);
    for (const reader of readers) await reader.cancel();
    await settlesTo(_testRelayInFlight, NO_PERMITS);
  });

  // Nothing announces a session that only expires, so no pass runs here: the
  // relay itself asks before it answers.
  for (const [what, path, method] of [
    ["a page", "/cookies", "GET"],
    ["an answer with no body", "/204", "GET"],
    ["a HEAD", "/head-gzip", "HEAD"],
  ] as const)
    it(`answers 401, with nothing of the app's, when the session ended before ${what} came`, async () => {
      up = startUpstream();
      const app = appRecord(up.port);
      const errors = spyOn(console, "error").mockImplementation(() => {});
      try {
        const res = await relay(get(path, { method }), {
          app,
          access: { allowed: () => false, ...registry(() => [app]) },
        });
        expect({
          seen: up.seen.map((r) => r.path),
          status: res.status,
          body: await res.text(),
          cookies: res.headers.getSetCookie(),
          encoding: res.headers.get("Content-Encoding"),
        }).toEqual({
          seen: [path],
          status: 401,
          body: AUTH_REQUIRED_BODY,
          cookies: [],
          encoding: null,
        });
        // The app did nothing wrong.
        expect(errors.mock.calls.length).toBe(0);
      } finally {
        errors.mockRestore();
      }
      expect(_testRelayInFlight()).toEqual(NO_PERMITS);
    });

  it("ends an upload that is still running, at once", async () => {
    let connections = 0;
    const slow = createServer((socket) => {
      connections++;
      socket.on("data", () => {});
      socket.on("error", () => {});
      socket.on("close", () => connections--);
    });
    await new Promise<void>((done) => slow.listen(0, "127.0.0.1", done));
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      const app = appRecord((slow.address() as { port: number }).port);
      let allowed = true;
      const answer = relay(
        get("/upload", {
          method: "POST",
          body: new ReadableStream<Uint8Array>({
            async pull(c) {
              await Bun.sleep(10);
              c.enqueue(new Uint8Array(1024));
            },
          }),
        }),
        { app, access: { allowed: () => allowed, ...registry(() => [app]) } },
      );
      await settlesTo(() => connections, 1);
      recheckOpenAppConnections();
      expect(_testRelayInFlight()).toEqual({ total: 1, perApp: 1 });
      allowed = false;
      recheckOpenAppConnections();
      const outcome = await Promise.race([
        answer.then(async (r) => [r.status, await r.text()]),
        Bun.sleep(1000).then(() => "still waits for the app"),
      ]);
      expect(outcome).toEqual([401, AUTH_REQUIRED_BODY]);
      await settlesTo(() => connections, 0);
      expect(errors.mock.calls.length).toBe(0);
      expect(_testRelayInFlight()).toEqual(NO_PERMITS);
    } finally {
      errors.mockRestore();
      slow.close();
    }
  });

  it("finds on its own timer a session that only expired, and gives each permit back once", async () => {
    _testSetAppAccessRecheckMs(20);
    up = startUpstream();
    const app = appRecord(up.port);
    let expired = false;
    let announced = false;
    const access = {
      // As the office's session check: the first one to find it expired
      // announces it, which starts a pass inside this one.
      allowed: () => {
        if (expired && !announced) {
          announced = true;
          recheckOpenAppConnections();
        }
        return !expired;
      },
      ...registry(() => [app]),
    };
    const member = { id: "m1", name: "Casey" };
    const ends = [];
    for (let i = 0; i < 2; i++) {
      const res = await relay(get("/sse"), { app, access, member });
      const reader = res.body!.getReader();
      await reader.read();
      ends.push(streamEnd(reader));
    }
    // Someone else's, over several ticks of the timer.
    const other = await relay(get("/sse"), {
      app,
      access: { allowed: () => true, ...registry(() => [app]) },
    });
    const otherReader = other.body!.getReader();
    await Bun.sleep(100);
    expect(_testRelayInFlight()).toEqual({ total: 3, perApp: 3 });
    expired = true;
    expect(await Promise.all(ends)).toEqual(["AbortError", "AbortError"]);
    expect(announced).toBe(true);
    expect(_testRelayInFlight()).toEqual({ total: 1, perApp: 1 });
    expect((await otherReader.read()).done).toBe(false);
    await otherReader.cancel();
  });

  it("asks about the app's record as it is now, and lets nobody on when it cannot be read", async () => {
    // The app went to another owner agent, whose room this member can open.
    up = startUpstream();
    const old = appRecord(up.port, { createdByAgentId: "old" });
    const now = appRecord(up.port, { createdByAgentId: "now" });
    let readable = true;
    const { registry: reg } = registry(() => {
      if (!readable) throw new Error("apps.json is corrupt");
      return [now];
    });
    const res = await relay(get("/sse"), {
      app: old,
      access: {
        allowed: (app) => app.createdByAgentId === "now",
        registry: reg,
      },
    });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    recheckOpenAppConnections();
    expect((await reader.read()).done).toBe(false);
    readable = false;
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      recheckOpenAppConnections();
    } finally {
      errors.mockRestore();
    }
    expect(_testRelayInFlight()).toEqual(NO_PERMITS);
    expect(await streamEnd(reader)).toBe("AbortError");
  });
});

// Someone let in by the door of a public app (task 505d8d4f): a smaller share
// of the relay, and an end when the app is made private.
describe("relay: a stranger", () => {
  const NO_STRANGERS = { total: 0, apps: 0 };
  const strangers = () => _testStrangersInFlight("http");

  it("is refused past the strangers' places while a member still gets in, and gives the place back", async () => {
    up = startUpstream();
    const app = appRecord(up.port);
    const places = Array.from({ length: STRANGER_HTTP_PER_APP - 1 }, () =>
      takeStrangerPlace("http", appRegistrationKey(app)),
    );
    expect(places.every((p) => p !== null)).toBe(true);
    const last = await relay(get("/sse"), { app, stranger: true });
    expect(last.status).toBe(200);
    const refused = await relay(get("/plain"), { app, stranger: true });
    expect([refused.status, await refused.text()]).toEqual([
      429,
      APP_BUSY_BODY,
    ]);
    expect(up.seen.map((r) => r.path)).toEqual(["/sse"]);
    const member = { id: "m1", name: "Casey" };
    const admitted = await relay(get("/plain"), { app, member });
    expect([admitted.status, await admitted.text()]).toEqual([200, "ok"]);

    await last.body!.cancel();
    await settlesTo(() => strangers().total, STRANGER_HTTP_PER_APP - 1);
    const next = await relay(get("/plain"), { app, stranger: true });
    expect([next.status, await next.text()]).toEqual([200, "ok"]);
    for (const place of places) place!.release();
    await settlesTo(strangers, NO_STRANGERS);
    await settlesTo(_testRelayInFlight, NO_PERMITS);
  });

  it("gives the place back on every refusal", async () => {
    up = startUpstream();
    const app = appRecord(up.port);
    const answers = [
      await relay(get("/plain"), { app, stranger: true, maxPerApp: 0 }),
      await relay(get("/plain"), {
        app,
        stranger: true,
        proxySecret: () => {
          throw new Error("no key");
        },
      }),
      await relay(get("/plain"), {
        app: appRecord(exclusiveTestPort()),
        stranger: true,
      }),
    ];
    expect(answers.map((r) => r.status)).toEqual([429, 502, 502]);
    expect(strangers()).toEqual(NO_STRANGERS);
    expect(_testRelayInFlight()).toEqual(NO_PERMITS);
  });

  it("sends a body up to the limit; a longer one is a 413, with a length or without", async () => {
    up = startUpstream();
    const app = appRecord(up.port);
    const send = (body: BodyInit, over: { stranger: boolean }) =>
      relay(get("/echo", { method: "POST", body }), {
        app,
        maxStrangerBody: 10,
        ...over,
      });
    const chunked = (...parts: string[]) =>
      new ReadableStream<Uint8Array>({
        async start(c) {
          for (const part of parts) {
            c.enqueue(new TextEncoder().encode(part));
            await Bun.sleep(5);
          }
          c.close();
        },
      });
    const stranger = { stranger: true };
    for (const body of ["0123456789", chunked("01234", "56789")]) {
      const res = await send(body, stranger);
      expect([res.status, await res.text()]).toEqual([200, "0123456789"]);
    }
    expect(up.seen).toHaveLength(2);
    for (const body of ["0123456789a", chunked("01234", "56789", "a")]) {
      const res = await send(body, stranger);
      expect([res.status, await res.text()]).toEqual([
        413,
        APP_BODY_TOO_LARGE_BODY,
      ]);
    }
    // No app saw a cut body as a whole one.
    expect(up.seen).toHaveLength(2);
    expect((await send("0123456789a", { stranger: false })).status).toBe(200);
    await settlesTo(strangers, NO_STRANGERS);
  });

  it("is cut off when the app is made private, at the app too; a member's stream goes on", async () => {
    up = startUpstream();
    const app = appRecord(up.port);
    const open = async (stranger: boolean) => {
      const res = await relay(get("/sse"), { app, stranger });
      const reader = res.body!.getReader();
      expect((await reader.read()).done).toBe(false);
      return reader;
    };
    const stranger = await open(true);
    const member = await open(false);
    closeStrangers(app);
    expect(strangers()).toEqual(NO_STRANGERS);
    const ended = await stranger.read().then(
      (r) => r.done,
      () => true,
    );
    expect(ended).toBe(true);
    await settlesTo(() => up!.aborted.includes("/sse"), true);
    expect((await member.read()).done).toBe(false);
    await member.cancel();
    await settlesTo(_testRelayInFlight, NO_PERMITS);
  });

  it("is cut off before the app answers, too", async () => {
    up = startUpstream();
    const app = appRecord(up.port);
    const waiting = relay(get("/slow-headers"), { app, stranger: true });
    await settlesTo(() => up!.seen.length, 1);
    const started = Date.now();
    closeStrangers(app);
    expect((await waiting).status).toBe(502);
    // The app answers after 2 s.
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(strangers()).toEqual(NO_STRANGERS);
  });

  // The system journal drops an office's lines past about 300 a second, so a
  // stranger who fails on purpose must not write one per request.
  // The lines of the relay only: the whole gate is one process, and a server of
  // an earlier file can still write a late line.
  const relayLines = () => {
    const lines: unknown[][] = [];
    const log = spyOn(console, "error").mockImplementation(
      (...args: unknown[]) => {
        if (typeof args[0] !== "string" || args[0].startsWith("[app"))
          lines.push(args);
      },
    );
    return { lines, restore: () => log.mockRestore() };
  };

  it("writes no log line when they hang up, send too much or lose the app, and one for an app that does not answer", async () => {
    up = startUpstream();
    const app = appRecord(up.port);
    const { lines, restore } = relayLines();
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 3; i++) {
        const gone = new AbortController();
        const hangUp = relay(get("/slow-headers", { signal: gone.signal }), {
          app,
          stranger: true,
        });
        await settlesTo(() => up!.seen.length, i + 1);
        gone.abort();
        statuses.push((await hangUp).status);
        const body = new Blob(["0123456789a"]).stream();
        statuses.push(
          (
            await relay(get("/echo", { method: "POST", body }), {
              app,
              stranger: true,
              maxStrangerBody: 10,
            })
          ).status,
        );
      }
      expect(statuses).toEqual([502, 413, 502, 413, 502, 413]);
      const waiting = relay(get("/slow-headers"), { app, stranger: true });
      await settlesTo(() => up!.seen.length, 4);
      closeStrangers(app);
      expect((await waiting).status).toBe(502);
      expect(lines).toHaveLength(0);

      const dead = appRecord(exclusiveTestPort());
      const ask = async (stranger: boolean) =>
        (await relay(get("/plain"), { app: dead, stranger })).status;
      expect([await ask(true), await ask(true), await ask(true)]).toEqual([
        502, 502, 502,
      ]);
      expect(lines).toHaveLength(1);
      // One line of text: an error object prints about 30.
      expect(lines[0].map((part) => typeof part)).toEqual(["string"]);
      expect(String(lines[0][0])).not.toContain("\n");
      // A member's failure is still in the log.
      expect(await ask(false)).toBe(502);
      expect(lines).toHaveLength(2);
    } finally {
      restore();
    }
  });

  it("writes one log line for an app whatever the office finds wrong with it", async () => {
    const app = appRecord(exclusiveTestPort());
    const { lines, restore } = relayLines();
    try {
      const fails = async (stranger: boolean) => {
        const base = { app, stranger };
        const answers = [
          await relay(get("/plain"), {
            ...base,
            proxySecret: () => {
              throw new Error("no key");
            },
          }),
          await relay(get("/plain"), { ...base, appUid: 1000 }),
        ];
        return answers.map((r) => r.status);
      };
      expect(await fails(true)).toEqual([502, 502]);
      expect(lines).toHaveLength(1);
      // Each of the two writes its line for a member.
      expect(await fails(false)).toEqual([502, 502]);
      expect(lines).toHaveLength(3);
    } finally {
      restore();
    }
  });
});

// The app-view script (task d7ac4f73). A framed page load gets one script
// appended at the end of the document, so the office wrapper learns which page
// the member sees. Every other answer keeps the app's bytes exactly: a direct
// visit, an error page, a non-HTML body, a compressed body, a page whose CSP
// (header or meta) restricts scripts, and a charset that is not UTF-8. A public
// app is the one exception: its direct pages get the mark (at the end).
describe("relay: what a page gets from Isomux", () => {
  const PAGE =
    "<!doctype html><html><head><title>Pasta</title></head><body><p>Pasta</p></body></html>";
  const FRAMED = { "Sec-Fetch-Dest": "iframe", "Sec-Fetch-Mode": "navigate" };
  const DIRECT = { "Sec-Fetch-Dest": "document", "Sec-Fetch-Mode": "navigate" };
  const META_STYLE = `<meta http-equiv="Content-Security-Policy" content="default-src 'self'">`;
  const META_ESCAPED = `<meta http-equiv="Content-Security-Policy" content="default-src &#39;self&#39;; img-src *">`;
  let pages: ReturnType<typeof Bun.serve> | null = null;
  let streamClosed = false;
  let streamCancelled = false;
  const seenEncoding: Record<string, string | null> = {};
  let seenHeaders = new Headers();
  afterEach(async () => {
    await pages?.stop(true);
    pages = null;
  });

  function startPages(): AppRecord {
    streamClosed = false;
    streamCancelled = false;
    const html = (body: BodyInit, headers: Record<string, string> = {}) =>
      new Response(body, {
        headers: { "Content-Type": "text/html; charset=utf-8", ...headers },
      });
    pages = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      idleTimeout: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        seenEncoding[path] = req.headers.get("accept-encoding");
        seenHeaders = new Headers(req.headers);
        switch (path) {
          case "/page":
            return html(PAGE, {
              ETag: '"v1"',
              "Last-Modified": "Wed, 09 Jun 2027 10:18:14 GMT",
              Vary: "Accept-Encoding",
            });
          case "/attachment":
            return html(PAGE, {
              "Content-Disposition": 'Attachment; filename="report.html"',
            });
          case "/inline":
            return html(PAGE, {
              "Content-Disposition": 'inline; filename="attachment.html"',
            });
          case "/partial":
            return new Response(PAGE, {
              status: 206,
              headers: {
                "Content-Type": "text/html; charset=utf-8",
                "Content-Range": `bytes 0-${PAGE.length - 1}/9999`,
              },
            });
          case "/csp-style":
            return html(PAGE, {
              "Content-Security-Policy": "default-src 'self'; img-src *",
              "Content-Security-Policy-Report-Only": "style-src 'none'",
            });
          case "/csp-meta-style":
            return html(PAGE.replace("<head>", `<head>${META_STYLE}`));
          case "/csp-meta-escaped":
            return html(PAGE.replace("<head>", `<head>${META_ESCAPED}`));
          case "/json-csp":
            return new Response('{"a":1}', {
              headers: {
                "Content-Type": "application/json",
                "Content-Security-Policy": "default-src 'self'",
              },
            });
          case "/upper-utf8":
            return html(PAGE, { "Content-Type": 'text/html; charset="UTF-8"' });
          case "/no-charset":
            return html(PAGE, { "Content-Type": "text/html" });
          case "/missing":
            return new Response(PAGE, {
              status: 404,
              headers: { "Content-Type": "text/html; charset=utf-8" },
            });
          case "/json":
            return new Response('{"a":1}', {
              headers: { "Content-Type": "application/json" },
            });
          case "/gzip":
            // The app compresses whatever the relay asked for.
            return html(gzipSync(Buffer.from(PAGE)), {
              "Content-Encoding": "gzip",
            });
          case "/csp-script-src":
            return html(PAGE, {
              "Content-Security-Policy": "script-src 'self'",
            });
          case "/csp-default-src":
            return html(PAGE, {
              "Content-Security-Policy": "img-src *; default-src 'self'",
            });
          case "/csp-script-src-elem":
            return html(PAGE, {
              "Content-Security-Policy": "script-src-elem 'self'",
            });
          case "/csp-second-policy": {
            const h = new Headers({
              "Content-Type": "text/html; charset=utf-8",
            });
            h.append("Content-Security-Policy", "img-src *");
            h.append("Content-Security-Policy", "script-src 'self'");
            return new Response(PAGE, { headers: h });
          }
          case "/csp-frames-only":
            // A policy that says nothing about scripts does not stop it.
            return html(PAGE, {
              "Content-Security-Policy": "frame-ancestors 'self'",
            });
          case "/csp-report-only":
            // Not enforced: nothing is blocked, so nothing stops it.
            return html(PAGE, {
              "Content-Security-Policy-Report-Only": "script-src 'self'",
            });
          case "/csp-meta":
            return html(
              PAGE.replace(
                "<head>",
                `<head><meta http-equiv="Content-Security-Policy" content="script-src 'self'">`,
              ),
            );
          case "/latin1":
            return html(PAGE, {
              "Content-Type": "text/html; charset=iso-8859-1",
            });
          case "/stream": {
            const enc = new TextEncoder();
            const stream = new ReadableStream<Uint8Array>({
              async start(controller) {
                try {
                  controller.enqueue(enc.encode("<!doctype html><p>first</p>"));
                  for (let i = 0; i < 50; i++) {
                    await Bun.sleep(30);
                    controller.enqueue(enc.encode(`<p>${i}</p>`));
                  }
                  controller.close();
                  streamClosed = true;
                } catch {
                  // The consumer went away mid-stream.
                }
              },
              cancel() {
                streamCancelled = true;
              },
            });
            return html(stream);
          }
          default:
            return new Response("no", { status: 500 });
        }
      },
    });
    return appRecord(pages.port as number);
  }

  // Bound to the app's name, which its widget page is under, not its host
  // label.
  const script = () =>
    `<script>${appViewScript(buildPublicOrigin().origin, "hello")}</script>`;
  const varyNames = (res: Response) =>
    (res.headers.get("vary") ?? "")
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean);

  // The bytes an upstream answer has when the relay leaves it alone: the same
  // request with no Sec-Fetch-Dest at all.
  async function directBytes(app: AppRecord, path: string) {
    const res = await relay(get(path), { app });
    return new Uint8Array(await res.arrayBuffer());
  }

  it("appends the script to a framed page, after the app's own bytes", async () => {
    // A second-generation host label: the script names the app, not the host.
    const app = startPages();
    app.hostLabel = "hello-g2";
    app.hostGen = 2;
    const res = await relay(
      get("/page", { headers: { ...FRAMED, "Accept-Encoding": "gzip, br" } }),
      { app },
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(PAGE + script());
    // The app was asked for plain bytes, so there is something to append to.
    expect(seenEncoding["/page"]).toBe("identity");
    // The upstream length and validator name other bytes.
    expect(res.headers.get("content-length")).toBeNull();
    expect(res.headers.get("etag")).toBeNull();
    // A cache keeps the framed copy apart from a direct visit's copy, and
    // keeps the app's own Vary.
    expect(varyNames(res)).toContain("sec-fetch-dest");
    expect(varyNames(res)).toContain("accept-encoding");
    expect(_testRelayInFlight()).toEqual(NO_PERMITS);

    for (const path of [
      "/upper-utf8",
      "/no-charset",
      "/csp-frames-only",
      "/csp-report-only",
    ]) {
      const ok = await relay(get(path, { headers: FRAMED }), { app });
      expect({ path, body: await ok.text() }).toEqual({
        path,
        body: PAGE + script(),
      });
    }
  });

  it("leaves a direct visit's bytes and encoding alone, and still varies on the frame", async () => {
    const app = startPages();
    for (const dest of [undefined, "document"]) {
      const res = await relay(
        get("/page", {
          headers: {
            "Accept-Encoding": "gzip, br",
            ...(dest ? { "Sec-Fetch-Dest": dest } : {}),
          },
        }),
        { app },
      );
      expect(await res.text()).toBe(PAGE);
      expect(seenEncoding["/page"]).toBe("gzip, br");
      expect(res.headers.get("etag")).toBe('"v1"');
      expect(varyNames(res)).toContain("sec-fetch-dest");
    }
  });

  for (const [why, path, init] of [
    ["an error page", "/missing", {}],
    ["a body that is not HTML", "/json", {}],
    ["a compressed body", "/gzip", {}],
    ["a CSP script-src header", "/csp-script-src", {}],
    ["a CSP default-src header", "/csp-default-src", {}],
    ["a CSP script-src-elem header", "/csp-script-src-elem", {}],
    ["a second CSP header that restricts scripts", "/csp-second-policy", {}],
    ["a CSP meta tag", "/csp-meta", {}],
    ["a charset other than UTF-8", "/latin1", {}],
    ["a framed POST", "/page", { method: "POST", body: "x" }],
    ["a page that the browser saves as a file", "/attachment", {}],
    ["a part of a page", "/partial", {}],
  ] as const) {
    it(`keeps the app's bytes for ${why}`, async () => {
      const app = startPages();
      const expected = await directBytes(app, path);
      const res = await relay(get(path, { ...init, headers: FRAMED }), { app });
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(expected);
      expect(_testRelayInFlight()).toEqual(NO_PERMITS);
    });
  }

  // The rewriter sits between the app and the client: it must pass each chunk
  // on as it comes (a server-rendered page streams), and a client that hangs up
  // must still reach the app and return the permit.
  for (const [what, dest, isPublic] of [
    ["a framed page", FRAMED, false],
    ["a direct page of a public app", DIRECT, true],
  ] as const)
    it(`streams ${what} and passes a client's hang-up to the app`, async () => {
      const app = startPages();
      if (isPublic) app.public = true;
      const res = await relay(get("/stream", { headers: dest }), { app });
      const reader = res.body!.getReader();
      const first = await reader.read();
      expect(new TextDecoder().decode(first.value)).toContain("first");
      expect(streamClosed).toBe(false);
      expect(_testRelayInFlight()).toEqual({ total: 1, perApp: 1 });
      await reader.cancel();
      await settlesTo(() => streamCancelled, true);
      await settlesTo(_testRelayInFlight, NO_PERMITS);
      expect(streamClosed).toBe(false);
    });

  // The "Powered by Isomux" mark (task e48158dc): every page of a public app
  // that a person opens directly ends with it, and nothing else changes.
  describe("the mark of a public app", () => {
    function startPublic(): AppRecord {
      const app = startPages();
      app.public = true;
      return app;
    }

    // What the relay added after the app's own page: the text of the mark's
    // style, and every address in it. Null when it added no mark.
    async function markAfter(page: string, body: string) {
      expect(body.slice(0, page.length)).toBe(page);
      const added = body.slice(page.length);
      if (!added.startsWith("<isomux-mark hidden>")) return null;
      const seen = { hosts: 0, scripts: 0, links: [] as string[], style: "" };
      await new HTMLRewriter()
        .on("isomux-mark", { element: () => void seen.hosts++ })
        .on("script", { element: () => void seen.scripts++ })
        .on("style", { text: (t) => void (seen.style += t.text) })
        .on("*", {
          element(el) {
            for (const [name, value] of el.attributes)
              if (/^(xlink:)?href$|^src/.test(name)) seen.links.push(value);
          },
        })
        .transform(new Response(added))
        .text();
      return seen;
    }

    const directives = (policy: string | null) =>
      (policy ?? "").split(";").map((part) => part.trim());

    it("ends each page with one link to Isomux that loads nothing and needs no script", async () => {
      const app = startPublic();
      for (const [path, init] of [
        ["/page", {}],
        ["/page", { method: "POST", body: "x" }],
        ["/missing", {}],
        ["/no-charset", {}],
        ["/inline", {}],
        ["/csp-script-src", {}],
        ["/csp-default-src", {}],
      ] as const) {
        const res = await relay(
          get(path, {
            ...init,
            headers: { ...DIRECT, "Accept-Encoding": "gzip, br" },
          }),
          { app },
        );
        const mark = await markAfter(PAGE, await res.text());
        expect({ path, ...mark }).toEqual({
          path,
          hosts: 1,
          scripts: 0,
          links: ["https://isomux.com"],
          style: expect.stringContaining(":host"),
        });
        expect(mark!.style).not.toMatch(/url\(|@import/i);
        expect(seenEncoding[path]).toBe("identity");
      }
      expect(_testRelayInFlight()).toEqual(NO_PERMITS);
    });

    // A copy from before the app was public has no mark, and a copy with the
    // mark must not outlive the switch back. So neither may answer for the
    // other through a 304.
    it("lets no stored copy of the page be confirmed", async () => {
      const app = startPublic();
      const headers = {
        ...DIRECT,
        "If-None-Match": '"v1"',
        "If-Modified-Since": "Wed, 09 Jun 2027 10:18:14 GMT",
      };
      const res = await relay(get("/page", { headers }), { app });
      expect(await markAfter(PAGE, await res.text())).not.toBeNull();
      expect(seenHeaders.get("if-none-match")).toBeNull();
      expect(seenHeaders.get("if-modified-since")).toBeNull();
      expect(res.headers.get("etag")).toBeNull();
      expect(res.headers.get("last-modified")).toBeNull();
      expect(res.headers.get("content-length")).toBeNull();
      expect(varyNames(res)).toContain("sec-fetch-dest");

      app.public = false;
      const own = await relay(get("/page", { headers }), { app });
      expect(await own.text()).toBe(PAGE);
      expect(seenHeaders.get("if-none-match")).toBe('"v1"');
      expect(own.headers.get("etag")).toBe('"v1"');
      expect(own.headers.get("last-modified")).not.toBeNull();
    });

    it("gives a frame of a public app the script and no mark", async () => {
      const app = startPublic();
      const res = await relay(get("/page", { headers: FRAMED }), { app });
      expect(await res.text()).toBe(PAGE + script());
    });

    for (const [why, path, headers] of [
      [
        "a request that the page's code makes",
        "/page",
        { "Sec-Fetch-Dest": "empty" },
      ],
      ["a client that names no destination", "/page", {}],
      ["a body that is not HTML", "/json-csp", DIRECT],
      ["a compressed body", "/gzip", DIRECT],
      ["a charset other than UTF-8", "/latin1", DIRECT],
      ["a page that the browser saves as a file", "/attachment", DIRECT],
      ["a part of a page", "/partial", DIRECT],
    ] as const) {
      it(`keeps a public app's own bytes and policy for ${why}`, async () => {
        const app = startPages();
        const own = await relay(get(path), { app });
        app.public = true;
        const res = await relay(get(path, { headers }), { app });
        expect(new Uint8Array(await res.arrayBuffer())).toEqual(
          new Uint8Array(await own.arrayBuffer()),
        );
        expect(res.status).toBe(own.status);
        expect(res.headers.get("content-security-policy")).toBe(
          own.headers.get("content-security-policy"),
        );
      });
    }

    it("allows exactly its own style in the page's policies", async () => {
      const app = startPublic();
      const res = await relay(get("/csp-style", { headers: DIRECT }), { app });
      const mark = await markAfter(PAGE, await res.text());
      expect(mark).not.toBeNull();
      const digest = new Bun.CryptoHasher("sha256").update(mark!.style);
      const hash = `'sha256-${digest.digest("base64")}'`;
      expect(directives(res.headers.get("content-security-policy"))).toEqual([
        "default-src 'self'",
        "img-src *",
        `style-src-elem 'self' ${hash}`,
        `frame-ancestors 'self' ${buildPublicOrigin().origin}`,
      ]);
      // The app's report address must not hear of the mark.
      expect(
        directives(res.headers.get("content-security-policy-report-only")),
      ).toEqual(["style-src 'none'", `style-src-elem ${hash}`]);

      const meta = await relay(get("/csp-meta-style", { headers: DIRECT }), {
        app,
      });
      const body = await meta.text();
      const tag = /<meta [^>]*>/.exec(body)![0];
      expect(directives(/ content="([^"]*)"/.exec(tag)?.[1] ?? null)).toEqual([
        "default-src 'self'",
        `style-src-elem 'self' ${hash}`,
      ]);
      expect(await markAfter(PAGE, body.replace(tag, ""))).not.toBeNull();
    });

    // The rewriter does not decode character references, and ";" ends both a
    // reference and a directive: a rewrite would break the app's own policy.
    it("leaves a policy tag with character references as the app wrote it", async () => {
      const app = startPublic();
      const res = await relay(get("/csp-meta-escaped", { headers: DIRECT }), {
        app,
      });
      // It is a page that Isomux handled, not one that it passed by.
      expect(seenEncoding["/csp-meta-escaped"]).toBe("identity");
      expect(await res.text()).toStartWith(
        PAGE.replace("<head>", `<head>${META_ESCAPED}`),
      );
    });
  });
});
