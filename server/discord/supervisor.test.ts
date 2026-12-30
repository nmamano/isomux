// Discord supervisor (task 7fd44c30): one gateway child per connected bot,
// driven through a fake child, a fake clock, a fake token check and a real
// temp STATE_ROOT. Pins connect and its refusals, the child's start and
// environment, the status, the guild snapshot and the bot view, the backoff
// and give-up, the fatal closes, the memory watchdog, disconnect and member
// removal, the boot, shutdown, redaction, and that no callback throws.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import {
  DISCORD_BACKOFF_FIRST_MS,
  DISCORD_BACKOFF_MAX_MS,
  DISCORD_FAILURE_WINDOW_MS,
  DISCORD_GUILDS_PUSH_MS,
  DISCORD_MAX_FAILURES,
  DISCORD_RSS_LIMIT,
  DISCORD_RSS_SAMPLE_MS,
  createDiscordSupervisor,
  type DiscordSupervisor,
  type GatewayChild,
  type GatewaySpawnSpec,
} from "./supervisor.ts";
import { MemberClosedError, beginMemberRemoval } from "../member-removal.ts";
import * as store from "./store.ts";
import {
  discordMemberDir,
  readBots,
  readCursors,
  writeBots,
  writeCursors,
} from "./store.ts";
import {
  GATEWAY_CLOSE,
  type DiscordMessage,
  type GatewayCommand,
  type GatewayEvent,
} from "./protocol.ts";
import type { DiscordMe } from "./rest.ts";
import {
  DISCORD_BOTS_MAX,
  type DiscordBot,
  type DiscordGuildSeen,
} from "../../shared/discord.ts";

// Root writes in a folder whose mode forbids it.
const noRoot = it.skipIf(process.getuid?.() === 0);

const U = "u-alice";
const V = "u-bob";
const MINUTE = 60_000;
const BOT = "1100000000000000001";
const GUILD = "1200000000000000001";
const GUILD2 = "1200000000000000002";
const GUILD3 = "1200000000000000003";
const CAT = "1300000000000000001";
const GENERAL = "1300000000000000002";
const LOOSE = "1300000000000000004";
const THREAD = "1300000000000000009";
const ROLE = "1500000000000000001";
const TOKEN = "fake.Token+0001/x";
const GATEWAY_URL = "ws://127.0.0.1:9/gateway";

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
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

// A gateway child that answers stop and kill with an exit, as the real one. A
// slow child ends its stop only when the test calls exit().
class FakeChild implements GatewayChild {
  slow = false;
  sent: GatewayCommand[] = [];
  kills = 0;
  exited = false;
  private eventListeners: ((event: GatewayEvent) => void)[] = [];
  private exitListeners: ((code: number | null) => void)[] = [];
  constructor(readonly pid: number) {}
  send(cmd: GatewayCommand): void {
    this.sent.push(cmd);
    if (cmd.op === "stop" && !this.exited && !this.slow)
      queueMicrotask(() => this.exit(0));
  }
  kill(): void {
    this.kills++;
    queueMicrotask(() => this.exit(null));
  }
  onEvent(listener: (event: GatewayEvent) => void): void {
    this.eventListeners.push(listener);
  }
  onExit(listener: (code: number | null) => void): void {
    this.exitListeners.push(listener);
  }
  emit(event: GatewayEvent): void {
    if (this.exited) return;
    for (const l of this.eventListeners) l(event);
  }
  exit(code: number | null): void {
    if (this.exited) return;
    this.exited = true;
    for (const l of this.exitListeners) l(code);
  }
  get token(): string | null {
    const start = this.sent[0];
    return start?.op === "start" ? start.token : null;
  }
}

const BASE_ENV = {
  PATH: "/usr/local/bin:/usr/bin",
  HOME: "/home/office",
  TZ: "Europe/Madrid",
  LANG: "en_US.UTF-8",
  ISOMUX_AGENT_TOKEN: "agent-token-must-not-leak",
  ANTHROPIC_API_KEY: "sk-ant-must-not-leak",
  DISCORD_BOT_TOKEN: "office-var-must-not-leak",
};

interface Harness {
  sup: DiscordSupervisor;
  stateRoot: string;
  clock: FakeClock;
  spawns: { spec: GatewaySpawnSpec; child: FakeChild }[];
  // The token check: each token's answer.
  me: Map<string, DiscordMe>;
  // Set, the token check answers only when it resolves.
  meWaits: Promise<void> | null;
  emits: { userId: string; bots: DiscordBot[] }[];
  rss: Map<number, number | null>;
  spawnFailures: number;
  hookCalls: string[];
  hookThrows: boolean;
  // The removal and shutdown hooks throw.
  lifecycleThrows: boolean;
  emitThrows: boolean;
  // The pages raised (slice 2), and a pager that throws.
  pages: { userId: string; key: string; title: string; body: string }[];
  pagerThrows: boolean;
  // The members whom company sign-in paused, now.
  paused: Set<string>;
  childrenOf(token: string): FakeChild[];
}

let current: Harness | null = null;
afterEach(async () => {
  if (!current) return;
  const h = current;
  current = null;
  const done = h.sup.shutdown();
  await h.clock.advance(10 * MINUTE);
  await done;
  rmSync(h.stateRoot, { recursive: true, force: true });
});

const meOf = (id: string, name = "Office Bot", bot = true): DiscordMe => ({
  ok: true,
  id,
  name,
  bot,
});

function harness(root?: string): Harness {
  const stateRoot = root ?? mkdtempSync(join(tmpdir(), "t-7fd44c30-sup-"));
  const clock = new FakeClock();
  let pid = 5000;
  const h: Harness = {
    sup: undefined as unknown as DiscordSupervisor,
    stateRoot,
    clock,
    spawns: [],
    me: new Map([[TOKEN, meOf(BOT)]]),
    meWaits: null,
    emits: [],
    rss: new Map(),
    spawnFailures: 0,
    hookCalls: [],
    hookThrows: false,
    lifecycleThrows: false,
    emitThrows: false,
    pages: [],
    pagerThrows: false,
    paused: new Set(),
    childrenOf: (token) =>
      h.spawns.filter((s) => s.child.token === token).map((s) => s.child),
  };
  h.sup = createDiscordSupervisor({
    stateRoot,
    gatewayEntry: "/opt/isomux/server/discord/gateway.ts",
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
    clock,
    readRss: (p) => h.rss.get(p) ?? null,
    rest: {
      me: async (token) => {
        if (h.meWaits) await h.meWaits;
        return (
          h.me.get(token) ?? {
            ok: false,
            reason: "unauthorized",
            error: "401",
          }
        );
      },
    },
    gatewayUrl: GATEWAY_URL,
    paused: (userId) => h.paused.has(userId),
    pager: {
      raise: (userId, key, title, body) => {
        if (h.pagerThrows) throw new Error("pager down");
        h.pages.push({ userId, key, title, body });
      },
    },
    emitStatus: (userId, bots) => {
      if (h.emitThrows) throw new Error("socket gone");
      h.emits.push({ userId, bots: structuredClone(bots) });
    },
    hooks: {
      onMessage: (userId, botId, msg) => {
        if (h.hookThrows) throw new Error("inbound failed");
        h.hookCalls.push(`message:${userId}:${botId}:${msg.id}`);
      },
      onReady: (userId, botId) => {
        if (h.hookThrows) throw new Error("catch-up failed");
        h.hookCalls.push(`ready:${userId}:${botId}`);
      },
      onGuild: (userId, botId, guildId) => {
        if (h.hookThrows) throw new Error("catch-up failed");
        h.hookCalls.push(`guild:${userId}:${botId}:${guildId}`);
      },
      onThread: (userId, botId, guildId, threadId) => {
        if (h.hookThrows) throw new Error("catch-up failed");
        h.hookCalls.push(`thread:${userId}:${botId}:${guildId}:${threadId}`);
      },
      onBotRemoved: (userId, botId) => {
        if (h.lifecycleThrows) throw new Error("routes gone");
        h.hookCalls.push(`removed:${userId}:${botId}`);
      },
      onShutdown: () => {
        if (h.lifecycleThrows) throw new Error("flush failed");
        h.hookCalls.push(
          `shutdown:${h.spawns.filter((s) => !s.child.exited).length}`,
        );
      },
    },
  });
  current = h;
  return h;
}

const last = <T>(xs: T[]): T => xs[xs.length - 1];

