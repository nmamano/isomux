// The rules of every secret request (secrets loop, B4): what the agent may ask,
// who may answer, that an open request is an ask that survives a restart, what the
// outcome line says, and that no answer, ask, event or line carries the value.

import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { SECRET_MIN_VALUE_LENGTH } from "../shared/secret-hosts.ts";
import type { AskEntry } from "../shared/types.ts";
import { SECRET_REQUESTS_OPEN_MAX } from "./secret-requests.ts";
import { msg } from "../shared/i18n/log-message.ts";
import {
  APP_ASK,
  ASK,
  captureConsole,
  code,
  DISCORD_ASK,
  EXCHANGE_ASK,
  expectNoValue,
  failure,
  GAME,
  GONE,
  MCP_ASK,
  opened,
  outcomes,
  setup,
  VALUE,
  VARIABLE_ASK,
  removeSetupRoots,
} from "./test-support/secret-requests-fixture.ts";
import { takePolicyEvents } from "./policy/policy-events.ts";
import {
  plantFactsInvalid,
  restorePlantedPolicies,
} from "./test-support/policy-plant.ts";

afterEach(removeSetupRoots);

describe("the agent's ask", () => {
  it("opens an ask for the manager with the proposed name, hosts, form and reason", () => {
    const { requests, asks } = setup();
    const requestId = opened(requests.open("a1", ASK));
    const [entry] = asks.listAll();
    expect(entry).toMatchObject({
      agentId: "a1",
      memberUserId: "u-alice",
      prompt: "To open the pull request.",
      secret: {
        requestId,
        scope: "personal",
        name: "GH_TOKEN",
        hosts: ["api.github.com"],
        form: { kind: "authorization" },
        reason: "To open the pull request.",
      },
    });
    expect(asks.listAll()).toHaveLength(1);
  });

  it("opens an office request for no one member, so every owner sees it", () => {
    const { requests, asks } = setup({ lone: null });
    opened(requests.open("lone", { ...ASK, scope: "office" }));
    const [entry] = asks.listAll();
    expect(entry.secret?.scope).toBe("office");
    expect("memberUserId" in entry).toBe(false);
  });

  it("refuses a second open request for the same secret, and allows it once the first settles", () => {
    const { requests } = setup();
    const first = opened(requests.open("a1", ASK));
    expect(code(requests.open("a1", ASK))).toBe("request_open");
    // Another name, or the office scope, is another secret.
    opened(requests.open("a1", { ...ASK, name: "OTHER_TOKEN" }));
    opened(requests.open("a1", { ...ASK, scope: "office" }));
    requests.decline("u-alice", "a1", first);
    opened(requests.open("a1", ASK));
  });

  // Task b0047638: a model key name is a name like any other.
  it("opens a request for a secret under a model key name", () => {
    const { requests } = setup();
    opened(requests.open("a1", { ...ASK, name: "OPENAI_API_KEY" }));
  });

  it("refuses what the store would refuse, before the member sees a form", () => {
    const { requests, asks, store } = setup({ a1: "u-alice", lone: null });
    const codeOf = (agentId: string, body: unknown) =>
      code(requests.open(agentId, body));
    expect(codeOf("a1", { ...ASK, hosts: ["api.anthropic.com"] })).toBe(
      "host_not_allowed",
    );
    expect(codeOf("a1", { ...ASK, name: "not a name" })).toBe("invalid_secret");
    expect(codeOf("a1", { ...ASK, name: "AKIAIOSFODNN7EXAMPLE" })).toBe(
      "invalid_secret",
    );
    expect(codeOf("a1", { ...ASK, reason: "" })).toBe("invalid_request");
    expect(codeOf("a1", { ...ASK, reason: `use ${VALUE}` })).toBe(
      "invalid_request",
    );
    expect(codeOf("a1", { ...ASK, value: VALUE })).toBe("invalid_request");
    expect(codeOf("a1", { ...ASK, scope: "team" })).toBe("invalid_request");
    expect(codeOf("nobody", ASK)).toBe("not_found");
    // An agent with no manager has no personal scope.
    expect(codeOf("lone", ASK)).toBe("no_member");
    expect(codeOf("lone", { ...ASK, scope: "office" })).toBe("ok");
    store.create(
      { kind: "user", userId: "u-alice" },
      { ...ASK, value: VALUE, form: { kind: "authorization" } },
    );
    expect(codeOf("a1", ASK)).toBe("secret_exists");
    expect(asks.listAll()).toHaveLength(1);
  });

  it("answers a full list with too_many_requests, whether its secret requests or all its asks", () => {
    const t = setup({ a1: "u-alice", a2: "u-alice" });
    for (let i = 0; i < SECRET_REQUESTS_OPEN_MAX; i++)
      opened(t.requests.open("a1", { ...ASK, name: `TOKEN_${i}` }));
    expect(code(t.requests.open("a1", { ...ASK, name: "ONE_MORE" }))).toBe(
      "too_many_requests",
    );
    // The ask store's own bound (500, task 7a1d93c4) counts the agent's
    // plain asks too.
    for (let i = 0; i < 499; i++)
      t.asks.create({ agentId: "a2", memberUserId: "u-alice", prompt: "Go?" });
    expect(t.asks.listForAgent("a2")).toHaveLength(499);
    expect(code(t.requests.open("a2", ASK))).toBe("ok");
    expect(code(t.requests.open("a2", { ...ASK, name: "ONE_MORE" }))).toBe(
      "too_many_requests",
    );
  });

  it("answers request_failed when the asks store is unavailable", async () => {
    const t = setup();
    // A file that cannot be read: the next boot's store refuses every call.
    mkdirSync(t.asksPath);
    const { requests } = t.boot();
    expect(code(requests.open("a1", ASK))).toBe("request_failed");
    expect(
      code(await requests.save("u-alice", "a1", "x", { value: VALUE })),
    ).toBe("request_failed");
    expect(code(requests.decline("u-alice", "a1", "x"))).toBe("request_failed");
  });
});

