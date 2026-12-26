// Company sign-in, the ways in during a pause (task ab6183d8, part 2, slice 2).
//
// What this freezes, for each way in that has a credential of its own:
//   - it works while the member is open, through the office's real route or
//     socket;
//   - on a hold and at a refusal it does not, what is open closes, and a device
//     is never told to forget its pairing;
//   - after a hold the same credential works again, with nothing made anew;
//   - after a refusal and a new sign-in, a credential of a device works again,
//     and a session or a code does not.
// WAYS names every way in of rules.ts, so a new one without a case fails the
// type check. Zero LLM.

import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { dirname } from "path";
import { appRegistry } from "../app-registry.ts";
import { officeAuditStore } from "../audit-store.ts";
import { STATE_ROOT } from "../config.ts";
import { companyCheckTurn } from "../company-sign-in/check.ts";
import { companyStanding } from "../company-sign-in/accounts.ts";
import { startOfficeCompanyChecks } from "../company-sign-in/office-checks.ts";
import type { WayIn } from "../company-sign-in/rules.ts";
import { EXTENSION_SOCKET_PATH } from "../browser-extension-service.ts";
import { parseMoveCode } from "../office-move.ts";
import type { MoveSeams } from "../office-move-wiring.ts";
import { parsePairingKey } from "../../companion/office.ts";
import { BROWSER_EXTENSION_PROTOCOL } from "../../shared/browser-extension-protocol.ts";
import {
  COMPUTER_PROTOCOL,
  COMPUTER_SOCKET_PATH,
} from "../../shared/computer-protocol.ts";
import {
  NAVIGATION_HEADERS,
  TEST_APP_RESPONSE_HEADERS,
  anAgentToken,
  codeFromMint,
  cookieValue,
  grantMemberAppRoom,
  mint,
  raw,
  registerApp,
  spawnAgent,
  withAppCookie,
  wsConnect,
} from "./app-host-test-kit.ts";
import {
  Browser,
  api,
  connectedOffice,
  idOf,
  later,
  newProvider,
  resetCompanyFixture,
  turnAfter,
  until,
  warmUp,
} from "./company-sign-in-fixture.ts";
import { ORIGIN } from "./email-sign-in-fixture.ts";
import { mintAgentToken } from "../identity/tokens.ts";
import type { TestServer } from "./harness.ts";

type Office = Awaited<ReturnType<typeof connectedOffice>>;
interface Credential {
  // Uses it once more: "open", or how the office refused.
  use(): Promise<unknown>;
  // Opens a connection that stays, and returns how it ended.
  connect?(): Promise<() => Promise<unknown>>;
}
interface Way {
  name: string;
  owner?: true;
  // One use spends it.
  once?: true;
  // Anna makes it, while she is open.
  make(o: Office): Promise<Credential>;
  onHold: unknown;
  refused: unknown;
  // After a refusal and a new sign-in.
  after: unknown;
  // How an open connection ends.
  ends?: unknown;
}

let app: ReturnType<typeof Bun.serve> | null = null;
beforeAll(warmUp, 30_000);
afterEach(async () => {
  await app?.stop(true);
  app = null;
  await resetCompanyFixture();
});

async function ok(r: Promise<{ status: number; body: unknown }>) {
  const { status, body } = await r;
  expect(status).toBeGreaterThanOrEqual(200);
  expect(status).toBeLessThan(300);
  return body as Record<string, unknown>;
}
const asAnna = (o: Office, method: string, path: string, body?: unknown) =>
  api(o.srv, path, { method, session: o.sessions.Anna, body });

// ---- Devices: a browser with the extension, a computer with the companion ----

