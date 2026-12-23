// A request for a Discord bot: the save connects it, and the token goes nowhere
// else.

import { describe, expect, it, afterEach } from "bun:test";
import { readFileSync } from "node:fs";
import type { AskEntry } from "../shared/types.ts";
import { msg } from "../shared/i18n/log-message.ts";
import type { DiscordConnectResult } from "./discord/supervisor.ts";
import {
  ASK,
  captureConsole,
  code,
  DISCORD_ASK,
  expectNoValue,
  failure,
  MCP_ASK,
  opened,
  outcomes,
  setup,
  VALUE,
  VARIABLE_ASK,
  removeSetupRoots,
} from "./test-support/secret-requests-fixture.ts";

afterEach(removeSetupRoots);

// A Discord bot for the agent's manager (task c92d60f4): the member types
// the bot token in the ask, the save connects the bot (supervisor.connect),
// and the agent hears the bot's name. The token goes to the connect and
// nowhere else; nothing lands in the secrets, variables or MCP servers.
describe("a Discord bot request", () => {
  const BOT = {
    id: "1100000000000000001",
    name: "Helper Bot",
    addedAt: 1,
    status: { state: "connecting" },
  } as const;
  const connects = (t: ReturnType<typeof setup>) => {
    t.discord.connect = async () => ({ ok: true, bot: BOT });
  };
  const alice = { kind: "user", userId: "u-alice" } as const;
  const office = { kind: "office" } as const;
  // What a value request could write besides the bot: nothing.
  const written = (t: ReturnType<typeof setup>) => [
    t.env.users,
    t.env.office,
    t.store.list(alice),
    t.store.list(office),
    t.servers.list(alice),
    t.servers.list(office),
  ];
  const nothing = [{}, {}, [], [], [], []];
  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }
  // Until the save has called the connect: the save may await before it.
  async function connecting(t: ReturnType<typeof setup>, calls: number) {
    for (let i = 0; i < 50 && t.discord.calls.length < calls; i++)
      await Promise.resolve();
    expect(t.discord.calls).toHaveLength(calls);
  }

  it("opens an ask for the manager under a fixed name; on disk it keeps what an older server's load check needs", () => {
    const t = setup();
    const requestId = opened(t.requests.open("a1", DISCORD_ASK));
    expect(t.asks.listAll()).toEqual([
      expect.objectContaining({
        agentId: "a1",
        memberUserId: "u-alice",
        prompt: DISCORD_ASK.reason,
        secret: expect.objectContaining({
          requestId,
          kind: "discord-bot",
          scope: "personal",
          name: "Discord bot",
          ownerUserId: "u-alice",
          reason: DISCORD_ASK.reason,
        }),
      }),
    ]);
    const [stored] = JSON.parse(readFileSync(t.asksPath, "utf-8"));
    expect(stored.secret).toMatchObject({
      hosts: [],
      form: { kind: "authorization" },
    });
    expect(t.discord.calls).toEqual([]);
  });

  it("takes only a kind and a reason, and only from an agent with a manager", () => {
    const t = setup({ a1: "u-alice", lone: null });
    for (const extra of [
      { name: "MY_BOT" },
      { scope: "personal" },
      { scope: "office" },
      { member: "Bob" },
      { hosts: [] },
      { form: { kind: "authorization" } },
      { app: "bot" },
      { url: "https://discord.com" },
      { value: VALUE },
    ])
      expect({
        extra,
        result: failure(t.requests.open("a1", { ...DISCORD_ASK, ...extra })),
      }).toEqual({ extra, result: "400 invalid_request" });
    expect(failure(t.requests.open("a1", { kind: "discord-bot" }))).toBe(
      "400 invalid_request",
    );
    expect(failure(t.requests.open("a1", { ...DISCORD_ASK, reason: "" }))).toBe(
      "400 invalid_request",
    );
    // Personal to the manager: an agent with none cannot ask.
    expect(failure(t.requests.open("lone", DISCORD_ASK))).toBe(
      "409 no_manager",
    );
    expect(t.asks.listAll()).toEqual([]);
    // Enabling: the bare request opens.
    opened(t.requests.open("a1", DISCORD_ASK));
  });

  it("one open request per member, whichever of their agents asks", () => {
    const t = setup({ a1: "u-alice", a2: "u-alice", b1: "u-bob" });
    const requestId = opened(t.requests.open("a1", DISCORD_ASK));
    expect(failure(t.requests.open("a1", DISCORD_ASK))).toBe(
      "409 request_open",
    );
    expect(failure(t.requests.open("a2", DISCORD_ASK))).toBe(
      "409 request_open",
    );
    // Another member's agent has its own.
    opened(t.requests.open("b1", DISCORD_ASK));
    expect(t.asks.listAll().map((e) => e.memberUserId)).toEqual([
      "u-alice",
      "u-bob",
    ]);
    expect(t.requests.decline("u-alice", "a1", requestId).ok).toBe(true);
    opened(t.requests.open("a2", DISCORD_ASK));
  });

  it("only the manager answers; the save connects the bot with the typed token, closes the ask and names the bot to the agent; the token is nowhere else", async () => {
    const t = setup();
    connects(t);
    const requestId = opened(t.requests.open("a1", DISCORD_ASK));
    // An office owner who is not the manager, another member, no one.
    for (const userId of ["u-owner", "u-bob", null])
      expect({
        userId,
        result: code(
          await t.requests.save(userId, "a1", requestId, { value: VALUE }),
        ),
      }).toEqual({ userId, result: "forbidden" });
    expect(t.requests.decline("u-owner", "a1", requestId).ok).toBe(false);
    expect(t.discord.calls).toEqual([]);

    const { result, output } = await captureConsole(() =>
      t.requests.save("u-alice", "a1", requestId, { value: VALUE }),
    );
    expect(result.ok).toBe(true);
    expect(t.discord.calls).toEqual([["u-alice", VALUE]]);
    expect(t.asks.listAll()).toEqual([]);
    expect(t.events.map((e) => e.kind)).toEqual(["upserted", "removed"]);
    expect(t.settled).toEqual([
      {
        agentId: "a1",
        requestId,
        outcome: "saved",
        line: msg("systemEntries.secretRequest.discordBotConnected", {
          bot: "Helper Bot",
          member: "Alice",
        }),
        answeredBy: "u-alice",
      },
    ]);
    expect(written(t)).toEqual(nothing);
    expectNoValue(t, result, output, t.settled);
    expect(
      code(await t.requests.save("u-alice", "a1", requestId, { value: VALUE })),
    ).toBe("not_found");
    expect(t.discord.calls).toHaveLength(1);
  });

  it("a body with anything but the token is refused before Discord is called, and the request stays", async () => {
    const t = setup();
    connects(t);
    const requestId = opened(t.requests.open("a1", DISCORD_ASK));
    for (const body of [
      {},
      { value: 5 },
      { value: VALUE, hosts: [] },
      { value: VALUE, form: { kind: "authorization" } },
      { value: VALUE, name: "MY_BOT" },
    ])
      expect({
        body,
        result: failure(
          await t.requests.save("u-alice", "a1", requestId, body),
        ),
      }).toEqual({ body, result: "400 invalid_request" });
    expect([t.discord.calls, t.settled]).toEqual([[], []]);
    expect(t.asks.listAll()).toHaveLength(1);
    expect(written(t)).toEqual(nothing);
  });

  it("a connect Discord refuses answers its status and code and keeps the request open; the member types again and it connects", async () => {
    const t = setup();
    const requestId = opened(t.requests.open("a1", DISCORD_ASK));
    for (const [status, refusal] of [
      [400, "token_refused"],
      [400, "not_a_bot"],
      [400, "check_failed"],
      [409, "bot_taken"],
    ] as const) {
      t.discord.connect = async () => ({
        ok: false,
        status,
        code: refusal,
        error: "refused",
      });
      const { result, output } = await captureConsole(() =>
        t.requests.save("u-alice", "a1", requestId, { value: VALUE }),
      );
      expect(failure(result)).toBe(`${status} ${refusal}`);
      expectNoValue(t, result, output);
    }
    expect(t.settled).toEqual([]);
    expect(t.asks.listAll()).toHaveLength(1);
    connects(t);
    expect(
      (await t.requests.save("u-alice", "a1", requestId, { value: VALUE })).ok,
    ).toBe(true);
    expect(outcomes(t)).toEqual([["a1", requestId, "saved", "u-alice"]]);
    expect(t.discord.calls).toHaveLength(5);
    expect(written(t)).toEqual(nothing);
  });

  it("a connect that throws answers check_failed, keeps the request open and frees it for the next save", async () => {
    const t = setup();
    const requestId = opened(t.requests.open("a1", DISCORD_ASK));
    t.discord.connect = async () => {
      throw new Error(`socket hang up for ${VALUE}`);
    };
    const { result, output } = await captureConsole(() =>
      t.requests.save("u-alice", "a1", requestId, { value: VALUE }),
    );
    expect(code(result)).toBe("check_failed");
    expectNoValue(t, result, output);
    expect([t.settled, t.asks.listAll().length]).toEqual([[], 1]);
    connects(t);
    expect(
      (await t.requests.save("u-alice", "a1", requestId, { value: VALUE })).ok,
    ).toBe(true);
    expect(outcomes(t)).toEqual([["a1", requestId, "saved", "u-alice"]]);
  });

  it("while the connect runs, a second save and a decline are request_busy; the first save settles once", async () => {
    const t = setup();
    const requestId = opened(t.requests.open("a1", DISCORD_ASK));
    const pending = deferred<DiscordConnectResult>();
    t.discord.connect = () => pending.promise;
    const saving = t.requests.save("u-alice", "a1", requestId, {
      value: VALUE,
    });
    await connecting(t, 1);
    // A save that reached the connect would wait on it: it must not.
    const again = t.requests.save("u-alice", "a1", requestId, {
      value: VALUE,
    });
    const answer = await Promise.race([
      again.then(failure),
      new Promise((resolve) => setTimeout(() => resolve("still waiting"), 0)),
    ]);
    expect(answer).toBe("409 request_busy");
    expect(failure(t.requests.decline("u-alice", "a1", requestId))).toBe(
      "409 request_busy",
    );
    expect([t.discord.calls.length, t.asks.listAll().length]).toEqual([1, 1]);
    pending.resolve({ ok: true, bot: BOT });
    expect((await saving).ok).toBe(true);
    expect(outcomes(t)).toEqual([["a1", requestId, "saved", "u-alice"]]);
    expect(t.asks.listAll()).toEqual([]);

    // A refused connect frees the request too: the next save is not busy.
    const second = opened(t.requests.open("a1", DISCORD_ASK));
    const refused = deferred<DiscordConnectResult>();
    t.discord.connect = () => refused.promise;
    const first = t.requests.save("u-alice", "a1", second, { value: VALUE });
    await connecting(t, 2);
    refused.resolve({
      ok: false,
      status: 400,
      code: "token_refused",
      error: "refused",
    });
    expect(failure(await first)).toBe("400 token_refused");
    expect(t.requests.decline("u-alice", "a1", second).ok).toBe(true);
  });

  it("the agent withdraws its ask while the connect runs: the bot stays connected, the save succeeds and the agent hears of it", async () => {
    const t = setup();
    const requestId = opened(t.requests.open("a1", DISCORD_ASK));
    const [entry] = t.asks.listAll();
    const pending = deferred<DiscordConnectResult>();
    t.discord.connect = () => pending.promise;
    const saving = t.requests.save("u-alice", "a1", requestId, {
      value: VALUE,
    });
    await connecting(t, 1);
    expect(t.asks.remove(entry.id, { outcome: "withdrawn" })).not.toBeNull();
    pending.resolve({ ok: true, bot: BOT });
    expect((await saving).ok).toBe(true);
    expect(outcomes(t)).toEqual([["a1", requestId, "saved", "u-alice"]]);
    expect(t.asks.listAll()).toEqual([]);

    // Withdrawn, then refused: the member hears the refusal; nothing throws.
    const next = opened(t.requests.open("a1", DISCORD_ASK));
    const [nextEntry] = t.asks.listAll();
    const refused = deferred<DiscordConnectResult>();
    t.discord.connect = () => refused.promise;
    const failing = t.requests.save("u-alice", "a1", next, { value: VALUE });
    await connecting(t, 2);
    expect(
      t.asks.remove(nextEntry.id, { outcome: "withdrawn" }),
    ).not.toBeNull();
    refused.resolve({
      ok: false,
      status: 400,
      code: "token_refused",
      error: "refused",
    });
    expect(failure(await failing)).toBe("400 token_refused");
    expect(t.settled).toHaveLength(1);
    // Nothing is left busy: the agent can ask again.
    opened(t.requests.open("a1", DISCORD_ASK));
  });

  // The application the agent made in the member's browser (task f242899f):
  // the card links its Bot page and its invite.
  it("keeps the application id the agent sends, on the ask, on disk and through a restart; a request without one has none", () => {
    const t = setup({ a1: "u-alice", b1: "u-bob" });
    const ID = "1100000000000000002";
    const withId = opened(
      t.requests.open("a1", { ...DISCORD_ASK, applicationId: ID }),
    );
    const without = opened(t.requests.open("b1", DISCORD_ASK));
    const ids = (entries: AskEntry[]) =>
      entries.map((e) => [
        e.secret?.requestId,
        e.secret?.kind === "discord-bot"
          ? e.secret.applicationId
          : "wrong kind",
        e.secret !== undefined && "applicationId" in e.secret,
      ]);
    const expected = [
      [withId, ID, true],
      [without, undefined, false],
    ];
    expect(ids(t.asks.listAll())).toEqual(expected);
    expect(ids(JSON.parse(readFileSync(t.asksPath, "utf-8")))).toEqual(
      expected,
    );
    expect(ids(t.boot().asks.listAll())).toEqual(expected);
  });

  it("refuses an application id that is not a Discord id, and an application id on any other kind, and opens nothing", () => {
    const t = setup({ a1: "u-alice", b1: "u-bob" });
    for (const applicationId of [
      2 ** 60, // a number, not a string
      "",
      "1234567890123456", // 16 digits
      "123456789012345678901", // 21 digits
      "11000000000000000x2",
      " 1100000000000000002",
      "1100000000000000002\n",
      "-110000000000000002",
      null,
    ])
      expect({
        applicationId,
        result: failure(
          t.requests.open("a1", { ...DISCORD_ASK, applicationId }),
        ),
      }).toEqual({ applicationId, result: "400 invalid_request" });
    for (const [kind, body] of [
      ["secret", ASK],
      ["variable", VARIABLE_ASK],
      ["mcp-server", MCP_ASK],
    ] as const)
      expect({
        kind,
        result: failure(
          t.requests.open("a1", {
            ...body,
            applicationId: "1100000000000000002",
          }),
        ),
      }).toEqual({ kind, result: "400 invalid_request" });
    expect(t.asks.listAll()).toEqual([]);
    // The bounds: 17 and 20 digits open.
    opened(
      t.requests.open("a1", { ...DISCORD_ASK, applicationId: "1".repeat(17) }),
    );
    opened(
      t.requests.open("b1", { ...DISCORD_ASK, applicationId: "1".repeat(20) }),
    );
  });
});
