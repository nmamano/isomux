// The office end of a companion socket, driven with fake sockets the way the
// server opens them. The companion is untrusted: it can send anything.
import { test, expect, afterAll } from "bun:test";
import type { ServerWebSocket } from "bun";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  COMPUTER_PNG_MAX,
  COMPUTER_RESULT_MAX,
  ComputerService,
  computerUpgradeAllowed,
  type ComputerWsData,
} from "./computer-service";
import { ComputerStore } from "./computer-store";
import { officeAuditStore } from "./audit-store";
import type { CompanionBinary } from "./companion-build";
import {
  COMPANION_UPDATE_PATH,
  COMPUTER_PROTOCOL,
  COMPUTER_SOCKET_PATH,
  OUTDATED_CLOSE_CODE,
  type CompanionTarget,
} from "../shared/computer-protocol";

const dir = mkdtempSync(join(tmpdir(), "computer-service-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
type Frame = Record<string, unknown>;
const agent = { id: "agent-1", name: "Helper" };
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3,
]);

let n = 0;
function setup(
  callMs = 2000,
  options: {
    build?: () => string;
    binary?: (target: CompanionTarget) => Promise<CompanionBinary | null>;
  } = {},
) {
  const store = new ComputerStore(join(dir, `computers-${++n}.json`));
  const gone = new Set<string>();
  const service = new ComputerService(
    store,
    { memberExists: (member) => !gone.has(member) },
    { callMs, ...options },
  );
  type FakeSocket = {
    ws: ServerWebSocket<ComputerWsData>;
    frames: Frame[];
    closed: () => boolean;
    closeCode: () => number | undefined;
    send: (frame: Frame) => void;
    calls: () => Frame[];
    answer: (result: Frame) => Promise<void>;
  };
  function socket(): FakeSocket {
    const frames: Frame[] = [];
    let closed = false;
    let closeCode: number | undefined;
    const ws = {
      data: { kind: "computer" } as ComputerWsData,
      send: (value: string) => void frames.push(JSON.parse(value)),
      close: (code?: number) => {
        if (closed) return;
        closed = true;
        closeCode = code;
        service.close(typed);
      },
    };
    const typed = ws as unknown as ServerWebSocket<ComputerWsData>;
    service.open(typed);
    const s: FakeSocket = {
      ws: typed,
      frames,
      closed: () => closed,
      closeCode: () => closeCode,
      send: (frame: Frame) => service.message(typed, JSON.stringify(frame)),
      calls: () => frames.filter((f) => f.kind === "call"),
      // Answers the next call the office sent on this socket.
      answer: async (result: Frame) => {
        for (let i = 0; i < 200; i++) {
          const call = frames.filter((f) => f.kind === "call").at(-1);
          if (call) return s.send({ kind: "result", id: call.id, ...result });
          await Bun.sleep(5);
        }
        throw new Error("no call arrived");
      },
    };
    return s;
  }
  // A paired, online computer of `member`.
  const online = (member: string, name = "Laptop", companion = "0.1.0") => {
    const { code } = store.pair(member);
    const s = socket();
    s.send({
      kind: "hello",
      version: COMPUTER_PROTOCOL,
      code,
      companion,
      os: "windows",
      computerName: name,
    });
    const paired = s.frames.find((f) => f.kind === "paired");
    if (!paired) throw new Error("not paired: " + JSON.stringify(s.frames));
    return { ...s, credential: String(paired.credential) };
  };
  // A hello with a saved credential on a new socket.
  const back = (credential: string, version: unknown, companion = "0.1.0") => {
    const s = socket();
    s.send({
      kind: "hello",
      version,
      credential,
      companion,
      os: "windows",
      computerName: "x",
    });
    return s;
  };
  return {
    store,
    service,
    socket,
    online,
    back,
    gone,
    stop: () => service.stop(),
  };
}

