// The office end of a companion socket, driven with fake sockets the way the
// server opens them. The companion is untrusted: it can send anything.
import { test, expect, afterAll } from "bun:test";
import type { ServerWebSocket } from "bun";
import { mkdtempSync, rmSync } from "node:fs";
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
import {
  COMPUTER_PROTOCOL,
  COMPUTER_SOCKET_PATH,
} from "../shared/computer-protocol";

const dir = mkdtempSync(join(tmpdir(), "computer-service-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
type Frame = Record<string, unknown>;
const agent = { id: "agent-1", name: "Helper" };
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3,
]);

let n = 0;
function setup(callMs = 2000) {
  const store = new ComputerStore(join(dir, `computers-${++n}.json`));
  const service = new ComputerService(
    store,
    { memberExists: () => true },
    { callMs },
  );
  type FakeSocket = {
    ws: ServerWebSocket<ComputerWsData>;
    frames: Frame[];
    closed: () => boolean;
    send: (frame: Frame) => void;
    calls: () => Frame[];
    answer: (result: Frame) => Promise<void>;
  };
  function socket(): FakeSocket {
    const frames: Frame[] = [];
    let closed = false;
    const ws = {
      data: { kind: "computer" } as ComputerWsData,
      send: (value: string) => void frames.push(JSON.parse(value)),
      close: () => {
        if (closed) return;
        closed = true;
        service.close(typed);
      },
    };
    const typed = ws as unknown as ServerWebSocket<ComputerWsData>;
    service.open(typed);
    const s: FakeSocket = {
      ws: typed,
      frames,
      closed: () => closed,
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
  const online = (member: string, name = "Laptop") => {
    const { code } = store.pair(member);
    const s = socket();
    s.send({
      kind: "hello",
      version: COMPUTER_PROTOCOL,
      code,
      companion: "0.1.0",
      os: "windows",
      computerName: name,
    });
    const paired = s.frames.find((f) => f.kind === "paired");
    if (!paired) throw new Error("not paired: " + JSON.stringify(s.frames));
    return { ...s, credential: String(paired.credential) };
  };
  return { store, service, socket, online, stop: () => service.stop() };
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
