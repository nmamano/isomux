// WhatsApp supervisor (task d03a61d8): one bridge child per member, driven
// through a fake child that speaks the stdio protocol, a fake clock and a real
// temp STATE_ROOT. Pins the link flow, what each disconnect does, the crash
// backoff and give-up, the memory watchdog, unlink and member removal, the
// boot sweep, and the child's environment.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import { tmpdir } from "os";
import {
  WHATSAPP_BACKOFF_FIRST_MS,
  WHATSAPP_CHATS_SEEN_MAX,
  WHATSAPP_CHAT_TIMES_FLUSH_MS,
  WHATSAPP_BACKOFF_MAX_MS,
  WHATSAPP_FAILURE_WINDOW_MS,
  WHATSAPP_LOGOUT_WAIT_MS,
  WHATSAPP_MAX_FAILURES,
  WHATSAPP_PAIRING_COOLDOWN_MS,
  WHATSAPP_RSS_LIMIT,
  WHATSAPP_RSS_SAMPLE_MS,
  WHATSAPP_FILES_SEND_TIMEOUT_MS,
  WHATSAPP_SEND_TIMEOUT_MS,
  createWhatsAppSupervisor,
  type BridgeChild,
  type BridgeSpawnSpec,
  type WhatsAppSupervisor,
} from "./supervisor.ts";
import {
  memberDir,
  readChatTimes,
  readLink,
  whatsappRoot,
  writeChatTimes,
  writeLink,
  WHATSAPP_RUNTIME_DIR,
} from "./store.ts";
import { MemberClosedError, beginMemberRemoval } from "../member-removal.ts";
import type { BridgeCommand, BridgeEvent } from "./protocol.ts";
import { DISCONNECT } from "./protocol.ts";
import type { InstallResult } from "./installer.ts";
import type { WhatsAppStatus } from "../../shared/whatsapp.ts";

// Root writes in a folder whose mode forbids it.
const noRoot = it.skipIf(process.getuid?.() === 0);

const U = "u-alice";
const V = "u-bob";
const PHONE = "447700900123";
const MINUTE = 60_000;

// Lets the supervisor's promise chains run (its fs work is synchronous).
async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
}

async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (cond()) return;
    await Bun.sleep(5);
  }
  throw new Error(`timed out waiting for ${what}`);
}

class FakeClock {
  t = 1_800_000_000_000;
  private seq = 0;
  private timers = new Map<number, { at: number; fn: () => void }>();
  now = () => this.t;
  setTimeout = (fn: () => void, ms: number): unknown => {
    const id = ++this.seq;
    this.timers.set(id, { at: this.t + ms, fn });
    return id;
  };
  clearTimeout = (handle: unknown): void => {
    this.timers.delete(handle as number);
  };
  // Runs every timer due within ms, in time order, letting the supervisor
  // react after each.
  async advance(ms: number): Promise<void> {
    await settle();
    const end = this.t + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | null = null;
      for (const entry of this.timers)
        if (entry[1].at <= end && (!next || entry[1].at < next[1].at))
          next = entry;
      if (!next) break;
      this.timers.delete(next[0]);
      this.t = next[1].at;
      next[1].fn();
      await settle();
    }
    this.t = end;
    await settle();
  }
}

// A bridge child that answers the protocol as the real one does: logout ends
// in a loggedOut close and an exit, stop and kill end in an exit. A deaf child
// ignores logout and stop.
class FakeChild implements BridgeChild {
  sent: BridgeCommand[] = [];
  kills = 0;
  exited = false;
  deaf = false;
  private eventListeners: ((event: BridgeEvent) => void)[] = [];
  private exitListeners: ((code: number | null) => void)[] = [];
  constructor(readonly pid: number) {}
  send(cmd: BridgeCommand): void {
    this.sent.push(cmd);
    if (this.deaf || this.exited) return;
    if (cmd.op === "logout")
      queueMicrotask(() => {
        this.emit({ ev: "closed", statusCode: DISCONNECT.loggedOut });
        this.exit(0);
      });
    if (cmd.op === "stop") queueMicrotask(() => this.exit(0));
  }
  kill(): void {
    this.kills++;
    queueMicrotask(() => this.exit(null));
  }
  onEvent(listener: (event: BridgeEvent) => void): void {
    this.eventListeners.push(listener);
  }
  onExit(listener: (code: number | null) => void): void {
    this.exitListeners.push(listener);
  }
  emit(event: BridgeEvent): void {
    if (this.exited) return;
    for (const l of this.eventListeners) l(event);
  }
  exit(code: number | null): void {
    if (this.exited) return;
    this.exited = true;
    for (const l of this.exitListeners) l(code);
  }
  // A disconnect as the bridge reports it: the close, then the process ends.
  close(statusCode: number | null): void {
    this.emit({ ev: "closed", statusCode });
    this.exit(0);
  }
}

const BASE_ENV = {
  PATH: "/usr/local/bin:/usr/bin",
  HOME: "/home/office",
  ISOMUX_AGENT_TOKEN: "agent-token-must-not-leak",
  ISOMUX_PORT: "4000",
  ANTHROPIC_API_KEY: "sk-ant-must-not-leak",
  OPENAI_API_KEY: "sk-must-not-leak",
};

const svgOf = (code: string) => `<svg data-code="${code}"/>`;

interface Harness {
  sup: WhatsAppSupervisor;
  stateRoot: string;
  clock: FakeClock;
  spawns: { spec: BridgeSpawnSpec; child: FakeChild }[];
  installs: number;
  installResult: InstallResult;
  // Set, a download runs until the installer's stop() was called and
  // endInstall() ran: then ensure() fails and stop() resolves.
  holdInstall: boolean;
  installerStops: number;
  endInstall(): void;
  pages: { userId: string; key: string }[];
  emits: { userId: string; status: WhatsAppStatus }[];
  rss: Map<number, number | null>;
  // Faults of the office around the supervisor: the pager store cannot save,
  // or the next spawns fail (for example the Bun binary moved in an update).
  pagerThrows: boolean;
  spawnFailures: number;
  // Slice 2 hooks: each member's routed chats, and what reached the hooks.
  allow: Map<string, string[]>;
  hookCalls: (
    | { hook: "onMessage"; userId: string; id: string }
    | { hook: "onLinked"; userId: string; phone: string }
    | { hook: "onUnlinked"; userId: string }
    | { hook: "onShutdown"; childrenRunning: number }
  )[];
  onMessageThrows: boolean;
  // The members whom company sign-in paused, now.
  paused: Set<string>;
  childOf(userId: string): FakeChild[];
}

let current: Harness | null = null;
afterEach(async () => {
  if (!current) return;
  const h = current;
  current = null;
  h.endInstall();
  const done = h.sup.shutdown();
  await h.clock.advance(WHATSAPP_LOGOUT_WAIT_MS);
  await done;
  rmSync(h.stateRoot, { recursive: true, force: true });
});

// A root passed in is a restart of the office on that state.
function harness(root?: string): Harness {
  const stateRoot = root ?? mkdtempSync(join(tmpdir(), "t-d03a61d8-sup-"));
  const clock = new FakeClock();
  let pid = 4000;
  let endInstall!: () => void;
  const installEnded = new Promise<void>((r) => (endInstall = r));
  const h: Harness = {
    sup: undefined as unknown as WhatsAppSupervisor,
    stateRoot,
    clock,
    spawns: [],
    installs: 0,
    installResult: {
      ok: true,
      runtimeDir: join(stateRoot, "whatsapp", "runtime"),
    },
    holdInstall: false,
    installerStops: 0,
    endInstall,
    pages: [],
    emits: [],
    rss: new Map(),
    pagerThrows: false,
    spawnFailures: 0,
    allow: new Map(),
    hookCalls: [],
    onMessageThrows: false,
    paused: new Set(),
    childOf: (userId) =>
      h.spawns
        .filter((s) => s.spec.cwd === memberDir(stateRoot, userId))
        .map((s) => s.child),
  };
  h.sup = createWhatsAppSupervisor({
    stateRoot,
    bridgeEntry: "/opt/isomux/server/whatsapp/bridge.ts",
    bunPath: "/opt/bun/bin/bun",
    baseEnv: BASE_ENV,
    spawner: (spec) => {
      if (h.spawnFailures > 0) {
        h.spawnFailures--;
        throw new Error("spawn ENOENT");
      }
      const child = new FakeChild(++pid);
      h.spawns.push({ spec, child });
      return child;
    },
    installer: {
      ensure: async () => {
        h.installs++;
        if (!h.holdInstall) return h.installResult;
        await installEnded;
        return { ok: false };
      },
      stop: async () => {
        h.installerStops++;
        if (h.holdInstall) await installEnded;
      },
    },
    clock,
    readRss: (p) => h.rss.get(p) ?? null,
    pager: {
      raise: (userId, key) => {
        if (h.pagerThrows) throw new Error("pager file not writable");
        h.pages.push({ userId, key });
      },
    },
    renderQr: svgOf,
    paused: (userId) => h.paused.has(userId),
    emitStatus: (userId, status) => {
      h.emits.push({ userId, status: structuredClone(status) });
    },
    hooks: {
      allowlist: (userId) => h.allow.get(userId) ?? [],
      onMessage: (userId, msg) => {
        if (h.onMessageThrows) throw new Error("inbound failed");
        h.hookCalls.push({ hook: "onMessage", userId, id: msg.id });
      },
      onLinked: (userId, phone) =>
        void h.hookCalls.push({ hook: "onLinked", userId, phone }),
      onUnlinked: (userId) =>
        void h.hookCalls.push({ hook: "onUnlinked", userId }),
      onShutdown: () =>
        void h.hookCalls.push({
          hook: "onShutdown",
          childrenRunning: h.spawns.filter((sp) => !sp.child.exited).length,
        }),
    },
  });
  current = h;
  return h;
}

// A member who linked before this boot.
async function bootLinked(h: Harness): Promise<FakeChild> {
  writeLink(h.stateRoot, U, { phone: PHONE, linkedAt: 5 });
  await h.sup.boot();
  await until(() => h.childOf(U).length === 1, "the boot spawn");
  return h.childOf(U)[0];
}

const last = <T>(xs: T[]): T => xs[xs.length - 1];

