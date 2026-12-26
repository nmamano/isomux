// Public apps (task 505d8d4f) through the real office: who gets past the door
// of an app host with no sign-in, what the app sees of them, and the two
// routes. The switch itself is in server/app-public.test.ts. Zero LLM.
//
// The fake supervisor proves the sandbox when a test says so, and an app that
// is already isolated needs no 10 s watch, so publish answers at once here.

import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  NAVIGATION_HEADERS,
  NOT_FOUND,
  WS_AUTH_REQUIRED,
  anAgentToken,
  anySandbox,
  appHost,
  deleteApp,
  expectAuthRequired,
  expectBounce,
  expectPlaceholder,
  grantMemberAppRoom,
  proxySecretOf,
  raw,
  registerApp,
  secondOwner,
  signIn,
  startFlatOffice,
  withAppCookie,
  wsConnect,
  TEST_APP_RESPONSE_HEADERS,
  type RawResponse,
} from "./app-host-test-kit.ts";
import {
  createFakeAppSupervisor,
  type FakeAppSupervisor,
} from "./fake-app-supervisor.ts";
import {
  createFakeMemberRunner,
  type FakeMemberRunner,
} from "./fake-member-runner.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";
import { api, body, errCode } from "./routes-apps-fixture.ts";
import {
  APP_BAD_ORIGIN_BODY,
  APP_BUSY_BODY,
  APP_STOPPED_BODY,
} from "../app-host-responses.ts";
import { localAgentHost } from "../agent-host.ts";
import { isolationChanging, isolationStopping } from "../app-isolation.ts";
import { DOOR_PROOF_MS } from "../app-public.ts";
import { createMemberAppHost } from "../member-app-host.ts";
import { connectMemberHost, forgetMemberHost } from "../member-hosts.ts";
import { mintApiToken } from "../api-tokens.ts";
import { evictSessionsForUserId } from "../auth.ts";
import {
  officeIsolationHost,
  setIsolationHost,
} from "../app-isolation-host.ts";
import {
  appRegistrationKey,
  recheckOpenAppConnections,
} from "../app-lifecycle.ts";
import { appRegistry } from "../app-registry.ts";
import { forgetMemberOsUser, recordMemberOsUser } from "../member-os-users.ts";
import {
  STRANGER_REQUESTS_PER_SECOND,
  _testResetStrangerLimits,
  _testStrangersInFlight,
  countStrangerRequest,
} from "../stranger-limits.ts";
import { getUserByName, updateUserById } from "../users.ts";
import type { AppListWire, AppWire } from "../../shared/types.ts";

// The first boot of a process loads what every later one shares, and that took
// over half of the first case's 5 s.
beforeAll(async () => {
  await (await startFlatOffice(() => {})).stop();
}, 30_000);

let server: TestServer | null = null;
let app: ReturnType<typeof Bun.serve> | null = null;
const wallClock = Date.now;
let ahead = 0;
// Moves Date.now on, past the life of every proof the door holds. The clock
// still runs: the limits and deadlines of the office read it too.
function outliveProofs(): void {
  ahead += DOOR_PROOF_MS + 50;
  Date.now = () => wallClock() + ahead;
}

beforeEach(() => _testResetStrangerLimits());
afterEach(async () => {
  Date.now = wallClock;
  ahead = 0;
  await app?.stop(true);
  app = null;
  await server?.stop();
  server = null;
});

const APP = "hello";
type Seen = Record<string, string>[];

// The app: every request's headers, an endless stream at /stream, an echo
// socket.
function startApp(seen: Seen): void {
  app = Bun.serve({
    port: appRegistry.get(APP)!.port,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    fetch(req, s) {
      seen.push(Object.fromEntries(req.headers));
      if (s.upgrade(req, { data: undefined })) return;
      if (new URL(req.url).pathname === "/stream")
        return new Response(
          new ReadableStream({
            start: (c) => c.enqueue(new TextEncoder().encode("first\n")),
          }),
          { headers: TEST_APP_RESPONSE_HEADERS },
        );
      return new Response("the app", { headers: TEST_APP_RESPONSE_HEADERS });
    },
    websocket: { message: (ws, m) => void ws.send(m) },
  });
}

// An https office with the app, which runs, and a member who may open it.
async function office(flags: { public?: true; isolated?: true } = {}) {
  const srv = await startFlatOffice((s) => (server = s));
  const token = await anAgentToken(srv);
  const label = await registerApp(srv, token, APP);
  const member = await srv.seedMember("Member");
  grantMemberAppRoom(srv, member.username);
  anySandbox(srv);
  if (Object.keys(flags).length > 0) appRegistry.update(APP, flags);
  const seen: Seen = [];
  startApp(seen);
  const get = (
    path = "/",
    headers: Record<string, string> = NAVIGATION_HEADERS,
    method = "GET",
  ): Promise<RawResponse> =>
    raw(srv.port, { host: appHost(label), path, headers, method });
  return { srv, token, label, member, seen, get };
}
const PUBLIC = { public: true, isolated: true } as const;

