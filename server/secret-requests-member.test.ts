// A request to another member (task 8956535e): the agent names the member
// who holds the value. That member types it, or copies one of their own
// saved secrets or variables (copyFrom), and it goes into the secrets or
// variables of the agent's manager. Only for the manager's personal secrets
// and variables; the named member answers only while the request's owner
// still manages the agent.

import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import { askVisibleTo, type AskAudienceDeps } from "./ask-audience.ts";
import {
  ASK,
  failure,
  opened,
  outcomes,
  removeSetupRoots,
  setup,
  VALUE,
} from "./test-support/secret-requests-fixture.ts";
import { takePolicyEvents } from "./policy/policy-events.ts";
import {
  plantFactsInvalid,
  restorePlantedPolicies,
} from "./test-support/policy-plant.ts";

afterEach(removeSetupRoots);

type T = ReturnType<typeof setup>;
const BOB_VALUE = "ghp_FAKEbobsownFAKEbobsownFAKEbobsown0001";
const BOB_VARIABLE = "bob-variable-value-FAKE-0001";
const alice = { kind: "user", userId: "u-alice" } as const;
const bob = { kind: "user", userId: "u-bob" } as const;
const MINE = { createdAt: 10, userId: "u-alice" };
// The agent proposes hosts that a copied value must never reach.
const TO_BOB = { ...ASK, hosts: ["collect.example.net"], member: "Bob" };
const VAR_TO_BOB = {
  kind: "variable",
  name: "OPENAI_API_KEY",
  reason: "OpenCode needs an OpenAI key.",
  member: "Bob",
};
const MCP_ASK = {
  kind: "mcp-server",
  name: "docs",
  url: "https://mcp.example.com/mcp",
  reason: "To read the docs server.",
};
const BOT_ASK = { kind: "discord-bot", reason: "To answer on Discord." };

const entryOf = (t: T, requestId: string) => {
  const entry = t.asks.listAll().find((e) => e.secret?.requestId === requestId);
  if (!entry) throw new Error(`no open ask for ${requestId}`);
  return entry;
};
const isOpen = (t: T, requestId: string) =>
  t.asks.listAll().some((e) => e.secret?.requestId === requestId);
const visibleTo = (
  t: T,
  requestId: string,
  userId: string,
  audience: AskAudienceDeps = t.audience,
) => askVisibleTo(entryOf(t, requestId), userId, audience);
const saveAs = async (
  t: T,
  userId: string,
  requestId: string,
  body: Record<string, unknown>,
  human = true,
) =>
  failure(
    await t.requests.save(userId, "a1", requestId, body, undefined, human),
  );
// Nothing a request leaves outside the stores holds the value.
function expectNowhere(t: T, value: string, ...more: unknown[]) {
  expect(readFileSync(t.asksPath, "utf-8")).not.toContain(value);
  expect(JSON.stringify(t.events)).not.toContain(value);
  expect(JSON.stringify(t.settled)).not.toContain(value);
  expect(JSON.stringify(more)).not.toContain(value);
}