describe("whatsapp supervisor: linking", () => {
  it("a QR link: one child in the member's 0700 dir with only the allowed env; the QR reaches that member; the accepted link is saved", async () => {
    const h = harness();
    const res = await h.sup.link(U, { method: "qr" });
    expect(res).toEqual({
      ok: true,
      status: { state: "linking", method: "qr" },
    });
    expect(h.installs).toBe(1);
    expect(h.spawns).toHaveLength(1);
    const { spec, child } = h.spawns[0];
    expect(spec.cwd).toBe(memberDir(h.stateRoot, U));
    expect(statSync(spec.cwd).mode & 0o777).toBe(0o700);
    // The child runs third-party code: no office token, provider key or
    // office variable, only the allowed keys the server has.
    expect(spec.env).toEqual({ PATH: BASE_ENV.PATH, HOME: BASE_ENV.HOME });
    expect(spec.argv[0]).toBe("/opt/bun/bin/bun");
    expect(spec.argv).toContain("/opt/isomux/server/whatsapp/bridge.ts");
    // The allowlist first, before the link (slice 2).
    expect(child.sent).toEqual([
      { op: "routes", chats: [] },
      { op: "link", method: "qr" },
    ]);

    await h.sup.link(V, { method: "qr" });
    child.emit({ ev: "qr", code: "QR-ALICE-1" });
    const linking: WhatsAppStatus = {
      state: "linking",
      method: "qr",
      qrSvg: svgOf("QR-ALICE-1"),
    };
    await until(
      () => h.sup.status(U).state === "linking" && "qrSvg" in h.sup.status(U),
      "the QR status",
    );
    expect(h.sup.status(U)).toEqual(linking);
    expect(last(h.emits)).toEqual({ userId: U, status: linking });
    // Bob's link sees none of it.
    expect(h.sup.status(V)).toEqual({ state: "linking", method: "qr" });
    expect(
      h.emits.filter(
        (e) => e.userId !== U && JSON.stringify(e).includes("QR-ALICE-1"),
      ),
    ).toEqual([]);

    child.emit({ ev: "linked", phone: PHONE });
    await until(() => h.sup.status(U).state === "linked", "the linked status");
    expect(readLink(h.stateRoot, U)).toEqual({
      phone: PHONE,
      linkedAt: h.clock.now(),
    });
    expect(
      statSync(join(memberDir(h.stateRoot, U), "link.json")).mode & 0o777,
    ).toBe(0o600);
    expect(h.sup.status(U)).toMatchObject({ state: "linked", phone: PHONE });
    expect(last(h.emits)).toMatchObject({
      userId: U,
      status: { state: "linked", phone: PHONE },
    });
    expect(h.pages).toEqual([]);
  });

  it("restartRequired right after pairing restarts at once; open marks the link connected", async () => {
    const h = harness();
    await h.sup.link(U, { method: "qr" });
    const first = h.spawns[0].child;
    first.emit({ ev: "linked", phone: PHONE });
    await until(() => readLink(h.stateRoot, U) !== null, "link.json");
    first.close(DISCONNECT.restartRequired);
    await h.clock.advance(0);
    expect(h.childOf(U)).toHaveLength(2);
    const second = h.childOf(U)[1];
    second.emit({ ev: "open" });
    await until(
      () =>
        h.sup.status(U).state === "linked" &&
        (h.sup.status(U) as { connected?: boolean }).connected === true,
      "the connected status",
    );
    expect(h.sup.status(U)).toEqual({
      state: "linked",
      phone: PHONE,
      linkedAt: readLink(h.stateRoot, U)!.linkedAt,
      connected: true,
    });
    expect(last(h.emits)).toEqual({ userId: U, status: h.sup.status(U) });
    expect(h.pages).toEqual([]);
  });

  it("a pairing code goes to the normalised number and reaches the member", async () => {
    const h = harness();
    const res = await h.sup.link(U, {
      method: "code",
      phone: "+44 7700-900 123",
    });
    expect(res.ok).toBe(true);
    const child = h.spawns[0].child;
    expect(child.sent).toEqual([
      { op: "routes", chats: [] },
      { op: "link", method: "code", phone: PHONE },
    ]);
    child.emit({ ev: "pairing-code", code: "ABCD1234" });
    await until(() => "pairingCode" in h.sup.status(U), "the code status");
    expect(h.sup.status(U)).toEqual({
      state: "linking",
      method: "code",
      pairingCode: "ABCD1234",
    });
  });

  it("refuses a bad number before any download, a second link while linking, and a second code within the cooldown", async () => {
    const h = harness();
    // Too short, and with no + for its country code.
    for (const phone of ["+12345", PHONE])
      expect({
        phone,
        ...(await h.sup.link(U, { method: "code", phone })),
      }).toMatchObject({ phone, ok: false, status: 400 });
    expect(h.installs).toBe(0);
    expect(h.spawns).toHaveLength(0);
    expect(h.sup.status(U)).toEqual({ state: "unlinked" });

    expect(
      (await h.sup.link(U, { method: "code", phone: `+${PHONE}` })).ok,
    ).toBe(true);
    expect(await h.sup.link(U, { method: "qr" })).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(h.spawns).toHaveLength(1);

    // Cancelled, then a new code at once: the number gets no second push.
    await h.sup.unlink(U);
    expect(
      await h.sup.link(U, { method: "code", phone: `+${PHONE}` }),
    ).toMatchObject({ ok: false, status: 429 });
    expect(h.spawns).toHaveLength(1);
    // The cooldown is for codes only.
    expect((await h.sup.link(U, { method: "qr" })).ok).toBe(true);
    expect(h.spawns).toHaveLength(2);
    await h.sup.unlink(U);

    await h.clock.advance(WHATSAPP_PAIRING_COOLDOWN_MS);
    expect(
      (await h.sup.link(U, { method: "code", phone: `+${PHONE}` })).ok,
    ).toBe(true);
    expect(h.spawns).toHaveLength(3);
  });

  it("a failed download leaves the member unlinked with the reason: no child, no page", async () => {
    const h = harness();
    h.installResult = { ok: false };
    const res = await h.sup.link(U, { method: "qr" });
    expect(res).toEqual({
      ok: true,
      status: { state: "unlinked", reason: "install_failed" },
    });
    expect(h.sup.status(U)).toEqual({
      state: "unlinked",
      reason: "install_failed",
    });
    expect(h.spawns).toHaveLength(0);
    expect(h.pages).toEqual([]);
  });

  it("a link nobody completes expires: unlinked with the reason, its directory gone, no page, no restart", async () => {
    const h = harness();
    await h.sup.link(U, { method: "qr" });
    h.spawns[0].child.emit({ ev: "qr", code: "QR-1" });
    h.spawns[0].child.close(DISCONNECT.timedOut);
    await until(() => h.sup.status(U).state === "unlinked", "the expiry");
    expect(h.sup.status(U)).toEqual({
      state: "unlinked",
      reason: "link_expired",
    });
    expect(last(h.emits)).toEqual({ userId: U, status: h.sup.status(U) });
    await until(
      () => !existsSync(memberDir(h.stateRoot, U)),
      "the dir removal",
    );
    await h.clock.advance(10 * MINUTE);
    expect(h.spawns).toHaveLength(1);
    expect(h.pages).toEqual([]);
  });

  // Task c0d270a9. A code dies with its connection. A 515 before the account
  // is saved starts a bridge that has no code to show.
  it.each<[string, (h: Harness) => Promise<void> | void]>([
    ["a close", (h) => h.spawns[0].child.close(DISCONNECT.timedOut)],
    ["an exit alone", (h) => h.spawns[0].child.exit(1)],
    [
      "a restart that does not start",
      async (h) => {
        h.spawnFailures = 1;
        h.spawns[0].child.close(DISCONNECT.restartRequired);
        await h.clock.advance(0);
      },
    ],
    [
      "a restart that ends too",
      async (h) => {
        h.spawns[0].child.close(DISCONNECT.restartRequired);
        await h.clock.advance(0);
        h.spawns[1].child.close(DISCONNECT.loggedOut);
      },
    ],
  ])(
    "%s after the code was shown: the code no longer works, its number stays with the member, and a new code needs no wait",
    async (_, end) => {
      const h = harness();
      await h.sup.link(U, { method: "code", phone: `+${PHONE}` });
      h.spawns[0].child.emit({ ev: "pairing-code", code: "ABCD1234" });
      await end(h);
      await settle();
      expect(h.sup.status(U)).toEqual({
        state: "unlinked",
        reason: "code_expired",
        phone: PHONE,
      });
      expect(last(h.emits)).toEqual({ userId: U, status: h.sup.status(U) });
      expect(existsSync(memberDir(h.stateRoot, U))).toBe(false);
      expect(h.pages).toEqual([]);

      const again = { method: "code", phone: `+${PHONE}` } as const;
      expect(await h.sup.link(U, again)).toEqual({
        ok: true,
        status: { state: "linking", method: "code" },
      });
      expect(last(h.spawns).child.sent.at(-1)).toEqual({
        op: "link",
        method: "code",
        phone: PHONE,
      });
    },
  );

  it("a code link that ends with no code shown has expired without a number; that one and a cancelled code keep the wait", async () => {
    const h = harness();
    const again = { method: "code", phone: `+${PHONE}` } as const;
    await h.sup.link(U, again);
    h.spawns[0].child.close(DISCONNECT.timedOut);
    await settle();
    expect(h.sup.status(U)).toStrictEqual({
      state: "unlinked",
      reason: "link_expired",
    });
    expect(await h.sup.link(U, again)).toMatchObject({ status: 429 });

    await h.clock.advance(WHATSAPP_PAIRING_COOLDOWN_MS);
    expect((await h.sup.link(U, again)).ok).toBe(true);
    last(h.spawns).child.emit({ ev: "pairing-code", code: "ABCD1234" });
    expect(h.sup.status(U)).toMatchObject({ pairingCode: "ABCD1234" });
    await h.sup.unlink(U);
    expect(h.sup.status(U)).toStrictEqual({ state: "unlinked" });
    expect(await h.sup.link(U, again)).toMatchObject({ status: 429 });
  });

  // Task 43fca2c4. The connection can close around the refusal; a 515 there
  // must not start a bridge that has no link to make.
  it.each<[string, BridgeEvent[]]>([
    ["alone", [{ ev: "code-refused" }]],
    [
      "after a close",
      [
        { ev: "closed", statusCode: DISCONNECT.restartRequired },
        { ev: "code-refused" },
      ],
    ],
    [
      "before a close",
      [
        { ev: "code-refused" },
        { ev: "closed", statusCode: DISCONNECT.restartRequired },
      ],
    ],
  ])(
    "a refused code request, %s, ends the link with its own reason and the bridge with it; a QR link can start at once",
    async (_, events) => {
      const h = harness();
      await h.sup.link(U, { method: "code", phone: `+${PHONE}` });
      const auth = join(memberDir(h.stateRoot, U), "auth");
      mkdirSync(auth, { recursive: true });
      writeFileSync(join(auth, "creds.json"), "{}");
      const child = h.spawns[0].child;
      for (const event of events) child.emit(event);
      // The bridge does not end by itself.
      await settle();
      expect(child.exited).toBe(true);
      expect(h.sup.status(U)).toEqual({
        state: "unlinked",
        reason: "code_refused",
      });
      expect(last(h.emits)).toEqual({ userId: U, status: h.sup.status(U) });
      expect(existsSync(memberDir(h.stateRoot, U))).toBe(false);
      await h.clock.advance(10 * MINUTE);
      expect(h.spawns).toHaveLength(1);
      expect(h.pages).toEqual([]);

      expect((await h.sup.link(U, { method: "qr" })).ok).toBe(true);
      expect(h.sup.status(U)).toEqual({ state: "linking", method: "qr" });
      expect(existsSync(auth)).toBe(false);
      last(h.spawns).child.close(DISCONNECT.timedOut);
      await settle();
      expect(h.sup.status(U)).toEqual({
        state: "unlinked",
        reason: "link_expired",
      });
    },
  );

  it("unlink during a link cancels it: the child ends, the directory goes", async () => {
    const h = harness();
    await h.sup.link(U, { method: "qr" });
    const child = h.spawns[0].child;
    const done = h.sup.unlink(U);
    await h.clock.advance(WHATSAPP_LOGOUT_WAIT_MS);
    await done;
    expect(child.exited).toBe(true);
    expect(existsSync(memberDir(h.stateRoot, U))).toBe(false);
    expect(h.sup.status(U)).toEqual({ state: "unlinked" });
    await h.clock.advance(10 * MINUTE);
    expect(h.spawns).toHaveLength(1);
    expect(h.pages).toEqual([]);
  });
});