const isomuxHeaders = (headers: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(headers).filter(([name]) => name.startsWith("x-isomux-")),
  );
const FORGED = {
  "X-Isomux-Member-Id": "ffffffff",
  "X-Isomux-Member-Name": "Nil",
  "X-Isomux-Proxy-Secret": "forged",
};

describe("the door of an app host", () => {
  it("lets a stranger into a public app over HTTP and WebSocket, with no member and no forged one", async () => {
    const o = await office(PUBLIC);
    const before = o.srv.appSupervisor.calls.length;
    const page = await o.get("/page?x=1", { ...NAVIGATION_HEADERS, ...FORGED });
    expect([page.status, page.body]).toEqual([200, "the app"]);
    // A cookie that opens nothing does not send them away.
    expect(
      (await o.get("/", { ...NAVIGATION_HEADERS, ...withAppCookie("stale") }))
        .status,
    ).toBe(200);
    const ws = await wsConnect(o.srv.port, {
      host: appHost(o.label),
      headers: FORGED,
    });
    if (!ws.ok) throw new Error(`upgrade: ${ws.response.status}`);
    ws.client.send("hi");
    expect(await ws.client.next()).toEqual({ kind: "text", text: "hi" });
    ws.client.drop();
    const nobody = { "x-isomux-proxy-secret": proxySecretOf(APP) };
    expect(o.seen.map(isomuxHeaders)).toEqual([nobody, nobody, nobody]);
    // The proof of the door says that it runs. The other question goes to the
    // runner of every member, which can hang.
    expect(
      o.srv.appSupervisor.calls.slice(before).filter((c) => /^states:/.test(c)),
    ).toEqual([]);
    // The office's own paths on the host stay the office's.
    expectPlaceholder(await o.get("/__isomux/x"), NOT_FOUND, "reserved");
  });

  it("keeps a signed-in member a member, and a member with no access a stranger", async () => {
    const o = await office(PUBLIC);
    const cookie = await signIn(o.srv, o.label, o.member.rawSessionId);
    const id = getUserByName(o.member.username)!.id;
    expect((await o.get("/", withAppCookie(cookie))).status).toBe(200);
    const ws = await wsConnect(o.srv.port, { host: appHost(o.label), cookie });
    expect(ws.ok).toBe(true);
    if (ws.ok) ws.client.drop();
    expect(o.seen.map((h) => h["x-isomux-member-id"])).toEqual([id, id]);
    // Their room is taken away: what anyone may see, as anyone.
    expect(updateUserById(id, { allowedRooms: [] }).ok).toBe(true);
    expect((await o.get("/", withAppCookie(cookie))).status).toBe(200);
    expect(o.seen[2]).not.toHaveProperty("x-isomux-member-id");
  });

  it("is shut for a private app, also one that is still in its sandbox, and for a public one with no sandbox", async () => {
    const o = await office();
    for (const flags of [
      {},
      { isolated: true },
      { isolated: false, public: true },
    ]) {
      const where = JSON.stringify(flags);
      appRegistry.update(APP, flags);
      expectBounce(
        await o.get("/a?b=1"),
        { label: o.label, path: "/a?b=1" },
        where,
      );
      expectAuthRequired(await o.get("/", {}, "POST"), where);
      const ws = await wsConnect(o.srv.port, { host: appHost(o.label) });
      expect(ws.ok).toBe(false);
      if (!ws.ok) expectPlaceholder(ws.response, WS_AUTH_REQUIRED, where);
    }
    expect(o.seen).toEqual([]);
  });

  // The office sign-in page would hold them: a reload never comes back.
  it("answers a stranger 503 while a public app is not proved in its sandbox", async () => {
    const o = await office(PUBLIC);
    o.srv.appSupervisor.isolationActive = () => false;
    const page = await o.get();
    expect([page.status, page.body]).toEqual([503, APP_STOPPED_BODY]);
    const ws = await wsConnect(o.srv.port, { host: appHost(o.label) });
    expect(ws.ok).toBe(false);
    if (!ws.ok)
      expect([ws.response.status, ws.response.body]).toEqual([
        503,
        APP_STOPPED_BODY,
      ]);
    expect(o.seen).toEqual([]);
  });

  // The office's frame signs a member in again when it gets this page. With
  // the app instead, the member would go on as a stranger and not know it.
  it("asks for the sign-in in the office's frame, not in a frame of the app's own", async () => {
    const o = await office(PUBLIC);
    const frame = (site: string) =>
      o.get("/", {
        "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Dest": "iframe",
        "Sec-Fetch-Site": site,
      });
    const inOffice = await frame("same-site");
    expect(inOffice.status).toBe(401);
    expect(inOffice.body).toContain("isomux:app-session-required");
    expect((await frame("same-origin")).body).toBe("the app");
    expect(o.seen).toHaveLength(1);
  });

  it("still refuses a change that another site's page sends", async () => {
    const o = await office(PUBLIC);
    const post = (origin: string) => o.get("/", { Origin: origin }, "POST");
    const other = await post("https://evil.office.example");
    expect([other.status, other.body]).toEqual([403, APP_BAD_ORIGIN_BODY]);
    expect((await post(`https://${appHost(o.label)}`)).status).toBe(200);
    const ws = await wsConnect(o.srv.port, {
      host: appHost(o.label),
      origin: "https://evil.office.example",
    });
    expect(!ws.ok && ws.response.status).toBe(403);
    expect(o.seen).toHaveLength(1);
  });

  it("turns strangers away past the rate, not a member", async () => {
    const o = await office(PUBLIC);
    const cookie = await signIn(o.srv, o.label, o.member.rawSessionId);
    const key = appRegistrationKey(appRegistry.get(APP)!);
    let refused: RawResponse | null = null;
    // A second may end between the fill and the request: fill again.
    for (let i = 0; i < 5 && refused?.status !== 429; i++) {
      const now = Date.now();
      for (let n = 0; n < STRANGER_REQUESTS_PER_SECOND; n++)
        countStrangerRequest(key, now);
      refused = await o.get();
    }
    expect([refused?.status, refused?.body]).toEqual([429, APP_BUSY_BODY]);
    for (let n = 0; n < STRANGER_REQUESTS_PER_SECOND; n++)
      countStrangerRequest(key, Date.now());
    expect((await o.get("/", withAppCookie(cookie))).status).toBe(200);
  });
});