describe("the member's answer", () => {
  it("the manager saves with edited hosts; the outcome never carries the value", async () => {
    const t = setup();
    const requestId = opened(t.requests.open("a1", ASK));
    const { result, output } = await captureConsole(() =>
      t.requests.save("u-alice", "a1", requestId, {
        value: VALUE,
        hosts: ["api.github.com", "uploads.github.com"],
      }),
    );
    expect(result).toEqual({ ok: true, name: "GH_TOKEN" });
    const scope = { kind: "user", userId: "u-alice" } as const;
    expect(t.store.readSecretValues(scope, "GH_TOKEN")).toEqual({
      value: VALUE,
      hosts: ["api.github.com", "uploads.github.com"],
      form: { kind: "authorization" },
    });
    expect(t.changes()).toBe(1);
    expect(outcomes(t)).toEqual([["a1", requestId, "saved", "u-alice"]]);
    // The save closed the ask: an upsert and then a removal.
    expect(t.asks.listAll()).toEqual([]);
    expect(t.events.map((e) => e.kind)).toEqual(["upserted", "removed"]);
    // The value is in the secret store and nowhere else.
    expectNoValue(t, result, output, t.settled);
    // Settled: a second answer finds nothing.
    const again = await t.requests.save("u-alice", "a1", requestId, {
      value: VALUE,
    });
    expect(code(again)).toBe("not_found");
  });

  it("only the manager answers a personal request, and only an owner an office one", async () => {
    const t = setup();
    const personal = opened(t.requests.open("a1", ASK));
    const office = opened(
      t.requests.open("a1", { ...ASK, name: "OFFICE_TOKEN", scope: "office" }),
    );
    const codeOf = async (userId: string | null, requestId: string) =>
      code(await t.requests.save(userId, "a1", requestId, { value: VALUE }));
    expect(await codeOf("u-bob", personal)).toBe("forbidden");
    expect(await codeOf(null, personal)).toBe("forbidden");
    expect(await codeOf("u-owner", personal)).toBe("forbidden");
    expect(await codeOf("u-alice", office)).toBe("forbidden");
    expect(t.requests.decline("u-bob", "a1", personal).ok).toBe(false);
    // Another agent's path does not reach the request.
    const wrongAgent = await t.requests.save("u-alice", "a2", personal, {
      value: VALUE,
    });
    expect(code(wrongAgent)).toBe("not_found");
    expect(await codeOf("u-owner", office)).toBe("ok");
    expect(t.store.list({ kind: "office" }).map((s) => s.name)).toEqual([
      "OFFICE_TOKEN",
    ]);
    expect(t.store.list({ kind: "user", userId: "u-bob" })).toEqual([]);
  });

  it("a refused value keeps the request open, and says nothing of the value", async () => {
    const t = setup();
    const requestId = opened(t.requests.open("a1", ASK));
    const { result: bad, output } = await captureConsole(() =>
      t.requests.save("u-alice", "a1", requestId, { value: ` ${VALUE}` }),
    );
    expect(code(bad)).toBe("invalid_secret");
    const { result: neverListed, output: output2 } = await captureConsole(() =>
      t.requests.save("u-alice", "a1", requestId, {
        value: VALUE,
        hosts: ["api.openai.com"],
      }),
    );
    expect(code(neverListed)).toBe("host_not_allowed");
    expectNoValue(t, bad, neverListed, output, output2);
    const short = await t.requests.save("u-alice", "a1", requestId, {
      value: VALUE.slice(0, SECRET_MIN_VALUE_LENGTH - 1),
    });
    expect(short.ok ? null : short.detail).toEqual({
      field: "value",
      reason: "too_short",
    });
    expect(t.settled).toEqual([]);
    expect(t.asks.listAll()).toHaveLength(1);
    expect(
      (await t.requests.save("u-alice", "a1", requestId, { value: VALUE })).ok,
    ).toBe(true);
  });

  it("the manager declines; the outcome is settled, the ask closes and nothing is stored", async () => {
    const t = setup();
    const requestId = opened(t.requests.open("a1", ASK));
    expect(t.requests.decline("u-alice", "a1", requestId)).toEqual({
      ok: true,
      name: "GH_TOKEN",
    });
    expect(outcomes(t)).toEqual([["a1", requestId, "declined", "u-alice"]]);
    expect(t.asks.listAll()).toEqual([]);
    expect(t.store.list({ kind: "user", userId: "u-alice" })).toEqual([]);
    expect(t.changes()).toBe(0);
    const late = await t.requests.save("u-alice", "a1", requestId, {
      value: VALUE,
    });
    expect(code(late)).toBe("not_found");
  });

  it("a save closes the request before it waits on the proxy: nothing else answers it meanwhile", async () => {
    const t = setup();
    const requestId = opened(t.requests.open("a1", ASK));
    const [entry] = t.asks.listAll();
    const release = t.holdChanges();
    const saving = t.requests.save("u-alice", "a1", requestId, {
      value: VALUE,
    });
    // The save waits on the proxy push now; the agent hears nothing until it
    // lands, so its confirmation reaches the process that has the secret.
    expect(t.changes()).toBe(1);
    expect(t.settled).toEqual([]);
    expect(code(t.requests.decline("u-alice", "a1", requestId))).toBe(
      "not_found",
    );
    expect(t.asks.remove(entry.id, { outcome: "withdrawn" })).toBeNull();
    expect(
      code(await t.requests.save("u-alice", "a1", requestId, { value: VALUE })),
    ).toBe("not_found");
    release();
    expect(await saving).toEqual({ ok: true, name: "GH_TOKEN" });
    expect(outcomes(t)).toEqual([["a1", requestId, "saved", "u-alice"]]);
  });

  it("the agent's delete of the ask withdraws the request", async () => {
    const t = setup();
    const requestId = opened(t.requests.open("a1", ASK));
    const [entry] = t.asks.listAll();
    t.asks.remove(entry.id, { outcome: "withdrawn" });
    expect(
      code(await t.requests.save("u-alice", "a1", requestId, { value: VALUE })),
    ).toBe("not_found");
    expect(code(t.requests.decline("u-alice", "a1", requestId))).toBe(
      "not_found",
    );
    expect(t.store.list({ kind: "user", userId: "u-alice" })).toEqual([]);
  });
});