describe("whatsapp supervisor: boot", () => {
  it("starts a child only for linked members, after the download check, and sweeps an interrupted link", async () => {
    const h = harness();
    writeLink(h.stateRoot, U, { phone: PHONE, linkedAt: 5 });
    // Bob's link was interrupted by a restart: credentials, no link.json.
    const bobDir = memberDir(h.stateRoot, V);
    mkdirSync(join(bobDir, "auth"), { recursive: true });
    writeFileSync(join(bobDir, "auth", "creds.json"), "{}");
    // The downloaded package is not a member.
    const runtime = join(whatsappRoot(h.stateRoot), WHATSAPP_RUNTIME_DIR);
    mkdirSync(join(runtime, "node_modules"), { recursive: true });
    writeFileSync(join(runtime, "bun.lock"), "{}");

    await h.sup.boot();
    await until(() => h.spawns.length === 1, "the boot spawn");
    expect(h.installs).toBe(1);
    expect(h.spawns[0].spec.cwd).toBe(memberDir(h.stateRoot, U));
    expect(existsSync(bobDir)).toBe(false);
    expect(existsSync(join(runtime, "bun.lock"))).toBe(true);
    expect(h.sup.status(U)).toEqual({
      state: "linked",
      phone: PHONE,
      linkedAt: 5,
      connected: false,
    });
    expect(h.sup.status(V)).toEqual({ state: "unlinked" });
    await settle();
    expect(h.spawns).toHaveLength(1);
  });

  // Task 43fca2c4: an update pins a new package, and the boot after it has no
  // network.
  it("a failed download of a new package: the links go on with the package from before, and a new link waits for the new one", async () => {
    const h = harness();
    const previousDir = join(h.stateRoot, "the-package-from-before");
    h.installResult = { ok: false, previousDir };
    const child = await bootLinked(h);
    expect(h.spawns[0].spec.argv.at(-1)).toBe(previousDir);
    child.emit({ ev: "open" });
    expect(h.sup.status(U)).toMatchObject({ state: "linked", connected: true });

    await h.sup.link(V, { method: "qr" });
    expect(h.sup.status(V)).toEqual({
      state: "unlinked",
      reason: "install_failed",
    });
    expect(h.childOf(V)).toHaveLength(0);
    expect(child.exited).toBe(false);
    expect(h.sup.status(U)).toMatchObject({ state: "linked", connected: true });

    const runtimeDir = join(h.stateRoot, "the-new-package");
    h.installResult = { ok: true, runtimeDir };
    await h.sup.link(V, { method: "qr" });
    expect(last(h.spawns).spec.cwd).toBe(memberDir(h.stateRoot, V));
    expect(last(h.spawns).spec.argv.at(-1)).toBe(runtimeDir);
    expect(h.pages).toEqual([]);
  });

  it("a failed download with no package from before: the link is dead with the reason, and nothing starts", async () => {
    const h = harness();
    h.installResult = { ok: false };
    writeLink(h.stateRoot, U, { phone: PHONE, linkedAt: 5 });
    await h.sup.boot();
    expect(h.sup.status(U)).toEqual({
      state: "dead",
      reason: "install_failed",
      phone: PHONE,
    });
    expect(h.spawns).toHaveLength(0);
  });

  it("an office with no linked member downloads nothing and starts nothing", async () => {
    const h = harness();
    await h.sup.boot();
    await settle();
    expect(h.installs).toBe(0);
    expect(h.spawns).toHaveLength(0);
    expect(h.sup.status(U)).toEqual({ state: "unlinked" });
  });
});

describe("whatsapp supervisor: disconnects of a linked member", () => {
  it("the phone removed the device: directory gone, unlinked with the reason, one page, no restart", async () => {
    const h = harness();
    const child = await bootLinked(h);
    child.close(DISCONNECT.loggedOut);
    await until(() => h.sup.status(U).state === "unlinked", "the unlink");
    expect(h.sup.status(U)).toEqual({
      state: "unlinked",
      reason: "unlinked_by_phone",
    });
    await until(
      () => !existsSync(memberDir(h.stateRoot, U)),
      "the dir removal",
    );
    await h.clock.advance(10 * MINUTE);
    expect(h.spawns).toHaveLength(1);
    expect(h.pages).toEqual([
      { userId: U, key: `whatsapp:${U}:unlinked-by-phone` },
    ]);
  });

  it("another client took the session: dead with the reason, one page, no restart", async () => {
    const h = harness();
    const child = await bootLinked(h);
    child.close(DISCONNECT.connectionReplaced);
    await until(() => h.sup.status(U).state === "dead", "dead");
    expect(h.sup.status(U)).toEqual({
      state: "dead",
      reason: "replaced",
      phone: PHONE,
    });
    await h.clock.advance(10 * MINUTE);
    expect(h.spawns).toHaveLength(1);
    expect(h.pages).toEqual([{ userId: U, key: `whatsapp:${U}:dead` }]);
  });

  it("a crash loop backs off, doubling, then shows dead with one page; a close and its exit count once", async () => {
    const h = harness();
    await bootLinked(h);
    for (let failure = 1; failure <= WHATSAPP_MAX_FAILURES; failure++) {
      const child = last(h.childOf(U));
      // Odd failures crash with no close; even ones close with an error
      // code and then exit.
      if (failure % 2 === 1) child.exit(1);
      else child.close(500);
      if (failure === WHATSAPP_MAX_FAILURES) break;
      await settle();
      if (failure <= 2) {
        const wait = WHATSAPP_BACKOFF_FIRST_MS * 2 ** (failure - 1);
        await h.clock.advance(wait - 1);
        expect(h.childOf(U)).toHaveLength(failure);
        await h.clock.advance(1);
      } else {
        await h.clock.advance(WHATSAPP_BACKOFF_MAX_MS);
      }
      expect(h.childOf(U)).toHaveLength(failure + 1);
      expect(h.sup.status(U).state).toBe("linked");
    }
    await until(() => h.sup.status(U).state === "dead", "dead");
    expect(h.sup.status(U)).toEqual({
      state: "dead",
      reason: "crash_loop",
      phone: PHONE,
    });
    expect(h.pages).toEqual([{ userId: U, key: `whatsapp:${U}:dead` }]);
  });

  it("a dead crash loop keeps trying the same session at the longest backoff, with no new page, and an open heals it", async () => {
    // A network outage of a minute fails every child in a row. Giving up
    // would make each member scan their phone again.
    const h = harness();
    await bootLinked(h);
    for (let failure = 1; failure <= WHATSAPP_MAX_FAILURES; failure++) {
      last(h.childOf(U)).exit(1);
      if (failure < WHATSAPP_MAX_FAILURES)
        await h.clock.advance(WHATSAPP_BACKOFF_MAX_MS);
    }
    await until(() => h.sup.status(U).state === "dead", "dead");
    await h.clock.advance(WHATSAPP_BACKOFF_MAX_MS - 1);
    expect(h.childOf(U)).toHaveLength(WHATSAPP_MAX_FAILURES);
    await h.clock.advance(1);
    expect(h.childOf(U)).toHaveLength(WHATSAPP_MAX_FAILURES + 1);
    // The same session: nothing was deleted.
    expect(readLink(h.stateRoot, U)).toEqual({ phone: PHONE, linkedAt: 5 });

    last(h.childOf(U)).exit(1);
    await h.clock.advance(WHATSAPP_BACKOFF_MAX_MS);
    expect(h.childOf(U)).toHaveLength(WHATSAPP_MAX_FAILURES + 2);
    expect(h.sup.status(U).state).toBe("dead");
    expect(h.pages).toEqual([{ userId: U, key: `whatsapp:${U}:dead` }]);

    last(h.childOf(U)).emit({ ev: "open" });
    await until(() => h.sup.status(U).state === "linked", "healed");
    expect(h.sup.status(U)).toEqual({
      state: "linked",
      phone: PHONE,
      linkedAt: 5,
      connected: true,
    });
    expect(last(h.emits)).toEqual({ userId: U, status: h.sup.status(U) });
  });

  // Task eea114cc: the page says since when there is no contact.
  it("the time contact ended: none before the first contact of this run, then the first loss, through every failure and the dead state, until the bridge is back", async () => {
    const h = harness();
    const first = await bootLinked(h);
    const linked = { state: "linked", phone: PHONE, linkedAt: 5 } as const;
    expect(h.sup.status(U)).toStrictEqual({ ...linked, connected: false });
    first.emit({ ev: "open" });
    await h.clock.advance(MINUTE);
    expect(h.sup.status(U)).toStrictEqual({ ...linked, connected: true });
    const lostAt = h.clock.now();
    for (let failure = 1; failure <= WHATSAPP_MAX_FAILURES; failure++) {
      last(h.childOf(U)).exit(1);
      await settle();
      expect([failure, h.sup.status(U)]).toEqual([
        failure,
        failure < WHATSAPP_MAX_FAILURES
          ? { ...linked, connected: false, since: lostAt }
          : {
              state: "dead",
              reason: "crash_loop",
              phone: PHONE,
              since: lostAt,
            },
      ]);
      expect(last(h.emits).status).toEqual(h.sup.status(U));
      await h.clock.advance(WHATSAPP_BACKOFF_MAX_MS);
    }
    last(h.childOf(U)).emit({ ev: "open" });
    await settle();
    expect(h.sup.status(U)).toStrictEqual({ ...linked, connected: true });
    // A dead state that comes at once has the time of its own loss.
    const taken = h.clock.now();
    last(h.childOf(U)).close(DISCONNECT.connectionReplaced);
    await settle();
    expect(h.sup.status(U)).toEqual({
      state: "dead",
      reason: "replaced",
      phone: PHONE,
      since: taken,
    });
    // A new link starts with no time.
    expect((await h.sup.link(U, { method: "qr" })).ok).toBe(true);
    last(h.childOf(U)).emit({ ev: "linked", phone: PHONE });
    await settle();
    expect(h.sup.status(U)).toStrictEqual({
      state: "linked",
      phone: PHONE,
      linkedAt: h.clock.now(),
      connected: false,
    });
  });

  it("a restart that WhatsApp asks for on a live link is no contact until the new bridge opens", async () => {
    const h = harness();
    (await bootLinked(h)).emit({ ev: "open" });
    await h.clock.advance(MINUTE);
    const at = h.clock.now();
    last(h.childOf(U)).close(DISCONNECT.restartRequired);
    await h.clock.advance(0);
    expect(h.childOf(U)).toHaveLength(2);
    expect(h.sup.status(U)).toEqual({
      state: "linked",
      phone: PHONE,
      linkedAt: 5,
      connected: false,
      since: at,
    });
    last(h.childOf(U)).emit({ ev: "open" });
    await settle();
    expect(h.sup.status(U)).toMatchObject({ connected: true });
  });

  it("failures further apart than the window never give up", async () => {
    const h = harness();
    await bootLinked(h);
    const crashes = WHATSAPP_MAX_FAILURES * 2;
    for (let i = 0; i < crashes; i++) {
      last(h.childOf(U)).exit(1);
      await h.clock.advance(WHATSAPP_FAILURE_WINDOW_MS + MINUTE);
    }
    expect(h.childOf(U)).toHaveLength(crashes + 1);
    expect(h.sup.status(U).state).toBe("linked");
    expect(h.pages).toEqual([]);
  });

  it("restartRequired is not a failure", async () => {
    const h = harness();
    await bootLinked(h);
    last(h.childOf(U)).close(DISCONNECT.restartRequired);
    await h.clock.advance(0);
    expect(h.childOf(U)).toHaveLength(2);
    // One failure short of the limit, unless the restart counted.
    for (let i = 1; i < WHATSAPP_MAX_FAILURES; i++) {
      last(h.childOf(U)).exit(1);
      await h.clock.advance(WHATSAPP_BACKOFF_MAX_MS);
    }
    expect(h.childOf(U)).toHaveLength(WHATSAPP_MAX_FAILURES + 1);
    expect(h.sup.status(U).state).toBe("linked");
    expect(h.pages).toEqual([]);
  });

  it("a child above the memory limit is killed and restarted with the backoff; at or under it, or unknown, it runs on", async () => {
    const h = harness();
    const child = await bootLinked(h);
    h.rss.set(child.pid, WHATSAPP_RSS_LIMIT);
    await h.clock.advance(WHATSAPP_RSS_SAMPLE_MS);
    h.rss.set(child.pid, null);
    await h.clock.advance(WHATSAPP_RSS_SAMPLE_MS);
    expect(child.kills).toBe(0);
    expect(child.exited).toBe(false);

    h.rss.set(child.pid, WHATSAPP_RSS_LIMIT + 1);
    await h.clock.advance(WHATSAPP_RSS_SAMPLE_MS);
    expect(child.kills).toBeGreaterThan(0);
    expect(child.exited).toBe(true);
    await h.clock.advance(WHATSAPP_BACKOFF_FIRST_MS - 1);
    expect(h.childOf(U)).toHaveLength(1);
    await h.clock.advance(1);
    expect(h.childOf(U)).toHaveLength(2);
  });
});

