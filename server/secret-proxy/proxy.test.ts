// The secret proxy's boundary cases (internal-docs/secrets-design.md,
// appendix D) and Omnigent's failure cases (secrets-prior-art.md), with stub
// hosts on 127.0.0.1. Values and placeholders are obvious fakes.

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { connect as netConnect, type Socket } from "node:net";

import {
  connectThrough,
  exchange,
  proxyBasic,
  startCompanyProxy,
  startEchoStub,
  startHttpsStub,
  TEST_CLIENT_TOKEN,
  withSwapSets,
  tlsThrough,
} from "../test-support/secret-proxy-stubs.ts";
import { ByteReader } from "./http1.ts";
import { placeholderFor } from "./placeholders.ts";
import {
  createSecretProxy,
  type ProxySecret,
  type ProxySnapshot,
  type ProxyUse,
  type SecretProxy,
} from "./proxy.ts";
import { SCRUB_MARKER } from "./scrub.ts";
import { createCertificateAuthority } from "./x509.ts";

const KEY = Buffer.alloc(32, 3);
const ALICE = { kind: "user", userId: "alice" } as const;
const OFFICE = { kind: "office" } as const;

const VALUE_A = "ghp_FAKEaaaaFAKEaaaaFAKEaaaaFAKEaaaa0001";
const VALUE_B = "fake-header-value-bbbb-0002";
const VALUE_N = "fake-never-listed-value-0003";
const PH_A = placeholderFor(KEY, ALICE, "GH_TOKEN", 1, VALUE_A);
const PH_B = placeholderFor(KEY, OFFICE, "OTHER_KEY", 1, VALUE_B);
const PH_N = placeholderFor(KEY, OFFICE, "NEVER_KEY", 1, VALUE_N);

const SECRETS: ProxySecret[] = [
  {
    scope: "user:alice",
    ownerId: "alice",
    name: "GH_TOKEN",
    value: VALUE_A,
    hosts: ["api.stub.test"],
    form: { kind: "authorization" },
    placeholder: PH_A,
  },
  {
    scope: "office",
    ownerId: null,
    name: "OTHER_KEY",
    value: VALUE_B,
    hosts: ["other.stub.test"],
    form: { kind: "header", header: "x-api-key" },
    placeholder: PH_B,
  },
  // A hand-edited store that lists a never-listed host: the routes refuse
  // it, and the proxy must still tunnel.
  {
    scope: "office",
    ownerId: null,
    name: "NEVER_KEY",
    value: VALUE_N,
    hosts: ["api.anthropic.com"],
    form: { kind: "authorization" },
    placeholder: PH_N,
  },
];
const ALL_VALUES = [VALUE_A, VALUE_B, VALUE_N];
const OWN_UID = process.getuid?.() ?? 1000;
const OTHER_UID = OWN_UID + 1;
// The most body bytes that may leave the upstream while the client reads
// nothing: loopback socket buffers on each hop held 10-14 MiB (measured
// 2026-10-13); without back pressure all 128 MiB leave.
const BACK_PRESSURE_BOUND = 32 * 1024 * 1024;

const officeCa = createCertificateAuthority();
let https: Awaited<ReturnType<typeof startHttpsStub>>;
let echo: Awaited<ReturnType<typeof startEchoStub>>;
let proxy: SecretProxy;
let port = 0;
const uses: ProxyUse[] = [];
const logs: string[] = [];

// Swap sets from the merged secrets and members, unless `extra` gives them.
function snapshot(extra: Partial<ProxySnapshot> = {}): ProxySnapshot {
  const { swappable, ...rest } = extra;
  const made = withSwapSets({
    secrets: SECRETS,
    caCertPem: officeCa.certPem,
    caKeyPem: officeCa.keyPem,
    // The production roots, which do not trust the stubs: tests pass the
    // stub CA through the upstreamRoots option.
    rootsPem: createCertificateAuthority().certPem,
    upstreamProxy: null,
    clientToken: TEST_CLIENT_TOKEN,
    ...rest,
  });
  return swappable ? { ...made, swappable } : made;
}

beforeAll(async () => {
  https = await startHttpsStub(["api.stub.test", "other.stub.test"]);
  echo = await startEchoStub();
  proxy = createSecretProxy(
    snapshot(),
    { use: (u) => uses.push(u), log: (code) => logs.push(code) },
    {
      standIns: {
        "api.stub.test:443": https.port,
        "other.stub.test:443": https.port,
        "tunnel.stub.test:443": echo.port,
        "api.anthropic.com:443": echo.port,
      },
      upstreamRoots: https.ca.certPem,
    },
  );
  port = await proxy.listen(0);
});

afterAll(async () => {
  await proxy.close();
  await https.close();
  await echo.close();
});

beforeEach(() => {
  https.seen.length = 0;
  echo.received.length = 0;
  uses.length = 0;
});

// One request on a fresh TLS connection to `host` through the proxy.
async function request(
  host: string,
  raw: string,
  servername: string | null = host,
) {
  const socket = await tlsThrough(port, host, officeCa, servername);
  const reader = new ByteReader(socket);
  try {
    return await exchange(socket, reader, raw);
  } finally {
    socket.destroy();
  }
}

const get = (path: string, headers: string[] = [], host = "api.stub.test") =>
  `GET ${path} HTTP/1.1\r\nHost: ${host}\r\n${headers.map((h) => `${h}\r\n`).join("")}\r\n`;

function header(name: string, seen = https.seen[0]) {
  return seen?.headers.find(([n]) => n.toLowerCase() === name)?.[1];
}

function expectNoValue(text: string | undefined) {
  for (const value of ALL_VALUES) expect(text ?? "").not.toContain(value);
}