describe("a store that cannot write", () => {
  it("a save still settles: the secret exists", async () => {
    const t = setup();
    const requestId = opened(t.requests.open("a1", ASK));
    t.control.failWrites = true;
    const { result, output } = await captureConsole(() =>
      t.requests.save("u-alice", "a1", requestId, { value: VALUE }),
    );
    expect(result.ok).toBe(true);
    expect(outcomes(t)).toEqual([["a1", requestId, "saved", "u-alice"]]);
    // The ask stays until the store can write; a second save is refused.
    expect(t.asks.listAll()).toHaveLength(1);
    expect(output).not.toContain(VALUE);
    expect(
      code(await t.requests.save("u-alice", "a1", requestId, { value: VALUE })),
    ).toBe("secret_exists");
  });

  it("a decline fails with nothing settled, and the ask stays", () => {
    const t = setup();
    const requestId = opened(t.requests.open("a1", ASK));
    t.control.failWrites = true;
    expect(code(t.requests.decline("u-alice", "a1", requestId))).toBe(
      "request_failed",
    );
    expect(t.settled).toEqual([]);
    expect(t.asks.listAll()).toHaveLength(1);
  });
});

// One rule for every kind of request: each row opens one, and says what its
// answer writes, in the only place it writes to.
describe("a request of each kind", () => {
  const alice = { kind: "user", userId: "u-alice" } as const;
  const carol = { kind: "user", userId: "u-carol" } as const;
  const office = { kind: "office" } as const;
  const BOT = {
    id: "1100000000000000001",
    name: "Helper Bot",
    addedAt: 1,
    status: { state: "connecting" },
  } as const;
  // Every place an answer can write to: secrets, variables, MCP servers and
  // Discord bots.
  const places = (t: ReturnType<typeof setup>) => ({
    secrets: [alice, carol, office].flatMap((scope) =>
      t.store
        .list(scope)
        .map((s) => [
          scope.kind === "user" ? scope.userId : "office",
          s.name,
          s.apps ?? [],
          t.store.readSecretValues(scope, s.name)?.value,
        ]),
    ),
    variables: { office: t.env.office, ...t.env.users },
    servers: [alice, office].flatMap((scope) =>
      t.servers.list(scope).map((s) => [scope.kind, s.name, s.url, s.secret]),
    ),
    bots: t.discord.calls,
  });
  const NOWHERE = {
    secrets: [],
    variables: { office: {} },
    servers: [],
    bots: [],
  };
  // Alice manages a1, and Carol a3 and the app.
  const twoManagers = () => {
    const t = setup(
      { a1: "u-alice", a3: "u-carol" },
      { "game-video": { ...GAME } },
    );
    t.discord.connect = async () => ({ ok: true, bot: BOT });
    return t;
  };

  const saves: {
    kind: string;
    ask: object;
    by?: string;
    refused?: string;
    body?: object;
    writes: object;
  }[] = [
    {
      kind: "secret",
      ask: ASK,
      writes: { secrets: [["u-alice", "GH_TOKEN", [], VALUE]] },
    },
    {
      kind: "secret for an app, in its owner's secrets",
      ask: { ...APP_ASK, member: "Nil" },
      by: "u-owner",
      writes: { secrets: [["u-carol", APP_ASK.name, ["game-video"], VALUE]] },
    },
    {
      kind: "secret for an app, in the office's, for one named owner",
      ask: { ...APP_ASK, scope: "office", member: "Nil" },
      by: "u-owner",
      refused: "u-owner2",
      writes: { secrets: [["office", APP_ASK.name, ["game-video"], VALUE]] },
    },
    {
      kind: "variable",
      ask: VARIABLE_ASK,
      writes: {
        variables: { office: {}, "u-alice": { OPENAI_API_KEY: VALUE } },
      },
    },
    {
      kind: "MCP server",
      ask: { ...MCP_ASK, url: undefined },
      body: { url: MCP_ASK.url, secret: null },
      writes: { servers: [["user", "docs", MCP_ASK.url, null]] },
    },
    {
      kind: "Discord bot",
      ask: DISCORD_ASK,
      writes: { bots: [["u-alice", VALUE]] },
    },
  ];
  for (const { kind, ask, by = "u-alice", refused, body, writes } of saves)
    it(`stays open through a restart, and the next boot's save settles it once: ${kind}`, async () => {
      const t = twoManagers();
      const requestId = opened(t.requests.open("a1", ask));
      const next = t.boot();
      // Loaded, not set aside.
      expect(next.asks.listAll().map((e) => e.secret?.requestId)).toEqual([
        requestId,
      ]);
      const save = (userId: string) =>
        next.requests.save(userId, "a1", requestId, body ?? { value: VALUE });
      if (refused) expect(failure(await save(refused))).toBe("403 forbidden");
      const saved = await save(by);
      expect(failure(saved)).toBe("ok");
      expect(places(t)).toEqual({ ...NOWHERE, ...writes });
      expect(outcomes(t)).toEqual([["a1", requestId, "saved", by]]);
      expect(next.asks.listAll()).toEqual([]);
      expectNoValue({ ...t, asks: next.asks }, saved);
    });

  for (const [kind, agentId, userId, ask] of [
    ["secret", "a1", "u-alice", ASK],
    ["secret for an app", "a3", "u-carol", APP_ASK],
    ["variable", "a1", "u-alice", VARIABLE_ASK],
    ["MCP server", "a1", "u-alice", MCP_ASK],
  ] as const)
    it(`a decline names it to the agent, closes the ask and writes nothing: ${kind}`, () => {
      const t = twoManagers();
      const requestId = opened(t.requests.open(agentId, ask));
      expect(t.requests.decline(userId, agentId, requestId)).toEqual({
        ok: true,
        name: ask.name,
      });
      expect(t.settled.map((s) => [s.requestId, s.outcome, s.line])).toEqual([
        [
          requestId,
          "declined",
          msg("systemEntries.secretRequest.declined", { name: ask.name }),
        ],
      ]);
      expect([places(t), t.pushes, t.asks.listAll()]).toEqual([
        NOWHERE,
        [],
        [],
      ]);
    });
});