test("pairing: a code once, then the credential; status shows the computer online", () => {
  const t = setup();
  const { code } = t.store.pair("m1");
  const first = t.socket();
  first.send({
    kind: "hello",
    version: COMPUTER_PROTOCOL,
    code,
    companion: "0.1.0",
    os: "windows",
    computerName: "Mom laptop",
  });
  const credential = String(
    first.frames.find((f) => f.kind === "paired")?.credential,
  );
  expect(credential).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(t.service.status("m1").computers).toMatchObject([
    { name: "Mom laptop", online: true },
  ]);
  expect(t.service.status("m2").computers).toHaveLength(0);
  const reused = t.socket();
  reused.send({
    kind: "hello",
    version: COMPUTER_PROTOCOL,
    code,
    companion: "0.1.0",
    os: "windows",
    computerName: "x",
  });
  expect(reused.frames.some((f) => f.kind === "refused")).toBe(true);
  expect(reused.closed()).toBe(true);
  first.ws.close();
  expect(t.service.status("m1").computers).toMatchObject([{ online: false }]);
  const back = t.socket();
  back.send({
    kind: "hello",
    version: COMPUTER_PROTOCOL,
    credential,
    companion: "0.1.0",
    os: "windows",
    computerName: "x",
  });
  expect(back.frames.some((f) => f.kind === "refused")).toBe(false);
  expect(t.service.status("m1").computers).toMatchObject([{ online: true }]);
  t.stop();
});

test("a bad first frame is refused and closed", () => {
  const t = setup();
  for (const frame of [
    { kind: "hello", version: COMPUTER_PROTOCOL, credential: "x".repeat(43) },
    { kind: "hello", version: 999, code: t.store.pair("m1").code },
    { kind: "result", id: "1", ok: true },
  ]) {
    const s = t.socket();
    s.send(frame);
    expect(s.closed()).toBe(true);
  }
  expect(t.service.status("m1").computers).toHaveLength(0);
  t.stop();
});

test("an agent call reaches its member's computer with only the action's fields", async () => {
  const t = setup();
  const mine = t.online("m1");
  const theirs = t.online("m2");
  const pending = t.service.act("m1", agent, {
    action: "click",
    window: 42,
    element: "s00000001:2",
    pid: 7140,
    scope: "desktop",
    delivery_mode: "foreground",
  });
  await mine.answer({ ok: true, detail: "clicked" });
  expect(await pending).toMatchObject({ ok: true, detail: "clicked" });
  const [call] = mine.calls();
  expect(call).toMatchObject({ kind: "call", agent, action: "click" });
  expect(call.args).toEqual({ window: 42, element: "s00000001:2" });
  expect(theirs.calls()).toHaveLength(0);
  t.stop();
});

test("an unknown action, or no computer online, fails without a call", async () => {
  const t = setup();
  expect(
    (await t.service.act("m1", agent, { action: "state", window: 1 })).ok,
  ).toBe(false);
  const s = t.online("m1");
  for (const body of [
    { action: "run_script", code: "x" },
    { action: "screenshot_desktop" },
    {},
    null,
    "apps",
  ])
    expect((await t.service.act("m1", agent, body)).ok).toBe(false);
  expect(s.calls()).toHaveLength(0);
  t.stop();
});

test("with two computers online the agent names one", async () => {
  const t = setup();
  const a = t.online("m1", "A");
  const b = t.online("m1", "B");
  expect((await t.service.act("m1", agent, { action: "apps" })).ok).toBe(false);
  const id = t.service.status("m1").computers.find((c) => c.name === "B")!.id;
  const pending = t.service.act("m1", agent, { action: "apps", computer: id });
  await b.answer({ ok: true, apps: [] });
  expect(await pending).toMatchObject({ ok: true, computer: id });
  expect(a.calls()).toHaveLength(0);
  t.stop();
});

test("a result answers only its own call on its own socket", async () => {
  const t = setup(400);
  const mine = t.online("m1");
  const other = t.online("m2");
  const pending = t.service.act("m1", agent, { action: "apps" });
  const call = await (async () => {
    for (let i = 0; i < 100; i++) {
      const c = mine.calls()[0];
      if (c) return c;
      await Bun.sleep(5);
    }
    throw new Error("no call");
  })();
  // Another member's companion guesses the id: ignored.
  other.send({
    kind: "result",
    id: call.id,
    ok: true,
    apps: [{ app: "x", name: "forged", running: true, allowed: true }],
  });
  // A wrong id on the right socket: ignored too.
  mine.send({
    kind: "result",
    id: "not-" + String(call.id),
    ok: true,
    apps: [],
  });
  const result = await pending;
  expect(result.ok).toBe(false);
  expect(JSON.stringify(result)).not.toContain("forged");
  t.stop();
});