describe("injection on a listed host", () => {
  test("a Bearer placeholder becomes the value at the listed host", async () => {
    const response = await request(
      "api.stub.test",
      get("/headers?q=1", [`Authorization: Bearer ${PH_A}`]),
    );
    expect(https.seen).toHaveLength(1);
    expect(header("authorization")).toBe(`Bearer ${VALUE_A}`);
    expect(response?.status).toBe(200);
    // The stub echoed the value; the scrub removed it on the way back.
    expectNoValue(response?.body);
    expect(response?.body).toContain(SCRUB_MARKER);
  });

  test("one use row per swap, with the path and no query", async () => {
    await request(
      "api.stub.test",
      get("/repos/x?token=secret", [`Authorization: Bearer ${PH_A}`]),
    );
    expect(uses).toEqual([
      {
        scope: "user:alice",
        ownerId: "alice",
        name: "GH_TOKEN",
        host: "api.stub.test",
        method: "GET",
        path: "/repos/x",
      },
    ]);
  });

  test("Basic: the placeholder as the password or the user is swapped after decoding", async () => {
    const asPassword = Buffer.from(`x-access-token:${PH_A}`).toString("base64");
    await request(
      "api.stub.test",
      get("/", [`Authorization: Basic ${asPassword}`]),
    );
    expect(header("authorization")).toBe(
      `Basic ${Buffer.from(`x-access-token:${VALUE_A}`).toString("base64")}`,
    );
    https.seen.length = 0;
    const asUser = Buffer.from(`${PH_A}:x`).toString("base64");
    await request(
      "api.stub.test",
      get("/", [`authorization: basic ${asUser}`]),
    );
    expect(header("authorization")).toBe(
      `basic ${Buffer.from(`${VALUE_A}:x`).toString("base64")}`,
    );
  });

  test("a header-form secret is swapped in its named header only", async () => {
    await request(
      "other.stub.test",
      get(
        "/",
        [
          `X-Api-Key: ${PH_B}`,
          `X-Other: ${PH_B}`,
          `Authorization: Bearer ${PH_B}`,
        ],
        "other.stub.test",
      ),
    );
    expect(header("x-api-key")).toBe(VALUE_B);
    expect(header("x-other")).toBe(PH_B);
    expect(header("authorization")).toBe(`Bearer ${PH_B}`);
  });

  test("an MCP request (JSON-RPC POST, streamable HTTP) gets the value in its header and keeps its body", async () => {
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {} },
    });
    const response = await request(
      "api.stub.test",
      `POST /mcp HTTP/1.1\r\nHost: api.stub.test\r\nAuthorization: Bearer ${PH_A}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nMcp-Protocol-Version: 2025-06-18\r\nContent-Length: ${body.length}\r\n\r\n${body}`,
    );
    expect(response?.status).toBe(200);
    expect(header("authorization")).toBe(`Bearer ${VALUE_A}`);
    expect(header("mcp-protocol-version")).toBe("2025-06-18");
    expect(https.seen[0].body).toBe(body);
    expect(uses.map((u) => u.path)).toEqual(["/mcp"]);
  });

  test("a placeholder in the body, the query or another header is not swapped", async () => {
    const body = `token=${PH_A}`;
    await request(
      "api.stub.test",
      `POST /x?t=${PH_A} HTTP/1.1\r\nHost: api.stub.test\r\nX-Token: ${PH_A}\r\nContent-Length: ${body.length}\r\n\r\n${body}`,
    );
    const seen = https.seen[0];
    expect(seen.body).toBe(body);
    expect(seen.target).toBe(`/x?t=${PH_A}`);
    expect(header("x-token")).toBe(PH_A);
    expect(uses).toHaveLength(0);
  });
});

describe("Omnigent's failure cases", () => {
  test("a placeholder sent to a terminated host that its secret does not list gets 403, and nothing is forwarded", async () => {
    const response = await request(
      "other.stub.test",
      get("/", [`Authorization: Bearer ${PH_A}`], "other.stub.test"),
    );
    expect(response?.status).toBe(403);
    expect(response?.body).toContain("GH_TOKEN");
    expect(response?.body).toContain("other.stub.test");
    expect(https.seen).toHaveLength(0);
    expect(uses).toHaveLength(0);
  });

  test("TRACE and OPTIONS to a listed host carry no value", async () => {
    for (const method of ["TRACE", "OPTIONS"]) {
      https.seen.length = 0;
      await request(
        "api.stub.test",
        `${method} / HTTP/1.1\r\nHost: api.stub.test\r\nAuthorization: Bearer ${PH_A}\r\n\r\n`,
      );
      expect(https.seen).toHaveLength(1);
      expect(header("authorization")).toBe(`Bearer ${PH_A}`);
    }
    expect(uses).toHaveLength(0);
  });

  test("a client's own Authorization that is no placeholder goes through untouched", async () => {
    const raw =
      "POST /api/v3/things?a=1 HTTP/1.1\r\n" +
      "Host: api.stub.test\r\n" +
      "User-Agent: codex/0.160\r\n" +
      "Authorization: Bearer fake-client-own-token\r\n" +
      "X-Mixed-Case: Keep This\r\n" +
      "Accept: */*\r\n" +
      "Content-Length: 5\r\n\r\nhello";
    const response = await request("api.stub.test", raw);
    expect(response?.status).toBe(200);
    const seen = https.seen[0];
    expect(seen.method).toBe("POST");
    expect(seen.target).toBe("/api/v3/things?a=1");
    expect(seen.body).toBe("hello");
    expect(seen.headers).toEqual([
      ["Host", "api.stub.test"],
      ["User-Agent", "codex/0.160"],
      ["Authorization", "Bearer fake-client-own-token"],
      ["X-Mixed-Case", "Keep This"],
      ["Accept", "*/*"],
      ["Content-Length", "5"],
    ]);
  });
});

describe("tunnels", () => {
  test("a host that no secret lists is a tunnel and gets only the placeholder", async () => {
    const tunnel = await connectThrough(port, "tunnel.stub.test:443");
    if ("refused" in tunnel) throw new Error("refused");
    tunnel.socket.write(`Authorization: Bearer ${PH_A}\r\n`);
    const back = await tunnel.reader.read(4096);
    tunnel.socket.destroy();
    expect(back?.toString()).toContain(PH_A);
    expect(echo.received.join("")).toContain(PH_A);
    expectNoValue(echo.received.join(""));
  });

  test("a never-listed host is always a tunnel, even when a stored secret lists it", async () => {
    const tunnel = await connectThrough(port, "api.anthropic.com:443");
    if ("refused" in tunnel) throw new Error("refused");
    // Plain text, not TLS: a terminating proxy would not pass it through.
    tunnel.socket.write(`Authorization: Bearer ${PH_N}\r\n`);
    const back = await tunnel.reader.read(4096);
    tunnel.socket.destroy();
    expect(back?.toString()).toContain(PH_N);
    expect(echo.received.join("")).toContain(PH_N);
    expectNoValue(echo.received.join(""));
  });

  test("a listed host on another port is a tunnel", async () => {
    const tunnel = await connectThrough(port, "api.stub.test:8443");
    // No stand-in for 8443 and no DNS for the name: the tunnel cannot open.
    expect("refused" in tunnel && tunnel.refused.status).toBe(502);
  });

  test("a request that is not CONNECT gets 405", async () => {
    const socket = await new Promise<Socket>((resolve) => {
      const s = netConnect(port, "127.0.0.1", () => resolve(s));
    });
    const reader = new ByteReader(socket);
    socket.write(
      `GET http://api.stub.test/ HTTP/1.1\r\nHost: api.stub.test\r\n${proxyBasic(TEST_CLIENT_TOKEN)}\r\n\r\n`,
    );
    const head = (await reader.read(4096))?.toString() ?? "";
    socket.destroy();
    expect(head.startsWith("HTTP/1.1 405")).toBe(true);
  });
});