const HOST = new URL(ORIGIN).host;
async function deviceSocket(srv: TestServer, path: string, hello: unknown) {
  const ws = new WebSocket(`ws://127.0.0.1:${srv.port}${path}`, {
    headers: {
      Host: HOST,
      ...(path === EXTENSION_SOCKET_PATH
        ? { Origin: `chrome-extension://${"a".repeat(32)}` }
        : {}),
    },
  } as unknown as string[]);
  const frames: Record<string, unknown>[] = [];
  let code: number | null = null;
  ws.onmessage = (e) =>
    void frames.push(JSON.parse(String(e.data)) as Record<string, unknown>);
  ws.onclose = (e) => void (code = e.code);
  ws.onopen = () => ws.send(JSON.stringify(hello));
  const has = (kind: string) => frames.some((f) => f.kind === kind);
  // The code, and whether a frame told the device to forget its pairing.
  const ended = async () => {
    await until(() => code !== null);
    return has("refused") ? `refused ${code}` : code;
  };
  await until(() => has("ready") || has("paired") || code !== null);
  const paired = frames.find((f) => f.kind === "paired");
  return {
    open: has("ready") || has("paired"),
    credential: paired?.credential as string | undefined,
    ended,
    close: () => ws.close(),
  };
}
interface Device {
  path: string;
  version: number;
  code(o: Office): Promise<string>;
}
const EXTENSION: Device = {
  path: EXTENSION_SOCKET_PATH,
  version: BROWSER_EXTENSION_PROTOCOL,
  code: async (o) =>
    (await ok(asAnna(o, "POST", "/api/me/browser/pair", {}))).code as string,
};
const COMPUTER: Device = {
  path: COMPUTER_SOCKET_PATH,
  version: COMPUTER_PROTOCOL,
  code: async (o) => {
    const { key } = await ok(asAnna(o, "POST", "/api/me/computer/pair", {}));
    return parsePairingKey(String(key))!.code;
  },
};
const hello = (
  o: Office,
  { path, version }: Device,
  by: { code: string } | { credential: string },
) => deviceSocket(o.srv, path, { kind: "hello", version, ...by });

async function pairing(o: Office, device: Device): Promise<Credential> {
  const first = await hello(o, device, { code: await device.code(o) });
  const credential = first.credential!;
  expect(typeof credential).toBe("string");
  first.close();
  return {
    use: async () => {
      const s = await hello(o, device, { credential });
      if (!s.open) return s.ended();
      s.close();
      return "open";
    },
    connect: async () => {
      const s = await hello(o, device, { credential });
      expect(s.open).toBe(true);
      return s.ended;
    },
  };
}
async function pairingCode(o: Office, device: Device): Promise<Credential> {
  const code = await device.code(o);
  return {
    use: async () => {
      const s = await hello(o, device, { code });
      if (!s.open) return s.ended();
      s.close();
      return "open";
    },
  };
}

// ---- The rest ----

async function apiToken(o: Office): Promise<Credential> {
  const { token } = await ok(
    asAnna(o, "POST", "/api/me/api-tokens", { name: "CI", expiresInDays: 30 }),
  );
  const get = async (bearer: string) => {
    const res = await fetch(`${o.srv.baseUrl}/api/me/api-token-inbox/drain`, {
      method: "POST",
      headers: { Authorization: `Bearer ${bearer}`, Connection: "close" },
    });
    return { status: res.status, text: await res.text() };
  };
  return {
    use: async () => {
      const { status, text } = await get(String(token));
      if (status === 200) return "open";
      // The answer says that this token is good, so nobody makes a new one.
      const unknown = await get("isomux_pat_unknown");
      expect(unknown.status).toBe(401);
      return [status, text === unknown.text ? "unknown token" : "says why"];
    },
    connect: async () => {
      const s = await o.srv.connectWs("", {
        cookieHeader: "",
        headers: { Authorization: `Bearer ${String(token)}`, Origin: "" },
      });
      let code: number | null = null;
      s.raw.addEventListener("close", (e) => (code = e.code));
      return async () => {
        await until(() => code !== null);
        return code;
      };
    },
  };
}

async function appSession(o: Office): Promise<Credential> {
  if (!appRegistry.get("hello")) {
    await registerApp(o.srv, await anAgentToken(o.srv), "hello");
    grantMemberAppRoom(o.srv, "Anna");
  }
  const { hostLabel, port } = appRegistry.get("hello")!;
  app ??= Bun.serve({
    port,
    hostname: "127.0.0.1",
    fetch(req, server) {
      if (server.upgrade(req, { data: undefined })) return;
      return new Response("the app", { headers: TEST_APP_RESPONSE_HEADERS });
    },
    websocket: { message() {} },
  });
  const host = `${hostLabel}.${HOST}`;
  const minted = await mint(o.srv, `?app=${hostLabel}&r=%2F`, {
    rawSessionId: o.sessions.Anna,
  });
  const cookie = cookieValue(
    await raw(o.srv.port, {
      host,
      path: `/__isomux/auth?code=${encodeURIComponent(codeFromMint(minted))}`,
      headers: NAVIGATION_HEADERS,
    }),
  );
  return {
    use: async () => {
      const res = await raw(o.srv.port, {
        host,
        headers: { ...NAVIGATION_HEADERS, ...withAppCookie(cookie) },
      });
      return res.body === "the app" ? "open" : res.status;
    },
    connect: async () => {
      const c = await wsConnect(o.srv.port, { host, cookie });
      if (!c.ok) throw new Error(`no app socket: ${c.response.status}`);
      return async () => (await c.client.next()).kind !== "text";
    },
  };
}