async function connected(h: Harness, token = TOKEN): Promise<FakeChild> {
  const res = await h.sup.connect(U, token);
  if (!res.ok) throw new Error(`connect failed: ${res.error}`);
  await until(() => h.childrenOf(token).length > 0, "the spawn");
  return last(h.childrenOf(token));
}

const SEEN: DiscordGuildSeen = {
  id: GUILD,
  name: "Isomux",
  channels: [
    { id: CAT, name: "Talk", kind: "category", parentId: null },
    { id: GENERAL, name: "general", kind: "text", parentId: CAT },
    { id: LOOSE, name: "random", kind: "text", parentId: null },
  ],
};

// Discord's list of one server.
const listOf = (id: string): GatewayEvent => ({
  ev: "guild",
  guild: { ...SEEN, id },
  botRoleIds: [],
  threads: [],
});

describe("discord supervisor: connect", () => {
  it("checks the token, stores the bot, starts one child with only the allowed env, and sends the token in the start command only", async () => {
    const h = harness();
    const res = await h.sup.connect(U, TOKEN);
    expect(res).toMatchObject({
      ok: true,
      bot: { id: BOT, name: "Office Bot", status: { state: "connecting" } },
    });
    if (!res.ok) return;
    expect("token" in res.bot).toBe(false);
    expect(readBots(h.stateRoot, U)).toEqual([
      { id: BOT, name: "Office Bot", token: TOKEN, addedAt: h.clock.now() },
    ]);
    await until(() => h.spawns.length === 1, "the spawn");
    const { spec, child } = h.spawns[0];
    expect(spec.env).toEqual({
      PATH: BASE_ENV.PATH,
      HOME: BASE_ENV.HOME,
      TZ: BASE_ENV.TZ,
      LANG: BASE_ENV.LANG,
    });
    expect(spec.argv[0]).toBe("/opt/bun/bin/bun");
    expect(spec.argv).toContain("/opt/isomux/server/discord/gateway.ts");
    expect(JSON.stringify(spec)).not.toContain(TOKEN);
    expect(child.sent).toEqual([
      { op: "start", token: TOKEN, url: GATEWAY_URL },
    ]);
    expect(h.sup.list(U)).toEqual([res.bot]);
    expect(h.sup.list(V)).toEqual([]);
    expect(last(h.emits)).toEqual({ userId: U, bots: [res.bot] });
  });

  it("refuses a token Discord refuses, a user account, a bot another member has, and one bot over the cap", async () => {
    const h = harness();
    expect(await h.sup.connect(U, "nope")).toMatchObject({
      ok: false,
      status: 400,
    });
    h.me.set("user-token", meOf("1600000000000000001", "Nelly", false));
    expect(await h.sup.connect(U, "user-token")).toMatchObject({
      ok: false,
      status: 400,
    });
    expect((await h.sup.connect(V, TOKEN)).ok).toBe(true);
    expect(await h.sup.connect(U, TOKEN)).toMatchObject({
      ok: false,
      status: 409,
    });
    for (let i = 0; i < DISCORD_BOTS_MAX; i++) {
      const token = `token-${i}`;
      h.me.set(token, meOf(`11000000000000001${String(i).padStart(2, "0")}`));
      expect((await h.sup.connect(U, token)).ok).toBe(true);
    }
    h.me.set("one-more", meOf("1100000000000000199"));
    expect(await h.sup.connect(U, "one-more")).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(h.sup.list(U)).toHaveLength(DISCORD_BOTS_MAX);
    expect(readBots(h.stateRoot, U)).toHaveLength(DISCORD_BOTS_MAX);
  });

  it("the same bot again replaces the token and restarts the child, which heals a dead bot", async () => {
    const h = harness();
    const first = await connected(h);
    first.emit({ ev: "closed", code: GATEWAY_CLOSE.authenticationFailed });
    first.exit(1);
    await until(() => h.sup.list(U)[0]?.status.state === "dead", "dead");
    h.me.set("new-token", meOf(BOT));
    expect((await h.sup.connect(U, "new-token")).ok).toBe(true);
    expect(readBots(h.stateRoot, U).map((b) => b.token)).toEqual(["new-token"]);
    await until(() => h.childrenOf("new-token").length === 1, "the new child");
    expect(h.sup.list(U)).toHaveLength(1);
    expect(h.sup.list(U)[0].status).toEqual({ state: "connecting" });
    last(h.childrenOf("new-token")).emit({
      ev: "ready",
      user: { id: BOT, name: "Office Bot" },
      guildIds: [GUILD],
    });
    await until(
      () => h.sup.list(U)[0].status.state === "connected",
      "connected",
    );
    // One child runs.
    expect(h.spawns.filter((s) => !s.child.exited)).toHaveLength(1);
  });
});