describe("421: CONNECT, SNI and Host must agree on every request", () => {
  test("a Host that names another host", async () => {
    const response = await request(
      "api.stub.test",
      get("/", [`Authorization: Bearer ${PH_A}`], "other.stub.test"),
    );
    expect(response?.status).toBe(421);
    expect(https.seen).toHaveLength(0);
  });

  test("the second request on a kept-alive connection with another Host", async () => {
    const socket = await tlsThrough(port, "api.stub.test", officeCa);
    const reader = new ByteReader(socket);
    const first = await exchange(
      socket,
      reader,
      get("/one", [`Authorization: Bearer ${PH_A}`]),
    );
    const second = await exchange(
      socket,
      reader,
      get("/two", [`Authorization: Bearer ${PH_A}`], "other.stub.test"),
    );
    socket.destroy();
    expect(first?.status).toBe(200);
    expect(second?.status).toBe(421);
    expect(https.seen.map((s) => s.target)).toEqual(["/one"]);
  });

  test("an absolute-form target that names another host", async () => {
    const response = await request(
      "api.stub.test",
      `GET https://other.stub.test/ HTTP/1.1\r\nHost: api.stub.test\r\nAuthorization: Bearer ${PH_A}\r\n\r\n`,
    );
    expect(response?.status).toBe(421);
    expect(https.seen).toHaveLength(0);
  });

  test("an absolute-form target that names the CONNECT host is sent as a path", async () => {
    await request(
      "api.stub.test",
      `GET https://api.stub.test/abs?x=1 HTTP/1.1\r\nHost: api.stub.test\r\n\r\n`,
    );
    expect(https.seen[0].target).toBe("/abs?x=1");
  });

  test("Host compare: case and :443 are the same host, a trailing dot is not", async () => {
    const same = await request(
      "api.stub.test",
      get("/", [], "API.Stub.Test:443"),
    );
    expect(same?.status).toBe(200);
    expect(header("host")).toBe("api.stub.test");
    const dot = await request("api.stub.test", get("/", [], "api.stub.test."));
    expect(dot?.status).toBe(421);
  });

  test("an SNI that names another listed host", async () => {
    const response = await request(
      "api.stub.test",
      get("/", [`Authorization: Bearer ${PH_A}`]),
      "other.stub.test",
    );
    expect(response?.status).toBe(421);
    expect(https.seen).toHaveLength(0);
  });

  test("no SNI", async () => {
    const response = await request(
      "api.stub.test",
      get("/", [`Authorization: Bearer ${PH_A}`]),
      null,
    );
    expect(response?.status).toBe(421);
    expect(https.seen).toHaveLength(0);
  });

  test("an SNI that names an unlisted host: no certificate, no request", async () => {
    const outcome = await tlsThrough(
      port,
      "api.stub.test",
      officeCa,
      "tunnel.stub.test",
    ).then(
      (socket) => {
        socket.destroy();
        return "connected";
      },
      () => "refused",
    );
    expect(outcome).toBe("refused");
    expect(https.seen).toHaveLength(0);
  });
});

describe("400 and 501: framing and protocols the proxy refuses", () => {
  test("Content-Length with Transfer-Encoding", async () => {
    const response = await request(
      "api.stub.test",
      `POST / HTTP/1.1\r\nHost: api.stub.test\r\nAuthorization: Bearer ${PH_A}\r\nContent-Length: 5\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n`,
    );
    expect(response?.status).toBe(400);
    expect(https.seen).toHaveLength(0);
  });

  test("two Host fields", async () => {
    const response = await request(
      "api.stub.test",
      get("/", [`Authorization: Bearer ${PH_A}`, "Host: other.stub.test"]),
    );
    expect(response?.status).toBe(400);
    expect(https.seen).toHaveLength(0);
  });

  test("two Authorization fields", async () => {
    const response = await request(
      "api.stub.test",
      get("/", [`Authorization: Bearer ${PH_A}`, "Authorization: Bearer x"]),
    );
    expect(response?.status).toBe(400);
    expect(https.seen).toHaveLength(0);
  });

  test("an Upgrade request and a CONNECT inside the tunnel", async () => {
    const upgrade = await request(
      "api.stub.test",
      get("/ws", [
        `Authorization: Bearer ${PH_A}`,
        "Connection: Upgrade",
        "Upgrade: websocket",
      ]),
    );
    expect(upgrade?.status).toBe(501);
    const inner = await request(
      "api.stub.test",
      "CONNECT api.stub.test:443 HTTP/1.1\r\nHost: api.stub.test\r\n\r\n",
    );
    expect(inner?.status).toBe(501);
    expect(https.seen).toHaveLength(0);
  });

  test("Expect: 100-continue does not hang", async () => {
    const socket = await tlsThrough(port, "api.stub.test", officeCa);
    const reader = new ByteReader(socket);
    socket.write(
      `POST /up HTTP/1.1\r\nHost: api.stub.test\r\nAuthorization: Bearer ${PH_A}\r\nExpect: 100-continue\r\nContent-Length: 4\r\n\r\n`,
    );
    setTimeout(() => socket.write("data"), 50);
    const response = await exchange(socket, reader, "");
    socket.destroy();
    expect(response?.status).toBe(200);
    expect(https.seen[0].body).toBe("data");
  });
});

describe("responses", () => {
  test("a redirect is returned, not followed", async () => {
    const response = await request(
      "api.stub.test",
      get("/redirect", [`Authorization: Bearer ${PH_A}`]),
    );
    expect(response?.status).toBe(302);
    expect(response?.headers).toContainEqual([
      "Location",
      "https://other.stub.test/landing",
    ]);
    expect(https.seen).toHaveLength(1);
  });

  test("the raw, URL-encoded and base64 forms are scrubbed from headers and body; hex is the known limit", async () => {
    const response = await request(
      "api.stub.test",
      get(`/reflect?v=${encodeURIComponent(VALUE_A)}`, [
        `Authorization: Bearer ${PH_A}`,
      ]),
    );
    const text = `${JSON.stringify(response?.headers)}\n${response?.body}`;
    expectNoValue(text);
    expect(text).not.toContain(encodeURIComponent(VALUE_A));
    expect(text).not.toContain(
      Buffer.from(`user:${VALUE_A}`).toString("base64"),
    );
    expect(text).not.toContain(Buffer.from(VALUE_A).toString("base64"));
    // Known limit (section 2.5): a reflection in an encoding the scrub does
    // not know reaches the client.
    expect(text).toContain(Buffer.from(VALUE_A).toString("hex"));
  });

  test("a value split across two chunks is scrubbed", async () => {
    const response = await request(
      "api.stub.test",
      get(`/split?v=${encodeURIComponent(VALUE_A)}`, [
        `Authorization: Bearer ${PH_A}`,
      ]),
    );
    expect(response?.body).toBe(`a=${SCRUB_MARKER};`);
  });

  test("a gzip body is decoded and scrubbed, and a swapped request asks for identity", async () => {
    const response = await request(
      "api.stub.test",
      get(`/gzip?v=${encodeURIComponent(VALUE_A)}`, [
        `Authorization: Bearer ${PH_A}`,
        "Accept-Encoding: gzip, br",
      ]),
    );
    expect(header("accept-encoding")).toBe("identity");
    expect(response?.body).toBe(`gz=${SCRUB_MARKER}`);
    expect(response?.headers.map(([n]) => n.toLowerCase())).not.toContain(
      "content-encoding",
    );
  });

  test("an unswapped request asks only for codings the scrub decodes", async () => {
    await request(
      "api.stub.test",
      get("/", ["Accept-Encoding: zstd, gzip;q=0.5, br"]),
    );
    expect(header("accept-encoding")).toBe("gzip;q=0.5, br");
    https.seen.length = 0;
    await request("api.stub.test", get("/", ["Accept-Encoding: zstd"]));
    expect(header("accept-encoding")).toBe("identity");
  });

  test("a content coding the scrub cannot decode gets 502", async () => {
    const response = await request("api.stub.test", get("/zstd"));
    expect(response?.status).toBe(502);
  });

  test("HEAD keeps its Content-Length and has no body", async () => {
    const socket = await tlsThrough(port, "api.stub.test", officeCa);
    const reader = new ByteReader(socket);
    const head = await exchange(
      socket,
      reader,
      "HEAD / HTTP/1.1\r\nHost: api.stub.test\r\n\r\n",
    );
    const next = await exchange(socket, reader, get("/after"));
    socket.destroy();
    expect(head?.status).toBe(200);
    expect(head?.headers).toContainEqual(["Content-Length", "2"]);
    expect(next?.status).toBe(200);
  });
});