// What the chat and the agent are told (task 9019f2f8): one line that says
// what happened - the secret, and the app or the secrets it went to - and
// nothing on how to use it.
describe("the outcome line", () => {
  it("names the member whose secrets hold a saved value, not who answered; the office's secrets; or the app, whichever secrets hold it", async () => {
    const t = setup({ a1: "u-alice", a3: "u-carol" }, { "game-video": GAME });
    // [agent, request, who saves it, line]
    const cases = [
      [
        "a1",
        ASK,
        "u-alice",
        msg("systemEntries.secretRequest.savedPersonal", {
          name: "GH_TOKEN",
          member: "Alice",
        }),
      ],
      [
        "a1",
        { ...ASK, name: "BY_NIL", member: "Nil" },
        "u-owner",
        msg("systemEntries.secretRequest.savedPersonal", {
          name: "BY_NIL",
          member: "Alice",
        }),
      ],
      [
        "a1",
        { ...ASK, scope: "office" },
        "u-owner",
        msg("systemEntries.secretRequest.savedOffice", { name: "GH_TOKEN" }),
      ],
      [
        "a3",
        APP_ASK,
        "u-carol",
        msg("systemEntries.secretRequest.savedForApp", {
          name: "YOUTUBE_CLIENT_SECRET",
          app: "game-video",
        }),
      ],
      [
        "a3",
        { ...APP_ASK, name: "OFFICE_ONE", scope: "office" },
        "u-owner",
        msg("systemEntries.secretRequest.savedForApp", {
          name: "OFFICE_ONE",
          app: "game-video",
        }),
      ],
    ] as const;
    for (const [agentId, ask, userId] of cases) {
      const requestId = opened(t.requests.open(agentId, ask));
      const saved = await t.requests.save(userId, agentId, requestId, {
        value: VALUE,
      });
      expect([ask.name, failure(saved)]).toEqual([ask.name, "ok"]);
    }
    expect(t.settled.map((s) => [s.line, s.answeredBy])).toEqual(
      cases.map(([, , userId, line]) => [line, userId]),
    );
  });

  // Task 321e7b8e: a value saved into a removed member's secrets would come
  // back with them at a restore, set by someone else.
  it("a personal save into the secrets of a removed member is refused, and the request stays open for them", async () => {
    const t = setup({ a9: GONE });
    // Opened while the member was live, addressed to an owner: the value
    // goes to the member's secrets, and the owner may answer.
    const requestId = opened(t.requests.open("a9", { ...ASK, member: "Nil" }));
    const saved = await t.requests.save("u-owner", "a9", requestId, {
      value: VALUE,
    });
    expect(failure(saved)).toBe("409 member_removed");
    expect(t.store.list({ kind: "user", userId: GONE })).toEqual([]);
    expect(t.settled).toEqual([]);
    expect(t.asks.listAll().map((e) => e.secret?.requestId)).toEqual([
      requestId,
    ]);
  });
});