describe("discord supervisor: a running child", () => {
  it("ready connects the bot and tells the inbound path; resumed connects it with no new session", async () => {
    const h = harness();
    const child = await connected(h);
    child.emit({
      ev: "ready",
      user: { id: BOT, name: "Office Bot" },
      guildIds: [GUILD],
    });
    await until(
      () => h.sup.list(U)[0].status.state === "connected",
      "connected",
    );
    expect(last(h.emits).bots[0].status).toEqual({ state: "connected" });
    expect(h.hookCalls).toEqual([`ready:${U}:${BOT}`]);
    child.emit({ ev: "resumed" });
    await settle();
    expect(h.hookCalls).toEqual([`ready:${U}:${BOT}`]);
  });

  it("keeps the servers and channels the bot sees, and gives the inbound path a view of them", async () => {
    const h = harness();
    const child = await connected(h);
    expect(h.sup.guilds(U, BOT)).toBeNull();
    child.emit({
      ev: "ready",
      user: { id: BOT, name: "Office Bot" },
      guildIds: [GUILD],
    });
    child.emit({
      ev: "guild",
      guild: SEEN,
      botRoleIds: [ROLE],
      threads: [],
    });
    child.emit({ ev: "thread", guildId: GUILD, id: THREAD, parentId: GENERAL });
    await settle();
    expect(h.sup.guilds(U, BOT)).toEqual([SEEN]);
    expect(h.sup.view(U, BOT)!.threads(GUILD)).toEqual([THREAD]);
    expect(h.sup.guilds(V, BOT)).toBeNull();

    const view = h.sup.view(U, BOT);
    expect(view).not.toBeNull();
    expect(h.sup.view(V, BOT)).toBeNull();
    expect(view!.botUserId).toBe(BOT);
    expect(view!.token).toBe(TOKEN);
    expect(view!.roleIds(GUILD)).toEqual([ROLE]);
    expect(view!.place(GUILD, GENERAL)).toEqual({
      botId: BOT,
      guildId: GUILD,
      channelId: GENERAL,
      categoryId: CAT,
      channelName: "general",
    });
    expect(view!.place(GUILD, THREAD)).toMatchObject({
      channelId: GENERAL,
      categoryId: CAT,
    });
    expect(view!.place(GUILD, "1300000000000000077")).toBeNull();
    const route = {
      id: "r",
      botId: BOT,
      guildId: GUILD,
      targetId: GENERAL,
      name: "x",
      agentId: "a",
      trigger: "all" as const,
      replyMode: "bot" as const,
      createdAt: 1,
    };
    expect(view!.textChannels({ ...route, scope: "channel" })).toEqual([
      GENERAL,
    ]);
    expect(
      view!.textChannels({ ...route, scope: "category", targetId: CAT }),
    ).toEqual([GENERAL]);
    expect(
      view!.textChannels({ ...route, scope: "server", targetId: GUILD }).sort(),
    ).toEqual([GENERAL, LOOSE].sort());

    // A renamed channel, a channel gone, a server gone.
    child.emit({
      ev: "channel",
      guildId: GUILD,
      channel: { id: LOOSE, name: "off-topic", kind: "text", parentId: CAT },
    });
    child.emit({ ev: "channel-gone", guildId: GUILD, channelId: GENERAL });
    await settle();
    expect(h.sup.guilds(U, BOT)![0].channels).toEqual([
      SEEN.channels[0],
      { id: LOOSE, name: "off-topic", kind: "text", parentId: CAT },
    ]);
    child.emit({ ev: "guild-gone", guildId: GUILD });
    await settle();
    expect(h.sup.guilds(U, BOT)).toEqual([]);
  });

  // Task b917b72b: READY names the servers, and each list comes later. What a
  // server is after each event is in formal/messaging/conformance.test.ts
  // (SERVER_AT_SEND).
  it("the server lists are not known while a named server is awaited and none came; one that came shows at once; a removal of the only one leaves an empty list", async () => {
    const h = harness();
    const child = await connected(h);
    const lists = () => {
      const [mine, any] = [h.sup.guilds(U, BOT), h.sup.guildsOfBot(BOT)];
      expect(any).toEqual(mine);
      return mine?.map((g) => g.id) ?? null;
    };
    const ready = (guildIds: string[]) =>
      child.emit({
        ev: "ready",
        user: { id: BOT, name: "Office Bot" },
        guildIds,
      });
    const awaited = (id: string) => {
      const live = h.sup.view(U, BOT)!.awaiting(id);
      expect(h.sup.guildAwaited(BOT, id)).toBe(live);
      return live;
    };
    ready([GUILD, GUILD2]);
    // Taken before the lists come: the view is live.
    const early = h.sup.view(U, BOT)!;
    expect([lists(), awaited(GUILD), awaited(GUILD2)]).toEqual([
      null,
      true,
      true,
    ]);
    expect(awaited("1200000000000000099")).toBe(false);
    expect(h.sup.guildAwaited("1100000000000000099", GUILD)).toBe(false);

    child.emit(listOf(GUILD));
    expect([lists(), awaited(GUILD), awaited(GUILD2)]).toEqual([
      [GUILD],
      false,
      true,
    ]);
    expect(early.awaiting(GUILD)).toBe(false);

    ready([]);
    expect(lists()).toEqual([]);
    ready([GUILD]);
    expect(lists()).toBeNull();
    child.emit({ ev: "guild-gone", guildId: GUILD });
    expect(lists()).toEqual([]);
  });

  // The settings page reads the servers again at each push.
  describe("the push for new and removed servers", () => {
    async function online(guildIds: string[]) {
      const h = harness();
      const child = await connected(h);
      child.emit({
        ev: "ready",
        user: { id: BOT, name: "Office Bot" },
        guildIds,
      });
      await settle();
      // The pushes since the last call.
      const pushes = () => h.emits.splice(0).length;
      pushes();
      return { h, child, pushes };
    }
    // The longest time in which a push must go out.
    const WAIT = DISCORD_GUILDS_PUSH_MS;

    it("servers that come together make one push, also while another one is awaited; a later one makes its own", async () => {
      const { h, child, pushes } = await online([GUILD, GUILD2, GUILD3]);
      child.emit(listOf(GUILD));
      await h.clock.advance(WAIT - 1);
      child.emit(listOf(GUILD2));
      expect(pushes()).toBe(0);
      await h.clock.advance(1);
      expect(h.emits.map((e) => [e.userId, e.bots[0].status])).toEqual([
        [U, { state: "connected" }],
      ]);
      pushes();
      await h.clock.advance(MINUTE);
      expect(pushes()).toBe(0);
      child.emit(listOf(GUILD3));
      await h.clock.advance(WAIT);
      expect(pushes()).toBe(1);
    });

    it("a removal makes one, of an awaited server too; a server that comes again after an outage makes none", async () => {
      const { h, child, pushes } = await online([GUILD, GUILD2]);
      child.emit({ ev: "guild-gone", guildId: GUILD2 });
      await h.clock.advance(WAIT);
      expect(pushes()).toBe(1);
      child.emit(listOf(GUILD));
      await h.clock.advance(WAIT);
      expect(pushes()).toBe(1);
      child.emit(listOf(GUILD));
      await h.clock.advance(WAIT);
      expect(pushes()).toBe(0);
      child.emit({ ev: "guild-gone", guildId: GUILD });
      await h.clock.advance(WAIT);
      expect(pushes()).toBe(1);
    });

    for (const [what, stop] of [
      ["a disconnect", (h: Harness) => h.sup.disconnect(U, BOT)],
      ["a pause", async (h: Harness) => h.sup.pause(U)],
      ["a shutdown", (h: Harness) => h.sup.shutdown()],
    ] as const)
      it(`${what} drops the push that waits`, async () => {
        const { h, child, pushes } = await online([GUILD]);
        child.emit(listOf(GUILD));
        await stop(h);
        await settle();
        pushes();
        await h.clock.advance(WAIT);
        expect(pushes()).toBe(0);
      });
  });

  // Task 93e10bbb: a reply looks up a thread the gateway did not list.
  it("a thread added through the view places under its channel, as a listed one, until a thread-gone or a new session; an unknown server is a no-op", async () => {
    const OLD = "1300000000000000020";
    const OTHER_GUILD = "1200000000000000009";
    const h = harness();
    const child = await connected(h);
    child.emit({
      ev: "ready",
      user: { id: BOT, name: "Office Bot" },
      guildIds: [GUILD],
    });
    child.emit({
      ev: "guild",
      guild: SEEN,
      botRoleIds: [ROLE],
      threads: [],
    });
    await settle();
    const view = h.sup.view(U, BOT)!;
    expect(view.place(GUILD, OLD)).toBeNull();
    view.addThread(GUILD, OLD, GENERAL);
    expect(view.place(GUILD, OLD)).toEqual({
      botId: BOT,
      guildId: GUILD,
      channelId: GENERAL,
      categoryId: CAT,
      channelName: "general",
    });
    // A view taken later sees it too: it is the session's.
    expect(h.sup.view(U, BOT)!.place(GUILD, OLD)).toMatchObject({
      channelId: GENERAL,
    });
    view.addThread(OTHER_GUILD, OLD, GENERAL);
    expect(view.place(OTHER_GUILD, OLD)).toBeNull();

    child.emit({ ev: "thread-gone", guildId: GUILD, id: OLD });
    await settle();
    expect(view.place(GUILD, OLD)).toBeNull();

    view.addThread(GUILD, OLD, GENERAL);
    child.emit({
      ev: "ready",
      user: { id: BOT, name: "Office Bot" },
      guildIds: [GUILD],
    });
    child.emit({
      ev: "guild",
      guild: SEEN,
      botRoleIds: [ROLE],
      threads: [],
    });
    await settle();
    expect(h.sup.view(U, BOT)!.place(GUILD, OLD)).toBeNull();
  });

  it("a message goes to the inbound hook; a hook or an emit that throws never escapes, and the next event still goes", async () => {
    const h = harness();
    const child = await connected(h);
    const msg = (id: string): DiscordMessage => ({
      ev: "message",
      id,
      guildId: GUILD,
      channelId: GENERAL,
      author: { id: "1600000000000000001", name: "Nelly", bot: false },
      webhook: false,
      type: 0,
      content: "hi",
      mentionsBot: false,
      replyToBot: false,
      attachments: [],
      ts: h.clock.now(),
    });
    h.hookThrows = true;
    h.emitThrows = true;
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      child.emit(msg("1700000000000000001"));
      child.emit({
        ev: "ready",
        user: { id: BOT, name: "Office Bot" },
        guildIds: [GUILD],
      });
      await settle();
    } finally {
      error.mockRestore();
    }
    h.hookThrows = false;
    h.emitThrows = false;
    child.emit(msg("1700000000000000002"));
    await settle();
    expect(h.hookCalls).toEqual([`message:${U}:${BOT}:1700000000000000002`]);
  });
});