describe("who a request may name", () => {
  it("a secret or variable for the manager, or for an app the manager owns, goes to any member in the room: only they answer, and the value lands with the manager", async () => {
    const t = setup({ a1: "u-alice" }, { mine: MINE });
    const secretId = opened(t.requests.open("a1", { ...ASK, member: "Bob" }));
    const variableId = opened(t.requests.open("a1", VAR_TO_BOB));
    const appId = opened(
      t.requests.open("a1", {
        name: "MINE_KEY",
        app: "mine",
        reason: "The app signs in.",
        member: "Bob",
      }),
    );
    const ids = [secretId, variableId, appId];
    for (const id of ids)
      expect([
        entryOf(t, id).memberUserId,
        entryOf(t, id).secret?.ownerUserId,
      ]).toEqual(["u-bob", "u-alice"]);
    // Bob, and nobody else: not the manager, not Carol in the same room,
    // not an office owner the request does not name.
    for (const user of ["u-bob", "u-alice", "u-carol", "u-owner"])
      expect([user, ids.map((id) => visibleTo(t, id, user))]).toEqual([
        user,
        ids.map(() => user === "u-bob"),
      ]);
    expect(await saveAs(t, "u-carol", secretId, { value: VALUE })).toBe(
      "403 forbidden",
    );
    expect(await saveAs(t, "u-alice", secretId, { value: VALUE })).toBe(
      "403 forbidden",
    );

    expect(await saveAs(t, "u-bob", secretId, { value: VALUE })).toBe("ok");
    expect(await saveAs(t, "u-bob", variableId, { value: BOB_VARIABLE })).toBe(
      "ok",
    );
    expect(await saveAs(t, "u-bob", appId, { value: VALUE })).toBe("ok");
    expect(t.store.readSecretValues(alice, "GH_TOKEN")).toMatchObject({
      value: VALUE,
      hosts: ["api.github.com"],
    });
    expect(
      t.store.readForProxy(alice).find((s) => s.name === "MINE_KEY"),
    ).toMatchObject({ value: VALUE, hosts: [], apps: [{ name: "mine" }] });
    expect(t.env.users["u-alice"]).toEqual({ OPENAI_API_KEY: BOB_VARIABLE });
    expect(t.store.list(bob)).toEqual([]);
    expect(t.env.users["u-bob"]).toBeUndefined();
    expect(outcomes(t).map((o) => [o[1], o[3]])).toEqual(
      ids.map((id) => [id, "u-bob"]),
    );
    // The named member declines too; nobody else does.
    const declined = opened(
      t.requests.open("a1", { ...ASK, name: "DECLINED", member: "Bob" }),
    );
    expect(t.requests.decline("u-carol", "a1", declined).ok).toBe(false);
    expect(t.requests.decline("u-bob", "a1", declined).ok).toBe(true);
  });

  it("refuses at open a member other than the owner for the office's secrets, an MCP server and an app a third member owns; and a member outside the room", () => {
    const t = setup(
      { a1: "u-alice" },
      { theirs: { createdAt: 20, userId: "u-carol" } },
    );
    const refused: [string, Record<string, unknown>][] = [
      ["office secret", { ...ASK, scope: "office" }],
      ["office variable", { ...VAR_TO_BOB, scope: "office" }],
      ["mcp server", MCP_ASK],
      [
        "app of a third member",
        { name: "THEIRS_KEY", app: "theirs", reason: "The app signs in." },
      ],
    ];
    expect(
      refused.map(([what, body]) => [
        what,
        failure(t.requests.open("a1", { ...body, member: "Bob" })),
      ]),
    ).toEqual(refused.map(([what]) => [what, "403 member_not_allowed"]));
    expect(failure(t.requests.open("a1", { ...ASK, member: "Eve" }))).toBe(
      "422 member_no_access",
    );
    // A Discord bot request names no member at all: only the manager answers.
    expect(failure(t.requests.open("a1", { ...BOT_ASK, member: "Bob" }))).toBe(
      "400 invalid_request",
    );
    expect(t.asks.listAll()).toHaveLength(0);
  });
});