// A request of a kind this server does not know, written by a later release
// before a rollback (task c71cb60f): the asks file still loads, the request
// cannot be saved here, and the member can still decline it.
describe("a request of a later kind", () => {
  it("loads with the other asks; its save is request_unsupported and leaves it open; a decline settles it", async () => {
    const t = setup();
    const requestId = opened(
      t.requests.open("a1", {
        kind: "variable",
        name: "FUTURE_SETTING",
        reason: "A later release asked for it.",
      }),
    );
    const plain = t.asks.create({
      agentId: "a1",
      memberUserId: "u-alice",
      prompt: "Go?",
    });
    if (!plain.ok) throw new Error("plain ask refused");
    // A later release wrote the same request with a kind this one lacks.
    const file = JSON.parse(readFileSync(t.asksPath, "utf-8")) as AskEntry[];
    const future = file.map((e) =>
      e.secret ? { ...e, secret: { ...e.secret, kind: "later-kind" } } : e,
    );
    writeFileSync(t.asksPath, JSON.stringify(future, null, 2));
    const next = t.boot();
    // The whole file loaded: both asks, the later kind as written.
    expect(
      next.asks
        .listAll()
        .map((e) => [e.prompt, e.secret?.kind ?? null])
        .sort(),
    ).toEqual([
      ["A later release asked for it.", "later-kind"],
      ["Go?", null],
    ]);
    expect(
      failure(
        await next.requests.save("u-alice", "a1", requestId, { value: VALUE }),
      ),
    ).toBe("409 request_unsupported");
    expect([
      t.env.users,
      t.store.list({ kind: "user", userId: "u-alice" }),
    ]).toEqual([{}, []]);
    expect([t.pushes, t.settled]).toEqual([[], []]);
    expect(next.asks.listAll()).toHaveLength(2);
    expect(next.requests.decline("u-alice", "a1", requestId)).toEqual({
      ok: true,
      name: "FUTURE_SETTING",
    });
    expect(t.settled.map((s) => [s.outcome, s.line])).toEqual([
      [
        "declined",
        msg("systemEntries.secretRequest.declined", { name: "FUTURE_SETTING" }),
      ],
    ]);
    expect(next.asks.listAll().map((e) => e.prompt)).toEqual(["Go?"]);
  });
});