// Task eea114cc: green only while the bot is connected, and since when not.
describe("discord supervisor: the time contact ended", () => {
  const ready: GatewayEvent = {
    ev: "ready",
    user: { id: BOT, name: "Office Bot" },
    guildIds: [GUILD],
  };
  const statusNow = (h: Harness) => h.sup.list(U)[0].status;

  it("a lost connection shows as connecting with its time, though the child runs on; resumed heals it with no new session", async () => {
    const h = harness();
    const child = await connected(h);
    // No contact yet in this run: no time to name.
    expect(statusNow(h)).toStrictEqual({ state: "connecting" });
    child.emit({ ev: "lost" });
    await settle();
    expect(statusNow(h)).toStrictEqual({ state: "connecting" });
    child.emit(ready);
    await settle();
    expect(statusNow(h)).toStrictEqual({ state: "connected" });
    await h.clock.advance(MINUTE);
    const lostAt = h.clock.now();
    child.emit({ ev: "lost" });
    await settle();
    expect(statusNow(h)).toStrictEqual({ state: "connecting", since: lostAt });
    expect(last(h.emits).bots[0].status).toEqual(statusNow(h));
    expect(child.exited).toBe(false);
    await h.clock.advance(MINUTE);
    child.emit({ ev: "resumed" });
    await settle();
    expect(statusNow(h)).toStrictEqual({ state: "connected" });
    expect(h.hookCalls.filter((c) => c.startsWith("ready:"))).toHaveLength(1);
    expect(h.childrenOf(TOKEN)).toHaveLength(1);
  });

  it("the first loss keeps its time through the failures after it, the dead state and its retries, until the bot is back", async () => {
    const h = harness();
    const child = await connected(h);
    child.emit(ready);
    await h.clock.advance(MINUTE);
    const lostAt = h.clock.now();
    child.emit({ ev: "lost" });
    await h.clock.advance(1000);
    for (let failure = 1; failure <= DISCORD_MAX_FAILURES; failure++) {
      last(h.childrenOf(TOKEN)).exit(1);
      await settle();
      expect([failure, statusNow(h)]).toEqual([
        failure,
        failure < DISCORD_MAX_FAILURES
          ? { state: "connecting", since: lostAt }
          : { state: "dead", reason: "crash_loop", since: lostAt },
      ]);
      await h.clock.advance(DISCORD_BACKOFF_MAX_MS);
    }
    // A retry that gets no answer is no news of a dead bot.
    last(h.childrenOf(TOKEN)).emit({ ev: "lost" });
    await settle();
    expect(statusNow(h).state).toBe("dead");
    last(h.childrenOf(TOKEN)).emit(ready);
    await settle();
    expect(statusNow(h)).toStrictEqual({ state: "connected" });
    const again = h.clock.now();
    last(h.childrenOf(TOKEN)).exit(1);
    await settle();
    expect(statusNow(h)).toStrictEqual({ state: "connecting", since: again });
    // A new token is a new connection: it had no contact to lose.
    h.me.set("new-token", meOf(BOT));
    expect((await h.sup.connect(U, "new-token")).ok).toBe(true);
    expect(statusNow(h)).toStrictEqual({ state: "connecting" });
  });
});

describe("discord supervisor: the newest message seen", () => {
  it("is of any channel, by its own time, for its own bot", async () => {
    const h = harness();
    const child = await connected(h);
    const say = (id: string, channelId: string, ts: number) =>
      child.emit({
        ev: "message",
        id,
        guildId: GUILD,
        channelId,
        author: { id: "1600000000000000001", name: "Nelly", bot: false },
        webhook: false,
        type: 0,
        content: "hi",
        mentionsBot: false,
        replyToBot: false,
        attachments: [],
        ts,
      });
    expect(h.sup.lastMessageAt(U, BOT)).toBeUndefined();
    say("1700000000000000001", GENERAL, 5000);
    say("1700000000000000002", LOOSE, 9000);
    // A catch-up can bring an older one later.
    say("1700000000000000003", GENERAL, 7000);
    await settle();
    expect(h.sup.lastMessageAt(U, BOT)).toBe(9000);
    expect(h.sup.lastMessageAt(V, BOT)).toBeUndefined();
    expect(h.sup.lastMessageAt(U, "1100000000000000099")).toBeUndefined();
  });
});

describe("discord supervisor: failures", () => {
  it("a crash loop backs off, doubling, then shows dead; it keeps trying at the longest backoff, and a ready heals it", async () => {
    const h = harness();
    await connected(h);
    for (let failure = 1; failure <= DISCORD_MAX_FAILURES; failure++) {
      last(h.childrenOf(TOKEN)).exit(1);
      if (failure === DISCORD_MAX_FAILURES) break;
      if (failure <= 2) {
        const wait = DISCORD_BACKOFF_FIRST_MS * 2 ** (failure - 1);
        await h.clock.advance(wait - 1);
        expect(h.childrenOf(TOKEN)).toHaveLength(failure);
        await h.clock.advance(1);
      } else {
        await h.clock.advance(DISCORD_BACKOFF_MAX_MS);
      }
      expect(h.childrenOf(TOKEN)).toHaveLength(failure + 1);
      expect(h.sup.list(U)[0].status.state).not.toBe("dead");
    }
    await until(() => h.sup.list(U)[0].status.state === "dead", "dead");
    expect(h.sup.list(U)[0].status).toEqual({
      state: "dead",
      reason: "crash_loop",
    });
    await h.clock.advance(DISCORD_BACKOFF_MAX_MS - 1);
    expect(h.childrenOf(TOKEN)).toHaveLength(DISCORD_MAX_FAILURES);
    await h.clock.advance(1);
    expect(h.childrenOf(TOKEN)).toHaveLength(DISCORD_MAX_FAILURES + 1);
    // The token stays: the bot was not removed.
    expect(readBots(h.stateRoot, U)).toHaveLength(1);
    last(h.childrenOf(TOKEN)).emit({
      ev: "ready",
      user: { id: BOT, name: "Office Bot" },
      guildIds: [GUILD],
    });
    await until(() => h.sup.list(U)[0].status.state === "connected", "healed");
  });

  it("failures further apart than the window never give up", async () => {
    const h = harness();
    await connected(h);
    const crashes = DISCORD_MAX_FAILURES * 2;
    for (let i = 0; i < crashes; i++) {
      last(h.childrenOf(TOKEN)).exit(1);
      await h.clock.advance(DISCORD_FAILURE_WINDOW_MS + MINUTE);
    }
    expect(h.childrenOf(TOKEN)).toHaveLength(crashes + 1);
    expect(h.sup.list(U)[0].status.state).not.toBe("dead");
  });

  it("a refused token or the Message Content intent off: dead with the reason, no restart", async () => {
    for (const [code, reason] of [
      [GATEWAY_CLOSE.authenticationFailed, "token_invalid"],
      [GATEWAY_CLOSE.disallowedIntents, "intent_off"],
    ] as const) {
      const h = harness();
      const child = await connected(h);
      child.emit({ ev: "closed", code });
      child.exit(1);
      await until(() => h.sup.list(U)[0].status.state === "dead", "dead");
      expect({ code, status: h.sup.list(U)[0].status }).toEqual({
        code,
        status: { state: "dead", reason },
      });
      await h.clock.advance(DISCORD_FAILURE_WINDOW_MS);
      expect({ code, children: h.childrenOf(TOKEN).length }).toEqual({
        code,
        children: 1,
      });
      expect(readBots(h.stateRoot, U)).toHaveLength(1);
      const done = h.sup.shutdown();
      await h.clock.advance(MINUTE);
      await done;
      current = null;
      rmSync(h.stateRoot, { recursive: true, force: true });
    }
  });

  it("a child above the memory limit is killed and restarted with the backoff; at or under it, or unknown, it runs on", async () => {
    const h = harness();
    const child = await connected(h);
    h.rss.set(child.pid, DISCORD_RSS_LIMIT);
    await h.clock.advance(DISCORD_RSS_SAMPLE_MS);
    h.rss.set(child.pid, null);
    await h.clock.advance(DISCORD_RSS_SAMPLE_MS);
    expect(child.kills).toBe(0);
    expect(child.exited).toBe(false);
    h.rss.set(child.pid, DISCORD_RSS_LIMIT + 1);
    await h.clock.advance(DISCORD_RSS_SAMPLE_MS);
    expect(child.kills).toBeGreaterThan(0);
    expect(child.exited).toBe(true);
    await h.clock.advance(DISCORD_BACKOFF_FIRST_MS - 1);
    expect(h.childrenOf(TOKEN)).toHaveLength(1);
    await h.clock.advance(1);
    expect(h.childrenOf(TOKEN)).toHaveLength(2);
  });

  it("a spawn that throws on a restart counts as a failure and is tried again; it escapes no timer", async () => {
    const h = harness();
    await connected(h);
    h.spawnFailures = 1;
    last(h.childrenOf(TOKEN)).exit(1);
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      await h.clock.advance(DISCORD_BACKOFF_FIRST_MS);
      expect(h.spawns).toHaveLength(1);
      await h.clock.advance(DISCORD_BACKOFF_MAX_MS);
    } finally {
      error.mockRestore();
    }
    expect(h.spawns).toHaveLength(2);
  });
});