describe("whatsapp supervisor: a new link from a retrying dead session", () => {
  it("ends the retry child before the new link starts: one child runs, on the new session", async () => {
    const h = harness();
    await bootLinked(h);
    for (let failure = 1; failure <= WHATSAPP_MAX_FAILURES; failure++) {
      last(h.childOf(U)).exit(1);
      if (failure < WHATSAPP_MAX_FAILURES)
        await h.clock.advance(WHATSAPP_BACKOFF_MAX_MS);
    }
    await until(() => h.sup.status(U).state === "dead", "dead");
    await h.clock.advance(WHATSAPP_BACKOFF_MAX_MS);
    // The condition: a retry child runs on the old session.
    const retry = last(h.childOf(U));
    expect(h.childOf(U)).toHaveLength(WHATSAPP_MAX_FAILURES + 1);
    expect(retry.exited).toBe(false);

    const res = await h.sup.link(U, { method: "qr" });
    expect(res.ok).toBe(true);
    await settle();
    // The old child would keep writing the old credentials into the new
    // session's directory.
    expect(retry.exited).toBe(true);
    const live = h.childOf(U).filter((c) => !c.exited);
    expect(live).toHaveLength(1);
    expect(live[0].sent).toEqual([
      { op: "routes", chats: [] },
      { op: "link", method: "qr" },
    ]);
    expect(h.sup.status(U)).toEqual({ state: "linking", method: "qr" });
  });
});

describe("whatsapp supervisor: unlink, member removal and shutdown", () => {
  it("unlink logs the device out, ends the child and deletes the directory, with no page", async () => {
    const h = harness();
    const child = await bootLinked(h);
    await h.sup.unlink(U);
    expect(child.sent).toContainEqual({ op: "logout" });
    expect(child.exited).toBe(true);
    expect(existsSync(memberDir(h.stateRoot, U))).toBe(false);
    expect(h.sup.status(U)).toEqual({ state: "unlinked" });
    expect(last(h.emits)).toEqual({
      userId: U,
      status: { state: "unlinked" },
    });
    await h.clock.advance(10 * MINUTE);
    expect(h.spawns).toHaveLength(1);
    expect(h.pages).toEqual([]);
  });

  it("a child that does not answer the logout is killed after the wait", async () => {
    const h = harness();
    const child = await bootLinked(h);
    child.deaf = true;
    const done = h.sup.unlink(U);
    await h.clock.advance(WHATSAPP_LOGOUT_WAIT_MS - 1);
    expect(child.sent).toContainEqual({ op: "logout" });
    expect(child.kills).toBe(0);
    await h.clock.advance(1);
    await done;
    expect(child.kills).toBeGreaterThan(0);
    expect(existsSync(memberDir(h.stateRoot, U))).toBe(false);
    expect(h.sup.status(U)).toEqual({ state: "unlinked" });
  });

  it("removing a member logs out and deletes their directory; a dead member's too", async () => {
    const h = harness();
    writeLink(h.stateRoot, V, { phone: "15550100", linkedAt: 6 });
    const child = await bootLinked(h);
    await until(() => h.childOf(V).length === 1, "Bob's spawn");

    await h.sup.removeMember(U);
    expect(child.sent).toContainEqual({ op: "logout" });
    expect(existsSync(memberDir(h.stateRoot, U))).toBe(false);
    expect(h.sup.status(U)).toEqual({ state: "unlinked" });

    // Bob is dead: no child runs, his credentials are still on disk.
    h.childOf(V)[0].close(DISCONNECT.connectionReplaced);
    await until(() => h.sup.status(V).state === "dead", "Bob dead");
    expect(existsSync(memberDir(h.stateRoot, V))).toBe(true);
    await h.sup.removeMember(V);
    expect(existsSync(memberDir(h.stateRoot, V))).toBe(false);
    expect(h.sup.status(V)).toEqual({ state: "unlinked" });
    await h.clock.advance(10 * MINUTE);
    expect(h.spawns).toHaveLength(2);
  });

  // Task 8c96f4bc: the removal goes on after the logout (Discord, the
  // sign-outs), and a new link then would leave a session that each boot
  // starts.
  it("a member who is being removed links no device, before the logout or after it, and may again when the removal ended without them going", async () => {
    const h = harness();
    const begun = beginMemberRemoval(U, V);
    if (!begun.ok) throw new Error("the member did not close");
    try {
      const link = async () => h.sup.link(U, { method: "qr" });
      await expect(link()).rejects.toBeInstanceOf(MemberClosedError);
      await h.sup.removeMember(U);
      await expect(link()).rejects.toBeInstanceOf(MemberClosedError);
      expect(h.spawns).toHaveLength(0);
      expect(h.sup.status(U)).toEqual({ state: "unlinked" });
    } finally {
      begun.removal.end();
    }
    expect((await h.sup.link(U, { method: "qr" })).ok).toBe(true);
    expect(h.spawns).toHaveLength(1);
  });

  it("shutdown ends every child and keeps the links: no page, no restart", async () => {
    const h = harness();
    const child = await bootLinked(h);
    const done = h.sup.shutdown();
    await h.clock.advance(WHATSAPP_LOGOUT_WAIT_MS);
    await done;
    expect(child.exited).toBe(true);
    expect(child.sent).not.toContainEqual({ op: "logout" });
    expect(readLink(h.stateRoot, U)).toEqual({ phone: PHONE, linkedAt: 5 });
    await h.clock.advance(10 * MINUTE);
    expect(h.spawns).toHaveLength(1);
    expect(h.pages).toEqual([]);
  });

  // Task 9f4b886b: the download writes in the office's state folder.
  it("shutdown during the boot's download waits for its end, and it is not a failed download", async () => {
    const h = harness();
    h.holdInstall = true;
    writeLink(h.stateRoot, U, { phone: PHONE, linkedAt: 5 });
    const booted = h.sup.boot();
    await settle();
    expect(h.installs).toBe(1);

    let stopped = false;
    const done = h.sup.shutdown().then(() => (stopped = true));
    await settle();
    expect(stopped).toBe(false);
    expect(h.installerStops).toBe(1);

    h.endInstall();
    await Promise.all([done, booted]);
    const linked: WhatsAppStatus = {
      state: "linked",
      phone: PHONE,
      linkedAt: 5,
      connected: false,
    };
    expect(h.emits).toEqual([{ userId: U, status: linked }]);
    expect(h.sup.status(U)).toEqual(linked);
    expect(h.spawns).toHaveLength(0);
  });

  it("shutdown ends a new link's download at once, while another member's bridge does not answer the stop", async () => {
    const h = harness();
    const child = await bootLinked(h);
    child.deaf = true;
    h.holdInstall = true;
    const link = h.sup.link(V, { method: "qr" });
    await settle();
    expect(h.installs).toBe(2);

    let stopped = false;
    const done = h.sup.shutdown().then(() => (stopped = true));
    await settle();
    expect(child.exited).toBe(false);
    expect(h.installerStops).toBe(1);

    // The download has ended; the bridge still runs.
    h.endInstall();
    await link;
    await settle();
    expect(stopped).toBe(false);
    await h.clock.advance(WHATSAPP_LOGOUT_WAIT_MS);
    await done;
    expect(child.exited).toBe(true);
    expect(h.emits.filter((e) => e.userId === V).map((e) => e.status)).toEqual([
      { state: "linking", method: "qr" },
    ]);
    expect(h.spawns).toHaveLength(1);
  });
});