test("a silent companion times out; a closed one fails at once", async () => {
  const t = setup(200);
  const s = t.online("m1");
  const started = Date.now();
  expect((await t.service.act("m1", agent, { action: "apps" })).ok).toBe(false);
  expect(Date.now() - started).toBeLessThan(2000);
  const slow = setup(60_000);
  const gone = slow.online("m1");
  const pending = slow.service.act("m1", agent, { action: "apps" });
  await Bun.sleep(20);
  const closedAt = Date.now();
  gone.ws.close();
  expect((await pending).ok).toBe(false);
  expect(Date.now() - closedAt).toBeLessThan(1000);
  expect(s.closed()).toBe(false);
  t.stop();
  slow.stop();
});

test("a screenshot comes back as PNG bytes only when it is a PNG under the cap", async () => {
  const t = setup();
  const s = t.online("m1");
  const shot = async (png: Buffer) => {
    const pending = t.service.act("m1", agent, {
      action: "state",
      window: 1,
      screenshot: true,
    });
    await s.answer({
      ok: true,
      tree: "- Window",
      snapshot: "s00000001",
      png: png.toString("base64"),
    });
    return pending;
  };
  const good = await shot(PNG);
  if (!good.ok) throw new Error(good.error);
  expect(Buffer.from(good.png!).equals(PNG)).toBe(true);
  for (const bad of [
    Buffer.from("<svg onload=alert(1)>"),
    Buffer.concat([PNG, Buffer.alloc(COMPUTER_PNG_MAX)]),
  ]) {
    const r = await shot(bad);
    expect(r.ok && r.png !== undefined).toBe(false);
  }
  t.stop();
});

test("a result over the size cap is refused", async () => {
  const t = setup();
  const s = t.online("m1");
  const pending = t.service.act("m1", agent, { action: "state", window: 1 });
  await s.answer({
    ok: true,
    tree: "x".repeat(COMPUTER_RESULT_MAX + 1),
    snapshot: "s00000001",
  });
  expect((await pending).ok).toBe(false);
  t.stop();
});

test("unpair closes the live socket and the credential is refused after", () => {
  const t = setup();
  const s = t.online("m1");
  const id = t.service.status("m1").computers[0].id;
  const hash = t.store.revokeComputer("m1", id)!;
  t.service.disconnect("m1", hash);
  expect(s.closed()).toBe(true);
  const again = t.socket();
  again.send({
    kind: "hello",
    version: COMPUTER_PROTOCOL,
    credential: s.credential,
    companion: "0.1.0",
    os: "windows",
    computerName: "x",
  });
  expect(again.frames.some((f) => f.kind === "refused")).toBe(true);
  t.stop();
});

test("the companion's unpair: the office forgets only its own computer, says unpaired, closes, and audits a real removal once", () => {
  const t = setup();
  const laptop = t.online("m1", "Laptop");
  const desk = t.online("m1", "Desk");
  const other = t.online("m2", "Other");
  const ids = Object.fromEntries(
    t.service.status("m1").computers.map((c) => [c.name, c.id]),
  );
  const unpairs = () =>
    officeAuditStore()
      .list({ actorId: "m1" })
      .items.filter((e) => e.operation === "computerCompanion.unpair");
  const before = unpairs().length;
  // The frame names no computer; an id it carries anyway is not obeyed.
  laptop.send({ kind: "unpair", id: ids.Desk, computer: ids.Desk });
  expect(t.service.status("m1").computers.map((c) => c.name)).toEqual(["Desk"]);
  expect(t.service.status("m2").computers).toHaveLength(1);
  expect(laptop.frames.at(-1)?.kind).toBe("unpaired");
  expect(laptop.frames.some((f) => f.kind === "refused")).toBe(false);
  expect(laptop.closed()).toBe(true);
  expect(laptop.closeCode()).toBe(1000);
  expect(desk.closed()).toBe(false);
  expect(other.closed()).toBe(false);
  expect(unpairs().length - before).toBe(1);
  expect(unpairs().filter((e) => e.targets.join() === ids.Laptop)).toHaveLength(
    1,
  );
  // The credential is gone with the record.
  const again = t.back(laptop.credential, COMPUTER_PROTOCOL);
  expect(again.frames.some((f) => f.kind === "refused")).toBe(true);
  // Removed by Integrations a moment before its unpair arrived: the answer is
  // the same, and no second audit row claims a removal.
  t.store.revokeComputer("m1", ids.Desk);
  desk.send({ kind: "unpair" });
  expect(desk.frames.at(-1)?.kind).toBe("unpaired");
  expect(desk.closed()).toBe(true);
  expect(unpairs().length - before).toBe(1);
  t.stop();
});