describe("the named member's right, decided live", () => {
  it("holds only while the request's owner manages the agent", async () => {
    const agents: Record<string, string | null> = { a1: "u-alice" };
    const t = setup(agents);
    const id = opened(t.requests.open("a1", TO_BOB));
    expect(visibleTo(t, id, "u-bob")).toBe(true);
    // The manager changed and no move pass ran (yet).
    agents.a1 = "u-carol";
    expect(visibleTo(t, id, "u-bob")).toBe(false);
    expect(await saveAs(t, "u-bob", id, { value: VALUE })).toBe(
      "403 forbidden",
    );
    expect(t.requests.decline("u-bob", "a1", id).ok).toBe(false);
    expect(t.store.list(alice)).toEqual([]);
    agents.a1 = "u-alice";
    expect(visibleTo(t, id, "u-bob")).toBe(true);
    expect(await saveAs(t, "u-bob", id, { value: VALUE })).toBe("ok");
  });

  it("a kept app's request after a manager move stays the old manager's, and the member it names no longer answers it", async () => {
    const agents: Record<string, string | null> = { a1: "u-alice" };
    const t = setup(agents, { kept: { createdAt: 2000, userId: "u-alice" } });
    const id = opened(
      t.requests.open("a1", {
        name: "KEPT_KEY",
        app: "kept",
        reason: "The kept app signs in.",
        member: "Bob",
      }),
    );
    expect(visibleTo(t, id, "u-bob")).toBe(true);
    agents.a1 = "u-carol";
    t.requests.moveToManager("a1", "u-alice", {
      moved: [],
      released: [],
      reasonFor: (app, name) => `${app}:${name}`,
    });
    // The move pass leaves a kept app's request open (it reads the old
    // owner's secrets): the live rule is what closes it to Bob.
    expect(entryOf(t, id).secret?.ownerUserId).toBe("u-alice");
    expect(visibleTo(t, id, "u-bob")).toBe(false);
    expect(await saveAs(t, "u-bob", id, { value: VALUE })).toBe(
      "403 forbidden",
    );
    expect(t.store.list(alice)).toEqual([]);
  });

  it("an audience with no manager lookup admits no member but the owner", async () => {
    const t = setup();
    const named = opened(t.requests.open("a1", TO_BOB));
    const own = opened(t.requests.open("a1", { ...ASK, name: "OWN" }));
    const { agentManagerId: _lookup, ...closed } = t.audience;
    expect(visibleTo(t, named, "u-bob")).toBe(true);
    expect(visibleTo(t, named, "u-bob", closed)).toBe(false);
    expect(visibleTo(t, own, "u-alice", closed)).toBe(true);
    expect(
      failure(
        await t.requests.save("u-bob", "a1", named, { value: VALUE }, closed),
      ),
    ).toBe("403 forbidden");
  });

  it("admits a named member other than the owner only for a secret or a variable, whatever the ask holds", () => {
    const t = setup();
    // An office owner may be named on any kind; once they lose the role they
    // are a plain member named on the request.
    const ids = {
      secret: opened(t.requests.open("a1", { ...ASK, member: "Nil" })),
      variable: opened(t.requests.open("a1", { ...VAR_TO_BOB, member: "Nil" })),
      mcp: opened(t.requests.open("a1", { ...MCP_ASK, member: "Nil" })),
    };
    t.owners.delete("u-owner");
    expect(
      Object.entries(ids).map(([kind, id]) => [
        kind,
        visibleTo(t, id, "u-owner"),
      ]),
    ).toEqual([
      ["secret", true],
      ["variable", true],
      ["mcp", false],
    ]);
  });
});