describe("whatsapp supervisor: endMember", () => {
  const HOUR = 60 * MINUTE;
  const UNLINKED: WhatsAppStatus = { state: "unlinked" };
  const CHAT = "447700900123@s.whatsapp.net";
  const NEW_PHONE = "447700900456";
  const running = (h: Harness) => h.childOf(U).filter((c) => !c.exited);
  const commands = (child: FakeChild) => child.sent.map((c) => c.op);
  const file = (h: Harness, name: string) =>
    join(memberDir(h.stateRoot, U), name);
  // A linked bridge that is open, with a session file and a rows file, and
  // that does not answer a logout or a stop.
  async function linkedDeaf(h: Harness): Promise<FakeChild> {
    const child = await bootLinked(h);
    child.deaf = true;
    child.emit({ ev: "open" });
    writeFileSync(file(h, "session-file"), "keys");
    writeFileSync(file(h, "routes.json"), "{}");
    return child;
  }
  async function ended(h: Harness) {
    await h.clock.advance(HOUR);
    expect(running(h)).toEqual([]);
    expect(h.sup.status(U)).toEqual(UNLINKED);
    expect(existsSync(memberDir(h.stateRoot, U))).toBe(false);
    expect(h.sup.endMember(U)).toEqual({ count: 0, saved: true });
    expect(h.pages).toEqual([]);
  }
  // The member's next bridge starts with nothing of the last link, and its
  // own link stays.
  async function newLinkStays(h: Harness, child: FakeChild) {
    expect(existsSync(file(h, "session-file"))).toBe(false);
    expect(existsSync(file(h, "routes.json"))).toBe(false);
    writeFileSync(file(h, "new-session-file"), "keys");
    child.emit({ ev: "linked", phone: NEW_PHONE });
    await h.clock.advance(HOUR);
    expect(h.sup.status(U)).toMatchObject({
      state: "linked",
      phone: NEW_PHONE,
    });
    expect(readLink(h.stateRoot, U)?.phone).toBe(NEW_PHONE);
    expect(existsSync(file(h, "new-session-file"))).toBe(true);
    expect(running(h)).toEqual([child]);
  }

  it("ends the link in the step of the call, also with a bridge that does not answer the logout, and leaves another member's", async () => {
    const h = harness();
    writeLink(h.stateRoot, V, { phone: "15550100", linkedAt: 6 });
    const child = await linkedDeaf(h);
    child.emit({ ev: "chat", chat: CHAT, name: "Nelly", group: false });
    expect(h.sup.chatsSeen(U)).toHaveLength(1);

    expect(h.sup.endMember(U)).toEqual({ count: 1, saved: true });
    // No wait between the call and these.
    expect(h.sup.status(U)).toEqual(UNLINKED);
    expect(readLink(h.stateRoot, U)).toBeNull();
    expect(existsSync(file(h, "routes.json"))).toBe(false);
    expect(h.sup.chatsSeen(U)).toEqual([]);
    expect(h.hookCalls).toContainEqual({ hook: "onUnlinked", userId: U });
    expect(h.emits.filter((e) => e.userId === U).at(-1)?.status).toEqual(
      UNLINKED,
    );
    expect(commands(child)).toEqual(["routes", "logout"]);
    expect(
      await h.sup.send(U, { requestId: "s-1", chat: CHAT, text: "hi" }),
    ).toEqual({ ok: false, reason: "not_linked" });
    // What the bridge still sends changes nothing.
    child.emit({ ev: "linked", phone: PHONE });
    child.emit({ ev: "open" });
    expect(h.sup.status(U)).toEqual(UNLINKED);
    expect(readLink(h.stateRoot, U)).toBeNull();

    await h.clock.advance(WHATSAPP_LOGOUT_WAIT_MS);
    expect(child.kills).toBe(1);
    await ended(h);
    expect(h.childOf(U)).toHaveLength(1);
    expect(h.sup.status(V).state).toBe("linked");
    expect(h.childOf(V).map((c) => c.exited)).toEqual([false]);
  });

  it("an office that stops before the logout ends starts no bridge, and its start removes the session", async () => {
    const h = harness();
    await linkedDeaf(h);
    h.sup.endMember(U);
    expect(existsSync(file(h, "session-file"))).toBe(true);
    // The process went with no shutdown; the next one reads what is left.
    const next = harness(h.stateRoot);
    await next.sup.boot();
    await next.clock.advance(HOUR);
    expect(next.spawns).toHaveLength(0);
    expect(existsSync(memberDir(h.stateRoot, U))).toBe(false);
  });

  it("a bridge that waits for its restart, and a link that is dead, end too", async () => {
    for (const end of [
      (child: FakeChild) => child.exit(1),
      (child: FakeChild) => child.close(DISCONNECT.connectionReplaced),
    ]) {
      const h = harness();
      const child = await bootLinked(h);
      end(child);
      await settle();
      h.pages.splice(0);
      expect(h.sup.endMember(U)).toEqual({ count: 1, saved: true });
      // No bridge runs: all of it goes at once.
      expect(existsSync(memberDir(h.stateRoot, U))).toBe(false);
      await ended(h);
      expect(h.spawns).toHaveLength(1);
      await h.sup.shutdown();
      rmSync(h.stateRoot, { recursive: true, force: true });
    }
  });

  it("the member links again while the old bridge still ends: the logout goes on, and the new link stays", async () => {
    const h = harness();
    const old = await linkedDeaf(h);
    h.sup.endMember(U);
    const linking = h.sup.link(U, { method: "qr" });
    await settle();
    // A stop would cut the logout off.
    expect(commands(old)).toEqual(["routes", "logout"]);
    expect(h.childOf(U)).toHaveLength(1);
    await h.clock.advance(WHATSAPP_LOGOUT_WAIT_MS);
    expect(await linking).toMatchObject({ ok: true });
    expect(old.exited).toBe(true);
    expect(h.childOf(U)).toHaveLength(2);
    await newLinkStays(h, h.childOf(U)[1]);
  });

  it("an unlink that waits for the old bridge leaves the link that the member made after the end", async () => {
    const h = harness();
    await linkedDeaf(h);
    const older = h.sup.unlink(U);
    await settle();
    h.sup.endMember(U);
    const linking = h.sup.link(U, { method: "qr" });
    await h.clock.advance(WHATSAPP_LOGOUT_WAIT_MS);
    await Promise.all([older, linking]);
    expect(h.sup.status(U)).toEqual({ state: "linking", method: "qr" });
    expect(h.childOf(U)).toHaveLength(2);
    await newLinkStays(h, h.childOf(U)[1]);
  });

  // Only what the member does after it, or endMember, takes over from an unlink.
  it("an unlink that waits for its bridge goes through when the office stops or a pause begins", async () => {
    for (const event of ["stop", "pause"] as const) {
      const h = harness();
      await bootLinked(h);
      // A link that is dead, then a new one in progress: the rows are there.
      h.childOf(U)[0].close(DISCONNECT.connectionReplaced);
      await settle();
      writeFileSync(file(h, "routes.json"), "{}");
      await h.sup.link(U, { method: "qr" });
      h.childOf(U)[1].deaf = true;
      const unlinking = h.sup.unlink(U);
      let down: Promise<void> = Promise.resolve();
      if (event === "stop") down = h.sup.shutdown();
      else {
        h.paused.add(U);
        h.sup.pause(U);
      }
      await h.clock.advance(WHATSAPP_LOGOUT_WAIT_MS);
      await Promise.all([unlinking, down]);
      expect([event, existsSync(memberDir(h.stateRoot, U))]).toEqual([
        event,
        false,
      ]);
      expect([event, h.sup.status(U).state]).toEqual([event, "unlinked"]);
      await h.sup.shutdown();
      rmSync(h.stateRoot, { recursive: true, force: true });
    }
  });

  it("a pause that begins while the old bridge still ends does not cut the logout off", async () => {
    const h = harness();
    const child = await linkedDeaf(h);
    h.sup.endMember(U);
    h.paused.add(U);
    h.sup.pause(U);
    await settle();
    expect(commands(child)).toEqual(["routes", "logout"]);
    await ended(h);
  });

  it("a link in progress ends and does not land: with the package still loading, and with a bridge that shows its QR", async () => {
    const h = harness();
    h.holdInstall = true;
    const late = h.sup.link(U, { method: "qr" });
    await settle();
    expect(h.installs).toBe(1);
    // The count is what was linked, and this was not yet.
    expect(h.sup.endMember(U)).toEqual({ count: 0, saved: true });
    h.endInstall();
    await late;
    await ended(h);
    expect(h.spawns).toHaveLength(0);

    h.holdInstall = false;
    await h.sup.link(U, { method: "qr" });
    const child = h.childOf(U)[0];
    child.deaf = true;
    child.emit({ ev: "qr", code: "QR-1" });
    expect(h.sup.endMember(U)).toEqual({ count: 0, saved: true });
    // Scanned now.
    child.emit({ ev: "linked", phone: PHONE });
    expect(readLink(h.stateRoot, U)).toBeNull();
    await ended(h);
    expect(h.spawns).toHaveLength(1);
  });

  noRoot(
    "files that cannot be removed: the bridge ends, the answer says so, and a second call removes them",
    async () => {
      const h = harness();
      const child = await bootLinked(h);
      const dir = memberDir(h.stateRoot, U);
      const errors = spyOn(console, "error").mockImplementation(() => {});
      chmodSync(dir, 0o500);
      try {
        expect(h.sup.endMember(U)).toEqual({ count: 1, saved: false });
        await h.clock.advance(HOUR);
      } finally {
        chmodSync(dir, 0o700);
        errors.mockRestore();
      }
      expect([child.exited, h.spawns.length]).toEqual([true, 1]);
      expect(h.sup.status(U)).toEqual(UNLINKED);
      expect(readLink(h.stateRoot, U)?.phone).toBe(PHONE);
      expect(h.sup.endMember(U)).toEqual({ count: 1, saved: true });
      await ended(h);
    },
  );
});

// The supervisor runs in the office server, from timers and child exits: a
// throw there is an uncaught error, and Bun ends the whole server on it.
describe("whatsapp supervisor: faults around it never escape", () => {
  it("a pager that throws: the unlink by the phone still completes", async () => {
    const h = harness();
    const child = await bootLinked(h);
    h.pagerThrows = true;
    child.close(DISCONNECT.loggedOut);
    await until(() => h.sup.status(U).state === "unlinked", "the unlink");
    expect(h.sup.status(U)).toEqual({
      state: "unlinked",
      reason: "unlinked_by_phone",
    });
    expect(existsSync(memberDir(h.stateRoot, U))).toBe(false);
  });

  it("a spawn that throws on a restart counts as a failure and is tried again", async () => {
    const h = harness();
    await bootLinked(h);
    h.spawnFailures = 1;
    last(h.childOf(U)).exit(1);
    // The restart timer's spawn throws inside the timer.
    await h.clock.advance(WHATSAPP_BACKOFF_FIRST_MS);
    expect(h.spawnFailures).toBe(0);
    expect(h.childOf(U)).toHaveLength(1);
    await h.clock.advance(WHATSAPP_BACKOFF_MAX_MS);
    expect(h.childOf(U)).toHaveLength(2);
    expect(h.sup.status(U).state).toBe("linked");
  });

  it("a spawn that throws at link: the link answers, and the member can link again", async () => {
    const h = harness();
    h.spawnFailures = 1;
    const res = await h.sup.link(U, { method: "qr" });
    expect(res.ok).toBe(true);
    expect(h.sup.status(U).state).not.toBe("linking");
    expect((await h.sup.link(U, { method: "qr" })).ok).toBe(true);
    expect(h.spawns).toHaveLength(1);
  });
});