describe("upstream trust", () => {
  test("an upstream that the proxy's roots do not trust gets 502 and no value", async () => {
    const strict = createSecretProxy(
      snapshot(),
      { use: () => {} },
      { standIns: { "api.stub.test:443": https.port } },
    );
    const strictPort = await strict.listen(0);
    try {
      const socket = await tlsThrough(strictPort, "api.stub.test", officeCa);
      const response = await exchange(
        socket,
        new ByteReader(socket),
        get("/", [`Authorization: Bearer ${PH_A}`]),
      );
      socket.destroy();
      expect(response?.status).toBe(502);
      expect(https.seen).toHaveLength(0);
    } finally {
      await strict.close();
    }
  });
});

describe("back pressure", () => {
  // Each case runs until the byte count stops growing for QUIET_MS: with back
  // pressure the socket buffers fill and the count stalls well under the
  // bound; without it the whole 128 MiB moves.
  const QUIET_MS = 300;

  test("a client that reads nothing holds the upstream back", async () => {
    const socket = await tlsThrough(port, "api.stub.test", officeCa);
    // The client never reads: its socket stays paused.
    socket.pause();
    socket.write(
      `GET /big?mb=128 HTTP/1.1\r\nHost: api.stub.test\r\nAuthorization: Bearer ${PH_A}\r\n\r\n`,
    );
    let last = -1;
    while (https.counters.bigSent !== last) {
      last = https.counters.bigSent;
      await Bun.sleep(QUIET_MS);
    }
    socket.destroy();
    expect(last).toBeGreaterThan(0);
    expect(last).toBeLessThan(BACK_PRESSURE_BOUND);
  });

  test("an upstream that reads nothing holds an upload back", async () => {
    const socket = await tlsThrough(port, "api.stub.test", officeCa);
    const total = 128 * 1024 * 1024;
    socket.write(
      `PUT /sink HTTP/1.1\r\nHost: api.stub.test\r\nAuthorization: Bearer ${PH_A}\r\nContent-Length: ${total}\r\n\r\n`,
    );
    // Write as fast as the proxy takes it, until no drain comes.
    const piece = Buffer.alloc(64 * 1024, 0x62);
    let taken = 0;
    while (taken < total) {
      const fits = socket.write(piece);
      taken += piece.length;
      if (fits) continue;
      const drained = await Promise.race([
        new Promise<boolean>((resolve) =>
          socket.once("drain", () => resolve(true)),
        ),
        Bun.sleep(QUIET_MS).then(() => false),
      ]);
      if (!drained) break;
    }
    socket.destroy();
    expect(https.seen.map((s) => s.target)).toEqual(["/sink"]);
    expect(taken).toBeGreaterThan(0);
    expect(taken).toBeLessThan(BACK_PRESSURE_BOUND);
  });
});

describe("the upstream name check", () => {
  test("an upstream with a trusted certificate for another name gets 502 and no request", async () => {
    const wrong = await startHttpsStub(["wrong.stub.test"]);
    const strict = createSecretProxy(
      snapshot(),
      { use: () => {} },
      {
        standIns: { "api.stub.test:443": wrong.port },
        upstreamRoots: wrong.ca.certPem,
      },
    );
    const strictPort = await strict.listen(0);
    try {
      const socket = await tlsThrough(strictPort, "api.stub.test", officeCa);
      const response = await exchange(
        socket,
        new ByteReader(socket),
        get("/", [`Authorization: Bearer ${PH_A}`]),
      );
      socket.destroy();
      expect(response?.status).toBe(502);
      expect(wrong.seen).toHaveLength(0);
    } finally {
      await strict.close();
      await wrong.close();
    }
  });
});

describe("short values are not scrubbed", () => {
  test("a value under the floor leaves a response byte-identical; an 8-character value is scrubbed raw and in Basic", async () => {
    const short = "abc";
    const eight = "fake1234";
    const own = createSecretProxy(
      snapshot({
        secrets: [
          {
            ...SECRETS[0],
            name: "SHORT",
            value: short,
            placeholder: "short-placeholder-0000000000",
          },
          {
            ...SECRETS[0],
            name: "EIGHT",
            value: eight,
            placeholder: "eight-placeholder-0000000000",
          },
        ],
      }),
      { use: () => {} },
      {
        standIns: { "api.stub.test:443": https.port },
        upstreamRoots: https.ca.certPem,
      },
    );
    const ownPort = await own.listen(0);
    const fetchVia = async (path: string) => {
      const socket = await tlsThrough(ownPort, "api.stub.test", officeCa);
      const response = await exchange(
        socket,
        new ByteReader(socket),
        get(path),
      );
      socket.destroy();
      return response;
    };
    try {
      const shortResponse = await fetchVia(`/reflect?v=${short}`);
      expect(shortResponse?.body).toBe(
        [
          `raw=${short}`,
          `url=${short}`,
          `basic=${Buffer.from(`user:${short}`).toString("base64")}`,
          `b64=${Buffer.from(short).toString("base64")}`,
          `hex=${Buffer.from(short).toString("hex")}`,
        ].join("\n"),
      );
      const eightResponse = await fetchVia(`/reflect?v=${eight}`);
      expect(eightResponse?.body).not.toContain(eight);
      expect(eightResponse?.body).not.toContain(
        Buffer.from(`user:${eight}`).toString("base64"),
      );
    } finally {
      await own.close();
    }
  });
});

describe("a company proxy is chained", () => {
  test("a terminated host's TLS goes through it and still verifies; NO_PROXY hosts skip it", async () => {
    const company = await startCompanyProxy({
      "api.stub.test:443": https.port,
      "tunnel.stub.test:443": echo.port,
    });
    const chained = createSecretProxy(
      snapshot({
        upstreamProxy: {
          url: `http://127.0.0.1:${company.port}`,
          noProxy: "localhost,.internal.test",
        },
      }),
      { use: () => {} },
      { upstreamRoots: https.ca.certPem },
    );
    const chainedPort = await chained.listen(0);
    try {
      const socket = await tlsThrough(chainedPort, "api.stub.test", officeCa);
      const response = await exchange(
        socket,
        new ByteReader(socket),
        get("/headers", [`Authorization: Bearer ${PH_A}`]),
      );
      socket.destroy();
      expect(response?.status).toBe(200);
      expect(header("authorization")).toBe(`Bearer ${VALUE_A}`);
      expect(https.seen[0].sni).toBe("api.stub.test");

      const tunnel = await connectThrough(chainedPort, "tunnel.stub.test:443");
      if ("refused" in tunnel) throw new Error("refused");
      tunnel.socket.write("ping");
      expect((await tunnel.reader.read(16))?.toString()).toBe("ping");
      tunnel.socket.destroy();

      // NO_PROXY: no CONNECT to the company proxy; the direct connection
      // fails, as the name does not resolve.
      const direct = await connectThrough(chainedPort, "db.internal.test:443");
      expect("refused" in direct && direct.refused.status).toBe(502);
      expect(company.connects).toEqual([
        "api.stub.test:443",
        "tunnel.stub.test:443",
      ]);
    } finally {
      await chained.close();
      await company.close();
    }
  });
});