// Task 8c96f4bc: a connect waits for the token check, and for the old child
// when the bot is connected already. What the member or the removal does in
// that time decides.
describe("discord supervisor: a connect that waits", () => {
  const NEW_TOKEN = "fake.Token+0002/y";
  const SECOND_BOT = "1100000000000000002";
  const running = (h: Harness) => h.spawns.filter((s) => !s.child.exited);
  const stored = (h: Harness) =>
    readBots(h.stateRoot, U).map((bot) => [bot.id, bot.token]);
  function close() {
    const begun = beginMemberRemoval(U, V);
    if (!begun.ok) throw new Error("the member did not close");
    return begun.removal;
  }
  const failure = (run: Promise<unknown>) =>
    run.then(
      () => null,
      (error: unknown) => error,
    );
  // A connected bot whose child ends its stop only when told.
  async function connectedSlow(h: Harness): Promise<FakeChild> {
    const child = await connected(h);
    child.slow = true;
    h.me.set(NEW_TOKEN, meOf(BOT));
    return child;
  }

  it("for the token check stores nothing once the member is being removed", async () => {
    const h = harness();
    const check = Promise.withResolvers<void>();
    h.meWaits = check.promise;
    const connecting = failure(h.sup.connect(U, TOKEN));
    await settle();
    const removal = close();
    try {
      await h.sup.removeMember(U);
      check.resolve();
      expect(await connecting).toBeInstanceOf(MemberClosedError);
      expect(existsSync(discordMemberDir(h.stateRoot, U))).toBe(false);
      expect(h.spawns).toHaveLength(0);
      expect(h.sup.list(U)).toEqual([]);
    } finally {
      removal.end();
    }
  });

  it("adds no second bot while the removal waits for the first to stop", async () => {
    const h = harness();
    const child = await connectedSlow(h);
    h.me.set(NEW_TOKEN, meOf(SECOND_BOT));
    const removal = close();
    try {
      const removing = h.sup.removeMember(U);
      await settle();
      expect(child.sent.at(-1)).toEqual({ op: "stop" });
      expect(await failure(h.sup.connect(U, NEW_TOKEN))).toBeInstanceOf(
        MemberClosedError,
      );
      child.exit(0);
      await removing;
      expect(running(h)).toHaveLength(0);
      expect(h.sup.list(U)).toEqual([]);
      expect(existsSync(discordMemberDir(h.stateRoot, U))).toBe(false);
    } finally {
      removal.end();
    }
  });

  it("for the old child leaves nothing when the removal drops the bots then", async () => {
    const h = harness();
    const child = await connectedSlow(h);
    const again = failure(h.sup.connect(U, NEW_TOKEN));
    await settle();
    expect(child.sent.at(-1)).toEqual({ op: "stop" });
    const removal = close();
    try {
      const removing = h.sup.removeMember(U);
      await settle();
      child.exit(0);
      await removing;
      expect(await again).toBeInstanceOf(MemberClosedError);
      await h.clock.advance(DISCORD_FAILURE_WINDOW_MS);
      expect(running(h)).toHaveLength(0);
      expect(h.sup.list(U)).toEqual([]);
      expect(existsSync(discordMemberDir(h.stateRoot, U))).toBe(false);
    } finally {
      removal.end();
    }
  });

  // The removal can still be refused before it comes to the bots.
  it("for the old child starts the old bot again when the member is being removed and the bots are not dropped yet", async () => {
    const h = harness();
    const child = await connectedSlow(h);
    // Two at once: the second leaves the first's work alone.
    const both = [
      failure(h.sup.connect(U, NEW_TOKEN)),
      failure(h.sup.connect(U, NEW_TOKEN)),
    ];
    await settle();
    const removal = close();
    try {
      child.exit(0);
      for (const again of both)
        expect(await again).toBeInstanceOf(MemberClosedError);
    } finally {
      removal.end();
    }
    await settle();
    expect(running(h).map((s) => s.child.token)).toEqual([TOKEN]);
    expect(stored(h)).toEqual([[BOT, TOKEN]]);
    expect(h.sup.list(U).map((bot) => bot.status.state)).toEqual([
      "connecting",
    ]);
  });

  for (const first of ["connect", "disconnect"] as const)
    it(`for the old child leaves nothing when the member disconnects the bot too, the ${first} first`, async () => {
      const h = harness();
      const child = await connectedSlow(h);
      let again: Promise<unknown>;
      let gone: Promise<boolean>;
      if (first === "connect") {
        again = h.sup.connect(U, NEW_TOKEN);
        await settle();
        gone = h.sup.disconnect(U, BOT);
      } else {
        gone = h.sup.disconnect(U, BOT);
        await settle();
        again = h.sup.connect(U, NEW_TOKEN);
      }
      await settle();
      child.exit(0);
      expect(await gone).toBe(true);
      expect(await again).toMatchObject({ ok: false, code: "disconnected" });
      await h.clock.advance(DISCORD_FAILURE_WINDOW_MS);
      expect(running(h)).toHaveLength(0);
      expect(stored(h)).toEqual([]);
      expect(h.sup.list(U)).toEqual([]);
    });

  it("two connects of one bot at once leave one gateway, with the token of the last", async () => {
    const h = harness();
    const child = await connectedSlow(h);
    const LAST_TOKEN = "fake.Token+0003/z";
    h.me.set(LAST_TOKEN, meOf(BOT));
    const both = [h.sup.connect(U, NEW_TOKEN), h.sup.connect(U, LAST_TOKEN)];
    await settle();
    expect(child.sent.at(-1)).toEqual({ op: "stop" });
    child.exit(0);
    expect((await Promise.all(both)).at(-1)).toMatchObject({ ok: true });
    await settle();
    expect(running(h).map((s) => s.child.token)).toEqual([LAST_TOKEN]);
    expect(stored(h)).toEqual([[BOT, LAST_TOKEN]]);
  });

  it("two connects of one bot at once both fail when the new token cannot be saved, and the old bot goes on", async () => {
    const h = harness();
    const child = await connectedSlow(h);
    const both = [
      failure(h.sup.connect(U, NEW_TOKEN)),
      failure(h.sup.connect(U, NEW_TOKEN)),
    ];
    await settle();
    const save = spyOn(store, "writeBots").mockImplementation(() => {
      throw new Error("simulated write failure");
    });
    try {
      child.exit(0);
      for (const again of both) expect(await again).toBeInstanceOf(Error);
      expect(save).toHaveBeenCalled();
    } finally {
      save.mockRestore();
    }
    expect(running(h).map((s) => s.child.token)).toEqual([TOKEN]);
    expect(stored(h)).toEqual([[BOT, TOKEN]]);
  });
});