test("an unpair before the hello unpairs nothing", () => {
  const t = setup();
  t.online("m1", "Laptop");
  const stranger = t.socket();
  stranger.send({ kind: "unpair" });
  expect(stranger.frames.some((f) => f.kind === "unpaired")).toBe(false);
  expect(stranger.closed()).toBe(true);
  expect(t.service.status("m1").computers).toMatchObject([
    { name: "Laptop", online: true },
  ]);
  t.stop();
});

test("the socket upgrade: GET, the exact path, the canonical host; no Origin needed", () => {
  const canonical = "https://office.example.com";
  // Behind the office's proxy the request URL is local; the Host header names the office.
  const req = (path: string, host = "office.example.com", method = "GET") =>
    new Request("http://127.0.0.1:4000" + path, { method, headers: { host } });
  expect(computerUpgradeAllowed(req(COMPUTER_SOCKET_PATH), canonical)).toBe(
    true,
  );
  expect(
    computerUpgradeAllowed(req(COMPUTER_SOCKET_PATH + "?x=1"), canonical),
  ).toBe(false);
  expect(
    computerUpgradeAllowed(req(COMPUTER_SOCKET_PATH + "/x"), canonical),
  ).toBe(false);
  expect(
    computerUpgradeAllowed(
      req(COMPUTER_SOCKET_PATH, "other.example.com"),
      canonical,
    ),
  ).toBe(false);
  expect(
    computerUpgradeAllowed(
      req(COMPUTER_SOCKET_PATH, "office.example.com", "POST"),
      canonical,
    ),
  ).toBe(false);
  // Plain http only for a loopback office.
  expect(
    computerUpgradeAllowed(
      req(COMPUTER_SOCKET_PATH, "office.example.com"),
      "http://office.example.com",
    ),
  ).toBe(false);
  expect(
    computerUpgradeAllowed(
      req(COMPUTER_SOCKET_PATH, "localhost:4000"),
      "http://localhost:4000",
    ),
  ).toBe(true);
});

// Task b9cbda78: the companion updates itself from its office. A companion of
// an older protocol is told it is out of date and stays paired; the office
// names out-of-date companions to the member and to agents; the update
// download answers only a paired computer's credential.
const CURRENT = "a1b2c3d4e5f60718";
const OLDER_PROTOCOL = COMPUTER_PROTOCOL - 1;

test("an older protocol with a valid credential gets outdated, not refused, and stays paired", () => {
  const t = setup(2000, { build: () => CURRENT });
  const first = t.online("m1", "Laptop", CURRENT);
  first.ws.close();
  const old = t.back(first.credential, OLDER_PROTOCOL, "0.1.0");
  expect(old.frames.map((f) => f.kind)).toEqual(["outdated"]);
  expect(old.closed()).toBe(true);
  expect(old.closeCode()).toBe(OUTDATED_CLOSE_CODE);
  // Still paired: the same credential at the current protocol is let in.
  expect(t.service.status("m1").computers).toHaveLength(1);
  const current = t.back(first.credential, COMPUTER_PROTOCOL, CURRENT);
  expect(current.frames.map((f) => f.kind)).toEqual(["ready"]);
  expect(current.closed()).toBe(false);
  // A newer protocol than the office's is out of date the same way.
  current.ws.close();
  const newer = t.back(first.credential, COMPUTER_PROTOCOL + 1, CURRENT);
  expect(newer.frames.map((f) => f.kind)).toEqual(["outdated"]);
  expect(t.service.status("m1").computers).toHaveLength(1);
  t.stop();
});

test("an older protocol does not get past a revoked, unknown or orphaned credential", () => {
  const t = setup(2000, { build: () => CURRENT });
  const revoked = t.online("m1", "Laptop", CURRENT);
  revoked.ws.close();
  t.store.revokeComputer("m1", t.store.computers("m1")[0].id);
  const orphan = t.online("m2", "Desk", CURRENT);
  orphan.ws.close();
  t.gone.add("m2");
  for (const credential of [
    revoked.credential,
    orphan.credential,
    "u".repeat(43),
  ]) {
    const s = t.back(credential, OLDER_PROTOCOL);
    expect(s.frames.map((f) => f.kind)).toEqual(["refused"]);
    expect(s.closed()).toBe(true);
  }
  t.stop();
});