// Task 91296ea8: the proxy listens on loopback TCP, which every OS user on the
// box can reach. Only a client with the office's proxy password gets a tunnel,
// a terminated host or the company proxy's login.
describe("only a client with the office's proxy password is served", () => {
  const COMPANY_AUTH = `Basic ${Buffer.from("dummyuser:dummypass").toString("base64")}`;
  let company: Awaited<ReturnType<typeof startCompanyProxy>>;
  let chained: SecretProxy;
  let chainedPort = 0;
  const chainedLogs: string[] = [];

  beforeAll(async () => {
    company = await startCompanyProxy({
      "unlisted.stub.test:22": echo.port,
      "api.stub.test:443": https.port,
    });
    chained = createSecretProxy(
      snapshot({
        upstreamProxy: {
          url: `http://dummyuser:dummypass@127.0.0.1:${company.port}`,
          noProxy: "",
        },
      }),
      { use: () => {}, log: (code) => chainedLogs.push(code) },
      // Every client here is another OS user, which needs the password.
      { upstreamRoots: https.ca.certPem, peerUid: async () => OTHER_UID },
    );
    chainedPort = await chained.listen(0);
  });

  afterAll(async () => {
    await chained.close();
    await company.close();
  });

  beforeEach(() => {
    company.connects.length = 0;
    company.authorizations.length = 0;
    chainedLogs.length = 0;
  });

  const encoded = (text: string) =>
    `Proxy-Authorization: Basic ${Buffer.from(text).toString("base64")}`;
  const refused: [string, string, string[]][] = [
    ["no credential, to a tunnel", "unlisted.stub.test:22", []],
    ["no credential, to a listed host", "api.stub.test:443", []],
    [
      "a wrong password",
      "unlisted.stub.test:22",
      [proxyBasic("fake-wrong-token")],
    ],
    [
      "the password with one more character",
      "unlisted.stub.test:22",
      [proxyBasic(`${TEST_CLIENT_TOKEN}x`)],
    ],
    [
      "the password without its last character",
      "unlisted.stub.test:22",
      [proxyBasic(TEST_CLIENT_TOKEN.slice(0, -1))],
    ],
    [
      "the password as the user name",
      "unlisted.stub.test:22",
      [encoded(`${TEST_CLIENT_TOKEN}:other`)],
    ],
    [
      "the password with no user name separator",
      "unlisted.stub.test:22",
      [encoded(TEST_CLIENT_TOKEN)],
    ],
    [
      "another scheme",
      "unlisted.stub.test:22",
      [proxyBasic(TEST_CLIENT_TOKEN).replace("Basic", "Bearer")],
    ],
    [
      "the right password, then a wrong one",
      "unlisted.stub.test:22",
      [proxyBasic(TEST_CLIENT_TOKEN), proxyBasic("fake-wrong-token")],
    ],
    [
      "a wrong password, then the right one",
      "unlisted.stub.test:22",
      [proxyBasic("fake-wrong-token"), proxyBasic(TEST_CLIENT_TOKEN)],
    ],
    [
      "the right password, then a wrong one in lower case",
      "unlisted.stub.test:22",
      [
        proxyBasic(TEST_CLIENT_TOKEN),
        proxyBasic("fake-wrong-token").toLowerCase(),
      ],
    ],
  ];

  for (const [name, authority, auth] of refused)
    test(`${name}: 407 with a Basic challenge, nothing opened, no log line`, async () => {
      const outcome = await connectThrough(chainedPort, authority, auth);
      if (!("refused" in outcome)) {
        outcome.socket.destroy();
        throw new Error("the proxy opened a tunnel");
      }
      expect(outcome.refused.status).toBe(407);
      const challenge = outcome.refused.headers.find(
        ([header]) => header.toLowerCase() === "proxy-authenticate",
      )?.[1];
      // git sends its credential only after this challenge.
      expect(challenge?.toLowerCase().startsWith("basic")).toBe(true);
      expect(company.connects).toEqual([]);
      expect(https.seen).toEqual([]);
      // git's first CONNECT on every connection gets a 407.
      expect(chainedLogs).toEqual([]);
    });

  const served: [string, string[]][] = [
    ["an agent's credential", [proxyBasic(TEST_CLIENT_TOKEN)]],
    ["another user name", [proxyBasic(TEST_CLIENT_TOKEN, "git")]],
    [
      "a lower-case header name and scheme",
      [
        proxyBasic(TEST_CLIENT_TOKEN).replace(
          "Proxy-Authorization: Basic",
          "proxy-authorization: basic",
        ),
      ],
    ],
  ];

  for (const [name, auth] of served)
    test(`${name}: the tunnel chains with the company proxy's login`, async () => {
      const tunnel = await connectThrough(
        chainedPort,
        "unlisted.stub.test:22",
        auth,
      );
      if ("refused" in tunnel)
        throw new Error(`refused ${tunnel.refused.status}`);
      tunnel.socket.write("ping");
      expect((await tunnel.reader.read(16))?.toString()).toBe("ping");
      tunnel.socket.destroy();
      expect(company.connects).toEqual(["unlisted.stub.test:22"]);
      expect(company.authorizations).toEqual([COMPANY_AUTH]);
    });

  test("an agent's credential reaches a listed host, with the value swapped", async () => {
    const socket = await tlsThrough(chainedPort, "api.stub.test", officeCa);
    const response = await exchange(
      socket,
      new ByteReader(socket),
      get("/headers", [`Authorization: Bearer ${PH_A}`]),
    );
    socket.destroy();
    expect(response?.status).toBe(200);
    expect(header("authorization")).toBe(`Bearer ${VALUE_A}`);
    expect(company.connects).toEqual(["api.stub.test:443"]);
  });

  test("a new snapshot's password applies on the next CONNECT", async () => {
    const base = {
      upstreamProxy: {
        url: `http://dummyuser:dummypass@127.0.0.1:${company.port}`,
        noProxy: "",
      },
    };
    chained.update(snapshot({ ...base, clientToken: "fake-next-token-0002" }));
    try {
      const old = await connectThrough(chainedPort, "unlisted.stub.test:22");
      if (!("refused" in old)) {
        old.socket.destroy();
        throw new Error("the previous password opened a tunnel");
      }
      expect(old.refused.status).toBe(407);
      const next = await connectThrough(chainedPort, "unlisted.stub.test:22", [
        proxyBasic("fake-next-token-0002"),
      ]);
      if ("refused" in next) throw new Error(`refused ${next.refused.status}`);
      next.socket.destroy();
      expect(company.connects).toEqual(["unlisted.stub.test:22"]);
    } finally {
      chained.update(snapshot(base));
    }
  });
});