describe("discord supervisor: endMember", () => {
  const NEW_TOKEN = "fake.Token+0002/y";
  const SECOND_TOKEN = "fake.Token+0003/z";
  const BOB_TOKEN = "fake.Token+0004/b";
  const SECOND_BOT = "1100000000000000002";
  const BOB_BOT = "1100000000000000003";
  const running = (h: Harness) =>
    h.spawns.filter((s) => !s.child.exited).map((s) => s.child.token);
  const stored = (h: Harness) =>
    readBots(h.stateRoot, U).map((bot) => [bot.id, bot.token]);
  const ended = (h: Harness, n = 0) => {
    expect(h.sup.list(U)).toEqual([]);
    expect(existsSync(discordMemberDir(h.stateRoot, U))).toBe(false);
    expect(h.sup.endMember(U)).toEqual({ count: n, saved: true });
  };
  // A connected bot whose child ends its stop only when told.
  async function connectedSlow(h: Harness, token = TOKEN): Promise<FakeChild> {
    const child = await connected(h, token);
    child.slow = true;
    child.emit({
      ev: "ready",
      user: { id: BOT, name: "Office Bot" },
      guildIds: [GUILD],
    });
    child.emit(listOf(GUILD));
    h.me.set(NEW_TOKEN, meOf(BOT));
    return child;
  }

  it("ends every bot of the member in the step of the call, also with children that do not stop, and leaves another member's", async () => {
    const h = harness();
    h.me.set(SECOND_TOKEN, meOf(SECOND_BOT));
    h.me.set(BOB_TOKEN, meOf(BOB_BOT));
    const first = await connectedSlow(h);
    const second = await connected(h, SECOND_TOKEN);
    second.slow = true;
    expect((await h.sup.connect(V, BOB_TOKEN)).ok).toBe(true);
    writeCursors(h.stateRoot, U, BOT, { [GENERAL]: "1400000000000000001" });
    expect(h.sup.view(U, BOT)).not.toBeNull();

    expect(h.sup.endMember(U)).toEqual({ count: 2, saved: true });
    // No wait between the call and these.
    expect(h.sup.list(U)).toEqual([]);
    expect(h.sup.view(U, BOT)).toBeNull();
    expect(existsSync(discordMemberDir(h.stateRoot, U))).toBe(false);
    expect(h.hookCalls.filter((c) => c.startsWith("removed:")).sort()).toEqual(
      [`removed:${U}:${BOT}`, `removed:${U}:${SECOND_BOT}`].sort(),
    );
    expect(h.emits.filter((e) => e.userId === U).at(-1)?.bots).toEqual([]);

    // What a child still sends goes nowhere.
    const heard = h.hookCalls.length;
    first.emit({
      ev: "message",
      id: "1400000000000000002",
      guildId: GUILD,
      channelId: GENERAL,
      type: 0,
      author: { id: "1600000000000000001", name: "Nelly", bot: false },
      webhook: false,
      content: "late",
      attachments: [],
      mentionsBot: true,
      replyToBot: false,
      ts: h.clock.now(),
    });
    expect(h.hookCalls).toHaveLength(heard);

    await h.clock.advance(DISCORD_FAILURE_WINDOW_MS);
    expect([first.kills, second.kills]).toEqual([1, 1]);
    expect(running(h)).toEqual([BOB_TOKEN]);
    expect(h.sup.list(V)).toHaveLength(1);
    expect(h.pages).toEqual([]);
    ended(h);
  });

  it("a bot that waits for its restart does not start again", async () => {
    const h = harness();
    const child = await connected(h);
    child.exit(1);
    expect(h.sup.endMember(U)).toEqual({ count: 1, saved: true });
    await h.clock.advance(DISCORD_FAILURE_WINDOW_MS);
    expect(h.spawns).toHaveLength(1);
    ended(h);
  });

  it("the member connects the same bot again at once: it stays when the old child ends", async () => {
    const h = harness();
    const old = await connectedSlow(h);
    h.sup.endMember(U);
    expect(await h.sup.connect(U, NEW_TOKEN)).toMatchObject({ ok: true });
    const mine = last(h.childrenOf(NEW_TOKEN));
    old.exit(0);
    await h.clock.advance(DISCORD_FAILURE_WINDOW_MS);
    expect(running(h)).toEqual([NEW_TOKEN]);
    expect(mine.exited).toBe(false);
    expect(h.sup.list(U).map((b) => b.id)).toEqual([BOT]);
    expect(stored(h)).toEqual([[BOT, NEW_TOKEN]]);
  });

  it("a disconnect that waits for the old child leaves the bot that the member connected after the end", async () => {
    const h = harness();
    const old = await connectedSlow(h);
    const older = h.sup.disconnect(U, BOT);
    await settle();
    expect(old.sent.at(-1)).toEqual({ op: "stop" });
    h.sup.endMember(U);
    expect(await h.sup.connect(U, NEW_TOKEN)).toMatchObject({ ok: true });
    writeCursors(h.stateRoot, U, BOT, { [GENERAL]: "1400000000000000001" });
    const removals = () => h.hookCalls.filter((c) => c.startsWith("removed:"));
    const told = removals().length;
    expect(told).toBeGreaterThan(0);

    old.exit(0);
    await older;
    await settle();
    expect(h.sup.list(U).map((b) => b.id)).toEqual([BOT]);
    expect(stored(h)).toEqual([[BOT, NEW_TOKEN]]);
    expect(readCursors(h.stateRoot, U, BOT)).toEqual({
      [GENERAL]: "1400000000000000001",
    });
    // The routes of the new bot stay: the hook deletes them.
    expect(removals()).toHaveLength(told);
    expect(running(h)).toEqual([NEW_TOKEN]);
  });

  it("a connect that waits for the token check does not land", async () => {
    const h = harness();
    const check = Promise.withResolvers<void>();
    h.meWaits = check.promise;
    const connecting = h.sup.connect(U, TOKEN);
    await settle();
    expect(h.sup.endMember(U)).toEqual({ count: 0, saved: true });
    check.resolve();
    expect((await connecting).ok).toBe(false);
    await h.clock.advance(MINUTE);
    expect(h.spawns).toHaveLength(0);
    ended(h);
    // One from after it does.
    expect((await h.sup.connect(U, TOKEN)).ok).toBe(true);
    expect(stored(h)).toEqual([[BOT, TOKEN]]);
  });

  it("a connect of the same bot that waits for the old child does not land", async () => {
    const h = harness();
    const child = await connectedSlow(h);
    const connecting = h.sup.connect(U, NEW_TOKEN);
    await settle();
    expect(child.sent.at(-1)).toEqual({ op: "stop" });
    expect(h.sup.endMember(U)).toEqual({ count: 1, saved: true });
    child.exit(0);
    expect((await connecting).ok).toBe(false);
    await h.clock.advance(DISCORD_FAILURE_WINDOW_MS);
    expect(running(h)).toEqual([]);
    ended(h);
  });

  noRoot(
    "files that cannot be removed: the bots stop, the answer says so, and a second call removes them",
    async () => {
      const h = harness();
      const child = await connected(h);
      const dir = discordMemberDir(h.stateRoot, U);
      const errors = spyOn(console, "error").mockImplementation(() => {});
      chmodSync(dir, 0o500);
      try {
        expect(h.sup.endMember(U)).toEqual({ count: 1, saved: false });
      } finally {
        chmodSync(dir, 0o700);
        errors.mockRestore();
      }
      expect(h.sup.list(U)).toEqual([]);
      await h.clock.advance(DISCORD_FAILURE_WINDOW_MS);
      expect([child.exited, h.spawns.length]).toEqual([true, 1]);
      // The file has the bot, so the count and the end do not need a record.
      expect(stored(h)).toEqual([[BOT, TOKEN]]);
      expect(h.sup.endMember(U)).toEqual({ count: 1, saved: true });
      ended(h);
    },
  );

  it("does not throw and still ends the bots when the hooks and the status push throw", async () => {
    const h = harness();
    const child = await connected(h);
    h.lifecycleThrows = true;
    h.emitThrows = true;
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(h.sup.endMember(U)).toEqual({ count: 1, saved: true });
      await settle();
    } finally {
      errors.mockRestore();
    }
    expect(child.exited).toBe(true);
    expect(existsSync(discordMemberDir(h.stateRoot, U))).toBe(false);
  });

  it("a shutdown waits for a child that still ends", async () => {
    const h = harness();
    const child = await connectedSlow(h);
    h.sup.endMember(U);
    let down = false;
    const done = h.sup.shutdown().then(() => (down = true));
    await settle();
    expect(down).toBe(false);
    child.exit(0);
    await done;
    expect(down).toBe(true);
  });
});

describe("discord supervisor: removal, boot and shutdown", () => {
  it("disconnect stops the child, deletes the token and the bot's cursors, and tells the hooks; another member's bot is false", async () => {
    const h = harness();
    const child = await connected(h);
    const cursors = { [GENERAL]: "1400000000000000001" };
    const OTHER_BOT = "1100000000000000002";
    writeCursors(h.stateRoot, U, BOT, cursors);
    writeCursors(h.stateRoot, U, OTHER_BOT, cursors);
    expect(await h.sup.disconnect(V, BOT)).toBe(false);
    expect(readCursors(h.stateRoot, U, BOT)).toEqual(cursors);
    expect(await h.sup.disconnect(U, BOT)).toBe(true);
    expect(child.exited).toBe(true);
    expect(readBots(h.stateRoot, U)).toEqual([]);
    expect(readCursors(h.stateRoot, U, BOT)).toEqual({});
    expect(readCursors(h.stateRoot, U, OTHER_BOT)).toEqual(cursors);
    expect(h.sup.list(U)).toEqual([]);
    expect(h.hookCalls).toContain(`removed:${U}:${BOT}`);
    await h.clock.advance(DISCORD_FAILURE_WINDOW_MS);
    expect(h.spawns).toHaveLength(1);
    expect(await h.sup.disconnect(U, BOT)).toBe(false);
  });

  it("removing a member stops every bot of theirs and deletes their directory", async () => {
    const h = harness();
    const child = await connected(h);
    h.me.set("bob-token", meOf("1100000000000000002"));
    await h.sup.connect(V, "bob-token");
    await h.sup.removeMember(U);
    expect(child.exited).toBe(true);
    expect(existsSync(discordMemberDir(h.stateRoot, U))).toBe(false);
    expect(h.sup.list(U)).toEqual([]);
    expect(h.hookCalls).toContain(`removed:${U}:${BOT}`);
    expect(h.sup.list(V)).toHaveLength(1);
  });

  it("boot starts a child for every stored bot of every member", async () => {
    const h = harness();
    writeBots(h.stateRoot, U, [
      { id: BOT, name: "Office Bot", token: TOKEN, addedAt: 1 },
    ]);
    writeBots(h.stateRoot, V, [
      { id: "1100000000000000002", name: "B", token: "bob-token", addedAt: 2 },
    ]);
    await h.sup.boot();
    await until(() => h.spawns.length === 2, "two spawns");
    expect(h.spawns.map((s) => s.child.token).sort()).toEqual(
      ["bob-token", TOKEN].sort(),
    );
    expect(h.sup.list(U)).toEqual([
      {
        id: BOT,
        name: "Office Bot",
        addedAt: 1,
        status: { state: "connecting" },
      },
    ]);
  });

  it("shutdown tells the hooks while the children run, then stops them all, with no restart", async () => {
    const h = harness();
    const child = await connected(h);
    const done = h.sup.shutdown();
    await h.clock.advance(MINUTE);
    await done;
    current = null;
    expect(h.hookCalls).toContain("shutdown:1");
    expect(child.exited).toBe(true);
    await h.clock.advance(DISCORD_FAILURE_WINDOW_MS);
    expect(h.spawns).toHaveLength(1);
    expect(readBots(h.stateRoot, U)).toHaveLength(1);
    rmSync(h.stateRoot, { recursive: true, force: true });
  });
});