test("an older protocol with a pairing code gets outdated and the code is not used up", () => {
  const t = setup(2000, { build: () => CURRENT });
  const { code } = t.store.pair("m1");
  const old = t.socket();
  old.send({
    kind: "hello",
    version: OLDER_PROTOCOL,
    code,
    companion: "0.1.0",
    os: "windows",
    computerName: "Laptop",
  });
  expect(old.frames.map((f) => f.kind)).toEqual(["outdated"]);
  expect(old.closeCode()).toBe(OUTDATED_CLOSE_CODE);
  expect(t.service.status("m1").computers).toHaveLength(0);
  // A new download pairs with the same code.
  const fresh = t.socket();
  fresh.send({
    kind: "hello",
    version: COMPUTER_PROTOCOL,
    code,
    companion: CURRENT,
    os: "windows",
    computerName: "Laptop",
  });
  expect(fresh.frames.map((f) => f.kind)).toEqual(["paired"]);
  t.stop();
});

test("status: out of date for another build or an older protocol, never for dev, read at each call", () => {
  let build = CURRENT;
  const t = setup(2000, { build: () => build });
  const current = t.online("m1", "Current", CURRENT);
  t.online("m1", "Old build", "0.1.0");
  t.online("m1", "Dev", "dev");
  const oldProtocol = t.online("m1", "Old protocol", CURRENT);
  oldProtocol.ws.close();
  t.back(oldProtocol.credential, OLDER_PROTOCOL);
  const outdated = () =>
    Object.fromEntries(
      t.service
        .status("m1")
        .computers.map((c) => [
          c.name,
          { online: c.online, outdated: c.outdated },
        ]),
    );
  expect(outdated()).toEqual({
    Current: { online: true, outdated: false },
    "Old build": { online: true, outdated: true },
    Dev: { online: true, outdated: false },
    // Offline, and named out of date until it says hello at this protocol.
    "Old protocol": { online: false, outdated: true },
  });
  expect(t.service.outdatedComputers("m1").sort()).toEqual([
    "Old build",
    "Old protocol",
  ]);
  // The office's sources change while it runs: the build is read again.
  build = "0123456789abcdef";
  expect(outdated().Current.outdated).toBe(true);
  build = CURRENT;
  // A hello at this protocol clears the old-protocol mark.
  t.back(oldProtocol.credential, COMPUTER_PROTOCOL, CURRENT);
  expect(outdated()["Old protocol"]).toEqual({ online: true, outdated: false });
  expect(t.service.outdatedComputers("m1")).toEqual(["Old build"]);
  expect(current.closed()).toBe(false);
  t.stop();
});

test("agents hear which computer is out of date: the offline error and the apps result name it", async () => {
  const t = setup(2000, { build: () => CURRENT });
  const old = t.online("m1", "Laptop", CURRENT);
  old.ws.close();
  t.back(old.credential, OLDER_PROTOCOL);
  const offline = await t.service.act("m1", agent, { action: "apps" });
  expect(offline).toMatchObject({ ok: false, code: "computer_offline" });
  expect(offline.ok === false && offline.error).toContain("Laptop");

  // Precondition for the contrast: an offline computer that is not out of
  // date is not named.
  const u = setup(2000, { build: () => CURRENT });
  const plain = u.online("m1", "Laptop", CURRENT);
  plain.ws.close();
  const plainOffline = await u.service.act("m1", agent, { action: "apps" });
  expect(plainOffline).toMatchObject({ ok: false, code: "computer_offline" });
  expect(plainOffline.ok === false && plainOffline.error).not.toContain(
    "Laptop",
  );
  u.stop();

  // Online on an old build: it still answers, and the apps result names it.
  const s = t.online("m1", "Desk", "0.1.0");
  const pending = t.service.act("m1", agent, { action: "apps" });
  await s.answer({ ok: true, apps: [] });
  const apps = await pending;
  expect(apps).toMatchObject({ ok: true });
  expect(apps.ok && apps.outdatedComputers?.sort()).toEqual(["Desk", "Laptop"]);
  t.stop();

  const w = setup(2000, { build: () => CURRENT });
  const fine = w.online("m1", "Desk", CURRENT);
  const pendingFine = w.service.act("m1", agent, { action: "apps" });
  await fine.answer({ ok: true, apps: [] });
  const fineApps = await pendingFine;
  expect(fineApps.ok).toBe(true);
  expect(fineApps.ok && fineApps.outdatedComputers).toBeUndefined();
  w.stop();
});