// Headless Chrome drops the password from HTTPS_PROXY and ignores
// SSL_CERT_FILE; git sends the password only after a 407. So a client of the
// office's own OS user needs no password, and a browser at a secret's host
// gets a plain tunnel (internal-docs/secrets-design.md, section 2.2).
describe("a client of the office's own OS user", () => {
  const CHROME =
    "User-Agent: Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/151.0.0.0 Safari/537.36";
  const GIT = "User-Agent: git/2.43.0";
  let own: SecretProxy;
  let ownPort = 0;
  const ownUses: ProxyUse[] = [];
  let lookup: (socket: Socket) => Promise<number | null>;
  let lookups = 0;

  beforeAll(async () => {
    own = createSecretProxy(
      snapshot(),
      { use: (u) => ownUses.push(u) },
      {
        standIns: {
          "api.stub.test:443": https.port,
          "tunnel.stub.test:443": echo.port,
        },
        upstreamRoots: https.ca.certPem,
        peerUid: (socket) => {
          lookups += 1;
          return lookup(socket);
        },
      },
    );
    ownPort = await own.listen(0);
  });

  afterAll(() => own.close());

  beforeEach(() => {
    ownUses.length = 0;
    lookups = 0;
    lookup = async () => OWN_UID;
  });

  async function expect407(
    outcome: Awaited<ReturnType<typeof connectThrough>>,
  ) {
    if (!("refused" in outcome)) {
      outcome.socket.destroy();
      throw new Error("the proxy opened a tunnel");
    }
    expect(outcome.refused.status).toBe(407);
    const challenge = outcome.refused.headers.find(
      ([name]) => name.toLowerCase() === "proxy-authenticate",
    )?.[1];
    expect(challenge?.toLowerCase().startsWith("basic")).toBe(true);
  }

  async function expectEcho(authority: string, auth: string[]) {
    const tunnel = await connectThrough(ownPort, authority, auth);
    if ("refused" in tunnel)
      throw new Error(`refused ${tunnel.refused.status}`);
    tunnel.socket.write("ping");
    expect((await tunnel.reader.read(16))?.toString()).toBe("ping");
    tunnel.socket.destroy();
  }

  // Raw request bytes on a fresh connection; the first response line.
  async function rawStatus(bytes: string) {
    const socket = await new Promise<Socket>((resolve) => {
      const s = netConnect(ownPort, "127.0.0.1", () => resolve(s));
    });
    const reader = new ByteReader(socket);
    socket.write(bytes);
    const head = (await reader.read(4096))?.toString() ?? "";
    socket.destroy();
    return head.split("\r\n")[0];
  }

  test("without the password, a host no secret lists is a tunnel", async () => {
    await expectEcho("tunnel.stub.test:443", []);
    await expectEcho("tunnel.stub.test:443", [GIT]);
    expect(lookups).toBe(2);
  });

  test("another OS user, or one the lookup cannot name, gets 407 and nothing opens", async () => {
    for (const answer of [OTHER_UID, null]) {
      lookup = async () => answer;
      await expect407(
        await connectThrough(ownPort, "tunnel.stub.test:443", [CHROME]),
      );
    }
    expect(echo.received).toEqual([]);
  });

  test("a lookup that fails gets 407, and the proxy goes on serving", async () => {
    lookup = async () => {
      throw new Error("lookup failed");
    };
    await expect407(await connectThrough(ownPort, "tunnel.stub.test:443", []));
    expect(echo.received).toEqual([]);
    lookup = async () => OWN_UID;
    await expectEcho("tunnel.stub.test:443", []);
  });

  test("another OS user gets 407 before the request is read: no 405, no 400", async () => {
    lookup = async () => OTHER_UID;
    expect(
      await rawStatus(
        "GET http://api.stub.test/ HTTP/1.1\r\nHost: api.stub.test\r\n\r\n",
      ),
    ).toStartWith("HTTP/1.1 407");
    expect(await rawStatus("NOT A REQUEST LINE\r\n\r\n")).toStartWith(
      "HTTP/1.1 407",
    );
    // The office's own user gets what an agent with the password gets.
    lookup = async () => OWN_UID;
    expect(
      await rawStatus(
        "GET http://api.stub.test/ HTTP/1.1\r\nHost: api.stub.test\r\n\r\n",
      ),
    ).toStartWith("HTTP/1.1 405");
  });

  test("a browser at a secret's host gets a plain tunnel: its own TLS to the host, no swap, no use", async () => {
    // The client trusts only the host's own CA: the office leaf would fail.
    const socket = await tlsThrough(
      ownPort,
      "api.stub.test",
      https.ca,
      "api.stub.test",
      [CHROME],
    );
    const response = await exchange(
      socket,
      new ByteReader(socket),
      get("/headers", [`Authorization: Bearer ${PH_A}`]),
    );
    socket.destroy();
    expect(response?.status).toBe(200);
    expect(https.seen).toHaveLength(1);
    expect(header("authorization")).toBe(`Bearer ${PH_A}`);
    expect(ownUses).toEqual([]);
  });

  const notBrowsers: [string, string[]][] = [
    ["git", [GIT]],
    ["no User-Agent", []],
    ["two User-Agent headers", [CHROME, CHROME]],
    [
      "a User-Agent that has Mozilla/ later on",
      ["User-Agent: curl/8.5.0 Mozilla/5.0"],
    ],
  ];
  for (const [name, auth] of notBrowsers)
    test(`without the password, ${name} at a secret's host gets 407, so git sends the password`, async () => {
      await expect407(await connectThrough(ownPort, "api.stub.test:443", auth));
      expect(https.seen).toEqual([]);
    });

  test("a wrong password counts as none", async () => {
    const wrong = proxyBasic("fake-wrong-token");
    await expect407(
      await connectThrough(ownPort, "api.stub.test:443", [wrong, GIT]),
    );
    await expectEcho("tunnel.stub.test:443", [wrong]);
  });

  test("with the password, a browser at a secret's host gets the swap as before, and no lookup runs", async () => {
    const socket = await tlsThrough(
      ownPort,
      "api.stub.test",
      officeCa,
      "api.stub.test",
      [proxyBasic(TEST_CLIENT_TOKEN), CHROME],
    );
    const response = await exchange(
      socket,
      new ByteReader(socket),
      get("/headers", [`Authorization: Bearer ${PH_A}`]),
    );
    socket.destroy();
    expect(response?.status).toBe(200);
    expect(header("authorization")).toBe(`Bearer ${VALUE_A}`);
    expect(ownUses.map((u) => u.name)).toEqual(["GH_TOKEN"]);
    await expectEcho("tunnel.stub.test:443", [proxyBasic(TEST_CLIENT_TOKEN)]);
    expect(lookups).toBe(0);
  });

  test("a client that leaves during the lookup gets no upstream", async () => {
    const asked = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<void>();
    lookup = async (socket) => {
      asked.resolve();
      if (!socket.destroyed)
        await new Promise((resolve) => socket.once("close", resolve));
      answered.resolve();
      return OWN_UID;
    };
    const client = netConnect(ownPort, "127.0.0.1", () =>
      client.write(
        "CONNECT tunnel.stub.test:443 HTTP/1.1\r\nHost: tunnel.stub.test:443\r\n\r\n",
      ),
    );
    client.on("error", () => {});
    await Promise.race([
      asked.promise,
      Bun.sleep(1000).then(() => {
        throw new Error("the proxy did not look up the client's uid");
      }),
    ]);
    client.destroy();
    await answered.promise;
    // An upstream opens within a few milliseconds when one is opened.
    await Bun.sleep(150);
    expect(echo.received).toEqual([]);
  });
});

describe("updates", () => {
  test("a new snapshot applies on the next request", async () => {
    proxy.update(
      snapshot({
        secrets: SECRETS.map((s) =>
          s.name === "GH_TOKEN"
            ? { ...s, value: "ghp_FAKErotated0000000000000000000000000" }
            : s,
        ),
      }),
    );
    try {
      await request(
        "api.stub.test",
        get("/", [`Authorization: Bearer ${PH_A}`]),
      );
      expect(header("authorization")).toBe(
        "Bearer ghp_FAKErotated0000000000000000000000000",
      );
    } finally {
      proxy.update(snapshot());
    }
  });
});