describe("whatsapp supervisor: rows and inbound (slice 2)", () => {
  const CHATS = ["447700900123@s.whatsapp.net"];
  const routed: BridgeCommand = { op: "routes", chats: CHATS };
  const message = (id: string) => ({
    ev: "message" as const,
    id,
    chat: "447700900123@s.whatsapp.net",
    group: false,
    ts: 1,
    fromMe: false,
    sender: "447700900123@s.whatsapp.net",
    senderName: null,
    senderPhone: "447700900123",
    text: "hi",
    mentionsMe: false,
    quotedId: null,
  });

  it("the allowlist is the first command at every spawn: at boot, at a restart and at a link", async () => {
    const h = harness();
    h.allow.set(U, CHATS);
    const booted = await bootLinked(h);
    expect(booted.sent[0]).toEqual(routed);
    booted.exit(1);
    await h.clock.advance(WHATSAPP_BACKOFF_FIRST_MS);
    expect(h.childOf(U)).toHaveLength(2);
    expect(h.childOf(U)[1].sent[0]).toEqual(routed);

    await h.sup.link(V, { method: "qr" });
    expect(h.childOf(V)[0].sent).toEqual([
      { op: "routes", chats: [] },
      { op: "link", method: "qr" },
    ]);
  });

  it("setRoutes sends the current allowlist to the live bridge, and nothing when none runs", async () => {
    const h = harness();
    const child = await bootLinked(h);
    h.allow.set(U, CHATS);
    h.sup.setRoutes(U);
    expect(child.sent.at(-1)).toEqual(routed);
    h.sup.setRoutes(V);
  });

  it("a message goes to the inbound hook; a hook that throws never escapes and the next message still goes", async () => {
    const h = harness();
    const child = await bootLinked(h);
    h.onMessageThrows = true;
    child.emit(message("m1"));
    h.onMessageThrows = false;
    child.emit(message("m2"));
    await settle();
    expect(h.hookCalls.filter((c) => c.hook === "onMessage")).toEqual([
      { hook: "onMessage", userId: U, id: "m2" },
    ]);
  });

  it("chats seen since the link: newest name per chat, capped, and cleared on unlink", async () => {
    const h = harness();
    const child = await bootLinked(h);
    child.emit({
      ev: "chat",
      chat: "c0@s.whatsapp.net",
      name: "Old",
      group: false,
    });
    child.emit({
      ev: "chat",
      chat: "c0@s.whatsapp.net",
      name: "New",
      group: false,
    });
    for (let i = 1; i <= WHATSAPP_CHATS_SEEN_MAX + 5; i++)
      child.emit({
        ev: "chat",
        chat: `g${i}@g.us`,
        name: `G${i}`,
        group: true,
      });
    await settle();
    const seen = h.sup.chatsSeen(U);
    expect(seen).toHaveLength(WHATSAPP_CHATS_SEEN_MAX);
    expect(seen).toContainEqual({
      chat: `g${WHATSAPP_CHATS_SEEN_MAX + 5}@g.us`,
      name: `G${WHATSAPP_CHATS_SEEN_MAX + 5}`,
      group: true,
    });
    expect(
      seen.filter((c) => c.chat === "c0@s.whatsapp.net").length,
    ).toBeLessThanOrEqual(1);
    expect(h.sup.chatsSeen(V)).toEqual([]);
    await h.sup.unlink(U);
    expect(h.sup.chatsSeen(U)).toEqual([]);
  });

  it("tells the hooks about a new link, each way a link ends, and the stop before the children end", async () => {
    const h = harness();
    await h.sup.link(U, { method: "qr" });
    h.childOf(U)[0].emit({ ev: "linked", phone: PHONE });
    await until(() => h.sup.status(U).state === "linked", "linked");
    expect(h.hookCalls).toContainEqual({
      hook: "onLinked",
      userId: U,
      phone: PHONE,
    });

    await h.sup.unlink(U);
    writeLink(h.stateRoot, V, { phone: "15550100", linkedAt: 6 });
    await h.sup.boot();
    await until(() => h.childOf(V).length === 1, "Bob's spawn");
    h.childOf(V)[0].close(DISCONNECT.loggedOut);
    await until(() => h.sup.status(V).state === "unlinked", "Bob unlinked");
    expect(h.hookCalls.filter((c) => c.hook === "onUnlinked")).toEqual([
      { hook: "onUnlinked", userId: U },
      { hook: "onUnlinked", userId: V },
    ]);

    writeLink(h.stateRoot, U, { phone: PHONE, linkedAt: 7 });
    await h.sup.boot();
    await until(() => h.childOf(U).some((c) => !c.exited), "Alice again");
    await h.sup.removeMember(U);
    expect(h.hookCalls.filter((c) => c.hook === "onUnlinked")).toHaveLength(3);

    writeLink(h.stateRoot, V, { phone: "15550100", linkedAt: 8 });
    await h.sup.boot();
    await until(() => h.childOf(V).some((c) => !c.exited), "Bob again");
    const done = h.sup.shutdown();
    await h.clock.advance(WHATSAPP_LOGOUT_WAIT_MS);
    await done;
    // Before the children stop, so pending bursts are still deliverable.
    expect(h.hookCalls.filter((c) => c.hook === "onShutdown")).toEqual([
      { hook: "onShutdown", childrenRunning: 1 },
    ]);
  });

  it("Link again from a dead session keeps the rows file; an explicit unlink deletes it", async () => {
    const h = harness();
    await bootLinked(h);
    const rowsFile = join(memberDir(h.stateRoot, U), "routes.json");
    writeFileSync(rowsFile, JSON.stringify({ phone: PHONE, routes: [] }));
    last(h.childOf(U)).close(DISCONNECT.connectionReplaced);
    await until(() => h.sup.status(U).state === "dead", "dead");
    expect((await h.sup.link(U, { method: "qr" })).ok).toBe(true);
    expect(existsSync(rowsFile)).toBe(true);
    expect(existsSync(join(memberDir(h.stateRoot, U), "link.json"))).toBe(
      false,
    );
    await h.sup.unlink(U);
    expect(existsSync(memberDir(h.stateRoot, U))).toBe(false);
  });
});

describe("whatsapp supervisor: the Add picker order (task 28774091)", () => {
  const chat = (id: string): BridgeEvent => ({
    ev: "chat",
    chat: id,
    name: id.toUpperCase(),
    group: true,
  });
  const at = (id: string, ms: number): BridgeEvent => ({
    ev: "activity",
    chat: id,
    at: ms,
  });
  const order = (h: Harness, userId = U) =>
    h.sup.chatsSeen(userId).map((c) => c.chat);

  it("chats with a message come first, newest first; the rest follow in the order they were seen", async () => {
    const h = harness();
    const child = await bootLinked(h);
    for (const id of ["a", "b", "c", "d", "e"]) child.emit(chat(id));
    child.emit(at("c", 300));
    child.emit(at("a", 100));
    // An equal time keeps the order the chats were seen in.
    child.emit(at("e", 300));
    // The newest time wins: a later one moves the chat up, an older one
    // (offline catch-up) never moves it down.
    child.emit(at("a", 500));
    child.emit(at("c", 200));
    await settle();
    expect(order(h)).toEqual(["a", "c", "e", "b", "d"]);
    // The entries the picker gets are unchanged: no time leaves the server.
    expect(h.sup.chatsSeen(U)[0]).toEqual({
      chat: "a",
      name: "A",
      group: true,
    });
  });

  it("a time that comes before the chat's name counts once the name comes; a chat with no name is not listed", async () => {
    const h = harness();
    const child = await bootLinked(h);
    child.emit(chat("a"));
    child.emit(at("late", 900));
    child.emit(at("nameless", 950));
    child.emit(chat("b"));
    await settle();
    expect(order(h)).toEqual(["a", "b"]);
    child.emit(chat("late"));
    await settle();
    expect(order(h)).toEqual(["late", "a", "b"]);
  });

  it("the newest message is the newest time of any chat, also one with no name; none before the first and after an unlink", async () => {
    const h = harness();
    const child = await bootLinked(h);
    child.emit(chat("a"));
    await settle();
    expect(h.sup.lastMessageAt(U)).toBeUndefined();
    child.emit(at("a", 100));
    child.emit(at("nameless", 300));
    child.emit(at("a", 200));
    await settle();
    expect(h.sup.lastMessageAt(U)).toBe(300);
    expect(h.sup.lastMessageAt("u-nobody")).toBeUndefined();
    await h.sup.unlink(U);
    expect(h.sup.lastMessageAt(U)).toBeUndefined();
  });

  it("the times are kept across a bridge restart and cleared on unlink", async () => {
    const h = harness();
    const first = await bootLinked(h);
    for (const id of ["a", "b", "c"]) first.emit(chat(id));
    first.emit(at("c", 300));
    first.emit(at("b", 200));
    await settle();
    expect(order(h)).toEqual(["c", "b", "a"]);
    first.exit(1);
    await h.clock.advance(WHATSAPP_BACKOFF_FIRST_MS);
    expect(h.childOf(U)).toHaveLength(2);
    // The new bridge announces its chats again; the times stay.
    for (const id of ["a", "b", "c"]) last(h.childOf(U)).emit(chat(id));
    await settle();
    expect(order(h)).toEqual(["c", "b", "a"]);

    await h.sup.unlink(U);
    expect((await h.sup.link(U, { method: "qr" })).ok).toBe(true);
    const relinked = last(h.childOf(U));
    for (const id of ["a", "b", "c"]) relinked.emit(chat(id));
    await settle();
    expect(order(h)).toEqual(["a", "b", "c"]);
  });

  it("at the cap the least recent chat goes: one with no message first, in the order seen, then the oldest message", async () => {
    const h = harness();
    const child = await bootLinked(h);
    child.emit(chat("hot"));
    child.emit(at("hot", 1_000));
    for (let i = 1; i <= WHATSAPP_CHATS_SEEN_MAX; i++)
      child.emit(chat(`q${i}`));
    await settle();
    let seen = order(h);
    expect(seen).toHaveLength(WHATSAPP_CHATS_SEEN_MAX);
    expect(seen[0]).toBe("hot");
    expect(seen).not.toContain("q1");
    expect(seen).toContain("q2");

    // Every chat has a message: the oldest one goes, not the first seen.
    const h2 = harness();
    const c2 = await bootLinked(h2);
    for (let i = 1; i <= WHATSAPP_CHATS_SEEN_MAX; i++) {
      c2.emit(chat(`m${i}`));
      c2.emit(at(`m${i}`, (WHATSAPP_CHATS_SEEN_MAX - i + 1) * 10));
    }
    c2.emit(at("new", 99_999));
    c2.emit(chat("new"));
    await settle();
    seen = order(h2);
    expect(seen).toHaveLength(WHATSAPP_CHATS_SEEN_MAX);
    expect(seen[0]).toBe("new");
    expect(seen).toContain("m1");
    expect(seen).not.toContain(`m${WHATSAPP_CHATS_SEEN_MAX}`);
  });

  it("the times are capped too: the oldest goes", async () => {
    const h = harness();
    const child = await bootLinked(h);
    child.emit(chat("z"));
    // Times for chats with no name yet, one more than the cap.
    for (let i = 0; i <= WHATSAPP_CHATS_SEEN_MAX; i++)
      child.emit(at(`u${i}`, 1_000 + i));
    child.emit(chat("u0"));
    child.emit(chat("u1"));
    await settle();
    // u0's time, the oldest, is gone: it sorts with the chats with no message.
    expect(order(h)).toEqual(["u1", "z", "u0"]);
  });
});