describe("the routes", () => {
  const publish = (
    o: { srv: TestServer },
    who: { bearer?: string; rawSessionId?: string },
    createdAt: unknown = appRegistry.get(APP)?.createdAt,
  ) =>
    api(o.srv, `/api/apps/${APP}/publish`, {
      method: "POST",
      body: { createdAt },
      ...who,
    });
  const unpublish = (
    o: { srv: TestServer },
    who: { bearer?: string; rawSessionId?: string },
  ) =>
    api(o.srv, `/api/apps/${APP}/unpublish`, {
      method: "POST",
      body: {},
      ...who,
    });
  it("only an office owner in a browser makes an app public; whoever manages it makes it private", async () => {
    const o = await office({ isolated: true });
    const ownerId = getUserByName("Morgan")!.id;
    const apiToken = (
      await mintApiToken({ userId: ownerId, name: "t", expiresInDays: null })
    ).token;
    const owner = {
      rawSessionId: (await secondOwner()).rawSessionId,
    };
    for (const [who, auth] of Object.entries({
      agent: { bearer: o.token },
      apiToken: { bearer: apiToken },
      member: { rawSessionId: o.member.rawSessionId },
    }))
      expect([who, (await publish(o, auth)).status]).toEqual([who, 403]);
    expect(appRegistry.get(APP)?.public).toBeUndefined();
    expectBounce(await o.get(), { label: o.label, path: "/" }, "before");

    const done = await publish(o, owner);
    expect(done.status).toBe(200);
    const wire = done.body as AppWire;
    expect({ public: wire.public, sandboxed: wire.sandboxed }).toEqual({
      public: true,
      sandboxed: true,
    });
    expect(wire).not.toHaveProperty("isolated");
    expect((await o.get()).body).toBe("the app");
    // Every member who sees the app sees that it is public, and no more.
    const list = await api(o.srv, "/api/apps", {
      rawSessionId: o.member.rawSessionId,
    });
    const [row] = list.body as AppListWire[];
    expect(row).toMatchObject({ name: APP, public: true, canManage: false });
    for (const hidden of ["sandboxed", "isolated", "shouldRun", "command"])
      expect(row).not.toHaveProperty(hidden);

    expect([403, 404]).toContain(
      (await unpublish(o, { rawSessionId: o.member.rawSessionId })).status,
    );
    expect(appRegistry.get(APP)?.public).toBe(true);
    const off = await unpublish(o, { bearer: o.token });
    expect(off.status).toBe(200);
    expect(off.body).not.toHaveProperty("public");
    expect(off.body).not.toHaveProperty("sandboxed");
    expectBounce(await o.get(), { label: o.label, path: "/" }, "after");
  });

  // The move into the sandbox takes 10 s and more.
  it("a caller who lost the right during the move opens nothing", async () => {
    const o = await office({ isolated: true });
    const { userId, rawSessionId } = await secondOwner();
    const during = async (change: () => unknown) => {
      const host = officeIsolationHost()!;
      setIsolationHost({
        ...host,
        probe: async () => {
          await change();
          return null;
        },
      });
      const res = await publish(o, { rawSessionId });
      setIsolationHost(host);
      return [res.status, appRegistry.get(APP)?.public === true];
    };
    expect(
      await during(() => updateUserById(userId, { role: "member" })),
    ).toEqual([403, false]);
    expect(updateUserById(userId, { role: "owner" }).ok).toBe(true);
    expect(await during(() => evictSessionsForUserId(userId))).toEqual([
      401,
      false,
    ]);
    expectBounce(await o.get(), { label: o.label, path: "/" }, "after");
  });

  // The office stops the app of a member it removes. The switch that watches
  // the app then puts it back as it was, and that must not start it again.
  // MUTANT: office-apps.ts passes a refuseStart that lets every app start.
  it("an app whose owner is removed during the move stays stopped and private", async () => {
    const o = await office();
    const { calls } = o.srv.appSupervisor;
    const starts = () => calls.filter((c) => c === `start:${APP}`).length;
    const before = starts();
    const { rawSessionId } = await secondOwner();
    const publishing = publish(o, { rawSessionId });
    const until = Date.now() + 2_000;
    while (starts() === before && Date.now() < until) await Bun.sleep(5);
    // The switch watches the app now.
    expect(starts()).toBe(before + 1);
    const removed = await api(o.srv, "/api/users/Morgan", {
      method: "DELETE",
      rawSessionId,
    });
    expect(removed.status).toBeLessThan(300);
    const answer = await publishing;
    expect([answer.status, errCode(answer)]).toEqual([409, "sandbox_failed"]);
    expect(starts()).toBe(before + 1);
    expect(o.srv.appSupervisor.states([APP]).get(APP)?.state).toBe("stopped");
    const stored = appRegistry.get(APP)!;
    expect([stored.public, stored.isolated]).toEqual([undefined, undefined]);
  });

  it("unpublish ends what a stranger has open, and leaves a member's", async () => {
    const o = await office(PUBLIC);
    const cookie = await signIn(o.srv, o.label, o.member.rawSessionId);
    const connect = async (opts: { cookie?: string }) => {
      const ws = await wsConnect(o.srv.port, {
        host: appHost(o.label),
        ...opts,
      });
      if (!ws.ok) throw new Error(`upgrade: ${ws.response.status}`);
      return ws.client;
    };
    const stranger = await connect({});
    const member = await connect({ cookie });
    const abort = new AbortController();
    const stream = await fetch(`http://127.0.0.1:${o.srv.port}/stream`, {
      headers: { Host: appHost(o.label) },
      signal: abort.signal,
    });
    const reader = stream.body!.getReader();
    expect((await reader.read()).done).toBe(false);
    expect(_testStrangersInFlight("http").total).toBe(1);
    expect(_testStrangersInFlight("ws").total).toBe(1);

    expect((await unpublish(o, { bearer: o.token })).status).toBe(200);
    expect(await stranger.next()).toMatchObject({ kind: "close", code: 1008 });
    const ended = await Promise.race([
      reader.read().then(
        (r) => r.done,
        () => true,
      ),
      Bun.sleep(1_000).then(() => "still open"),
    ]);
    abort.abort();
    expect(ended).toBe(true);
    // The fake supervisor stops no process, so only the door closed these.
    member.send("still here");
    expect(await member.next()).toEqual({ kind: "text", text: "still here" });
    member.drop();
    const drained = Date.now() + 1_000;
    while (_testStrangersInFlight("ws").total > 0 && Date.now() < drained)
      await Bun.sleep(5);
    expect(_testStrangersInFlight("ws")).toEqual({ total: 0, apps: 0 });
    expect(_testStrangersInFlight("http")).toEqual({ total: 0, apps: 0 });
  });

  it("publish refuses a bad body, another registration and an office with no public address", async () => {
    const srv = (server = await startTestServer());
    const token = await anAgentToken(srv);
    const made = await api(srv, "/api/apps", {
      method: "POST",
      bearer: token,
      body: body(srv, APP),
    });
    expect(made.status).toBe(201);
    anySandbox(srv);
    const owner = {
      rawSessionId: (await secondOwner()).rawSessionId,
    };
    const { createdAt } = appRegistry.get(APP)!;
    const answer = async (at: unknown) => {
      const res = await publish({ srv }, owner, at);
      return [res.status, errCode(res)];
    };
    expect((await answer("today"))[0]).toBe(400);
    expect(await answer(createdAt + 1)).toEqual([409, "app_changed"]);
    expect(await answer(createdAt)).toEqual([409, "no_public_address"]);
    expect(appRegistry.get(APP)).not.toHaveProperty("isolated");
    const missing = await api(srv, "/api/apps/other/publish", {
      method: "POST",
      body: { createdAt },
      ...owner,
    });
    expect(missing.status).toBe(404);
  });

  // The Apps page reads both before it shows the warning (tasks 33527ee8,
  // b7fb422c).
  it("an office owner sees which apps stay private and what a break-out reaches; nobody else sees the second", async () => {
    const o = await office();
    const morgan = getUserByName("Morgan")!.id;
    const casey = getUserByName(o.member.username)!.id;
    const add = (name: string, userId: string | null) =>
      appRegistry.register({
        name,
        command: "bun run serve.ts",
        cwd: o.srv.workDir,
        userId,
        username: null,
        createdBy: "x",
      });
    add("theirs", casey);
    add("nobodys", null);
    const owner = (await secondOwner()).rawSessionId;
    const rows = async (rawSessionId: string) =>
      Object.fromEntries(
        (
          (await api(o.srv, "/api/apps", { rawSessionId }))
            .body as AppListWire[]
        ).map((row) => [
          row.name,
          [
            "staysPrivate" in row ? row.staysPrivate : "-",
            "osUser" in row ? row.osUser : "-",
          ],
        ]),
      );
    const none = { [APP]: ["-", "-"], theirs: ["-", "-"], nobodys: ["-", "-"] };
    expect(await rows(owner)).toEqual(none);
    const mine = { name: "morgan-os", uid: 4242 };
    try {
      // Morgan is an office owner, so the app may be public.
      recordMemberOsUser(morgan, mine);
      expect(await rows(owner)).toEqual({ ...none, [APP]: ["-", "own"] });
      recordMemberOsUser(casey, { name: "casey-os", uid: 4243 });
      expect(await rows(owner)).toEqual({
        ...none,
        [APP]: ["-", "own"],
        theirs: [true, "own"],
      });
      const viewer = await rows(o.member.rawSessionId);
      expect(viewer[APP]).toEqual(["-", "-"]);
      expect(viewer.theirs![1]).toBe("-");
      // Two members on one OS user.
      recordMemberOsUser(casey, mine);
      expect(await rows(owner)).toEqual({
        ...none,
        [APP]: ["-", "shared"],
        theirs: [true, "shared"],
      });
      // An account that can become root: more than the other members' files.
      recordMemberOsUser(morgan, mine, { adopted: true, rootCapable: true });
      expect((await rows(owner))[APP]).toEqual(["-", "root"]);
    } finally {
      forgetMemberOsUser(morgan);
      forgetMemberOsUser(casey);
    }
    expect(await rows(owner)).toEqual(none);
  });

  it("no other route sets it", async () => {
    const o = await office();
    const flags = { public: true, isolated: true, sandboxed: true };
    await api(o.srv, `/api/apps/${APP}`, {
      method: "PATCH",
      bearer: o.token,
      body: { description: "new", ...flags },
    });
    await api(o.srv, "/api/apps", {
      method: "POST",
      bearer: o.token,
      body: body(o.srv, "second", flags),
    });
    for (const name of [APP, "second"]) {
      const stored = appRegistry.get(name) ?? {};
      expect([name, "public" in stored, "isolated" in stored]).toEqual([
        name,
        false,
        false,
      ]);
    }
  });

  // A record that came with a move or a restore to a server with no systemd.
  it("a server that cannot run apps still makes one private", async () => {
    const startServer: { hostPlatform?: NodeJS.Platform } = {};
    const first = await startFlatOffice((s) => (server = s), { startServer });
    const label = await registerApp(first, await anAgentToken(first), APP);
    appRegistry.update(APP, PUBLIC);
    startServer.hostPlatform = "darwin";
    const srv = (server = await first.restart());
    const owner = {
      rawSessionId: (await secondOwner()).rawSessionId,
    };
    // The enabling condition: such a server refuses the other verbs.
    const stop = await api(srv, `/api/apps/${APP}/stop`, {
      method: "POST",
      body: {},
      ...owner,
    });
    expect(errCode(stop)).toBe("apps_not_supported");
    expect(appRegistry.get(APP)?.public).toBe(true);
    await unpublish({ srv }, owner);
    expect(appRegistry.get(APP)).not.toHaveProperty("public");
    const page = await raw(srv.port, {
      host: appHost(label),
      headers: NAVIGATION_HEADERS,
    });
    expectBounce(page, { label, path: "/" }, "off");
  });
});