// Task 321e7b8e: a restored member's secret has its name and no value. An
// agent's request for it is how the member gives it one.
describe("a request for a secret that has no value", () => {
  function restored() {
    const t = setup();
    t.store.importShapes("u-alice", [
      {
        name: "GH_TOKEN",
        hosts: ["api.github.com"],
        form: { kind: "authorization" },
        createdAt: 1_000,
        updatedAt: 1_000,
      },
    ]);
    return t;
  }
  const scope = { kind: "user", userId: "u-alice" } as const;

  it("opens, and the manager's save gives the secret its value; then a new request is refused", async () => {
    const t = restored();
    const requestId = opened(t.requests.open("a1", ASK));
    const { result, output } = await captureConsole(() =>
      t.requests.save("u-alice", "a1", requestId, { value: VALUE }),
    );
    expect(result).toEqual({ ok: true, name: "GH_TOKEN" });
    expect(t.store.readSecretValues(scope, "GH_TOKEN")?.value).toBe(VALUE);
    expect(t.store.list(scope)).toHaveLength(1);
    expect(t.store.list(scope)[0]?.needsValue).toBeUndefined();
    expect(outcomes(t)).toEqual([["a1", requestId, "saved", "u-alice"]]);
    expect(output).not.toContain(VALUE);
    // With a value, it exists as any other.
    expect(code(t.requests.open("a1", ASK))).toBe("secret_exists");
  });
});