// Nil at sign-off: keep the times across server restarts (task 876d6e50).
describe("whatsapp supervisor: the Add picker order survives a restart (task 876d6e50)", () => {
  const MOM = "447700900123@s.whatsapp.net";
  const chat = (id: string): BridgeEvent => ({
    ev: "chat",
    chat: id,
    name: id.toUpperCase(),
    group: false,
  });
  const at = (id: string, ms: number): BridgeEvent => ({
    ev: "activity",
    chat: id,
    at: ms,
  });
  const order = (h: Harness) => h.sup.chatsSeen(U).map((c) => c.chat);
  const saved = (h: Harness, userId = U) =>
    Object.fromEntries(readChatTimes(h.stateRoot, userId));
  const timesFile = (h: Harness, userId = U) =>
    join(memberDir(h.stateRoot, userId), "chat-times.json");
  // A directory where the file goes: every write of it fails.
  const blockWrites = (h: Harness, userId = U) =>
    mkdirSync(join(timesFile(h, userId), "x"), { recursive: true });
  // The flush timers the supervisor starts. No unlink or shutdown runs while
  // this counts: their logout wait has the same length.
  function countFlushTimers(h: Harness): () => number {
    const real = h.clock.setTimeout;
    let n = 0;
    h.clock.setTimeout = (fn, ms) => {
      if (ms === WHATSAPP_CHAT_TIMES_FLUSH_MS) n++;
      return real(fn, ms);
    };
    return () => n;
  }
  // A member linked in this boot, so the members are kept in link order.
  async function linkNow(h: Harness, userId: string): Promise<FakeChild> {
    await h.sup.link(userId, { method: "qr" });
    const child = last(h.childOf(userId));
    child.emit({ ev: "linked", phone: PHONE });
    await until(() => h.sup.status(userId).state === "linked", "linked");
    return child;
  }

  it("a new time is written once, a flush delay after it; the times that come meanwhile go in the same write", async () => {
    const h = harness();
    const child = await bootLinked(h);
    const flushes = countFlushTimers(h);
    for (const id of ["a", "b", "c"]) child.emit(chat(id));
    child.emit(at("a", 100));
    await h.clock.advance(WHATSAPP_CHAT_TIMES_FLUSH_MS - 1_000);
    child.emit(at("b", 200));
    await h.clock.advance(999);
    expect(existsSync(timesFile(h))).toBe(false);
    await h.clock.advance(1);
    expect(saved(h)).toEqual({ a: 100, b: 200 });
    expect(flushes()).toBe(1);

    // An older or equal time changes nothing: no write.
    child.emit(at("a", 50));
    child.emit(at("b", 200));
    await settle();
    expect(flushes()).toBe(1);

    child.emit(at("c", 300));
    await settle();
    expect(flushes()).toBe(2);
    await h.clock.advance(WHATSAPP_CHAT_TIMES_FLUSH_MS);
    expect(saved(h)).toEqual({ a: 100, b: 200, c: 300 });
  });

  it("after an office restart the saved times order the chats the bridge announces again", async () => {
    const h1 = harness();
    const first = await bootLinked(h1);
    for (const id of ["a", "b", "c"]) first.emit(chat(id));
    first.emit(at("c", 300));
    first.emit(at("a", 100));
    await h1.clock.advance(WHATSAPP_CHAT_TIMES_FLUSH_MS);
    await h1.sup.shutdown();

    const h = harness(h1.stateRoot);
    const child = await bootLinked(h);
    for (const id of ["a", "b", "c"]) child.emit(chat(id));
    await settle();
    expect(order(h)).toEqual(["c", "a", "b"]);
    // The saved times count as the newest so far: an older one does not move
    // a chat down, a newer one moves it up.
    child.emit(at("c", 200));
    child.emit(at("b", 250));
    await settle();
    expect(order(h)).toEqual(["c", "b", "a"]);
  });

  it("boot keeps the saved times up to the cap: the oldest goes", async () => {
    const h = harness();
    writeLink(h.stateRoot, U, { phone: PHONE, linkedAt: 5 });
    const times = new Map<string, number>();
    for (let i = 0; i <= WHATSAPP_CHATS_SEEN_MAX; i++)
      times.set(`u${i}`, 1_000 + i);
    writeChatTimes(h.stateRoot, U, times);
    await h.sup.boot();
    await until(() => h.childOf(U).length === 1, "the boot spawn");
    const child = h.childOf(U)[0];
    for (const id of ["z", "u0", "u1"]) child.emit(chat(id));
    await settle();
    // u0's time, the oldest, is gone: it sorts with the chats with no message.
    expect(order(h)).toEqual(["u1", "z", "u0"]);
  });

  it("shutdown writes the times that wait for their write, and nothing is written after it", async () => {
    const h = harness();
    const child = await bootLinked(h);
    child.emit(chat("a"));
    child.emit(at("a", 100));
    await settle();
    // No clock moves: the flush timer has not run.
    await h.sup.shutdown();
    expect(saved(h)).toEqual({ a: 100 });
    rmSync(timesFile(h));
    await h.clock.advance(2 * WHATSAPP_CHAT_TIMES_FLUSH_MS);
    expect(existsSync(timesFile(h))).toBe(false);
  });

  it("a write that fails is logged without the chat, escapes neither the timer nor shutdown, and the next time is written", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      const h = harness();
      const alice = await linkNow(h, U);
      const bob = await linkNow(h, V);
      blockWrites(h, U);
      alice.emit(at(MOM, 100));
      // FakeClock runs the timer inline: a throw would fail this line.
      await h.clock.advance(WHATSAPP_CHAT_TIMES_FLUSH_MS);
      expect(logged).toHaveBeenCalled();
      expect(JSON.stringify(logged.mock.calls)).not.toContain("447700900123");

      rmSync(timesFile(h), { recursive: true });
      alice.emit(at(MOM, 200));
      await h.clock.advance(WHATSAPP_CHAT_TIMES_FLUSH_MS);
      expect(saved(h)).toEqual({ [MOM]: 200 });

      // Alice's write fails first at shutdown; Bob's still goes.
      rmSync(timesFile(h));
      blockWrites(h, U);
      alice.emit(at(MOM, 300));
      bob.emit(at("b", 5));
      await settle();
      const before = logged.mock.calls.length;
      await h.sup.shutdown();
      expect(logged.mock.calls.length).toBeGreaterThan(before);
      expect(saved(h)).toEqual({});
      expect(saved(h, V)).toEqual({ b: 5 });
    } finally {
      logged.mockRestore();
    }
  });

  it("unlink: a time that waits for its write is never written, and the directory stays gone", async () => {
    const h = harness();
    const child = await bootLinked(h);
    child.emit(chat("a"));
    child.emit(at("a", 100));
    await settle();
    await h.sup.unlink(U);
    expect(existsSync(memberDir(h.stateRoot, U))).toBe(false);
    await h.clock.advance(WHATSAPP_CHAT_TIMES_FLUSH_MS);
    expect(existsSync(memberDir(h.stateRoot, U))).toBe(false);
  });

  it("unlink then a new link at once: nothing from the old link reaches the new link's directory", async () => {
    const h = harness();
    const child = await bootLinked(h);
    child.emit(chat("a"));
    child.emit(at("a", 100));
    await settle();
    await h.sup.unlink(U);
    await h.sup.link(U, { method: "qr" });
    expect(existsSync(memberDir(h.stateRoot, U))).toBe(true);
    await h.clock.advance(WHATSAPP_CHAT_TIMES_FLUSH_MS);
    expect(existsSync(timesFile(h))).toBe(false);
  });

  it("a new link after a dead one starts with no chat times, in memory or on disk", async () => {
    const h = harness();
    const old = await bootLinked(h);
    for (const id of ["a", "b"]) old.emit(chat(id));
    old.emit(at("a", 100));
    await h.clock.advance(WHATSAPP_CHAT_TIMES_FLUSH_MS);
    expect(saved(h)).toEqual({ a: 100 });
    // One more waits for its write when the link dies.
    old.emit(at("b", 200));
    old.close(DISCONNECT.connectionReplaced);
    await until(() => h.sup.status(U).state === "dead", "dead");

    const child = await linkNow(h, U);
    for (const id of ["a", "b", "n"]) child.emit(chat(id));
    child.emit(at("n", 50));
    await settle();
    expect(order(h)).toEqual(["n", "a", "b"]);
    await h.clock.advance(WHATSAPP_CHAT_TIMES_FLUSH_MS);
    expect(saved(h)).toEqual({ n: 50 });
  });
});

describe("whatsapp supervisor: a reply send (slice 2b)", () => {
  const MOM = "447700900123@s.whatsapp.net";
  const req = (requestId: string) => ({
    requestId,
    chat: MOM,
    text: "*Helper*\nsee you at 5",
  });
  // A send's answer as it lands, so a test can see one still waiting.
  function track<T>(p: Promise<T>): { done: boolean; value?: T } {
    const t: { done: boolean; value?: T } = { done: false };
    void p.then((v) => {
      t.done = true;
      t.value = v;
    });
    return t;
  }

  it("goes to the member's own bridge and answers with the message id or the failure, each by its request id", async () => {
    const h = harness();
    writeLink(h.stateRoot, V, { phone: "447700900222", linkedAt: 5 });
    const child = await bootLinked(h);
    await until(() => h.childOf(V).length === 1, "Bob's boot spawn");
    child.emit({ ev: "open" });
    const one = track(h.sup.send(U, req("ask-1")));
    const two = track(h.sup.send(U, req("ask-2")));
    expect(child.sent.slice(-2)).toEqual([
      { op: "send", ...req("ask-1") },
      { op: "send", ...req("ask-2") },
    ]);
    expect(h.childOf(V)[0].sent.some((c) => c.op === "send")).toBe(false);

    // Another member's bridge and an unknown request id answer nothing.
    h.childOf(V)[0].emit({ ev: "sent", requestId: "ask-1", id: "FORGED" });
    child.emit({ ev: "sent", requestId: "ask-9", id: "OTHER" });
    await settle();
    expect([one.done, two.done]).toEqual([false, false]);

    child.emit({ ev: "send-failed", requestId: "ask-2" });
    child.emit({ ev: "sent", requestId: "ask-1", id: "3EB0A" });
    await settle();
    expect(one).toEqual({ done: true, value: { ok: true, id: "3EB0A" } });
    expect(two).toEqual({ done: true, value: { ok: false, reason: "failed" } });
    // A second answer to a settled request changes nothing.
    child.emit({ ev: "sent", requestId: "ask-1", id: "3EB0B" });
    await settle();
    expect(one.value).toEqual({ ok: true, id: "3EB0A" });
  });

  it("no answer in the wait is unknown; a bridge that ends while a send waits is unknown at once", async () => {
    const h = harness();
    const child = await bootLinked(h);
    child.emit({ ev: "open" });
    const late = track(h.sup.send(U, req("ask-1")));
    await h.clock.advance(WHATSAPP_SEND_TIMEOUT_MS - 1);
    expect(late.done).toBe(false);
    await h.clock.advance(1);
    expect(late).toEqual({
      done: true,
      value: { ok: false, reason: "unknown" },
    });
    child.emit({ ev: "sent", requestId: "ask-1", id: "3EB0A" });
    await settle();
    expect(late.value).toEqual({ ok: false, reason: "unknown" });

    const cut = track(h.sup.send(U, req("ask-2")));
    await settle();
    expect(cut.done).toBe(false);
    child.exit(1);
    await settle();
    // The clock did not move: the exit answered, not the wait.
    expect(cut).toEqual({
      done: true,
      value: { ok: false, reason: "unknown" },
    });
  });

  it("a member with no linked bridge running gets not_linked at once, and nothing starts", async () => {
    const h = harness();
    // Read after one settle: a send that waits for an answer shows as not done.
    const none = track(h.sup.send(U, req("ask-1")));
    await settle();
    expect(none).toEqual({
      done: true,
      value: { ok: false, reason: "not_linked" },
    });
    expect(h.spawns).toHaveLength(0);

    // A link in progress has a child but no linked account.
    await h.sup.link(U, { method: "qr" });
    expect(h.childOf(U)).toHaveLength(1);
    const linking = track(h.sup.send(U, req("ask-2")));
    await settle();
    expect(linking).toEqual({
      done: true,
      value: { ok: false, reason: "not_linked" },
    });
    expect(h.childOf(U)[0].sent.some((c) => c.op === "send")).toBe(false);
    expect(h.spawns).toHaveLength(1);
  });
});