test("the proxy's log codes never carry a value or a placeholder", () => {
  expect(logs.length).toBeGreaterThan(0);
  const all = logs.join("\n");
  expectNoValue(all);
  for (const placeholder of [PH_A, PH_B, PH_N, TEST_CLIENT_TOKEN])
    expect(all).not.toContain(placeholder);
});

describe.skipIf(process.platform !== "linux")(
  "the real lookup on Linux",
  () => {
    test("a loopback client of this OS user gets a tunnel without the password", async () => {
      const real = createSecretProxy(
        snapshot(),
        { use: () => {} },
        { standIns: { "tunnel.stub.test:443": echo.port } },
      );
      const realPort = await real.listen(0);
      try {
        const tunnel = await connectThrough(
          realPort,
          "tunnel.stub.test:443",
          [],
        );
        if ("refused" in tunnel)
          throw new Error(`refused ${tunnel.refused.status}`);
        tunnel.socket.write("ping");
        expect((await tunnel.reader.read(16))?.toString()).toBe("ping");
        tunnel.socket.destroy();
      } finally {
        await real.close();
      }
    });
  },
);

// Slice 2d-ii of task b94dfd25 (internal-docs/member-os-user-design.md): a
// member with their own OS user. The proxy ties that uid to the member, and
// a connection from it swaps only office secrets and the member's own, with
// the password or without it. Another member's placeholder, in any form,
// gets a 403 that names no secret, and nothing goes upstream.
describe("a member's own OS user", () => {
  const ALICE_UID = OWN_UID + 10;
  const BOB_UID = OWN_UID + 11;
  const VALUE_BOB = "fake-bob-token-FAKEbbbbFAKEbbbb0004";
  const PH_BOB = placeholderFor(
    KEY,
    { kind: "user", userId: "bob" },
    "BOB_TOKEN",
    1,
    VALUE_BOB,
  );
  const BOB_SECRET: ProxySecret = {
    scope: "user:bob",
    ownerId: "bob",
    name: "BOB_TOKEN",
    value: VALUE_BOB,
    hosts: ["api.stub.test"],
    form: { kind: "authorization" },
    placeholder: PH_BOB,
  };
  const MEMBERS = [
    { uid: ALICE_UID, userId: "alice" },
    { uid: BOB_UID, userId: "bob" },
  ];
  const tied = (members = MEMBERS) =>
    snapshot({ secrets: [...SECRETS, BOB_SECRET], members });
  let member: SecretProxy;
  let memberPort = 0;
  const memberUses: ProxyUse[] = [];
  const memberLogs: string[] = [];
  // What the peer lookup answers, and every answer it gave.
  let peer: number | null = ALICE_UID;
  let answered: (number | null)[] = [];

  beforeAll(async () => {
    member = createSecretProxy(
      tied(),
      {
        use: (u) => memberUses.push(u),
        log: (code) => memberLogs.push(code),
      },
      {
        standIns: {
          "api.stub.test:443": https.port,
          "other.stub.test:443": https.port,
          "tunnel.stub.test:443": echo.port,
        },
        upstreamRoots: https.ca.certPem,
        peerUid: async () => {
          answered.push(peer);
          return peer;
        },
      },
    );
    memberPort = await member.listen(0);
  });

  afterAll(() => member.close());

  beforeEach(() => {
    member.update(tied());
    peer = ALICE_UID;
    answered = [];
    memberUses.length = 0;
    memberLogs.length = 0;
  });

  // Requests on one TLS connection through the member proxy.
  async function on(
    host: string,
    raws: string[],
    auth?: string[],
  ): Promise<(Awaited<ReturnType<typeof exchange>> | null)[]> {
    const socket = await tlsThrough(memberPort, host, officeCa, host, auth);
    const reader = new ByteReader(socket);
    const out = [];
    try {
      for (const raw of raws) out.push(await exchange(socket, reader, raw));
    } finally {
      socket.destroy();
    }
    return out;
  }

  // A refusal of another member's placeholder: 403, no secret named,
  // nothing upstream, no use, its log code.
  function expectForeign(
    response: Awaited<ReturnType<typeof exchange>> | null,
    upstreamBefore = 0,
  ) {
    expect(response?.status).toBe(403);
    expect(response?.body ?? "").not.toContain("BOB_TOKEN");
    expect(response?.body ?? "").not.toContain(PH_BOB);
    expect(https.seen).toHaveLength(upstreamBefore);
    expect(memberUses.filter((u) => u.name === "BOB_TOKEN")).toEqual([]);
    expect(memberLogs).toContain("request_refused_foreign");
  }

  test("swaps the member's own secrets and the office's, from their uid", async () => {
    const [own] = await on("api.stub.test", [
      get("/a", [`Authorization: Bearer ${PH_A}`]),
    ]);
    expect(own?.status).toBe(200);
    expect(header("authorization")).toBe(`Bearer ${VALUE_A}`);
    const [office] = await on("other.stub.test", [
      get("/b", [`X-Api-Key: ${PH_B}`], "other.stub.test"),
    ]);
    expect(office?.status).toBe(200);
    expect(header("x-api-key", https.seen[1])).toBe(VALUE_B);
    // The tie is what decided: the lookup ran, and it answered Alice's uid.
    expect(answered).toEqual([ALICE_UID, ALICE_UID]);
  });

  const forms: [string, string[]][] = [
    ["a Bearer token", [`Authorization: Bearer ${PH_BOB}`]],
    [
      "the user half of Basic",
      [`Authorization: Basic ${Buffer.from(`${PH_BOB}:x`).toString("base64")}`],
    ],
    [
      "the password half of Basic",
      [`Authorization: Basic ${Buffer.from(`x:${PH_BOB}`).toString("base64")}`],
    ],
    ["another header", [`X-Api-Key: ${PH_BOB}`]],
  ];
  for (const [form, headers] of forms)
    test(`refuses another member's placeholder in ${form}`, async () => {
      const [response] = await on("api.stub.test", [get("/x", headers)]);
      expectForeign(response);
      expect(answered).toEqual([ALICE_UID]);
    });

  // Task 12c796b2: several members on one OS user share its uid, and can
  // read each other's secrets anyway. A connection from that uid swaps the
  // office's secrets and those of every member tied to it, and still refuses
  // a member on another uid.
  test("swaps the secrets of every member tied to the uid, and refuses a member tied to another", async () => {
    const VALUE_CAROL = "fake-carol-token-FAKEccccFAKEcccc0005";
    const PH_CAROL = placeholderFor(
      KEY,
      { kind: "user", userId: "carol" },
      "CAROL_TOKEN",
      1,
      VALUE_CAROL,
    );
    member.update(
      snapshot({
        secrets: [
          ...SECRETS,
          BOB_SECRET,
          {
            ...BOB_SECRET,
            scope: "user:carol",
            ownerId: "carol",
            name: "CAROL_TOKEN",
            value: VALUE_CAROL,
            placeholder: PH_CAROL,
          },
        ],
        members: [
          { uid: ALICE_UID, userId: "alice" },
          { uid: ALICE_UID, userId: "bob" },
          { uid: BOB_UID, userId: "carol" },
        ],
      }),
    );
    const [alice, bob] = await on("api.stub.test", [
      get("/a", [`Authorization: Bearer ${PH_A}`]),
      get("/b", [`Authorization: Bearer ${PH_BOB}`]),
    ]);
    expect([alice?.status, bob?.status]).toEqual([200, 200]);
    expect(header("authorization", https.seen[0])).toBe(`Bearer ${VALUE_A}`);
    expect(header("authorization", https.seen[1])).toBe(`Bearer ${VALUE_BOB}`);
    const [carol] = await on("api.stub.test", [
      get("/c", [`Authorization: Bearer ${PH_CAROL}`]),
    ]);
    expect(carol?.status).toBe(403);
    expect(carol?.body ?? "").not.toContain("CAROL_TOKEN");
    expect(https.seen).toHaveLength(2);
    expect(memberLogs).toContain("request_refused_foreign");
    expect(answered).toEqual([ALICE_UID, ALICE_UID]);
  });

  test("refuses it on a later request of a tunnel that began with the member's own", async () => {
    const [first, second] = await on("api.stub.test", [
      get("/a", [`Authorization: Bearer ${PH_A}`]),
      get("/b", [`Authorization: Bearer ${PH_BOB}`]),
    ]);
    expect(first?.status).toBe(200);
    expectForeign(second, 1);
  });

  // Slice 13 of task 00d83732: the server decides what each connection
  // swaps (secret.swap) and ships it as sets; the child picks the set of
  // the connection's uid from the CURRENT snapshot at each request.
  // A request on an open tunnel, then an update, then another request.
  async function acrossUpdate(
    first: string,
    next: ProxySnapshot,
    second: string,
  ): Promise<(Awaited<ReturnType<typeof exchange>> | null)[]> {
    const socket = await tlsThrough(
      memberPort,
      "api.stub.test",
      officeCa,
      "api.stub.test",
    );
    const reader = new ByteReader(socket);
    try {
      const a = await exchange(socket, reader, first);
      member.update(next);
      const b = await exchange(socket, reader, second);
      return [a, b];
    } finally {
      socket.destroy();
    }
  }

  // MUTANT: the set captured at the CONNECT (dies on the second status).
  test("swaps on an open tunnel a member secret added after its CONNECT", async () => {
    const VALUE_NEW = "fake-alice-new-FAKEnnnnFAKEnnnn0006";
    const PH_NEW = placeholderFor(KEY, ALICE, "NEW_TOKEN", 1, VALUE_NEW);
    const added: ProxySecret = {
      ...BOB_SECRET,
      scope: "user:alice",
      ownerId: "alice",
      name: "NEW_TOKEN",
      value: VALUE_NEW,
      placeholder: PH_NEW,
    };
    const [first, second] = await acrossUpdate(
      get("/a", [`Authorization: Bearer ${PH_A}`]),
      snapshot({ secrets: [...SECRETS, BOB_SECRET, added], members: MEMBERS }),
      get("/n", [`Authorization: Bearer ${PH_NEW}`]),
    );
    expect([first?.status, second?.status]).toEqual([200, 200]);
    expect(header("authorization", https.seen[1])).toBe(`Bearer ${VALUE_NEW}`);
    expect(answered).toEqual([ALICE_UID]);
  });

  // Stricter than before slice 13, by design: the ties of the current
  // snapshot decide, not those of the CONNECT. MUTANT: the set captured at
  // the CONNECT (dies on the second status).
  test("stops swapping a member's secret on an open tunnel once her tie is removed", async () => {
    const [first, second] = await acrossUpdate(
      get("/a", [`Authorization: Bearer ${PH_A}`]),
      tied([{ uid: BOB_UID, userId: "bob" }]),
      get("/a", [`Authorization: Bearer ${PH_A}`]),
    );
    expect(first?.status).toBe(200);
    expect(second?.status).toBe(403);
    expect(https.seen).toHaveLength(1);
    expect(memberLogs).toContain("request_refused_foreign");
  });

  // The child reads the server's sets, not a rule of its own. MUTANT: the
  // child decides from the secret's scope (dies on the first status), or a
  // member uid with no set falls back to every placeholder (dies on the
  // second).
  test("swaps only what the snapshot's set of the uid lists, and nothing for a member uid with no set", async () => {
    member.update(
      snapshot({
        secrets: [...SECRETS, BOB_SECRET],
        members: MEMBERS,
        swappable: {
          all: [PH_A, PH_B, PH_BOB],
          byUid: [{ uid: ALICE_UID, placeholders: [PH_B] }],
        },
      }),
    );
    const [own] = await on("api.stub.test", [
      get("/a", [`Authorization: Bearer ${PH_A}`]),
    ]);
    expect(own?.status).toBe(403);
    // Enabling condition: the set itself swaps.
    const [office] = await on("other.stub.test", [
      get("/b", [`X-Api-Key: ${PH_B}`], "other.stub.test"),
    ]);
    expect(office?.status).toBe(200);
    peer = BOB_UID;
    const [bob] = await on("api.stub.test", [
      get("/c", [`Authorization: Bearer ${PH_BOB}`]),
    ]);
    expect(bob?.status).toBe(403);
    expect(answered).toEqual([ALICE_UID, ALICE_UID, BOB_UID]);
  });

  // Without the password nothing is swapped (only a browser gets a plain
  // tunnel to a secret's host); the tie decides who is served at all.
  test("serves a tied uid without the password, as the office's own uid is, and not an untied one", async () => {
    const tunnel = async () => {
      const outcome = await connectThrough(
        memberPort,
        "tunnel.stub.test:443",
        [],
      );
      if ("refused" in outcome) return outcome.refused.status;
      outcome.socket.write("ping");
      const back = (await outcome.reader.read(16))?.toString();
      outcome.socket.destroy();
      return back;
    };
    expect(await tunnel()).toBe("ping");
    peer = OTHER_UID;
    expect(await tunnel()).toBe(407);
    expect(answered).toEqual([ALICE_UID, OTHER_UID]);
  });

  test("leaves an untied uid with the password as it was: every placeholder swaps", async () => {
    peer = OTHER_UID;
    const [response] = await on("api.stub.test", [
      get("/x", [`Authorization: Bearer ${PH_BOB}`]),
    ]);
    expect(response?.status).toBe(200);
    expect(header("authorization")).toBe(`Bearer ${VALUE_BOB}`);
    expect(answered).toEqual([OTHER_UID]);
  });

  test("refuses a CONNECT whose uid it cannot read while a uid is tied, also with the password", async () => {
    peer = null;
    const outcome = await connectThrough(memberPort, "api.stub.test:443", [
      proxyBasic(TEST_CLIENT_TOKEN),
    ]);
    if (!("refused" in outcome)) {
      outcome.socket.destroy();
      throw new Error("the proxy opened a tunnel");
    }
    expect(outcome.refused.status).toBe(407);
    expect(https.seen).toEqual([]);
  });

  test("with no tied uid, a CONNECT with the password reads no uid", async () => {
    member.update(tied([]));
    const [response] = await on("api.stub.test", [
      get("/x", [`Authorization: Bearer ${PH_BOB}`]),
    ]);
    expect(response?.status).toBe(200);
    expect(answered).toEqual([]);
  });
});