// The new office's side, with no cookie.
const moveCall = async (
  o: Office,
  method: string,
  path: string,
  { session, body }: { session?: string; body?: unknown },
) => {
  const res = await fetch(`${o.srv.baseUrl}${path}`, {
    method,
    headers: {
      Connection: "close",
      ...(session ? { Authorization: `Bearer ${session}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json()) as unknown };
};
const mintedMoveCode = async (o: Office) =>
  parseMoveCode(
    String((await ok(asAnna(o, "POST", "/api/office/move/code"))).code),
  )!.token;
const NOWHERE = { release: null, commit: null, homePath: "/nowhere" };
const redeem = (o: Office, token: string, newBox: unknown) =>
  moveCall(o, "POST", "/api/move/redeem", { body: { token, newBox } });

async function moveCode(o: Office): Promise<Credential> {
  const token = await mintedMoveCode(o);
  return {
    // Another home path: only the holder of a good code hears of it, and the
    // code stays.
    use: async () => {
      const { status } = await redeem(o, token, NOWHERE);
      return status === 409 ? "open" : status;
    },
  };
}
async function pairedMove(o: Office): Promise<Credential> {
  const token = await mintedMoveCode(o);
  const { ours } = (await redeem(o, token, NOWHERE)).body as { ours: unknown };
  const { session } = await ok(redeem(o, token, ours));
  return {
    use: async () => {
      const { status } = await moveCall(o, "GET", "/api/move/status", {
        session: String(session),
      });
      return status === 200 ? "open" : status;
    },
  };
}

// The session of the same way in, or the file that has its cases.
const WAYS: Record<WayIn, Way[] | string> = {
  session: "company-sign-in-check.test.ts and company-sign-in-pause.test.ts",
  terminal: "its frames come over the socket of a session",
  "sign-in-link": "company-sign-in-pause.test.ts",
  "device-link": "company-sign-in.test.ts",
  "confirm-link": "company-sign-in-pause.test.ts",
  "email-code": "company-sign-in.test.ts",
  "app-session": [
    {
      name: "an app session",
      make: appSession,
      onHold: 302,
      refused: 302,
      after: 302,
      ends: true,
    },
  ],
  "api-token": [
    {
      name: "an API token",
      make: apiToken,
      onHold: [401, "says why"],
      refused: [401, "says why"],
      after: "open",
      ends: 1008,
    },
  ],
  pairing: [
    {
      name: "a paired browser",
      make: (o) => pairing(o, EXTENSION),
      onHold: 1008,
      refused: 1008,
      after: "open",
      ends: 1000,
    },
    {
      name: "a paired computer",
      make: (o) => pairing(o, COMPUTER),
      onHold: 1008,
      refused: 1008,
      after: "open",
      ends: 1008,
    },
  ],
  // At a refusal the code is gone, as any wrong one.
  "pairing-code": [
    {
      name: "the pairing code of a browser",
      once: true,
      make: (o) => pairingCode(o, EXTENSION),
      onHold: 1008,
      refused: "refused 4003",
      after: "refused 4003",
    },
    {
      name: "the pairing code of a computer",
      once: true,
      make: (o) => pairingCode(o, COMPUTER),
      onHold: 1008,
      refused: "refused 4003",
      after: "refused 4003",
    },
  ],
  "move-code": [
    {
      name: "an office move code",
      owner: true,
      make: moveCode,
      onHold: 403,
      refused: 403,
      after: 403,
    },
    {
      name: "a new office that paired",
      owner: true,
      make: pairedMove,
      onHold: 401,
      refused: 401,
      after: 401,
    },
  ],
  schedule: "company-sign-in-work.test.ts",
  "scheduled-message": "company-sign-in-work.test.ts",
  webhook: "company-sign-in-work.test.ts",
  "chat-bridge": "company-sign-in-work.test.ts",
  push: "company-sign-in-work.test.ts",
};

// An office where a move can pair: its home is the folder of the state root.
const move = (): MoveSeams => ({
  home: dirname(STATE_ROOT),
  runUnits: () => ({ code: 0, stdout: "", stderr: "" }),
  exec: () => Promise.resolve({ code: 0, stdout: "0\t.\n", timedOut: false }),
  requestStop: () => {},
});
async function annasOffice(way: Way): Promise<Office> {
  const o = await connectedOffice(["Anna"], newProvider(), {
    server: { startServer: { rescue: { move: move() } } },
  });
  if (way.owner)
    await ok(
      api(o.srv, "/api/users/Anna", {
        method: "PATCH",
        session: o.owner.rawSessionId,
        body: { role: "owner" },
      }),
    );
  startOfficeCompanyChecks();
  await companyCheckTurn();
  return o;
}
// One that works, and an open connection with it.
async function made(o: Office, way: Way) {
  const first = await way.make(o);
  expect(await first.use()).toBe("open");
  const it = way.once ? await way.make(o) : first;
  const ended = await it.connect?.();
  expect(ended !== undefined).toBe(way.ends !== undefined);
  return { it, ended };
}

const cases = Object.values(WAYS).flatMap((ways) =>
  typeof ways === "string" ? [] : ways.map((way) => [way.name, way] as const),
);

describe("on a hold", () => {
  it.each(cases)("%s waits, and works again after it", async (_name, way) => {
    const o = await annasOffice(way);
    // The codes live for some minutes only.
    o.p.faults = { down: "all" };
    await turnAfter(24 * 60 - 2);
    const { it, ended } = await made(o, way);
    await turnAfter(3);
    expect(companyStanding(idOf("Anna"))).toBe("hold");
    if (ended) expect(await ended()).toEqual(way.ends);
    expect(await it.use()).toEqual(way.onHold);
    o.p.faults = {};
    await turnAfter(1.1);
    expect(companyStanding(idOf("Anna"))).toBe("open");
    expect(await it.use()).toBe("open");
  });
});

it("a refusal cancels the move with a line in the audit log", async () => {
  const [way] = WAYS["move-code"] as Way[];
  const o = await annasOffice(way);
  await way.make(o);
  const lines = () =>
    officeAuditStore().list({ operation: "office.cancelMove", limit: 10 })
      .items;
  expect(lines()).toHaveLength(0);
  o.p.endRefreshTokensOf("anna");
  await turnAfter(16);
  expect(lines().map((e) => e.actor.kind)).toEqual(["company_sign_in"]);
});

// The agent stays at work, and "unauthenticated" would read as a broken token.
it("an agent of a paused member hears why it can pair no device for them", async () => {
  const o = await connectedOffice(["Anna"]);
  startOfficeCompanyChecks();
  await companyCheckTurn();
  const { id } = await spawnAgent(o.srv, "Helper");
  const token = mintAgentToken(id, idOf("Anna"));
  const make = (bearer: string): Promise<unknown> =>
    Promise.all(
      ["/api/me/browser/pair", "/api/me/computer/pair"].map(async (path) => {
        const res = await fetch(`${o.srv.baseUrl}${path}`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${bearer}`,
            "Content-Type": "application/json",
            Connection: "close",
          },
          body: "{}",
        });
        const answer = (await res.json()) as { error?: { code: string } };
        return res.ok ? "made" : [res.status, answer.error?.code];
      }),
    );
  const all = (what: unknown) => [what, what];
  expect(await make(token)).toEqual(all("made"));
  o.p.faults = { down: "all" };
  await turnAfter(24 * 60 + 1);
  expect(companyStanding(idOf("Anna"))).toBe("hold");
  expect(await make(token)).toEqual(all([403, "member_paused"]));
  expect(await make(`${token}x`)).toEqual(all([401, "unauthenticated"]));
  // The member's own browser learns nothing that its page does not say.
  const own = await asAnna(o, "POST", "/api/me/browser/pair", {});
  expect(own.status).toBe(401);
  o.p.faults = {};
  await turnAfter(2);
  expect(await make(token)).toEqual(all("made"));
});

describe("at a refusal", () => {
  it.each(cases)("%s closes at once", async (_name, way) => {
    const o = await annasOffice(way);
    await turnAfter(16);
    later(14);
    const { it, ended } = await made(o, way);
    o.p.endRefreshTokensOf("anna");
    await turnAfter(2);
    expect(companyStanding(idOf("Anna"))).toBe("refused");
    if (ended) expect(await ended()).toEqual(way.ends);
    expect(await it.use()).toEqual(way.refused);
    const b = new Browser(o.srv);
    await b.signIn(o.p);
    expect(b.user()).toBe("Anna");
    expect(await it.use()).toEqual(way.after);
  });
});