// Task 7ba3ea5d: a send with files. The bridge sends the text, then each
// file; an upload takes longer than a text, and a failure after some parts
// went out may have sent the reply.
describe("whatsapp supervisor: a reply send with files", () => {
  const MOM = "447700900123@s.whatsapp.net";
  const FILES = [
    {
      path: "/office/logs/agent-a/files/abc.png",
      name: "shot.png",
      mediaType: "image/png",
    },
    {
      path: "/office/logs/agent-a/files/def.txt",
      name: "notes.txt",
      mediaType: "text/plain",
    },
  ];
  const req = (requestId: string, files?: typeof FILES) => ({
    requestId,
    chat: MOM,
    text: "see you at 5",
    ...(files ? { files } : {}),
  });
  function track<T>(p: Promise<T>): { done: boolean; value?: T } {
    const t: { done: boolean; value?: T } = { done: false };
    void p.then((v) => {
      t.done = true;
      t.value = v;
    });
    return t;
  }

  it("the files go to the bridge with the send, and the answer carries every part's id", async () => {
    const h = harness();
    const child = await bootLinked(h);
    child.emit({ ev: "open" });
    const one = track(h.sup.send(U, req("ask-1", FILES)));
    expect(child.sent.at(-1)).toEqual({ op: "send", ...req("ask-1", FILES) });
    child.emit({
      ev: "sent",
      requestId: "ask-1",
      id: "T1",
      ids: ["T1", "F2", "F3"],
    });
    await settle();
    expect(one).toEqual({
      done: true,
      value: { ok: true, id: "T1", ids: ["T1", "F2", "F3"] },
    });
  });

  it(`a send with files waits ${WHATSAPP_FILES_SEND_TIMEOUT_MS} ms before it is unknown; a send without files keeps the short wait`, async () => {
    expect(WHATSAPP_FILES_SEND_TIMEOUT_MS).toBeGreaterThan(
      WHATSAPP_SEND_TIMEOUT_MS,
    );
    const h = harness();
    const child = await bootLinked(h);
    child.emit({ ev: "open" });
    const upload = track(h.sup.send(U, req("ask-1", FILES)));
    const text = track(h.sup.send(U, req("ask-2")));
    // An empty list is a text send.
    const empty = track(h.sup.send(U, { ...req("ask-3"), files: [] }));
    await h.clock.advance(WHATSAPP_SEND_TIMEOUT_MS);
    expect([upload.done, text.done, empty.done]).toEqual([false, true, true]);
    expect(text.value).toEqual({ ok: false, reason: "unknown" });
    await h.clock.advance(
      WHATSAPP_FILES_SEND_TIMEOUT_MS - WHATSAPP_SEND_TIMEOUT_MS - 1,
    );
    expect(upload.done).toBe(false);
    await h.clock.advance(1);
    expect(upload).toEqual({
      done: true,
      value: { ok: false, reason: "unknown" },
    });
  });

  it("a failure after some parts went out is unknown (it may have gone out); a failure with none out is failed", async () => {
    const h = harness();
    const child = await bootLinked(h);
    child.emit({ ev: "open" });
    const partial = track(h.sup.send(U, req("ask-1", FILES)));
    const none = track(h.sup.send(U, req("ask-2", FILES)));
    child.emit({ ev: "send-failed", requestId: "ask-1", partial: true });
    child.emit({ ev: "send-failed", requestId: "ask-2" });
    await settle();
    expect(partial).toEqual({
      done: true,
      value: { ok: false, reason: "unknown" },
    });
    expect(none).toEqual({
      done: true,
      value: { ok: false, reason: "failed" },
    });
  });
});

// Company sign-in paused the member (task ab6183d8).
describe("whatsapp supervisor: a pause of the member", () => {
  const begins = (h: Harness) => {
    h.paused.add(U);
    h.sup.pause(U);
  };
  const ends = (h: Harness) => {
    h.paused.delete(U);
    h.sup.resume(U);
  };
  const HOUR = 60 * 60_000;
  const alive = (h: Harness) => h.spawns.filter((s) => !s.child.exited).length;
  const commands = (child: FakeChild) => child.sent.map((c) => c.op);
  const text = {
    requestId: "s-1",
    chat: "447700900123@s.whatsapp.net",
    text: "hi",
  };

  it("ends the bridge with no logout and keeps the link and its session; its end connects again", async () => {
    const h = harness();
    const first = await bootLinked(h);
    first.emit({ ev: "open" });
    const session = join(memberDir(h.stateRoot, U), "session-file");
    writeFileSync(session, "keys");
    // Before the office hears of the pause, and while the child still ends.
    const refused = { ok: false, reason: "not_linked" };
    h.paused.add(U);
    const early = h.sup.send(U, text);
    expect(commands(first)).toEqual(["routes"]);
    expect(await early).toEqual(refused as never);
    h.sup.pause(U);
    expect(h.sup.status(U)).toMatchObject({
      state: "linked",
      connected: false,
    });
    expect(await h.sup.send(U, text)).toEqual(refused as never);
    await h.clock.advance(HOUR);
    expect(commands(first)).toEqual(["routes", "stop"]);
    expect([alive(h), h.spawns.length]).toEqual([0, 1]);
    expect(readLink(h.stateRoot, U)?.phone).toBe(PHONE);
    expect(existsSync(session)).toBe(true);
    ends(h);
    await until(() => h.spawns.length === 2, "the new bridge");
    const second = h.childOf(U)[1];
    expect(commands(second)).toEqual(["routes"]);
    second.emit({ ev: "open" });
    expect(h.sup.status(U)).toMatchObject({ state: "linked", connected: true });
    void h.sup.send(U, text);
    expect(commands(second)).toEqual(["routes", "send"]);
    expect(h.pages).toEqual([]);
    expect(h.hookCalls.filter((c) => c.hook === "onUnlinked")).toEqual([]);
  });

  type Call = "pause" | "resume";
  it.each<[Call[], number]>([
    [["resume"], 1],
    [["pause", "resume"], 1],
    [["pause", "resume", "pause"], 0],
    [["pause", "pause", "resume", "resume"], 1],
  ])(
    "%p while a bridge is slow to end: one bridge at most, then %p",
    async (calls, left) => {
      const h = harness();
      const child = await bootLinked(h);
      child.deaf = true;
      for (const call of calls) (call === "pause" ? begins : ends)(h);
      for (let i = 0; i < 40; i++) {
        expect(alive(h)).toBeLessThanOrEqual(1);
        await h.clock.advance(1_000);
      }
      expect(alive(h)).toBe(left);
      const { exited } = child;
      expect(exited).toBe(calls.length > 1);
    },
  );

  it("a bridge that crashed before the pause is not started in it", async () => {
    const h = harness();
    const child = await bootLinked(h);
    child.exit(1);
    begins(h);
    await h.clock.advance(HOUR);
    expect(h.spawns).toHaveLength(1);
    ends(h);
    await h.clock.advance(HOUR);
    expect([alive(h), h.spawns.length]).toEqual([1, 2]);
  });

  it("a link that another connection took stays dead, with one page", async () => {
    const h = harness();
    const child = await bootLinked(h);
    child.close(DISCONNECT.connectionReplaced);
    expect(h.pages).toHaveLength(1);
    begins(h);
    await h.clock.advance(HOUR);
    ends(h);
    await h.clock.advance(HOUR);
    expect([h.sup.status(U).state, h.pages.length, h.spawns.length]).toEqual([
      "dead",
      1,
      1,
    ]);
  });

  it("a start of the office starts no bridge in the pause, also when it begins while the package loads", async () => {
    for (const when of ["before the start", "while it loads"]) {
      const h = harness();
      writeLink(h.stateRoot, U, { phone: PHONE, linkedAt: 5 });
      if (when === "before the start") h.paused.add(U);
      const booted = h.sup.boot();
      if (when === "while it loads") begins(h);
      await booted;
      await h.clock.advance(HOUR);
      expect([when, h.spawns.length]).toEqual([when, 0]);
      ends(h);
      await until(() => h.spawns.length === 1, "the bridge");
      await h.sup.shutdown();
      rmSync(h.stateRoot, { recursive: true, force: true });
    }
  });

  it("a link in progress ends and its session goes, at each step; a new one waits for the end", async () => {
    // A bridge shows its QR.
    const h = harness();
    await h.sup.link(U, { method: "qr" });
    h.childOf(U)[0].emit({ ev: "qr", code: "QR-1" });
    const session = join(memberDir(h.stateRoot, U), "session-file");
    writeFileSync(session, "keys");
    begins(h);
    await h.clock.advance(HOUR);
    const expired = { state: "unlinked", reason: "link_expired" } as const;
    expect([h.sup.status(U), alive(h)]).toEqual([expired, 0]);
    expect(existsSync(session)).toBe(false);
    expect(await h.sup.link(U, { method: "qr" })).toMatchObject({
      ok: false,
      status: 409,
    });
    ends(h);
    await h.clock.advance(HOUR);
    expect([h.sup.status(U), h.spawns.length]).toEqual([expired, 1]);
    // The package still loads.
    const late = h.sup.link(U, { method: "qr" });
    begins(h);
    await late;
    await h.clock.advance(HOUR);
    expect([h.sup.status(U), alive(h)]).toEqual([expired, 0]);
    ends(h);
    expect((await h.sup.link(U, { method: "qr" })).ok).toBe(true);
    expect(alive(h)).toBe(1);
  });

  it("a code on the page goes with the pause: the member ended nothing, so no dead code is offered again", async () => {
    const h = harness();
    await h.sup.link(U, { method: "code", phone: `+${PHONE}` });
    h.childOf(U)[0].emit({ ev: "pairing-code", code: "ABCD1234" });
    begins(h);
    await h.clock.advance(HOUR);
    expect([h.sup.status(U), alive(h)]).toEqual([
      { state: "unlinked", reason: "link_expired" },
      0,
    ]);
  });

  it("an unlink in the pause goes through, and nothing starts after it", async () => {
    const h = harness();
    await bootLinked(h);
    begins(h);
    await h.clock.advance(HOUR);
    await h.sup.unlink(U);
    ends(h);
    await h.clock.advance(HOUR);
    expect([readLink(h.stateRoot, U), h.spawns.length]).toEqual([null, 1]);
    expect(h.sup.status(U).state).toBe("unlinked");
  });

  it("a bridge that kept failing is tried again after it", async () => {
    const h = harness();
    await bootLinked(h);
    while (h.sup.status(U).state !== "dead") {
      h.childOf(U).at(-1)!.exit(1);
      if (h.sup.status(U).state !== "dead")
        await h.clock.advance(
          WHATSAPP_BACKOFF_FIRST_MS * 2 ** WHATSAPP_MAX_FAILURES,
        );
    }
    begins(h);
    await h.clock.advance(HOUR);
    expect(alive(h)).toBe(0);
    ends(h);
    await until(() => alive(h) === 1, "the bridge");
    expect(h.pages).toHaveLength(1);
  });

  it("an office that stops in a pause waits for a slow bridge, and starts none", async () => {
    const h = harness();
    const child = await bootLinked(h);
    child.deaf = true;
    begins(h);
    const stopped = h.sup.shutdown().then(() => child.exited);
    ends(h);
    await h.clock.advance(MINUTE);
    expect([await stopped, alive(h)]).toEqual([true, 0]);
  });
});