// The page where the member gets the value (task 0355f4b7): an https URL the
// card draws as a button next to the masked field. It is the request's own
// field, never the ask's link, which an older server refuses on a secret
// request and would set the asks file aside for.
describe("a link to the page where the member gets the value", () => {
  const LINK = "https://GitHub.com/settings/tokens/new?scopes=repo";
  const BODIES = {
    secret: ASK,
    variable: VARIABLE_ASK,
    "mcp-server": MCP_ASK,
    "discord-bot": DISCORD_ASK,
  };

  it("is kept in the request as sent, for every kind, never on the ask, and through a restart", () => {
    const t = setup();
    for (const body of Object.values(BODIES))
      opened(t.requests.open("a1", { ...body, link: LINK }));
    const shapes = (entries: AskEntry[]) =>
      entries.map((e) => ({
        kind: e.secret?.kind ?? "secret",
        askLink: "link" in e,
        link: e.secret?.link,
      }));
    const expected = Object.keys(BODIES).map((kind) => ({
      kind,
      askLink: false,
      link: LINK,
    }));
    expect(shapes(t.asks.listAll())).toEqual(expected);
    expect(shapes(JSON.parse(readFileSync(t.asksPath, "utf-8")))).toEqual(
      expected,
    );
    expect(shapes(t.boot().asks.listAll())).toEqual(expected);
  });

  it("refuses a link that is not an https page, or that holds a credential, and opens nothing", () => {
    const t = setup();
    for (const [kind, body] of Object.entries(BODIES))
      for (const link of [
        "http://github.com/settings/tokens/new",
        "javascript:alert(1)",
        "/integrations/secrets",
        "https://user:pass@github.com/",
        "",
        42,
        null,
        `https://github.com/settings/tokens/new?token=${VALUE}`,
      ])
        expect({
          kind,
          link,
          result: failure(t.requests.open("a1", { ...body, link })),
        }).toEqual({ kind, link, result: "400 invalid_request" });
    expect(t.asks.listAll()).toEqual([]);
    // The same bodies open without a link: the link alone was refused.
    for (const body of Object.values(BODIES))
      opened(t.requests.open("a1", body));
    expect(t.asks.listAll().every((e) => e.secret?.link === undefined)).toBe(
      true,
    );
  });
});