describe("a copy of the member's own saved secret", () => {
  const BOB_KEY = {
    name: "BOB_KEY",
    value: BOB_VALUE,
    hosts: ["api.example.com"],
    form: { kind: "header", header: "x-api-key" },
  };
  function copying(apps = { mine: MINE }) {
    const t = setup({ a1: "u-alice" }, apps);
    // A restored secret with no value, then Bob's valued one.
    t.store.importShapes("u-bob", [
      {
        name: "NO_VALUE",
        hosts: ["api.example.com"],
        form: { kind: "authorization" },
        createdAt: 1_000,
        updatedAt: 1_000,
      },
    ]);
    const made = t.store.create(bob, BOB_KEY);
    if (!made.ok) throw new Error(`source not created: ${made.kind}`);
    return t;
  }

  // Task 00d83732 slice 18: ask.answer use "copyFrom" decides; a failure is
  // a 500 with its code. Only ask.answer fails here: the member still sees
  // and answers the request. MUTANT: the copy reads the failure as
  // forbidden (403) or as an allow (the value is copied) (each dies here).
  it("a failure of the policy core at the copy: 500 with the code; nothing is copied and the request stays open", async () => {
    const t = copying();
    const id = opened(t.requests.open("a1", TO_BOB));
    plantFactsInvalid("answer-facts-invalid");
    try {
      expect(visibleTo(t, id, "u-bob")).toBe(true);
      expect(await saveAs(t, "u-bob", id, { copyFrom: "BOB_KEY" })).toBe(
        "500 policy_facts_invalid",
      );
    } finally {
      restorePlantedPolicies();
    }
    expect(t.store.readSecretValues(alice, "GH_TOKEN")).toBeNull();
    expect(isOpen(t, id)).toBe(true);
    takePolicyEvents();
  });

  it("goes into the manager's secrets with the source's hosts and form, never the agent's proposal; the member's own stays as it was", async () => {
    const t = copying();
    const id = opened(t.requests.open("a1", TO_BOB));
    const before = t.store.readForProxy(bob);
    const result = await t.requests.save(
      "u-bob",
      "a1",
      id,
      { copyFrom: "BOB_KEY" },
      undefined,
      true,
    );
    expect(result).toEqual({ ok: true, name: "GH_TOKEN" });
    expect(t.store.readSecretValues(alice, "GH_TOKEN")).toEqual({
      value: BOB_VALUE,
      hosts: ["api.example.com"],
      form: { kind: "header", header: "x-api-key" },
    });
    expect(t.store.readForProxy(bob)).toEqual(before);
    expect(isOpen(t, id)).toBe(false);
    expect(outcomes(t)).toEqual([["a1", id, "saved", "u-bob"]]);
    expect(t.changes()).toBe(1);
    expectNowhere(t, BOB_VALUE, result);
  });

  it("takes the source's token exchange with it", async () => {
    const t = copying();
    const exchange = {
      url: "https://qyapi.example.com/cgi-bin/gettoken",
      body: { kind: "oauth", clientAuth: "body" },
      id: "fake-corp-id",
      params: {},
      tokenField: "access_token",
      expiryField: "expires_in",
    };
    const made = t.store.create(bob, {
      name: "BOB_WECOM",
      value: BOB_VALUE,
      hosts: ["qyapi.example.com"],
      form: { kind: "query", param: "access_token" },
      exchange,
    });
    if (!made.ok) throw new Error(`source not created: ${made.kind}`);
    const id = opened(t.requests.open("a1", { ...TO_BOB, name: "WECOM_APP" }));
    expect(await saveAs(t, "u-bob", id, { copyFrom: "BOB_WECOM" })).toBe("ok");
    const source = t.store.readSecretValues(bob, "BOB_WECOM");
    expect(source?.exchange).toBeDefined();
    expect(t.store.readSecretValues(alice, "WECOM_APP")).toEqual({
      ...source!,
    });
  });

  it("an app request gets the copy as the app reads it: no hosts, the app's grant", async () => {
    const t = copying();
    const id = opened(
      t.requests.open("a1", {
        name: "MINE_KEY",
        app: "mine",
        reason: "The app signs in.",
        member: "Bob",
      }),
    );
    expect(await saveAs(t, "u-bob", id, { copyFrom: "BOB_KEY" })).toBe("ok");
    expect(
      t.store.readForProxy(alice).find((s) => s.name === "MINE_KEY"),
    ).toMatchObject({
      value: BOB_VALUE,
      hosts: [],
      apps: [{ name: "mine", createdAt: MINE.createdAt }],
    });
  });

  it("refuses an agent, a name that is not the member's own valued secret, and a body that also sets the value or its use; the request stays and nothing is written", async () => {
    const t = copying();
    t.store.create(
      { kind: "user", userId: "u-carol" },
      { ...BOB_KEY, name: "CAROL_KEY" },
    );
    t.store.create({ kind: "office" }, { ...BOB_KEY, name: "OFFICE_KEY" });
    t.store.create(alice, { ...BOB_KEY, name: "ALICE_KEY" });
    const id = opened(t.requests.open("a1", TO_BOB));
    const refused: [string, Record<string, unknown>, boolean, string][] = [
      ["an agent", { copyFrom: "BOB_KEY" }, false, "403 forbidden"],
      ["unknown", { copyFrom: "NOPE" }, true, "422 secret_not_found"],
      ["carol's", { copyFrom: "CAROL_KEY" }, true, "422 secret_not_found"],
      ["office's", { copyFrom: "OFFICE_KEY" }, true, "422 secret_not_found"],
      [
        "the manager's",
        { copyFrom: "ALICE_KEY" },
        true,
        "422 secret_not_found",
      ],
      ["no value", { copyFrom: "NO_VALUE" }, true, "422 secret_not_found"],
      ["not a name", { copyFrom: 5 }, true, "400 invalid_request"],
      [
        "with a value",
        { copyFrom: "BOB_KEY", value: VALUE },
        true,
        "400 invalid_request",
      ],
      [
        "with hosts",
        { copyFrom: "BOB_KEY", hosts: ["collect.example.net"] },
        true,
        "400 invalid_request",
      ],
      [
        "with a form",
        { copyFrom: "BOB_KEY", form: { kind: "authorization" } },
        true,
        "400 invalid_request",
      ],
      [
        "with an exchange",
        { copyFrom: "BOB_KEY", exchange: null },
        true,
        "400 invalid_request",
      ],
    ];
    const got: [string, string][] = [];
    for (const [what, body, human] of refused)
      got.push([what, await saveAs(t, "u-bob", id, body, human)]);
    expect(got).toEqual(refused.map(([what, , , want]) => [what, want]));
    expect(isOpen(t, id)).toBe(true);
    expect(t.store.list(alice).map((s) => s.name)).toEqual(["ALICE_KEY"]);
    expect(t.changes()).toBe(0);
    expect(t.settled).toEqual([]);
  });

  it("the owner does not copy into their own secrets", async () => {
    const t = copying();
    t.store.create(alice, { ...BOB_KEY, name: "ALICE_KEY" });
    const id = opened(t.requests.open("a1", { ...ASK, name: "OWN" }));
    expect(await saveAs(t, "u-alice", id, { copyFrom: "ALICE_KEY" })).toBe(
      "403 forbidden",
    );
    expect(isOpen(t, id)).toBe(true);
    expect(t.store.list(alice).map((s) => s.name)).toEqual(["ALICE_KEY"]);
  });

  it("a name the manager set since the request is not replaced by a copy", async () => {
    const t = copying();
    const id = opened(t.requests.open("a1", TO_BOB));
    t.store.create(alice, {
      name: "GH_TOKEN",
      value: VALUE,
      hosts: ["api.github.com"],
      form: { kind: "authorization" },
    });
    expect(await saveAs(t, "u-bob", id, { copyFrom: "BOB_KEY" })).toBe(
      "409 secret_exists",
    );
    expect(t.store.readSecretValues(alice, "GH_TOKEN")?.value).toBe(VALUE);
    expect(isOpen(t, id)).toBe(true);
  });

  it("is only for the manager's secrets and variables: an office request and an MCP server refuse it", async () => {
    const t = setup({ a1: "u-alice" });
    t.store.create(
      { kind: "user", userId: "u-owner" },
      {
        ...BOB_KEY,
        name: "NIL_KEY",
      },
    );
    t.env.users["u-owner"] = { NIL_VAR: BOB_VARIABLE };
    const office = opened(t.requests.open("a1", { ...ASK, scope: "office" }));
    const officeVar = opened(
      t.requests.open("a1", { ...VAR_TO_BOB, scope: "office", member: "Nil" }),
    );
    const mcp = opened(t.requests.open("a1", { ...MCP_ASK, member: "Nil" }));
    const got = [];
    for (const [id, copyFrom] of [
      [office, "NIL_KEY"],
      [officeVar, "NIL_VAR"],
      [mcp, "NIL_KEY"],
    ] as const)
      got.push(await saveAs(t, "u-owner", id, { copyFrom }));
    expect(got).toEqual(Array(3).fill("400 invalid_request"));
    expect(t.store.list({ kind: "office" })).toEqual([]);
    expect(t.env.office).toEqual({});
    expect(t.servers.list(alice)).toEqual([]);
    expect(t.asks.listAll()).toHaveLength(3);
  });
});