function updateSetup() {
  const exe = join(dir, `companion-${++n}.exe`);
  writeFileSync(exe, "MZ companion bytes");
  const builds: CompanionTarget[] = [];
  let result: CompanionBinary | null = { path: exe, build: CURRENT };
  const t = setup(2000, {
    build: () => CURRENT,
    binary: (target) => {
      builds.push(target);
      return Promise.resolve(result);
    },
  });
  const request = (
    headers: Record<string, string>,
    target: string | null = "windows-x64",
    method = "GET",
  ) =>
    t.service.updateResponse(
      new Request(
        `https://office.example.com${COMPANION_UPDATE_PATH}${target === null ? "" : `?target=${target}`}`,
        { method, headers },
      ),
    );
  return {
    ...t,
    builds,
    request,
    fail: () => (result = null),
  };
}

test("update download: only a paired computer's credential, one answer for every refusal, no build started", async () => {
  const t = updateSetup();
  const revoked = t.online("m1", "Old", CURRENT);
  t.store.revokeComputer("m1", t.store.computers("m1")[0].id);
  const orphan = t.online("m2", "Desk", CURRENT);
  t.gone.add("m2");
  const answers: string[] = [];
  for (const headers of <Record<string, string>[]>[
    {},
    { Authorization: "Bearer" },
    { Authorization: "Bearer not-a-credential" },
    { Authorization: `Bearer ${"u".repeat(43)}` },
    { Authorization: `Bearer ${revoked.credential}` },
    { Authorization: `Bearer ${orphan.credential}` },
    // The credential in another scheme is not a bearer token.
    { Authorization: `Basic ${revoked.credential}` },
  ]) {
    const res = await t.request(headers);
    expect(res.status).toBe(401);
    answers.push(await res.text());
  }
  expect(new Set(answers).size).toBe(1);
  expect(t.builds).toEqual([]);
  t.stop();
});

test("update download: 304 for the current build, 200 with the binary and its build otherwise", async () => {
  const t = updateSetup();
  const c = t.online("m1", "Laptop", "0.1.0");
  const auth = { Authorization: `Bearer ${c.credential}` };

  const same = await t.request({ ...auth, "If-None-Match": `"${CURRENT}"` });
  expect(same.status).toBe(304);
  expect(t.builds).toEqual([]);

  for (const headers of [auth, { ...auth, "If-None-Match": '"0.1.0"' }]) {
    const res = await t.request(headers);
    expect(res.status).toBe(200);
    expect(res.headers.get("ETag")).toBe(`"${CURRENT}"`);
    expect(await res.text()).toBe("MZ companion bytes");
  }
  const mac = await t.request(auth, "darwin-arm64");
  expect(mac.status).toBe(200);
  expect(t.builds).toEqual(["windows-x64", "windows-x64", "darwin-arm64"]);

  // An unknown or missing target, and anything but GET, start no build.
  for (const target of ["linux-x64", "", null]) {
    const res = await t.request(auth, target);
    expect(res.status).toBe(404);
  }
  const post = await t.request(auth, "windows-x64", "POST");
  expect(post.status).toBeGreaterThanOrEqual(400);
  expect(t.builds).toHaveLength(3);

  t.fail();
  expect((await t.request(auth)).status).toBe(503);
  t.stop();
});

test("the computers action: the office lists the member's computers itself, with no call to a companion", async () => {
  const t = setup(2000, { build: () => CURRENT });
  const list = async (body: Record<string, unknown> = {}) => {
    const result = await t.service.act("m1", agent, {
      action: "computers",
      ...body,
    });
    expect(result.ok).toBe(true);
    return result.ok ? result : undefined;
  };
  // None paired: an empty list, not an error.
  expect((await list())?.computers).toStrictEqual([]);
  const desk = t.online("m1", "Desk", CURRENT);
  desk.ws.close();
  const laptop = t.online("m1", "Laptop", "0.1.0");
  t.online("m2", "Theirs", CURRENT);
  const ids = Object.fromEntries(
    t.service.status("m1").computers.map((c) => [c.name, c.id]),
  );
  // A computer id in the body does not matter, also an unknown one.
  const answer = await list({ computer: "no-such-id" });
  expect(answer?.computer).toBeUndefined();
  // Exactly these fields: no pairing time, no companion build.
  expect(
    [...answer!.computers!].sort((a, b) => a.name.localeCompare(b.name)),
  ).toStrictEqual([
    { id: ids.Desk, name: "Desk", online: false, outdated: false },
    {
      id: ids.Laptop,
      name: "Laptop",
      online: true,
      outdated: true,
      os: "windows",
    },
  ]);
  expect(laptop.calls()).toHaveLength(0);
  expect(desk.calls()).toHaveLength(0);
  t.stop();
});

