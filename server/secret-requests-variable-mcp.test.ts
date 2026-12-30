// A request for a variable, and a request for an MCP server.

import { describe, expect, it, afterEach } from "bun:test";
import { readFileSync } from "node:fs";
import type { SecretScope } from "./secret-store.ts";
import { msg } from "../shared/i18n/log-message.ts";
import {
  ASK,
  captureConsole,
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

// A variable request (task c71cb60f): the member types the value of one
// managed variable in the ask, model sign-in keys included, and it is saved
// with the same after-effects as the Integrations page. It rides on the
// secret request (AskEntry.secret, kind "variable"), so every rule that keeps
// a value out of the chat applies to it.
describe("a variable request", () => {
  const alice = { kind: "user", userId: "u-alice" } as const;

  it("opens an ask for the manager, model keys included; on disk it keeps what an older server's load check needs", () => {
    const t = setup({ a1: "u-alice", lone: null });
    const requestId = opened(t.requests.open("a1", VARIABLE_ASK));
    const [entry] = t.asks.listAll();
    expect(entry).toMatchObject({
      agentId: "a1",
      memberUserId: "u-alice",
      prompt: VARIABLE_ASK.reason,
      secret: {
        requestId,
        kind: "variable",
        scope: "personal",
        name: "OPENAI_API_KEY",
        reason: VARIABLE_ASK.reason,
        ownerUserId: "u-alice",
      },
    });
    // An older server loads it as a secret request (a masked form, never a
    // reply box), so the fields its check requires are on disk.
    const [stored] = JSON.parse(readFileSync(t.asksPath, "utf-8"));
    expect(stored.secret).toMatchObject({
      kind: "variable",
      hosts: [],
      form: { kind: "authorization" },
    });
    // An office request has no member: every owner answers.
    opened(t.requests.open("lone", { ...VARIABLE_ASK, scope: "office" }));
    const office = t.asks.listAll().find((e) => e.agentId === "lone")!;
    expect(office.secret).toMatchObject({ kind: "variable", scope: "office" });
    expect("memberUserId" in office).toBe(false);
    // kind "secret" is today's request, stored with no kind.
    opened(t.requests.open("a1", { ...ASK, kind: "secret" }));
    const secret = t.asks.listAll().find((e) => e.secret?.name === "GH_TOKEN")!;
    expect(secret.secret).toMatchObject({ hosts: ["api.github.com"] });
    expect(secret.secret && "kind" in secret.secret).toBe(false);
  });

  it("refuses at open what the variable cannot be, and what only a secret takes", () => {
    const t = setup({ a1: "u-alice", lone: null });
    const failureOf = (agentId: string, body: unknown) =>
      failure(t.requests.open(agentId, body));
    const refused: [string, unknown][] = [
      ["not a variable name", { ...VARIABLE_ASK, name: "not a name" }],
      [
        "a name shaped like a key",
        { ...VARIABLE_ASK, name: "AKIAIOSFODNN7EXAMPLE" },
      ],
      ["hosts", { ...VARIABLE_ASK, hosts: ["api.openai.com"] }],
      ["a form", { ...VARIABLE_ASK, form: { kind: "authorization" } }],
      ["an app", { ...VARIABLE_ASK, app: "game-video" }],
      ["a url", { ...VARIABLE_ASK, url: "https://mcp.example.com/mcp" }],
      ["a secret", { ...VARIABLE_ASK, secret: "GH_TOKEN" }],
      ["a value", { ...VARIABLE_ASK, value: VALUE }],
      ["an unknown kind", { ...VARIABLE_ASK, kind: "token" }],
      ["no reason", { ...VARIABLE_ASK, reason: "" }],
      [
        "a credential in the reason",
        { ...VARIABLE_ASK, reason: `use ${VALUE}` },
      ],
    ];
    expect(
      refused.map(([what, body]) => [what, failureOf("a1", body)]),
    ).toEqual(refused.map(([what]) => [what, "400 invalid_request"]));
    expect(failureOf("lone", VARIABLE_ASK)).toBe("409 no_member");
    // Set in the target scope: the member edits it on the page instead.
    t.env.users["u-alice"] = { OPENAI_API_KEY: "set-before" };
    expect(failureOf("a1", VARIABLE_ASK)).toBe("409 variable_exists");
    // The office scope is another variable.
    expect(failureOf("a1", { ...VARIABLE_ASK, scope: "office" })).toBe("ok");
    t.env.office = { TZ: "UTC" };
    expect(
      failureOf("lone", { ...VARIABLE_ASK, name: "TZ", scope: "office" }),
    ).toBe("409 variable_exists");
    expect(t.asks.listAll()).toHaveLength(1);
    expect(t.env.users["u-alice"]).toEqual({ OPENAI_API_KEY: "set-before" });
  });

  it("one open request per variable; a secret of the same name is another request", () => {
    const t = setup();
    opened(t.requests.open("a1", VARIABLE_ASK));
    expect(failure(t.requests.open("a1", VARIABLE_ASK))).toBe(
      "409 request_open",
    );
    opened(t.requests.open("a1", { ...ASK, name: "DEPLOY_TOKEN" }));
    opened(t.requests.open("a1", { ...VARIABLE_ASK, name: "DEPLOY_TOKEN" }));
    expect(t.asks.listAll()).toHaveLength(3);
  });

  it("goes to a named member: any member in the room for the manager's variables, only an owner for the office's", () => {
    const t = setup();
    // Bob holds the value; it goes to Alice's variables (task 8956535e).
    opened(
      t.requests.open("a1", { ...VARIABLE_ASK, name: "BY_BOB", member: "Bob" }),
    );
    expect(
      failure(
        t.requests.open("a1", {
          ...VARIABLE_ASK,
          scope: "office",
          member: "Alice",
        }),
      ),
    ).toBe("403 member_not_allowed");
    opened(t.requests.open("a1", { ...VARIABLE_ASK, member: "Nil" }));
    expect(
      t.asks
        .listAll()
        .map((e) => [e.secret?.name, e.memberUserId, e.secret?.ownerUserId]),
    ).toEqual([
      ["BY_BOB", "u-bob", "u-alice"],
      ["OPENAI_API_KEY", "u-owner", "u-alice"],
    ]);
  });

  it("the manager saves the value into their variables; the OpenCode push follows the write; the value is nowhere else", async () => {
    const t = setup();
    const requestId = opened(t.requests.open("a1", VARIABLE_ASK));
    // Only the member the ask names answers it.
    expect(
      failure(
        await t.requests.save("u-bob", "a1", requestId, { value: VALUE }),
      ),
    ).toBe("403 forbidden");
    const { result, output } = await captureConsole(() =>
      t.requests.save("u-alice", "a1", requestId, { value: VALUE }),
    );
    expect(result).toEqual({ ok: true, name: "OPENAI_API_KEY" });
    expect(t.env.users["u-alice"]).toEqual({ OPENAI_API_KEY: VALUE });
    // A variable, not a secret.
    expect(t.store.list(alice)).toEqual([]);
    expect(t.pushes).toEqual([
      { scope: alice, variables: ["OPENAI_API_KEY"], servers: [] },
    ]);
    expect(outcomes(t)).toEqual([["a1", requestId, "saved", "u-alice"]]);
    expect(t.settled[0].line).toEqual(
      msg("systemEntries.secretRequest.variableSavedPersonal", {
        name: "OPENAI_API_KEY",
        member: "Alice",
      }),
    );
    expect(t.asks.listAll()).toEqual([]);
    expectNoValue(t, result, output, t.settled);
  });

  it("an owner saves an office request into the office variables", async () => {
    const t = setup();
    const requestId = opened(
      t.requests.open("a1", { ...VARIABLE_ASK, scope: "office" }),
    );
    expect(
      failure(
        await t.requests.save("u-alice", "a1", requestId, { value: VALUE }),
      ),
    ).toBe("403 forbidden");
    expect(
      await t.requests.save("u-owner", "a1", requestId, { value: VALUE }),
    ).toEqual({ ok: true, name: "OPENAI_API_KEY" });
    expect([t.env.office, t.env.users]).toEqual([
      { OPENAI_API_KEY: VALUE },
      {},
    ]);
    expect(t.pushes).toEqual([
      { scope: { kind: "office" }, variables: ["OPENAI_API_KEY"], servers: [] },
    ]);
    expect(t.settled[0].line).toEqual(
      msg("systemEntries.secretRequest.variableSavedOffice", {
        name: "OPENAI_API_KEY",
      }),
    );
  });

  it("a refused save keeps the request open, writes and pushes nothing, and says nothing of the value", async () => {
    const t = setup();
    const requestId = opened(t.requests.open("a1", VARIABLE_ASK));
    const save = (body: unknown) =>
      captureConsole(() => t.requests.save("u-alice", "a1", requestId, body));
    const refused: [unknown, string][] = [
      [{}, "400 invalid_request"],
      [{ value: 5 }, "400 invalid_request"],
      [{ value: VALUE, hosts: [] }, "400 invalid_request"],
      [
        { value: VALUE, form: { kind: "authorization" } },
        "400 invalid_request",
      ],
      // A control character: the managed env refuses it, as on the page.
      [{ value: `${VALUE}\n` }, "400 invalid_env"],
    ];
    const seen: unknown[] = [];
    for (const [body, expected] of refused) {
      const { result, output } = await save(body);
      expect([body, failure(result)]).toEqual([body, expected]);
      seen.push(result, output);
    }
    expectNoValue(t, ...seen);
    expect([t.env.users, t.pushes, t.settled]).toEqual([{}, [], []]);
    expect(t.asks.listAll()).toHaveLength(1);
    expect(
      (await t.requests.save("u-alice", "a1", requestId, { value: VALUE })).ok,
    ).toBe(true);
  });

  it("a variable set since the request is not replaced: variable_exists, and the request stays", async () => {
    const t = setup();
    const requestId = opened(t.requests.open("a1", VARIABLE_ASK));
    t.env.users["u-alice"] = { OPENAI_API_KEY: "set-on-the-page" };
    expect(
      failure(
        await t.requests.save("u-alice", "a1", requestId, { value: VALUE }),
      ),
    ).toBe("409 variable_exists");
    expect(t.env.users["u-alice"]).toEqual({
      OPENAI_API_KEY: "set-on-the-page",
    });
    expect([t.pushes, t.settled]).toEqual([[], []]);
    expect(t.asks.listAll()).toHaveLength(1);
  });
});

// An MCP server request (task c71cb60f): the agent proposes a name, and
// optionally a URL and a secret of the target scope; the member types or
// edits the URL and picks the secret in the ask, and the server is created as
// the Integrations page creates it. The URL can carry a token, so no line,
// answer or log holds it.
// Whether the refusal of a request for a server that exists names the step
// that asks for a new sign-in: an agent on /mcp reads no reference page (task
// b32e6781).
function refusalNamesSignIn(t: ReturnType<typeof setup>): boolean {
  const refusal = t.requests.open("a1", MCP_ASK);
  if (refusal.ok || refusal.code !== "mcp_server_exists")
    throw new Error("not refused as existing");
  return !!refusal.message?.includes("mcp-sign-in");
}

describe("an MCP server request", () => {
  const URL = MCP_ASK.url;
  // A URL with a key in its query, as some servers take it.
  const KEYED_URL = `https://mcp.example.com/mcp?key=${VALUE}`;
  const alice = { kind: "user", userId: "u-alice" } as const;
  // A secret for the server's host, and one for another host.
  function secrets(t: ReturnType<typeof setup>, scope: SecretScope = alice) {
    t.store.create(scope, {
      name: "DOCS_TOKEN",
      value: VALUE,
      hosts: ["mcp.example.com"],
      form: { kind: "authorization" },
    });
    t.store.create(scope, {
      name: "GH_TOKEN",
      value: VALUE,
      hosts: ["api.github.com"],
      form: { kind: "authorization" },
    });
  }
  const serversOf = (t: ReturnType<typeof setup>, scope: SecretScope) =>
    t.servers.list(scope).map((s) => [s.name, s.url, s.secret]);

  it("opens an ask with the proposals; on disk it keeps what an older server's load check needs", () => {
    const t = setup();
    secrets(t);
    // The secret's host need not match the proposed URL: the member can
    // change either.
    const requestId = opened(
      t.requests.open("a1", { ...MCP_ASK, secret: "GH_TOKEN" }),
    );
    const [entry] = t.asks.listAll();
    expect(entry).toMatchObject({
      agentId: "a1",
      memberUserId: "u-alice",
      secret: {
        requestId,
        kind: "mcp-server",
        scope: "personal",
        name: "docs",
        url: URL,
        secret: "GH_TOKEN",
        ownerUserId: "u-alice",
      },
    });
    const [stored] = JSON.parse(readFileSync(t.asksPath, "utf-8"));
    expect(stored.secret).toMatchObject({
      kind: "mcp-server",
      hosts: [],
      form: { kind: "authorization" },
    });
    // No proposal at all is a request too.
    opened(
      t.requests.open("a1", {
        kind: "mcp-server",
        name: "linear",
        reason: "To read the issues.",
      }),
    );
  });

  it("refuses at open what the server cannot be", () => {
    const t = setup({ a1: "u-alice", lone: null });
    secrets(t, { kind: "office" });
    const failureOf = (agentId: string, body: unknown) =>
      failure(t.requests.open(agentId, body));
    const refused: [string, unknown, string][] = [
      [
        "a bad name",
        { ...MCP_ASK, name: "bad name!" },
        "400 invalid_mcp_server",
      ],
      [
        "plain http to another machine",
        { ...MCP_ASK, url: "http://mcp.example.com/mcp" },
        "400 invalid_mcp_server",
      ],
      [
        "a secret of no such name",
        { ...MCP_ASK, secret: "NOPE" },
        "422 secret_not_found",
      ],
      [
        "a secret of another scope",
        { ...MCP_ASK, secret: "DOCS_TOKEN" },
        "422 secret_not_found",
      ],
      [
        "hosts",
        { ...MCP_ASK, hosts: ["mcp.example.com"] },
        "400 invalid_request",
      ],
      [
        "a form",
        { ...MCP_ASK, form: { kind: "authorization" } },
        "400 invalid_request",
      ],
      ["an app", { ...MCP_ASK, app: "game-video" }, "400 invalid_request"],
      ["a value", { ...MCP_ASK, value: VALUE }, "400 invalid_request"],
      ["an OAuth setup", { ...MCP_ASK, oauth: {} }, "400 invalid_request"],
      ["no reason", { ...MCP_ASK, reason: "" }, "400 invalid_request"],
    ];
    expect(
      refused.map(([what, body]) => [what, failureOf("a1", body)]),
    ).toEqual(refused.map(([what, , expected]) => [what, expected]));
    expect(failureOf("lone", MCP_ASK)).toBe("409 no_member");
    // The office secret is good for an office request.
    expect(
      failureOf("lone", { ...MCP_ASK, scope: "office", secret: "DOCS_TOKEN" }),
    ).toBe("ok");
    t.servers.create(alice, { name: "docs", url: URL, secret: null });
    expect(failureOf("a1", MCP_ASK)).toBe("409 mcp_server_exists");
    // It has no sign-in to ask for (below, one that has).
    expect(refusalNamesSignIn(t)).toBe(false);
    expect(failureOf("a1", { ...MCP_ASK, name: "docs2" })).toBe("ok");
    expect(failureOf("a1", { ...MCP_ASK, name: "docs2" })).toBe(
      "409 request_open",
    );
  });

  it("the manager saves the URL as typed, with no secret; the push follows the create; the URL is in no line, answer or log", async () => {
    const t = setup();
    const requestId = opened(t.requests.open("a1", MCP_ASK));
    const { result, output } = await captureConsole(() =>
      t.requests.save("u-alice", "a1", requestId, {
        url: KEYED_URL,
        secret: null,
      }),
    );
    expect(result).toEqual({ ok: true, name: "docs" });
    expect(serversOf(t, alice)).toEqual([["docs", KEYED_URL, null]]);
    expect(t.pushes).toEqual([
      { scope: alice, variables: [], servers: ["docs"] },
    ]);
    expect(outcomes(t)).toEqual([["a1", requestId, "saved", "u-alice"]]);
    expect(t.settled[0].line).toEqual(
      msg("systemEntries.secretRequest.mcpServerSavedPersonal", {
        name: "docs",
        member: "Alice",
      }),
    );
    expect(t.asks.listAll()).toEqual([]);
    // VALUE is the key inside the URL.
    expectNoValue(t, result, output, t.settled);
  });

  it("saves with the secret the member picked, checked as the page checks it", async () => {
    const t = setup();
    secrets(t);
    const requestId = opened(t.requests.open("a1", MCP_ASK));
    const save = (body: unknown) =>
      t.requests.save("u-alice", "a1", requestId, body);
    const refused: [unknown, string][] = [
      [{ url: URL, secret: "GH_TOKEN" }, "422 secret_host_mismatch"],
      [{ url: URL, secret: "NOPE" }, "422 secret_not_found"],
      [
        { url: "http://mcp.example.com/mcp", secret: null },
        "400 invalid_mcp_server",
      ],
      [{ url: URL, secret: null, value: VALUE }, "400 invalid_request"],
      [{ url: URL, secret: null, oauth: {} }, "400 invalid_request"],
      [{ url: URL, secret: null, name: "other" }, "400 invalid_request"],
    ];
    for (const [body, expected] of refused)
      expect([body, failure(await save(body))]).toEqual([body, expected]);
    expect([serversOf(t, alice), t.pushes, t.settled]).toEqual([[], [], []]);
    expect(t.asks.listAll()).toHaveLength(1);
    expect(await save({ url: URL, secret: "DOCS_TOKEN" })).toEqual({
      ok: true,
      name: "docs",
    });
    expect(serversOf(t, alice)).toEqual([["docs", URL, "DOCS_TOKEN"]]);
  });

  it("a server made since the request is not replaced: mcp_server_exists, and the request stays", async () => {
    const t = setup();
    const requestId = opened(t.requests.open("a1", MCP_ASK));
    t.servers.create(alice, {
      name: "docs",
      url: "https://other.example.com/mcp",
      secret: null,
    });
    expect(
      failure(
        await t.requests.save("u-alice", "a1", requestId, {
          url: URL,
          secret: null,
        }),
      ),
    ).toBe("409 mcp_server_exists");
    expect(serversOf(t, alice)).toEqual([
      ["docs", "https://other.example.com/mcp", null],
    ]);
    expect([t.pushes, t.settled]).toEqual([[], []]);
    expect(t.asks.listAll()).toHaveLength(1);
  });

  it("an owner saves an office request into the office servers", async () => {
    const t = setup();
    const requestId = opened(
      t.requests.open("a1", { ...MCP_ASK, scope: "office" }),
    );
    expect(
      failure(
        await t.requests.save("u-alice", "a1", requestId, {
          url: URL,
          secret: null,
        }),
      ),
    ).toBe("403 forbidden");
    expect(
      await t.requests.save("u-owner", "a1", requestId, {
        url: URL,
        secret: null,
      }),
    ).toEqual({ ok: true, name: "docs" });
    expect([serversOf(t, { kind: "office" }), serversOf(t, alice)]).toEqual([
      [["docs", URL, null]],
      [],
    ]);
    expect(t.pushes).toEqual([
      { scope: { kind: "office" }, variables: [], servers: ["docs"] },
    ]);
    expect(t.settled[0].line).toEqual(
      msg("systemEntries.secretRequest.mcpServerSavedOffice", { name: "docs" }),
    );
  });

  // A server that signs in with OAuth (task acf443f4): the agent says so
  // instead of proposing a secret, and the save makes a server the member
  // signs in to.
  it("an OAuth request: the ask keeps the flag, and the save makes a signed-out OAuth server with no secret", async () => {
    const t = setup();
    const requestId = opened(
      t.requests.open("a1", { ...MCP_ASK, oauth: true }),
    );
    const [entry] = t.asks.listAll();
    expect(entry.secret).toMatchObject({ kind: "mcp-server", oauth: true });
    expect(entry.secret).not.toHaveProperty("secret");
    expect(
      await t.requests.save("u-alice", "a1", requestId, {
        url: URL,
        secret: null,
        oauth: true,
      }),
    ).toEqual({ ok: true, name: "docs" });
    expect(
      t.servers.list(alice).map((s) => [s.name, s.secret, s.oauth]),
    ).toEqual([
      ["docs", null, { clientId: null, signedIn: false, signInNeeded: true }],
    ]);
    expect(t.pushes).toEqual([
      { scope: alice, variables: [], servers: ["docs"] },
    ]);
    expect(outcomes(t)).toEqual([["a1", requestId, "saved", "u-alice"]]);
    // Asked again for the server that is there now.
    expect(refusalNamesSignIn(t)).toBe(true);
  });

  it("refuses at open an OAuth flag with a secret, a flag that is not true, and an OAuth server on plain http", () => {
    const t = setup();
    secrets(t);
    const LOOPBACK = "http://127.0.0.1:8080/mcp";
    const refused: [string, unknown, string][] = [
      [
        "OAuth and a secret",
        { ...MCP_ASK, oauth: true, secret: "DOCS_TOKEN" },
        "400 invalid_request",
      ],
      ["oauth false", { ...MCP_ASK, oauth: false }, "400 invalid_request"],
      ["oauth a string", { ...MCP_ASK, oauth: "yes" }, "400 invalid_request"],
      // A server that signs in sends a credential: the URL rules of a
      // secret, so not even loopback http.
      [
        "OAuth on loopback http",
        { ...MCP_ASK, oauth: true, url: LOOPBACK },
        "400 invalid_mcp_server",
      ],
    ];
    expect(
      refused.map(([what, body]) => [
        what,
        failure(t.requests.open("a1", body)),
      ]),
    ).toEqual(refused.map(([what, , expected]) => [what, expected]));
    expect(t.asks.listAll()).toEqual([]);
    // The same loopback URL with no sign-in is a request.
    expect(failure(t.requests.open("a1", { ...MCP_ASK, url: LOOPBACK }))).toBe(
      "ok",
    );
  });

  it("the member picks the sign-in: the request's flag is only a proposal, and OAuth with a secret is refused at the save", async () => {
    const t = setup();
    secrets(t);
    const plain = opened(t.requests.open("a1", MCP_ASK));
    const signIn = opened(
      t.requests.open("a1", { ...MCP_ASK, name: "notes", oauth: true }),
    );
    const refused: [unknown, string][] = [
      [{ url: URL, secret: "DOCS_TOKEN", oauth: true }, "400 invalid_request"],
      [{ url: URL, secret: null, oauth: false }, "400 invalid_request"],
      [
        { url: "http://127.0.0.1:8080/mcp", secret: null, oauth: true },
        "400 invalid_mcp_server",
      ],
    ];
    for (const [body, expected] of refused)
      expect([
        body,
        failure(await t.requests.save("u-alice", "a1", plain, body)),
      ]).toEqual([body, expected]);
    expect([t.servers.list(alice), t.pushes, t.settled]).toEqual([[], [], []]);
    // OAuth on a request that proposed none; none on one that proposed it.
    expect(
      await t.requests.save("u-alice", "a1", plain, {
        url: URL,
        secret: null,
        oauth: true,
      }),
    ).toEqual({ ok: true, name: "docs" });
    expect(
      await t.requests.save("u-alice", "a1", signIn, {
        url: URL,
        secret: "DOCS_TOKEN",
      }),
    ).toEqual({ ok: true, name: "notes" });
    expect(
      t.servers.list(alice).map((s) => [s.name, s.secret, s.oauth !== null]),
    ).toEqual([
      ["docs", null, true],
      ["notes", "DOCS_TOKEN", false],
    ]);
  });
});