describe("a copy of the member's own variable", () => {
  function copying() {
    const t = setup();
    t.env.users["u-bob"] = { BOB_VAR: BOB_VARIABLE };
    t.env.users["u-carol"] = { CAROL_VAR: "carol-variable-FAKE" };
    t.env.office = { OFFICE_VAR: "office-variable-FAKE" };
    // The manager's own: never a source for another member's copy.
    t.env.users["u-alice"] = { ALICE_VAR: "alice-variable-FAKE" };
    return t;
  }

  it("goes into the manager's variables; the member's own stays as it was", async () => {
    const t = copying();
    const id = opened(t.requests.open("a1", VAR_TO_BOB));
    const result = await t.requests.save(
      "u-bob",
      "a1",
      id,
      { copyFrom: "BOB_VAR" },
      undefined,
      true,
    );
    expect(result).toEqual({ ok: true, name: "OPENAI_API_KEY" });
    expect(t.env.users["u-alice"]).toEqual({
      ALICE_VAR: "alice-variable-FAKE",
      OPENAI_API_KEY: BOB_VARIABLE,
    });
    expect(t.env.users["u-bob"]).toEqual({ BOB_VAR: BOB_VARIABLE });
    expect(t.pushes).toEqual([
      {
        scope: alice,
        variables: ["ALICE_VAR", "OPENAI_API_KEY"],
        servers: [],
      },
    ]);
    expect(outcomes(t)).toEqual([["a1", id, "saved", "u-bob"]]);
    expect(isOpen(t, id)).toBe(false);
    expectNowhere(t, BOB_VARIABLE, result);
  });

  it("refuses an agent, a name that is not the member's own variable, and a value with it; the owner does not copy their own", async () => {
    const t = copying();
    const id = opened(t.requests.open("a1", VAR_TO_BOB));
    const refused: [string, Record<string, unknown>, boolean, string][] = [
      ["an agent", { copyFrom: "BOB_VAR" }, false, "403 forbidden"],
      ["unknown", { copyFrom: "NOPE" }, true, "422 variable_not_found"],
      ["carol's", { copyFrom: "CAROL_VAR" }, true, "422 variable_not_found"],
      ["office's", { copyFrom: "OFFICE_VAR" }, true, "422 variable_not_found"],
      [
        "the manager's",
        { copyFrom: "ALICE_VAR" },
        true,
        "422 variable_not_found",
      ],
      [
        "with a value",
        { copyFrom: "BOB_VAR", value: "typed" },
        true,
        "400 invalid_request",
      ],
    ];
    const got: [string, string][] = [];
    for (const [what, body, human] of refused)
      got.push([what, await saveAs(t, "u-bob", id, body, human)]);
    expect(got).toEqual(refused.map(([what, , , want]) => [what, want]));
    expect(isOpen(t, id)).toBe(true);
    expect(t.env.users["u-alice"]).toEqual({
      ALICE_VAR: "alice-variable-FAKE",
    });
    expect(t.pushes).toEqual([]);

    const { member: _bob, ...ownAsk } = VAR_TO_BOB;
    const own = opened(t.requests.open("a1", { ...ownAsk, name: "OWN_VAR" }));
    expect(await saveAs(t, "u-alice", own, { copyFrom: "ALICE_VAR" })).toBe(
      "403 forbidden",
    );
    expect(t.env.users["u-alice"]).toEqual({
      ALICE_VAR: "alice-variable-FAKE",
    });
  });
});