test("errors that need a computer id point agents to the computers action", async () => {
  const t = setup();
  const a = t.online("m1", "A");
  t.online("m1", "B");
  const notFound = await t.service.act("m1", agent, {
    action: "apps",
    computer: "no-such-id",
  });
  expect(notFound).toMatchObject({ ok: false, code: "computer_not_found" });
  // Agents cannot read the member route.
  expect(notFound.ok === false && notFound.error).not.toContain(
    "/api/me/computer",
  );
  expect(notFound.ok === false && notFound.error).toContain('"computers"');
  const required = await t.service.act("m1", agent, { action: "apps" });
  expect(required).toMatchObject({ ok: false, code: "computer_required" });
  expect(required.ok === false && required.error).toContain('"computers"');
  // It still names the connected ones.
  for (const c of t.service.status("m1").computers)
    expect(required.ok === false && required.error).toContain(c.id);
  const invalid = await t.service.act("m1", agent, { action: "screenshot" });
  expect(invalid).toMatchObject({ ok: false, code: "invalid_action" });
  expect(invalid.ok === false && invalid.error).toContain("computers");
  expect(a.calls()).toHaveLength(0);
  t.stop();
});

test("pairing a computer again replaces its offline entry with the same name, and only that one", () => {
  const t = setup();
  const pairs = () =>
    officeAuditStore()
      .list({ actorId: "m1" })
      .items.filter((e) => e.operation === "computerCompanion.pair");
  const before = pairs().length;
  const old = t.online("m1", "Laptop");
  const oldId = t.service.status("m1").computers[0].id;
  // Other entries that must stay: another name offline, a generated name
  // offline, the same name of another member offline.
  t.online("m1", "Desk").ws.close();
  t.online("m1", "").ws.close();
  t.online("m2", "Laptop").ws.close();
  old.ws.close();
  const fresh = t.online("m1", "Laptop");
  const names = () =>
    t.service
      .status("m1")
      .computers.map((c) => c.name)
      .sort();
  expect(names()).toEqual(["Computer 1", "Desk", "Laptop"]);
  const newId = t.service
    .status("m1")
    .computers.find((c) => c.name === "Laptop")!.id;
  expect(newId).not.toBe(oldId);
  expect(t.service.status("m2").computers).toHaveLength(1);
  // The replaced credential is refused; the new one is live.
  const ghost = t.back(old.credential, COMPUTER_PROTOCOL);
  expect(ghost.frames.some((f) => f.kind === "refused")).toBe(true);
  expect(fresh.closed()).toBe(false);
  // One audit row for the new pairing names the replaced computer after the
  // new one.
  expect(pairs().length - before).toBe(4);
  const row = pairs().find((e) => e.targets[0] === newId)!;
  expect(row.targets).toEqual([newId, oldId]);
  // A generated name replaces nothing: a second unnamed computer is a new
  // entry next to the offline "Computer 1".
  t.online("m1", "").ws.close();
  expect(names()).toEqual(["Computer 1", "Computer 2", "Desk", "Laptop"]);
  t.stop();
});

test("pairing a computer again keeps a connected entry with the same name: two live computers can share a name", () => {
  const t = setup();
  const first = t.online("m1", "Laptop");
  const second = t.online("m1", "Laptop");
  expect(t.service.status("m1").computers).toMatchObject([
    { name: "Laptop", online: true },
    { name: "Laptop", online: true },
  ]);
  expect(first.closed()).toBe(false);
  expect(second.closed()).toBe(false);
  t.stop();
});

test("the name a re-pair matches is the saved one: a long name matches its cut form", () => {
  const t = setup();
  const long = "A".repeat(60);
  t.online("m1", long).ws.close();
  t.online("m1", long);
  expect(t.service.status("m1").computers).toMatchObject([
    { name: "A".repeat(40), online: true },
  ]);
  t.stop();
});