describe("discord supervisor: a hook that throws at a removal or a shutdown", () => {
  it("disconnect still deletes the token and says true; shutdown still stops the children", async () => {
    const h = harness();
    const child = await connected(h);
    h.lifecycleThrows = true;
    expect(await h.sup.disconnect(U, BOT)).toBe(true);
    expect(child.exited).toBe(true);
    expect(readBots(h.stateRoot, U)).toEqual([]);

    const again = await connected(h);
    const done = h.sup.shutdown();
    await h.clock.advance(MINUTE);
    await done;
    current = null;
    expect(again.exited).toBe(true);
    await h.clock.advance(DISCORD_FAILURE_WINDOW_MS);
    expect(h.spawns).toHaveLength(2);
    rmSync(h.stateRoot, { recursive: true, force: true });
  });
});

describe("discord supervisor: pages", () => {
  async function crashLoop(h: Harness): Promise<void> {
    for (let failure = 1; failure <= DISCORD_MAX_FAILURES; failure++) {
      last(h.childrenOf(TOKEN)).exit(1);
      if (failure < DISCORD_MAX_FAILURES)
        await h.clock.advance(DISCORD_BACKOFF_MAX_MS);
    }
    await until(() => h.sup.list(U)[0].status.state === "dead", "dead");
  }

  it("a refused token, the intent off, or a crash loop raises one page to the bot's member, naming the bot; a transient failure raises none", async () => {
    const keys: string[] = [];
    for (const kill of ["4004", "4014", "crash"] as const) {
      const h = harness();
      const child = await connected(h);
      child.emit({
        ev: "ready",
        user: { id: BOT, name: "Office Bot" },
        guildIds: [GUILD],
      });
      // One failure: a restart, no page.
      child.exit(1);
      await h.clock.advance(DISCORD_BACKOFF_FIRST_MS);
      expect({ kill, pages: h.pages }).toEqual({ kill, pages: [] });
      const next = last(h.childrenOf(TOKEN));
      if (kill === "crash") await crashLoop(h);
      else {
        next.emit({
          ev: "closed",
          code:
            kill === "4004"
              ? GATEWAY_CLOSE.authenticationFailed
              : GATEWAY_CLOSE.disallowedIntents,
        });
        next.exit(1);
        await until(() => h.sup.list(U)[0].status.state === "dead", "dead");
      }
      // The crash loop keeps trying at the longest backoff: no new page.
      await h.clock.advance(3 * DISCORD_BACKOFF_MAX_MS);
      expect({ kill, n: h.pages.length }).toEqual({ kill, n: 1 });
      const [page] = h.pages;
      expect(page.userId).toBe(U);
      expect(page.body).toContain("Office Bot");
      for (const text of [page.key, page.title, page.body])
        expect(text).not.toContain(TOKEN);
      expect(page.key).toContain(BOT);
      keys.push(page.key);
      const done = h.sup.shutdown();
      await h.clock.advance(MINUTE);
      await done;
      current = null;
      rmSync(h.stateRoot, { recursive: true, force: true });
    }
    // One page per reason: a fixed dead state never hides another.
    expect(new Set(keys).size).toBe(3);
  });

  it("a disconnect, a member removal or a shutdown raises no page", async () => {
    const h = harness();
    await connected(h);
    await h.sup.disconnect(U, BOT);
    await connected(h);
    await h.sup.removeMember(U);
    await connected(h);
    const done = h.sup.shutdown();
    await h.clock.advance(MINUTE);
    await done;
    current = null;
    await h.clock.advance(DISCORD_FAILURE_WINDOW_MS);
    expect(h.pages).toEqual([]);
    rmSync(h.stateRoot, { recursive: true, force: true });
  });

  it("tokenRefused: dead token_invalid, the child stops with no restart, one page; again, or a 4004 after it, raises no second", async () => {
    const h = harness();
    const child = await connected(h);
    child.emit({
      ev: "ready",
      user: { id: BOT, name: "Office Bot" },
      guildIds: [GUILD],
    });
    h.sup.tokenRefused(U, BOT);
    await until(() => child.exited, "the child stopped");
    const dead = {
      state: "dead",
      reason: "token_invalid",
      since: h.clock.now(),
    } as const;
    expect(h.sup.list(U)[0].status).toEqual(dead);
    expect(last(h.emits).bots[0].status).toEqual(dead);
    h.sup.tokenRefused(U, BOT);
    await h.clock.advance(DISCORD_FAILURE_WINDOW_MS);
    expect(h.childrenOf(TOKEN)).toHaveLength(1);
    expect(h.pages).toHaveLength(1);
    // The token stays: the member connects the bot again to heal it.
    expect(readBots(h.stateRoot, U)).toHaveLength(1);
  });

  it("a 4004 first and tokenRefused after it is one page too", async () => {
    const h = harness();
    const child = await connected(h);
    child.emit({ ev: "closed", code: GATEWAY_CLOSE.authenticationFailed });
    child.exit(1);
    await until(() => h.sup.list(U)[0].status.state === "dead", "dead");
    h.sup.tokenRefused(U, BOT);
    await h.clock.advance(MINUTE);
    expect(h.pages).toHaveLength(1);
  });

  it("tokenRefused for a bot that is not the member's, or no bot, does nothing and never throws", async () => {
    const h = harness();
    await connected(h);
    h.sup.tokenRefused(V, BOT);
    h.sup.tokenRefused(U, "1100000000000000099");
    await h.clock.advance(MINUTE);
    expect(h.pages).toEqual([]);
    expect(h.sup.list(U)[0].status.state).not.toBe("dead");
  });

  it("a pager that throws never escapes: the bot still goes dead and stops", async () => {
    const h = harness();
    const child = await connected(h);
    h.pagerThrows = true;
    h.sup.tokenRefused(U, BOT);
    await until(() => child.exited, "the child stopped");
    expect(h.sup.list(U)[0].status.state).toBe("dead");
    const done = h.sup.shutdown();
    await h.clock.advance(MINUTE);
    await done;
    rmSync(h.stateRoot, { recursive: true, force: true });
    const t = harness();
    t.pagerThrows = true;
    const c = await connected(t);
    c.emit({ ev: "closed", code: GATEWAY_CLOSE.disallowedIntents });
    c.exit(1);
    await until(() => t.sup.list(U)[0].status.state === "dead", "dead");
  });
});

describe("discord supervisor: redaction", () => {
  it("removes every stored token, raw, URL-encoded and base64, from a text and from the child's log lines", async () => {
    const h = harness();
    const child = await connected(h);
    const forms = [
      TOKEN,
      encodeURIComponent(TOKEN),
      Buffer.from(TOKEN).toString("base64"),
    ];
    expect(new Set(forms).size).toBe(3);
    for (const form of forms) {
      const out = h.sup.redact(`before ${form} after`);
      expect({ form, leaks: out.includes(form) }).toEqual({
        form,
        leaks: false,
      });
      expect(out.startsWith("before ")).toBe(true);
    }
    const lines: string[] = [];
    const log = spyOn(console, "log").mockImplementation((...a) => {
      lines.push(a.join(" "));
    });
    const warn = spyOn(console, "warn").mockImplementation((...a) => {
      lines.push(a.join(" "));
    });
    const error = spyOn(console, "error").mockImplementation((...a) => {
      lines.push(a.join(" "));
    });
    try {
      child.emit({ ev: "log", text: `gateway said ${TOKEN} and ${forms[2]}` });
      await settle();
    } finally {
      log.mockRestore();
      warn.mockRestore();
      error.mockRestore();
    }
    expect(lines.join("\n")).toContain("gateway said");
    for (const form of forms) expect(lines.join("\n")).not.toContain(form);
    // The token file is the only place the token is written.
    expect(
      readFileSync(join(discordMemberDir(h.stateRoot, U), "bots.json"), "utf8"),
    ).toContain(TOKEN);
  });
});