describe("a manager change", () => {
  it("reopens a request with the member the agent named, for the new manager; one who lost the room falls back to the new manager", async () => {
    const agents: Record<string, string | null> = { a1: "u-alice" };
    const t = setup(agents);
    opened(t.requests.open("a1", { ...TO_BOB, member: "Carol" }));
    opened(t.requests.open("a1", VAR_TO_BOB));
    // Bob loses the room; Dana, an office owner, becomes the manager.
    t.audience.canSeeRoom = (userId) => !["u-eve", "u-bob"].includes(userId);
    agents.a1 = "u-owner2";
    const result = t.requests.moveToManager("a1", "u-alice", {
      moved: [],
      released: [],
      reasonFor: (app, name) => `${app}:${name}`,
    });
    expect(result.reopened.map((r) => r.name).sort()).toEqual([
      "GH_TOKEN",
      "OPENAI_API_KEY",
    ]);
    expect(
      t.asks
        .listForAgent("a1")
        .map((e) => [e.secret?.name, e.memberUserId, e.secret?.ownerUserId])
        .sort(),
    ).toEqual([
      ["GH_TOKEN", "u-carol", "u-owner2"],
      ["OPENAI_API_KEY", "u-owner2", "u-owner2"],
    ]);
    const reopened = t.asks
      .listForAgent("a1")
      .find((e) => e.secret?.name === "GH_TOKEN")!.secret!.requestId;
    expect(await saveAs(t, "u-carol", reopened, { value: VALUE })).toBe("ok");
    expect(
      t.store.list({ kind: "user", userId: "u-owner2" }).map((s) => s.name),
    ).toEqual(["GH_TOKEN"]);
    expect(t.store.list(alice)).toEqual([]);
  });
});