test("a scroll's moved and overlap reach the agent only as booleans, overlap only with a move, and only on a scroll", async () => {
  const t = setup();
  const s = t.online("m1");
  const act = async (body: Record<string, unknown>, answer: Frame) => {
    const pending = t.service.act("m1", agent, body);
    await s.answer({ ok: true, detail: "d", ...answer });
    const result = await pending;
    expect(result.ok).toBe(true);
    return result.ok
      ? { moved: result.moved, overlap: result.overlap }
      : undefined;
  };
  const scroll = { action: "scroll", window: 1, direction: "up" };
  const cases: [
    Record<string, unknown>,
    Frame,
    { moved?: boolean; overlap?: boolean },
  ][] = [
    [scroll, { moved: true, overlap: false }, { moved: true, overlap: false }],
    [scroll, { moved: true, overlap: true }, { moved: true, overlap: true }],
    [scroll, { moved: false }, { moved: false, overlap: undefined }],
    // overlap without a move means nothing.
    [
      scroll,
      { moved: false, overlap: true },
      { moved: false, overlap: undefined },
    ],
    [scroll, { overlap: false }, { moved: undefined, overlap: undefined }],
    // Not booleans.
    [
      scroll,
      { moved: "yes", overlap: 1 },
      { moved: undefined, overlap: undefined },
    ],
    // Not a scroll.
    [
      { action: "click", window: 1, x: 1, y: 1 },
      { moved: true, overlap: true },
      { moved: undefined, overlap: undefined },
    ],
  ];
  for (const [body, answer, want] of cases)
    expect([answer, await act(body, answer)]).toEqual([answer, want]);
  t.stop();
});

test("a drag reaches the computer with only its fields, and its changed reaches the agent only as a boolean, only on a drag", async () => {
  const t = setup();
  const s = t.online("m1");
  // The start and end, by element or pixels; the driver's own drag fields
  // (button, duration, steps, raw coordinates) are dropped.
  for (const [body, want] of [
    [
      {
        window: 42,
        element: "s00000001:2",
        toX: 10,
        toY: 20,
        button: "right",
        duration_ms: 1,
        steps: 2,
        from_x: 3,
        delivery_mode: "foreground",
      },
      { window: 42, element: "s00000001:2", toX: 10, toY: 20 },
    ],
    [
      { window: 42, x: 1, y: 2, toElement: "s00000001:3", to_x: 9, pid: 7140 },
      { window: 42, x: 1, y: 2, toElement: "s00000001:3" },
    ],
  ] as const) {
    const pending = t.service.act("m1", agent, { action: "drag", ...body });
    await s.answer({ ok: true, detail: "d" });
    expect((await pending).ok).toBe(true);
    const call = s.calls().at(-1)!;
    expect([call.action, call.args]).toEqual(["drag", want]);
  }
  const act = async (body: Record<string, unknown>, answer: Frame) => {
    const pending = t.service.act("m1", agent, body);
    await s.answer({ ok: true, detail: "d", ...answer });
    const result = await pending;
    expect(result.ok).toBe(true);
    return result.ok
      ? {
          changed: (result as { changed?: unknown }).changed,
          moved: result.moved,
        }
      : undefined;
  };
  const drag = { action: "drag", window: 1, x: 1, y: 1, toX: 2, toY: 2 };
  const scroll = { action: "scroll", window: 1, direction: "up" };
  const cases: [
    Record<string, unknown>,
    Frame,
    { changed?: unknown; moved?: boolean },
  ][] = [
    [drag, { changed: true }, { changed: true, moved: undefined }],
    [drag, { changed: false }, { changed: false, moved: undefined }],
    [drag, {}, { changed: undefined, moved: undefined }],
    // Not a boolean.
    [drag, { changed: "yes" }, { changed: undefined, moved: undefined }],
    // A scroll's moved is not a drag's.
    [drag, { moved: true }, { changed: undefined, moved: undefined }],
    // Not a drag.
    [
      scroll,
      { changed: true, moved: true },
      { changed: undefined, moved: true },
    ],
    [
      { action: "click", window: 1, x: 1, y: 1 },
      { changed: false },
      { changed: undefined, moved: undefined },
    ],
  ];
  for (const [body, answer, want] of cases)
    expect([body, answer, await act(body, answer)]).toEqual([
      body,
      answer,
      want,
    ]);
  t.stop();
});