// Company sign-in paused the member (task ab6183d8).
describe("discord supervisor: a pause of the member", () => {
  const begins = (h: Harness) => {
    h.paused.add(U);
    h.sup.pause(U);
  };
  const ends = (h: Harness) => {
    h.paused.delete(U);
    h.sup.resume(U);
  };
  const alive = (h: Harness) => h.spawns.filter((s) => !s.child.exited).length;
  const online = async (h: Harness) => {
    const child = last(h.childrenOf(TOKEN));
    child.emit({
      ev: "ready",
      user: { id: BOT, name: "Office Bot" },
      guildIds: [GUILD],
    });
    await until(() => h.sup.view(U, BOT) !== null, "the view");
    return child;
  };

  it("ends the child and the view, and keeps the bot; its end starts one with the same token", async () => {
    const h = harness();
    await connected(h);
    const child = await online(h);
    const stored = readBots(h.stateRoot, U);
    begins(h);
    // At once, also while the child still ends and still speaks.
    expect(h.sup.view(U, BOT)).toBeNull();
    child.emit({ ev: "resumed" });
    expect(h.sup.list(U)[0].status.state).toBe("connecting");
    await h.clock.advance(20 * MINUTE);
    expect([alive(h), h.spawns.length]).toEqual([0, 1]);
    expect(h.sup.list(U).map((b) => b.id)).toEqual([BOT]);
    expect(readBots(h.stateRoot, U)).toEqual(stored);
    expect(h.hookCalls.filter((c) => c.startsWith("removed"))).toEqual([]);
    ends(h);
    await until(() => h.spawns.length === 2, "the new child");
    expect((await online(h)).token).toBe(TOKEN);
    expect(h.pages).toEqual([]);
  });

  type Call = "pause" | "resume";
  it.each<[Call[], number]>([
    [["resume"], 1],
    [["pause", "resume"], 1],
    [["pause", "resume", "pause"], 0],
    [["pause", "pause", "resume", "resume"], 1],
  ])(
    "%p while a child is slow to end: one child at most, then %p",
    async (calls, left) => {
      const h = harness();
      const child = await connected(h);
      // Only the kill ends it.
      child.send = (cmd) => void child.sent.push(cmd);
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

  it("a child that crashed before the pause is not started in it", async () => {
    const h = harness();
    const child = await connected(h);
    child.exit(1);
    begins(h);
    await h.clock.advance(20 * MINUTE);
    expect(h.spawns).toHaveLength(1);
    ends(h);
    await h.clock.advance(20 * MINUTE);
    expect([alive(h), h.spawns.length]).toEqual([1, 2]);
  });

  it("a start of the office in the pause starts no child, and its end does", async () => {
    const first = harness();
    await connected(first);
    await first.sup.shutdown();
    const h = harness(first.stateRoot);
    h.paused.add(U);
    await h.sup.boot();
    await h.clock.advance(20 * MINUTE);
    expect([h.spawns.length, h.sup.list(U).length]).toEqual([0, 1]);
    ends(h);
    await until(() => h.spawns.length === 1, "the child");
  });

  it("a connect that is allowed before the pause and checked in it changes nothing", async () => {
    const h = harness();
    const added = h.sup.connect(U, TOKEN);
    begins(h);
    expect(await added).toMatchObject({ ok: false, status: 409 });
    expect([readBots(h.stateRoot, U), h.spawns.length]).toEqual([[], 0]);
    ends(h);
    await connected(h);
    const stored = readBots(h.stateRoot, U);
    h.me.set("another-token", meOf(BOT));
    const changed = h.sup.connect(U, "another-token");
    begins(h);
    expect(await changed).toMatchObject({ ok: false, status: 409 });
    await h.clock.advance(MINUTE);
    expect([readBots(h.stateRoot, U), alive(h)]).toEqual([stored, 0]);
    // The bot still comes back.
    ends(h);
    await until(() => alive(h) === 1, "the child");
    // The pause begins while the connect waits for the old child to end.
    const child = last(h.childrenOf(TOKEN));
    child.send = (cmd) => void child.sent.push(cmd);
    const waits = h.sup.connect(U, "another-token");
    await until(() => child.sent.some((c) => c.op === "stop"), "the stop");
    begins(h);
    await h.clock.advance(MINUTE);
    expect(await waits).toMatchObject({ ok: false, status: 409 });
    expect([readBots(h.stateRoot, U), alive(h)]).toEqual([stored, 0]);
    ends(h);
    await until(() => alive(h) === 1, "the child");
    expect(last(h.spawns).child.token).toBe(TOKEN);
  });

  it("a connect that a pause refuses leaves the bot at work when the office never hears of the pause", async () => {
    const h = harness();
    const child = await connected(h);
    child.send = (cmd) => void child.sent.push(cmd);
    h.me.set("another-token", meOf(BOT));
    const changed = h.sup.connect(U, "another-token");
    await until(() => child.sent.some((c) => c.op === "stop"), "the stop");
    h.paused.add(U);
    child.exit(0);
    expect(await changed).toMatchObject({ ok: false, status: 409 });
    h.paused.delete(U);
    await h.clock.advance(MINUTE);
    expect(alive(h)).toBe(1);
    expect(last(h.spawns).child.token).toBe(TOKEN);
  });

  it("a dead bot raises no second page, and a bot disconnected in the pause stays away", async () => {
    const h = harness();
    await connected(h);
    h.sup.tokenRefused(U, BOT);
    await h.clock.advance(MINUTE);
    expect(h.pages).toHaveLength(1);
    begins(h);
    expect(h.sup.list(U)[0].status.state).toBe("dead");
    ends(h);
    await h.clock.advance(MINUTE);
    expect([h.pages.length, h.sup.list(U)[0].status.state]).toEqual([
      1,
      "dead",
    ]);
    begins(h);
    const spawned = h.spawns.length;
    expect(await h.sup.disconnect(U, BOT)).toBe(true);
    ends(h);
    await h.clock.advance(20 * MINUTE);
    expect([readBots(h.stateRoot, U), h.spawns.length]).toEqual([[], spawned]);
  });

  it("the end of a child for a pause is no failure, whatever their number", async () => {
    const h = harness();
    await connected(h);
    for (let i = 0; i <= DISCORD_MAX_FAILURES; i++) {
      begins(h);
      await h.clock.advance(1);
      ends(h);
      await h.clock.advance(1);
      expect([i, alive(h)]).toEqual([i, 1]);
    }
    expect([h.sup.list(U)[0].status.state, h.pages]).toEqual([
      "connecting",
      [],
    ]);
  });

  it("after it, a bot that kept failing is tried again, and one that needs the member is not", async () => {
    const h = harness();
    await connected(h);
    const state = () => h.sup.list(U)[0].status;
    while (state().state !== "dead") {
      last(h.spawns).child.exit(1);
      await h.clock.advance(
        DISCORD_BACKOFF_FIRST_MS * 2 ** DISCORD_MAX_FAILURES,
      );
    }
    begins(h);
    await h.clock.advance(20 * MINUTE);
    expect(alive(h)).toBe(0);
    ends(h);
    await until(() => alive(h) === 1, "the child");
    const child = last(h.spawns).child;
    child.emit({ ev: "closed", code: GATEWAY_CLOSE.disallowedIntents });
    child.exit(0);
    expect(state()).toEqual({ state: "dead", reason: "intent_off" });
    begins(h);
    ends(h);
    await h.clock.advance(20 * MINUTE);
    expect(alive(h)).toBe(0);
  });

  it("an office that stops in a pause waits for a slow child, and starts none", async () => {
    const h = harness();
    const child = await connected(h);
    child.send = (cmd) => void child.sent.push(cmd);
    begins(h);
    const stopped = h.sup.shutdown().then(() => child.exited);
    ends(h);
    await h.clock.advance(MINUTE);
    expect([await stopped, alive(h)]).toEqual([true, 0]);
  });
});