// An office owner with their own OS user (task b7fb422c). Their runner proves
// the sandbox; here a stand-in for it answers systemctl. The proof itself is in
// member-app-proof.test.ts, and the wait for it in app-public.test.ts.
describe("the app of an owner with their own OS user", () => {
  let iso: IsolatedMember | null = null;
  let gate = "";
  afterEach(() => {
    iso?.dispose();
    iso = null;
    if (gate) rmSync(dirname(gate), { recursive: true, force: true });
    gate = "";
  });

  const RUN_ID = "0123456789abcdef0123456789abcdef";
  // yes, no: the answer. held: yes, after letGo(). hangs: none.
  type Answer = "yes" | "no" | "held" | "hangs";

  async function ownOffice(flags: { public?: true; isolated?: true } = PUBLIC) {
    const hers: { runner?: FakeMemberRunner; supervisor?: FakeAppSupervisor } =
      {};
    let blockingProofs = 0;
    const srv = await startFlatOffice((s) => (server = s), {
      startServer: {
        memberAppSupervisor: (userId, target) => {
          const runner = (hers.runner ??= createFakeMemberRunner(target));
          if (!hers.supervisor) {
            hers.supervisor = createFakeAppSupervisor();
            hers.supervisor.isolationActive = () => {
              blockingProofs++;
              return true;
            };
          }
          const host = createMemberAppHost({
            ...target,
            userId,
            memberName: "Morgan",
            call: runner.call,
          });
          return { host, supervisor: hers.supervisor };
        },
      },
    });
    const token = await anAgentToken(srv);
    const label = await registerApp(srv, token, APP);
    const morgan = getUserByName("Morgan")!.id;
    const owner = await secondOwner();
    anySandbox(srv);
    appRegistry.update(APP, flags);
    // As a real enable, which moves the app to its owner's host.
    srv.appSupervisor.teardown(APP);
    iso = await isolateMember(morgan);
    const proof = { answer: "yes" as Answer, asks: 0 };
    gate = join(mkdtempSync(join(tmpdir(), "own-os-user-")), "go");
    const { host } = iso.member;
    const units = join(host.agentRoot(), "apps", "units");
    mkdirSync(units, { recursive: true });
    writeFileSync(join(units, `${APP}.ready`), RUN_ID);
    host.spawnChild = (argv) => {
      proof.asks++;
      const unit = argv.find((arg) => arg.endsWith(".service"));
      const said = `Id=${unit}\\nActiveState=${proof.answer === "no" ? "inactive" : "active"}\\nInvocationID=${RUN_ID}\\n`;
      const wait =
        proof.answer === "hangs"
          ? "exec sleep 20;"
          : proof.answer === "held"
            ? `while [ ! -e '${gate}' ]; do sleep 0.02; done;`
            : "";
      return localAgentHost.spawnChild([
        "sh",
        "-c",
        `${wait} printf '${said}'`,
      ]);
    };
    const seen: Seen = [];
    startApp(seen);
    return {
      ...{ srv, token, label, morgan, owner, seen, proof, hers },
      agentRoot: host.agentRoot(),
      get: () =>
        raw(srv.port, { host: appHost(label), headers: NAVIGATION_HEADERS }),
      letGo: () => writeFileSync(gate, ""),
      // Every call that holds the office thread until a runner or systemd
      // answers.
      blocking: () =>
        blockingProofs +
        hers.runner!.requests.length +
        [...hers.supervisor!.calls, ...srv.appSupervisor.calls].filter((c) =>
          c.startsWith("states:"),
        ).length,
      asked: async (times: number) => {
        for (let i = 0; i < 400 && proof.asks < times; i++) await Bun.sleep(5);
        expect(proof.asks).toBe(times);
      },
    };
  }

  // MUTANT: a stranger still goes through proveAppRunning, which asks every
  // member's runner on the office thread.
  it("lets the first stranger in over HTTP and WebSocket, with no call that blocks the office", async () => {
    const o = await ownOffice();
    const before = o.blocking();
    const page = await o.get();
    expect([page.status, page.body]).toEqual([200, "the app"]);
    const ws = await wsConnect(o.srv.port, { host: appHost(o.label) });
    if (!ws.ok) throw new Error(`upgrade: ${ws.response.status}`);
    ws.client.send("hi");
    expect(await ws.client.next()).toEqual({ kind: "text", text: "hi" });
    ws.client.drop();
    expect(o.blocking()).toBe(before);
    expect(o.proof.asks).toBeGreaterThan(0);
    expect(o.seen).toHaveLength(2);
  });

  it("a runner that hangs costs each stranger one wait and a 503, and nobody else anything", async () => {
    const o = await ownOffice();
    o.proof.answer = "hangs";
    const before = o.blocking();
    const begin = performance.now();
    const waiting = Promise.all([o.get(), o.get(), o.get()]);
    await o.asked(1);
    // The office answers meanwhile, and still knows the owner's apps.
    const list = await api(o.srv, "/api/apps", {
      rawSessionId: o.owner.rawSessionId,
    });
    expect((list.body as AppListWire[]).map((a) => [a.name, a.state])).toEqual([
      [APP, "running"],
    ]);
    expect(performance.now() - begin).toBeLessThan(1_000);
    for (const page of await waiting)
      expect([page.status, page.body]).toEqual([503, APP_STOPPED_BODY]);
    expect(performance.now() - begin).toBeLessThan(3_000);
    expect(o.proof.asks).toBe(1);
    expect(o.seen).toEqual([]);
    // Only the list of the owner asked in the old way.
    const listed = o.blocking() - before;
    expect((await o.get()).status).toBe(503);
    expect(o.blocking() - before).toBe(listed);
  });

  it("counts a stranger before the wait, and once", async () => {
    const o = await ownOffice();
    const key = appRegistrationKey(appRegistry.get(APP)!);
    const fill = (count: number) => {
      _testResetStrangerLimits();
      const now = Date.now();
      for (let n = 0; n < count; n++) countStrangerRequest(key, now);
    };
    fill(STRANGER_REQUESTS_PER_SECOND - 1);
    expect((await o.get()).status).toBe(200);
    outliveProofs();
    o.proof.answer = "held";
    const { asks } = o.proof;
    fill(0);
    // The door holds no proof now: this one waits for a new one.
    const waiting = o.get();
    await o.asked(asks + 1);
    let quick: number | null = null;
    // A second may end between the fill and the request: fill again.
    for (let i = 0; i < 3 && quick !== 429; i++) {
      fill(STRANGER_REQUESTS_PER_SECOND);
      quick = await Promise.race([
        o.get().then((page) => page.status),
        Bun.sleep(500).then(() => null),
      ]);
    }
    expect(quick).toBe(429);
    o.letGo();
    expect((await waiting).status).toBe(200);
  });

  // MUTANT: the relay and the door get the record from before the wait.
  it("a change while a stranger waits counts: private, an owner who is a member now, another app of that name", async () => {
    const o = await ownOffice();
    const during = async (change: () => unknown) => {
      outliveProofs();
      rmSync(gate, { force: true });
      o.proof.answer = "held";
      o.proof.asks = 0;
      const page = o.get();
      await o.asked(1);
      await change();
      o.letGo();
      return await page;
    };
    // The enabling condition: with no change, the held stranger gets in.
    expect((await during(() => {})).body).toBe("the app");
    o.seen.length = 0;
    expectBounce(
      await during(() => appRegistry.update(APP, { public: false })),
      { label: o.label, path: "/" },
      "private",
    );
    appRegistry.update(APP, PUBLIC);
    expectBounce(
      await during(() => updateUserById(o.morgan, { role: "member" })),
      { label: o.label, path: "/" },
      "a member now",
    );
    updateUserById(o.morgan, { role: "owner" });
    const again = await during(async () => {
      await deleteApp(o.srv, o.token, APP);
      await registerApp(o.srv, o.token, APP);
      appRegistry.update(APP, PUBLIC);
    });
    expectPlaceholder(again, NOT_FOUND, "registered again");
    expect(o.seen).toEqual([]);
  }, 15_000);

  it("another office owner makes it public, and it is refused once its owner is a member", async () => {
    const o = await ownOffice({ isolated: true });
    const publish = () =>
      api(o.srv, `/api/apps/${APP}/publish`, {
        method: "POST",
        rawSessionId: o.owner.rawSessionId,
        body: { createdAt: appRegistry.get(APP)!.createdAt },
      });
    expect((await publish()).status).toBe(200);
    expect((await o.get()).body).toBe("the app");
    updateUserById(o.morgan, { role: "member" });
    const refused = await publish();
    expect([refused.status, errCode(refused)]).toEqual([409, "stays_private"]);
  });

  // MUTANT: a proof that is only old ends the socket.
  it("an open socket of a stranger goes on after a new proof, and ends without one", async () => {
    const o = await ownOffice();
    const ws = await wsConnect(o.srv.port, { host: appHost(o.label) });
    if (!ws.ok) throw new Error(`upgrade: ${ws.response.status}`);
    const recheck = async () => {
      outliveProofs();
      const { asks } = o.proof;
      recheckOpenAppConnections();
      await o.asked(asks + 1);
    };
    await recheck();
    // The next request needs the answer of that proof.
    expect((await o.get()).status).toBe(200);
    ws.client.send("still here");
    expect(await ws.client.next()).toEqual({
      kind: "text",
      text: "still here",
    });
    o.proof.answer = "no";
    await recheck();
    expect(await ws.client.next()).toMatchObject({ kind: "close", code: 1008 });
  }, 15_000);

  const demote = (o: Awaited<ReturnType<typeof ownOffice>>) =>
    api(o.srv, "/api/users/Morgan", {
      method: "PATCH",
      rawSessionId: o.owner.rawSessionId,
      body: { role: "member" },
    });
  const flagsNow = () => {
    const app = appRegistry.get(APP)!;
    return { public: app.public === true, isolated: app.isolated === true };
  };

  it("becomes private when its owner is made a member, and strangers are cut off", async () => {
    const o = await ownOffice();
    const ws = await wsConnect(o.srv.port, { host: appHost(o.label) });
    if (!ws.ok) throw new Error(`upgrade: ${ws.response.status}`);
    expect((await demote(o)).status).toBe(200);
    expect(await ws.client.next()).toMatchObject({ kind: "close", code: 1008 });
    for (let i = 0; i < 200 && flagsNow().isolated; i++) await Bun.sleep(5);
    expect(flagsNow()).toEqual({ public: false, isolated: false });
    expectBounce(await o.get(), { label: o.label, path: "/" }, "after");
  });

  // MUTANTS: the role change waits for the move out, or fails with it; nothing
  // moves the app out at the next connect.
  it("a runner that is not ready holds up neither the role change nor the closed door, and the app leaves its sandbox when it connects", async () => {
    const o = await ownOffice();
    forgetMemberHost(o.morgan);
    expect((await demote(o)).status).toBe(200);
    expect(getUserByName("Morgan")!.role).toBe("member");
    expect(flagsNow()).toEqual({ public: false, isolated: true });
    expectBounce(await o.get(), { label: o.label, path: "/" }, "not ready");
    expect(await connectMemberHost(o.morgan)).toBe(true);
    expect(flagsNow()).toEqual({ public: false, isolated: false });
    expect(o.hers.supervisor!.tokenFiles.has(APP)).toBe(true);
  });

  // The host of an owner who is a member now, with their app still in its
  // sandbox. Each stop is only queued, and as in systemd a start or a restart
  // takes its place.
  async function slowToStop() {
    const o = await ownOffice({ isolated: true });
    updateUserById(o.morgan, { role: "member" });
    forgetMemberHost(o.morgan);
    const hers = (o.hers.supervisor ??= createFakeAppSupervisor());
    hers.install(appRegistry.get(APP)!);
    const { restart, start, stop } = hers;
    let queued: Timer | undefined;
    hers.stop = (name) => {
      hers.calls.push(`stop:${name}`);
      queued ??= setTimeout(() => stop(name), 200);
    };
    hers.start = (name) => {
      clearTimeout(queued);
      start(name);
    };
    hers.restart = (name) => {
      clearTimeout(queued);
      restart(name);
    };
    const connect = async (during = () => {}) => {
      hers.calls.length = 0;
      expect(await connectMemberHost(o.morgan)).toBe(true);
      // The enabling condition: the switch waits for the stop.
      expect(isolationStopping(APP)).toBe(true);
      during();
      for (let i = 0; i < 300 && isolationChanging(APP); i++)
        await Bun.sleep(10);
      return {
        ...flagsNow(),
        state: hers.states([APP]).get(APP)!.state,
        token: hers.tokenFiles.has(APP),
      };
    };
    return { o, hers, connect };
  }

  // Each of these makes a pass at the connect restart the app.
  // MUTANT: that pass also works on an app whose stop is queued.
  for (const [what, change] of [
    [
      "its unit is old",
      ({ hers }) => {
        let old = true;
        hers.unitIsolationCurrent = () => !old;
        const { regenerate } = hers;
        hers.regenerate = (app) => {
          old = false;
          regenerate(app);
        };
      },
    ],
    [
      "its unit has another address",
      ({ hers }) =>
        void hers.unitFiles.set(
          APP,
          hers.unitFiles.get(APP)!.replaceAll(APP, "elsewhere"),
        ),
    ],
    [
      "its secrets changed",
      ({ o }) =>
        void o.hers.runner?.fs.delete(
          join(o.agentRoot, "apps", "secrets", `${APP}.env`),
        ),
    ],
  ] satisfies [string, (s: Awaited<ReturnType<typeof slowToStop>>) => void][])
    it(`leaves its sandbox at the connect also when its stop is only queued and ${what}`, async () => {
      const slow = await slowToStop();
      change(slow);
      expect(await slow.connect()).toEqual({
        public: false,
        isolated: false,
        state: "running",
        token: true,
      });
      expect(slow.hers.calls.filter((c) => c.startsWith("restart:"))).toEqual(
        [],
      );
    });

  // A start that is refused undoes the move (app-isolation.test.ts), so the app
  // leaves its sandbox at the next connect.
  // MUTANT: the switch starts what ran before it.
  it("is not started again when its owner loses the right to run apps while it stops", async () => {
    const { o, hers, connect } = await slowToStop();
    const first = await connect(() => {
      const pack = {
        areas: { files: "write", apps: "read" },
        agentCeiling: "web",
      } as const;
      expect(updateUserById(o.morgan, { pack }).ok).toBe(true);
    });
    const stopped = { public: false, state: "stopped" } as const;
    expect(first).toEqual({ ...stopped, isolated: true, token: false });
    forgetMemberHost(o.morgan);
    expect(await connectMemberHost(o.morgan)).toBe(true);
    for (let i = 0; i < 300 && isolationChanging(APP); i++) await Bun.sleep(10);
    expect(flagsNow()).toEqual({ public: false, isolated: false });
    expect(hers.states([APP]).get(APP)!.state).toBe("stopped");
  });

  it("the public app of an owner with no OS user of their own stays public when they are made a member", async () => {
    const o = await office(PUBLIC);
    const owner = await secondOwner();
    const done = await api(o.srv, "/api/users/Morgan", {
      method: "PATCH",
      rawSessionId: owner.rawSessionId,
      body: { role: "member" },
    });
    expect(done.status).toBe(200);
    expect(flagsNow()).toEqual({ public: true, isolated: true });
    expect((await o.get()).body).toBe("the app");
  });
});