// Task 124eb47e: an agent may propose a token exchange, as it proposes
// hosts. The member sees it in the form and saves it, or changes it there.
describe("a request with a token exchange", () => {
  const ALICE = { kind: "user", userId: "u-alice" } as const;

  it("refuses at open an exchange the store would refuse", () => {
    const { requests } = setup();
    expect(
      requests.open("a1", { ...EXCHANGE_ASK, hosts: ["other.example.com"] }),
    ).toEqual(
      expect.objectContaining({
        ok: false,
        code: "invalid_secret",
        detail: { field: "exchange", reason: "host" },
      }),
    );
    const { exchange, ...noExchange } = EXCHANGE_ASK;
    void exchange;
    expect(requests.open("a1", noExchange)).toEqual(
      expect.objectContaining({
        ok: false,
        code: "invalid_secret",
        detail: expect.objectContaining({ field: "form" }),
      }),
    );
  });

  it("the member saves it as proposed, or with the exchange changed in the form", async () => {
    const t = setup();
    const first = opened(t.requests.open("a1", EXCHANGE_ASK));
    expect(
      await t.requests.save("u-alice", "a1", first, { value: VALUE }),
    ).toEqual({ ok: true, name: "WECOM_APP" });
    expect(t.store.readSecretValues(ALICE, "WECOM_APP")).toEqual({
      value: VALUE,
      hosts: ["qyapi.example.com"],
      form: { kind: "query", param: "access_token" },
      exchange: EXCHANGE_ASK.exchange,
    });

    const second = opened(
      t.requests.open("a1", { ...EXCHANGE_ASK, name: "WECOM_OTHER" }),
    );
    const edited = { ...EXCHANGE_ASK.exchange, id: "fake-corp-id-2" };
    expect(
      await t.requests.save("u-alice", "a1", second, {
        value: VALUE,
        exchange: edited,
      }),
    ).toEqual({ ok: true, name: "WECOM_OTHER" });
    expect(t.store.readSecretValues(ALICE, "WECOM_OTHER")?.exchange).toEqual(
      edited,
    );
  });
});

// Task 00d83732 slice 18: the policy core decides who answers (ask.see) and
// whom a request may name (ask.name use "secret"). A failure of the rules is
// a 500 with its code, never a refusal that lies and never an allow.
describe("a failure of the policy core", () => {
  afterEach(restorePlantedPolicies);

  // MUTANT: answerable reads the failure as a refusal (403) or as an allow
  // (the value is saved) (each dies on the list).
  it("at the answer: a save and a decline answer 500 with the code; nothing is stored and the request stays open", async () => {
    const t = setup();
    const requestId = opened(t.requests.open("a1", ASK));
    plantFactsInvalid("ask-facts-invalid");
    const results = [
      await t.requests.save("u-alice", "a1", requestId, { value: VALUE }),
      t.requests.decline("u-alice", "a1", requestId),
    ];
    expect(results.map(failure)).toEqual([
      "500 policy_facts_invalid",
      "500 policy_facts_invalid",
    ]);
    expect(t.store.list({ kind: "user", userId: "u-alice" })).toEqual([]);
    expect(t.asks.listAll()).toHaveLength(1);
    expect(outcomes(t)).toEqual([]);
    takePolicyEvents();
  });

  // MUTANT: the open reads the failure as member_not_allowed (403) or as an
  // allow (a request opens) (each dies on the list).
  it("at the open: whom the request names answers 500 with the code, named or not; no request opens", () => {
    const t = setup();
    plantFactsInvalid("name-facts-invalid", "secret");
    const results = [
      t.requests.open("a1", ASK),
      t.requests.open("a1", { ...ASK, name: "OTHER", member: "Bob" }),
      t.requests.open("a1", { ...ASK, name: "OFFICE", scope: "office" }),
    ];
    expect(results.map(failure)).toEqual([
      "500 policy_facts_invalid",
      "500 policy_facts_invalid",
      "500 policy_facts_invalid",
    ]);
    expect(t.asks.listAll()).toEqual([]);
    takePolicyEvents();
  });
});
