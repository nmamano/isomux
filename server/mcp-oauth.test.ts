// OAuth MCP servers (server/mcp-oauth.ts, integrations A2b) against a stub
// authorization server and a stub MCP server, both behind the fetch seam: no
// real provider, no network.

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
  spyOn,
} from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

import { sdkMcpRegistration } from "./backends/claude.ts";
import { codexThreadConfig } from "./backends/codex/thread-config.ts";
import { openCodeMcpServerConfig } from "./backends/opencode/config-layers.ts";
import {
  createMcpServerSources,
  mcpServerRows,
  mcpServersForUserId,
} from "./mcp-servers.ts";
import { createMcpOAuth, type McpOAuthDeps } from "./mcp-oauth.ts";
import { beginMemberRemoval } from "./member-removal.ts";
import { oauthSecretNames } from "../shared/mcp-servers.ts";
import { SECRET_MIN_VALUE_LENGTH } from "../shared/secret-hosts.ts";
import {
  listOAuthAccessTokens,
  oauthSignInNeeded,
  onOAuthTokensChanged,
  resetOAuthTokens,
  setOAuthAccessToken,
} from "./mcp-oauth-tokens.ts";
import { setMcpOAuthPlaceholderProvider } from "./mcp-servers.ts";
import { mcpServersHandlers } from "./routes/handlers/mcp-servers.ts";
import type { RouteHandlerContext } from "./routes/executor.ts";
import {
  ISSUER,
  LEAK,
  MCP_URL,
  MIRROR_URL,
  OTHER_ISSUER,
  OTHER_URL,
  stubRig,
  type StubOptions,
} from "./test-support/mcp-oauth-stub.ts";

const REDIRECT = "https://office.example.test/api/mcp-oauth/callback";
const member = { kind: "user", userId: "u1" } as const;
const office = { kind: "office" } as const;

let root: string;
let clock: number;
let logs: string[];
let spies: ReturnType<typeof spyOn>[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mcp-oauth-"));
  // The token cache reads Date.now(), so the stub clock starts there.
  clock = Date.now();
  logs = [];
  resetOAuthTokens();
  spies = (["log", "warn", "error"] as const).map((level) =>
    spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    }),
  );
});
afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  rmSync(root, { recursive: true, force: true });
});

function setup(options: StubOptions = {}) {
  const rig = stubRig(options);
  const sources = createMcpServerSources(root);
  const oauth = createMcpOAuth({
    servers: sources.servers,
    secrets: sources.secrets,
    fetch: rig.fetch,
    redirectUri: () => REDIRECT,
    now: () => clock,
  });
  return { rig, sources, oauth };
}

function register(
  oauth: ReturnType<typeof setup>["oauth"],
  body: Record<string, unknown> = {},
) {
  const result = oauth.create(member, {
    name: "mail",
    url: MCP_URL,
    secret: null,
    oauth: {},
    ...body,
  });
  expect(result.ok && result.change.ok).toBe(true);
}

async function signIn(context: ReturnType<typeof setup>) {
  const started = await context.oauth.startSignIn(member, "mail", "u1");
  if (!started.ok) throw new Error(`start: ${started.reason}`);
  const { code, state } = context.rig.authorize(started.authorizationUrl);
  const finished = await context.oauth.finishSignIn(
    "u1",
    new URLSearchParams({ code, state }),
    () => true,
  );
  if (!finished.ok) throw new Error(`finish: ${finished.reason}`);
  return started.authorizationUrl;
}

// What the integrations page says of the member's own server.
function problemOf({ sources }: Pick<ReturnType<typeof setup>, "sources">) {
  const [row] = mcpServerRows(sources, "u1", false).filter(
    (r) => r.scope === "personal",
  );
  return row.problem;
}

// The log tells of the server once, and holds no token.
function expectOneLineFor(name: string) {
  expect(logs.filter((line) => line.includes(name))).toHaveLength(1);
  expect(logs.join("\n")).not.toContain(LEAK);
}

// What each engine receives for member u1.
function engineShapes(sources: ReturnType<typeof setup>["sources"]) {
  const servers = mcpServersForUserId(sources, "u1");
  return JSON.stringify({
    claude: sdkMcpRegistration("agent-1", servers) ?? null,
    codex: codexThreadConfig(servers),
    opencode: servers.map(openCodeMcpServerConfig),
  });
}

describe("the sign-in", () => {
  it("discovers, registers a client, uses PKCE and state, and gives every engine the access token", async () => {
    const context = setup();
    register(context.oauth);
    const authorizationUrl = await signIn(context);
    const url = new URL(authorizationUrl);
    expect(url.origin + url.pathname).toBe(`${ISSUER}/authorize`);
    expect(url.searchParams.get("client_id")).toBe("client-dcr-1");
    expect(url.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(url.searchParams.get("resource")).toBe(MCP_URL);
    expect(url.searchParams.get("scope")).toBe("mail.read");
    expect(url.searchParams.get("state")!.length).toBeGreaterThanOrEqual(43);
    expect(context.rig.registeredRedirects).toEqual([REDIRECT]);
    // No token is on the URL that goes to the browser.
    expect(authorizationUrl).not.toContain(LEAK);

    const token = context.rig.access();
    const shapes = engineShapes(context.sources);
    // Claude, Codex and OpenCode each carry the header.
    expect(shapes.split(`Bearer ${token}`).length - 1).toBe(3);

    const names = oauthSecretNames("mail");
    expect(
      context.sources.secrets.readSecretValues(member, names.refreshToken),
    ).toMatchObject({
      value: context.rig.refreshValue(),
      hosts: ["mcp.example.test"],
    });
    const [server] = context.sources.servers.list(member);
    expect(server.oauth).toEqual({
      clientId: "client-dcr-1",
      signedIn: true,
      signInNeeded: false,
    });
    const [row] = mcpServerRows(context.sources, "u1", false).filter(
      (r) => r.scope === "personal",
    );
    expect(row).toMatchObject({ oauth: true, problem: null });
    // Nothing a client or a log reads holds a token.
    expect(JSON.stringify(context.sources.servers.list(member))).not.toContain(
      LEAK,
    );
    expect(JSON.stringify(context.sources.secrets.list(member))).not.toContain(
      LEAK,
    );
    expect(
      JSON.stringify(mcpServerRows(context.sources, "u1", true)),
    ).not.toContain(LEAK);
    expect(logs.join("\n")).not.toContain(LEAK);
  });

  it("drops the old refresh token when a new sign-in gives none", async () => {
    const context = setup();
    register(context.oauth);
    await signIn(context);
    context.rig.noRefreshToken = true;
    await signIn(context);
    const names = oauthSecretNames("mail");
    expect(
      context.sources.secrets.readSecretValues(member, names.refreshToken),
    ).toBeNull();
    expect(context.sources.servers.oauthOwnedSecrets(member)).toEqual([]);
    // The new access token still works until it expires: no sign-in needed.
    expect(context.sources.servers.list(member)[0].oauth).toMatchObject({
      signedIn: false,
      signInNeeded: false,
    });
    expect(engineShapes(context.sources)).toContain(
      `Bearer ${context.rig.access()}`,
    );
  });

  it("reuses a registered client while the redirect URI stays the same", async () => {
    const context = setup();
    register(context.oauth);
    await signIn(context);
    await signIn(context);
    expect(context.rig.registeredRedirects).toEqual([REDIRECT]);
  });

  it("sends a pasted client's secret as Basic auth and never registers a client", async () => {
    const context = setup({ registration: false });
    register(context.oauth, {
      oauth: {
        clientId: "pasted-client",
        clientSecret: `${LEAK}client-secret`,
      },
    });
    await signIn(context);
    expect(context.rig.registeredRedirects).toEqual([]);
    const auth = context.rig.tokenAuth[0]!;
    expect(Buffer.from(auth.replace(/^Basic /, ""), "base64").toString()).toBe(
      `pasted-client:${LEAK}client-secret`,
    );
    expect(context.rig.tokenBodies[0].get("client_secret")).toBeNull();
  });

  it("refuses a pasted client secret that the store would refuse, and saves nothing", () => {
    const context = setup({ registration: false });
    const result = context.oauth.create(member, {
      name: "mail",
      url: MCP_URL,
      secret: null,
      oauth: {
        clientId: "pasted-client",
        clientSecret: "f".repeat(SECRET_MIN_VALUE_LENGTH - 1),
      },
    });
    expect(result.ok).toBe(false);
    expect(context.sources.servers.list(member)).toEqual([]);
    expect(context.sources.secrets.list(member)).toEqual([]);
  });

  it("needs a pasted client when the server offers no registration", async () => {
    const context = setup({ registration: false });
    register(context.oauth);
    expect(await context.oauth.startSignIn(member, "mail", "u1")).toEqual({
      ok: false,
      reason: "client_needed",
    });
  });

  it("names a redirect the authorization server refuses", async () => {
    const context = setup({ dcrError: "invalid_redirect_uri" });
    register(context.oauth);
    expect(await context.oauth.startSignIn(member, "mail", "u1")).toEqual({
      ok: false,
      reason: "redirect_refused",
    });
  });

  it("names a registration the authorization server refuses with any other answer", async () => {
    // The real case (Harness's Keycloak): a 403 whose policy rejects the
    // registration, which the member must answer with a pasted client ID.
    const context = setup({ dcrError: "insufficient_scope", dcrStatus: 403 });
    register(context.oauth);
    expect(await context.oauth.startSignIn(member, "mail", "u1")).toEqual({
      ok: false,
      reason: "registration_refused",
    });
    // Nothing of a client is stored: the sign-in left the server as it was.
    expect(context.sources.servers.list(member)[0].oauth).toEqual({
      clientId: null,
      signedIn: false,
      signInNeeded: true,
    });
  });

  it("refuses metadata whose resource is not the registered URL", async () => {
    const context = setup({ resource: "https://other.example.test/mcp" });
    register(context.oauth);
    expect(await context.oauth.startSignIn(member, "mail", "u1")).toEqual({
      ok: false,
      reason: "resource_mismatch",
    });
  });

  it("refuses authorization-server metadata for another issuer", async () => {
    const context = setup({ issuer: "https://evil.example.test" });
    register(context.oauth);
    expect(await context.oauth.startSignIn(member, "mail", "u1")).toEqual({
      ok: false,
      reason: "issuer_mismatch",
    });
  });

  it("refuses a plain-http endpoint from metadata", async () => {
    const context = setup({ tokenEndpoint: "http://auth.example.test/token" });
    register(context.oauth);
    expect(await context.oauth.startSignIn(member, "mail", "u1")).toEqual({
      ok: false,
      reason: "insecure_endpoint",
    });
  });

  it("refuses an unknown state, an expired one and another member's", async () => {
    const context = setup();
    register(context.oauth);
    const started = await context.oauth.startSignIn(member, "mail", "u1");
    if (!started.ok) throw new Error(started.reason);
    const { code, state } = context.rig.authorize(started.authorizationUrl);
    const query = (s: string) => new URLSearchParams({ code, state: s });
    expect(
      await context.oauth.finishSignIn("u1", query("nope"), () => true),
    ).toMatchObject({
      ok: false,
      reason: "state_unknown",
    });
    expect(
      await context.oauth.finishSignIn("u2", query(state), () => true),
    ).toMatchObject({
      ok: false,
      reason: "wrong_member",
    });
    clock += 11 * 60_000;
    expect(
      await context.oauth.finishSignIn("u1", query(state), () => true),
    ).toMatchObject({
      ok: false,
      reason: "state_expired",
    });
    expect(engineShapes(context.sources)).not.toContain("Bearer");
  });

  it("never writes a secret of the same name that the member made", async () => {
    const context = setup();
    const names = oauthSecretNames("mail");
    expect(
      context.sources.secrets.create(member, {
        name: names.refreshToken,
        value: "member-own-value",
        hosts: ["mcp.example.test"],
        form: { kind: "authorization" },
      }).ok,
    ).toBe(true);
    register(context.oauth);
    const started = await context.oauth.startSignIn(member, "mail", "u1");
    if (!started.ok) throw new Error(started.reason);
    const { code, state } = context.rig.authorize(started.authorizationUrl);
    expect(
      await context.oauth.finishSignIn(
        "u1",
        new URLSearchParams({ code, state }),
        () => true,
      ),
    ).toMatchObject({ ok: false, reason: "secret_exists" });
    expect(
      context.sources.secrets.readSecretValues(member, names.refreshToken)
        ?.value,
    ).toBe("member-own-value");
    expect(engineShapes(context.sources)).not.toContain("Bearer");
  });
});

// Task 8c96f4bc: the removal deletes the member's secrets while a token
// request runs. Its answer holds a new refresh token, and the registration
// already lists the secret, so nothing but the closed member stops the write.
describe("a token answer that comes after the member's removal", () => {
  for (const from of ["refresh", "sign-in"] as const)
    it(`stores no refresh token (${from})`, async () => {
      const asked = Promise.withResolvers<void>();
      const reply = Promise.withResolvers<void>();
      let held = false;
      const rig = stubRig();
      const sources = createMcpServerSources(root);
      const oauth = createMcpOAuth({
        servers: sources.servers,
        secrets: sources.secrets,
        fetch: async (url, init) => {
          if (held && url === `${ISSUER}/token`) {
            asked.resolve();
            await reply.promise;
          }
          return rig.fetch(url, init);
        },
        redirectUri: () => REDIRECT,
        now: () => clock,
      });
      const context = { rig, sources, oauth };
      register(oauth);
      await signIn(context);
      const secret = oauthSecretNames("mail").refreshToken;
      const names = () => sources.secrets.list(member).map((s) => s.name);
      expect(names()).toContain(secret);

      held = true;
      let waiting: Promise<unknown>;
      if (from === "refresh") {
        clock += 3600_000 - 60_000;
        waiting = oauth.refreshDue();
      } else waiting = signIn(context).catch((error: unknown) => error);
      await asked.promise;
      const begun = beginMemberRemoval("u1", "u-heir");
      if (!begun.ok) throw new Error("the member did not close");
      try {
        sources.secrets.removeMember("u1");
        sources.servers.removeMember("u1");
        reply.resolve();
        await waiting;
        expect(rig.tokenBodies).toHaveLength(2);
        expect(names()).toEqual([]);
      } finally {
        begun.removal.end();
      }
    });
});

describe("the refresh", () => {
  it("replaces the access token and the rotated refresh token without a new sign-in", async () => {
    const context = setup();
    register(context.oauth);
    await signIn(context);
    const first = context.rig.access();
    await context.oauth.refreshDue();
    // Not due yet: the same token.
    expect(engineShapes(context.sources)).toContain(`Bearer ${first}`);
    clock += 3600_000 - 60_000;
    await context.oauth.refreshDue();
    const second = context.rig.access();
    expect(second).not.toBe(first);
    const shapes = engineShapes(context.sources);
    expect(shapes).toContain(`Bearer ${second}`);
    expect(shapes).not.toContain(first);
    expect(
      context.sources.secrets.readSecretValues(
        member,
        oauthSecretNames("mail").refreshToken,
      )?.value,
    ).toBe(context.rig.refreshValue());
    expect(context.rig.tokenBodies.at(-1)?.get("resource")).toBe(MCP_URL);
  });

  it("gets a token after a restart from the stored refresh token", async () => {
    const context = setup();
    register(context.oauth);
    await signIn(context);
    resetOAuthTokens();
    expect(engineShapes(context.sources)).not.toContain("Bearer");
    await context.oauth.refreshDue();
    expect(engineShapes(context.sources)).toContain(
      `Bearer ${context.rig.access()}`,
    );
  });

  it("shows sign in again when the authorization server refuses the refresh", async () => {
    const context = setup();
    register(context.oauth);
    await signIn(context);
    context.rig.refuseRefresh = true;
    clock += 3600_000;
    logs.length = 0;
    await context.oauth.refreshDue();
    // Before the engines' own line, that the server is left out.
    expectOneLineFor("mail");
    expect(engineShapes(context.sources)).not.toContain("Bearer");
    expect(problemOf(context)).toBe("sign_in_again");
    expect(logs.join("\n")).not.toContain(LEAK);
    // The list says it too, and the refresh token stays stored.
    const listed = () => context.sources.servers.list(member)[0].oauth;
    expect(listed()).toMatchObject({ signedIn: true, signInNeeded: true });
    // A sign-in started at another issuer drops the old refresh token: still
    // a new sign-in, not a first one.
    context.rig.mcpIssuer = OTHER_ISSUER;
    expect((await context.oauth.startSignIn(member, "mail", "u1")).ok).toBe(
      true,
    );
    expect(listed()).toMatchObject({ signedIn: false, signInNeeded: true });
    expect(problemOf(context)).toBe("sign_in_again");
    await signIn(context);
    expect(listed()).toMatchObject({ signedIn: true, signInNeeded: false });
    expect(problemOf(context)).toBeNull();
  });

  it("shows sign in again when the stored refresh token is gone, and logs it once", async () => {
    const context = setup();
    register(context.oauth);
    await signIn(context);
    context.sources.secrets.remove(
      member,
      oauthSecretNames("mail").refreshToken,
    );
    clock += 3600_000;
    logs.length = 0;
    await context.oauth.refreshDue();
    await context.oauth.refreshDue();
    expect(problemOf(context)).toBe("sign_in_again");
    expectOneLineFor("mail");
  });
});

// Task 3017390e: the authorization server rotates the refresh token when it
// gets the request, so an answer that is given up takes the sign-in with it.
describe("a refresh with a slow answer", () => {
  // As with the real fetch, an abort ends the wait.
  function untilAbort<T>(wait: Promise<T>, init: RequestInit): Promise<T> {
    const aborted = Promise.withResolvers<never>();
    init.signal?.addEventListener("abort", () =>
      aborted.reject(new Error("aborted")),
    );
    return Promise.race([wait, aborted.promise]);
  }
  const noAnswer: McpOAuthDeps["fetch"] = (_url, init) =>
    untilAbort(new Promise<Response>(() => {}), init);

  // A signed-in server, then an office restart: no access token in memory.
  // The authorization server gets the first token request at once, and its
  // answer waits for reply().
  async function restarted(deps: Partial<McpOAuthDeps> = {}) {
    const { rig, sources, oauth: before } = setup();
    register(before);
    await signIn({ rig, sources, oauth: before });
    resetOAuthTokens();
    rig.tokenBodies.length = 0;
    logs.length = 0;
    const asked = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<void>();
    let holds = true;
    const oauth = createMcpOAuth({
      servers: sources.servers,
      secrets: sources.secrets,
      fetch: async (url, init) => {
        const answer = await rig.fetch(url, init);
        if (!holds || url !== `${ISSUER}/token`) return answer;
        holds = false;
        asked.resolve();
        await untilAbort(reply.promise, init);
        return answer;
      },
      redirectUri: () => REDIRECT,
      now: () => clock,
      ...deps,
    });
    return { rig, sources, oauth, asked: asked.promise, reply: reply.resolve };
  }
  type Context = Awaited<ReturnType<typeof restarted>>;

  const storedRefreshToken = ({ sources }: Context) =>
    sources.secrets.readSecretValues(
      member,
      oauthSecretNames("mail").refreshToken,
    )?.value;

  // Far under the test's own limit, so that a hang fails an assertion.
  const within = <T>(run: Promise<T>) =>
    Promise.race([run, Bun.sleep(1500).then(() => "still running" as const)]);

  it("saves an answer that comes after the sign-in's limit, and sends nothing beside it", async () => {
    const context = await restarted({ timeoutMs: 5 });
    const first = context.oauth.refreshDue();
    await context.asked;
    await Bun.sleep(30);
    const second = context.oauth.refreshDue();
    context.reply();
    await Promise.all([first, second]);
    expect(problemOf(context)).toBeNull();
    expect(storedRefreshToken(context)).toBe(context.rig.refreshValue());
    expect(engineShapes(context.sources)).toContain(
      `Bearer ${context.rig.access()}`,
    );
    expect(context.rig.tokenBodies).toHaveLength(1);
  });

  it("gives up a refresh with no answer at its own limit, and the next pass sends it again", async () => {
    let sent = 0;
    const context = await restarted({
      refreshTimeoutMs: 20,
      fetch: (url, init) => {
        sent += 1;
        return noAnswer(url, init);
      },
    });
    expect(await within(context.oauth.refreshDue())).toBeUndefined();
    expectOneLineFor("mail");
    // No answer is no refusal.
    expect(oauthSignInNeeded(member, "mail")).toBe(false);
    expect(context.sources.servers.list(member)[0].oauth).toMatchObject({
      signedIn: true,
      signInNeeded: false,
    });
    expect(await within(context.oauth.refreshDue())).toBeUndefined();
    expect(sent).toBe(2);
  });

  it("keeps the short limit for the sign-in, where a member waits", async () => {
    const context = await restarted({ timeoutMs: 20, fetch: noAnswer });
    expect(
      await within(context.oauth.startSignIn(member, "mail", "u1")),
    ).toEqual({ ok: false, reason: "timeout" });
  });

  const moveTo = ({ oauth }: Context, url: string) => {
    const result = oauth.update(member, "mail", { url });
    expect(result.ok && result.change.ok).toBe(true);
  };
  const changes: Record<string, (context: Context) => unknown> = {
    "a newer sign-in": signIn,
    "a removal": ({ oauth }) => expect(oauth.remove(member, "mail")).toBe(true),
    "a removal and a new registration": ({ oauth }) => {
      expect(oauth.remove(member, "mail")).toBe(true);
      register(oauth);
    },
    "a move to another URL": (context) => moveTo(context, MIRROR_URL),
    "a move to another URL and back": (context) => {
      moveTo(context, MIRROR_URL);
      moveTo(context, MCP_URL);
    },
  };
  for (const [change, apply] of Object.entries(changes))
    for (const outcome of ["answer", "refusal"] as const)
      it(`drops a late ${outcome} after ${change}`, async () => {
        const context = await restarted();
        const state = () => ({
          servers: context.sources.servers.list(member),
          owned: context.sources.servers.oauthOwnedSecrets(member),
          secrets: context.sources.secrets.list(member).map((s) => s.name),
          refreshToken: storedRefreshToken(context) ?? null,
          accessTokens: listOAuthAccessTokens(),
          signInNeeded: oauthSignInNeeded(member, "mail"),
        });
        context.rig.refuseRefresh = outcome === "refusal";
        const pass = context.oauth.refreshDue();
        await context.asked;
        await apply(context);
        const changed = state();
        // Only the newer sign-in leaves a token.
        expect(changed.accessTokens).toHaveLength(
          change === "a newer sign-in" ? 1 : 0,
        );
        context.reply();
        await pass;
        expect(state()).toEqual(changed);
        expect(logs).toEqual([]);
      });

  it("does not ask for a new sign-in on a refusal while the secrets file cannot be read", async () => {
    const context = await restarted();
    context.rig.refuseRefresh = true;
    const pass = context.oauth.refreshDue();
    await context.asked;
    const path = join(root, "secrets", "users", "u1.json");
    const saved = readFileSync(path, "utf8");
    writeFileSync(path, "{ not json");
    context.reply();
    await pass;
    expect(oauthSignInNeeded(member, "mail")).toBe(false);
    expectOneLineFor("mail");
    writeFileSync(path, saved);
    context.rig.refuseRefresh = false;
    await context.oauth.refreshDue();
    expect(engineShapes(context.sources)).toContain(
      `Bearer ${context.rig.access()}`,
    );
  });

  it("waits at the office's stop for the refresh that runs, then sends no other", async () => {
    const context = await restarted();
    void context.oauth.refreshDue();
    await context.asked;
    let stopped = false;
    const stop = context.oauth.stopRefreshes().then(() => (stopped = true));
    await Bun.sleep(5);
    expect(stopped).toBe(false);
    context.reply();
    await stop;
    expect(storedRefreshToken(context)).toBe(context.rig.refreshValue());
    clock += 3600_000;
    await context.oauth.refreshDue();
    expect(context.rig.tokenBodies).toHaveLength(1);
  });
});

// Task 409ef2d6: a session start after a restart waits for the first refresh
// of its server's registration.
describe("the first token of a registration after a restart", () => {
  const LIMIT_MS = 1000;
  const settled = (wait: Promise<void>) => {
    const state = { done: false };
    void wait.then(() => (state.done = true));
    return state;
  };
  async function flushMicrotasks() {
    for (let i = 0; i < 100; i++) await Promise.resolve();
  }
  // A signed-in server with no token in memory, and a refresh the test ends.
  async function restarted(deps: Partial<McpOAuthDeps> = {}) {
    const { rig, sources, oauth: before } = setup();
    register(before);
    await signIn({ rig, sources, oauth: before });
    resetOAuthTokens();
    rig.tokenBodies.length = 0;
    const asked = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<void>();
    const oauth = createMcpOAuth({
      servers: sources.servers,
      secrets: sources.secrets,
      fetch: async (url, init) => {
        const answer = await rig.fetch(url, init);
        if (url === `${ISSUER}/token`) {
          asked.resolve();
          await reply.promise;
        }
        return answer;
      },
      redirectUri: () => REDIRECT,
      now: () => clock,
      startWaitMs: LIMIT_MS,
      ...deps,
    });
    const [server] = sources.servers.list(member);
    return {
      rig,
      sources,
      oauth,
      server,
      firstToken: () => oauth.firstToken(member, server),
      hasToken: () => engineShapes(sources).includes("Bearer"),
      asked: asked.promise,
      reply: reply.resolve,
    };
  }

  // MUTANTS: firstToken that sends a refresh of its own (dies on the request
  // count); the end of the refresh not remembered (dies on the last null).
  it("joins the refresh that runs, ends with its token, and sends nothing itself", async () => {
    const context = await restarted();
    // No refresh runs: nothing to wait for, and none is sent.
    expect(context.firstToken()).toBeNull();
    expect(context.oauth.firstTokensPending()).toBe(false);
    const refresh = context.oauth.refreshDue();
    await context.asked;
    expect(context.oauth.firstTokensPending()).toBe(true);
    const wait = context.firstToken();
    expect(wait).not.toBeNull();
    // Another registration has no refresh that runs.
    expect(context.oauth.firstToken(office, context.server)).toBeNull();
    const state = settled(wait!);
    await Bun.sleep(5);
    expect(state.done).toBe(false);
    context.reply();
    await wait;
    expect(context.hasToken()).toBe(true);
    await refresh;
    expect(context.rig.tokenBodies).toHaveLength(1);
    expect(context.firstToken()).toBeNull();
    expect(context.oauth.firstTokensPending()).toBe(false);
  });

  // The proxy gets the token after the cache does. MUTANTS: tokensApplied not
  // awaited (dies on the first wait); a start between the token and the proxy
  // that does not wait (dies on the second).
  it("lasts until the proxy has the token, also for a start after the token came", async () => {
    const applied = Promise.withResolvers<void>();
    const context = await restarted({ tokensApplied: () => applied.promise });
    void context.oauth.refreshDue();
    await context.asked;
    const wait = context.firstToken();
    expect(wait).not.toBeNull();
    const state = settled(wait!);
    context.reply();
    const deadline = Date.now() + 1000;
    while (!context.hasToken() && Date.now() < deadline) await Bun.sleep(2);
    expect(context.hasToken()).toBe(true);
    await flushMicrotasks();
    expect(state.done).toBe(false);
    const late = context.firstToken();
    expect(late).not.toBeNull();
    applied.resolve();
    await Promise.all([wait, late]);
    expect(context.firstToken()).toBeNull();
  });

  it("does not wait for the renewal of a token that is still cached", async () => {
    const context = await restarted();
    setOAuthAccessToken(member, "mail", MCP_URL, {
      accessToken: `${LEAK}access-old`,
      expiresAt: clock + 60_000,
    });
    const refresh = context.oauth.refreshDue();
    await context.asked;
    expect(context.firstToken()).toBeNull();
    context.reply();
    await refresh;
    expect(context.rig.tokenBodies).toHaveLength(1);
  });

  // MUTANTS: a deadline per start (dies on the second wait); no mark when a
  // wait ran out (dies on the null after it).
  it("holds all starts to one limit, then none; the late answer is still kept", async () => {
    const context = await restarted();
    const refresh = context.oauth.refreshDue();
    await context.asked;
    jest.useFakeTimers();
    try {
      const firstWait = context.firstToken();
      expect(firstWait).not.toBeNull();
      const first = settled(firstWait!);
      jest.advanceTimersByTime(LIMIT_MS - 1);
      const second = settled(context.firstToken()!);
      await flushMicrotasks();
      expect([first.done, second.done]).toEqual([false, false]);
      jest.advanceTimersByTime(1);
      await flushMicrotasks();
      expect([first.done, second.done]).toEqual([true, true]);
    } finally {
      jest.useRealTimers();
    }
    expect(context.hasToken()).toBe(false);
    expect(context.firstToken()).toBeNull();
    context.reply();
    await refresh;
    expect(context.hasToken()).toBe(true);
  });

  it("ends when the refresh fails, and a later try holds no start", async () => {
    let answers = 0;
    const later = Promise.withResolvers<void>();
    const context = await restarted({
      fetch: async () => {
        answers += 1;
        if (answers > 1) await later.promise;
        return new Response("", { status: 503 });
      },
    });
    const refresh = context.oauth.refreshDue();
    const wait = context.firstToken();
    expect(wait).not.toBeNull();
    await Promise.all([wait, refresh]);
    const again = context.oauth.refreshDue();
    // The enabling condition: the second try runs, and there is no token.
    expect([answers, context.hasToken()]).toEqual([2, false]);
    expect(context.firstToken()).toBeNull();
    later.resolve();
    await again;
  });
});

describe("the token a live session carries (GitHub #77)", () => {
  it("tells the token cache's listeners of every access-token change, so the proxy's snapshot follows", async () => {
    const context = setup();
    let told = 0;
    const off = onOAuthTokensChanged(() => told++);
    try {
      register(context.oauth);
      expect(told).toBe(0);
      await signIn(context);
      expect(told).toBe(1);
      clock += 3600_000 - 60_000;
      await context.oauth.refreshDue();
      expect(told).toBe(2);
      context.rig.refuseRefresh = true;
      clock += 3600_000;
      await context.oauth.refreshDue();
      expect(told).toBe(3);
      expect(context.oauth.remove(member, "mail")).toBe(true);
      expect(told).toBe(4);
    } finally {
      off();
    }
  });

  it("gives every engine a fixed placeholder while the proxy carries the token, also past its expiry, and the token itself while it does not", async () => {
    const context = setup();
    register(context.oauth);
    await signIn(context);
    // No proxy: the header carries the token, as before this placeholder.
    expect(mcpServersForUserId(context.sources, "u1")[0].headers).toEqual({
      Authorization: `Bearer ${context.rig.access()}`,
    });
    const restore = setMcpOAuthPlaceholderProvider((scope, name, url) =>
      scope.kind === "user" &&
      scope.userId === "u1" &&
      name === "mail" &&
      url === MCP_URL
        ? `${LEAK}placeholder-0001`
        : null,
    );
    try {
      const header = { Authorization: `Bearer ${LEAK}placeholder-0001` };
      expect(mcpServersForUserId(context.sources, "u1")[0].headers).toEqual(
        header,
      );
      const shapes = engineShapes(context.sources);
      // Claude, Codex and OpenCode each carry the placeholder, and none
      // carries the token - their config files never hold it either.
      expect(shapes.split(`Bearer ${LEAK}placeholder-0001`).length - 1).toBe(3);
      expect(shapes).not.toContain(context.rig.access());
      // The renewal rotates the cached token; the header a live session
      // holds stays the same placeholder.
      const before = context.rig.access();
      clock += 3600_000 - 60_000;
      await context.oauth.refreshDue();
      expect(context.rig.access()).not.toBe(before);
      expect(mcpServersForUserId(context.sources, "u1")[0].headers).toEqual(
        header,
      );
      // Past its expiry, before the next refresh: the placeholder still
      // goes in, and the proxy puts in whatever token is current then.
      setOAuthAccessToken(member, "mail", MCP_URL, {
        accessToken: context.rig.access(),
        expiresAt: Date.now() - 1,
      });
      expect(
        mcpServersForUserId(context.sources, "u1").map((s) => s.headers),
      ).toEqual([header]);
      expect(logs.join("\n")).not.toContain(LEAK);
    } finally {
      setMcpOAuthPlaceholderProvider(restore);
    }
    // With no proxy, an expired token leaves the server out, as before.
    expect(mcpServersForUserId(context.sources, "u1")).toEqual([]);
  });
});

describe("a refresh with an unreadable file", () => {
  it("resolves, logs a fixed line and sends no token, then works once the file is back", async () => {
    const context = setup();
    register(context.oauth);
    await signIn(context);
    resetOAuthTokens();
    const path = join(root, "secrets", "users", "u1.json");
    const saved = readFileSync(path, "utf8");
    writeFileSync(path, "{ not json");
    logs.length = 0;
    await context.oauth.refreshDue();
    expect(logs.some((line) => line.includes("could not be read"))).toBe(true);
    expect(logs.join("\n")).not.toContain(LEAK);
    expect(engineShapes(context.sources)).not.toContain("Bearer");
    writeFileSync(path, saved);
    await context.oauth.refreshDue();
    expect(engineShapes(context.sources)).toContain(
      `Bearer ${context.rig.access()}`,
    );
  });
});

describe("a change to the registration", () => {
  it("drops the token when the URL moves to another host", async () => {
    const context = setup();
    register(context.oauth);
    await signIn(context);
    expect(engineShapes(context.sources)).toContain("Bearer");
    const result = context.oauth.update(member, "mail", {
      url: "https://elsewhere.example.test/mcp",
    });
    expect(result.ok && result.change.ok).toBe(true);
    const shapes = engineShapes(context.sources);
    expect(shapes).not.toContain("Bearer");
    expect(shapes).not.toContain(LEAK);
    expect(
      context.sources.secrets.readSecretValues(
        member,
        oauthSecretNames("mail").refreshToken,
      ),
    ).toBeNull();
    expect(context.sources.servers.list(member)[0].oauth).toEqual({
      clientId: null,
      signedIn: false,
      signInNeeded: true,
    });
  });

  it("never sends a token issued for another URL, even when the URL changes outside the flow", async () => {
    const context = setup();
    register(context.oauth);
    await signIn(context);
    // The store directly: the flow's own clean-up does not run.
    expect(
      context.sources.servers.update(member, "mail", {
        url: "https://elsewhere.example.test/mcp",
      }).ok,
    ).toBe(true);
    // Left out until a sign-in for the new URL.
    expect(mcpServersForUserId(context.sources, "u1")).toEqual([]);
    const shapes = engineShapes(context.sources);
    expect(shapes).not.toContain("Bearer");
    expect(shapes).not.toContain(LEAK);
  });

  it("deletes the secrets it owns on delete and on a switch away from OAuth", async () => {
    const context = setup();
    register(context.oauth, {
      oauth: {
        clientId: "pasted-client",
        clientSecret: `${LEAK}client-secret`,
      },
    });
    await signIn(context);
    const names = oauthSecretNames("mail");
    expect(
      context.sources.secrets
        .list(member)
        .map((s) => s.name)
        .sort(),
    ).toEqual([names.refreshToken, names.clientSecret].sort());
    const result = context.oauth.update(member, "mail", { oauth: null });
    expect(result.ok && result.change.ok).toBe(true);
    expect(context.sources.secrets.list(member)).toEqual([]);
    expect(engineShapes(context.sources)).not.toContain("Bearer");

    register(context.oauth, { name: "mail2" });
    const started = await context.oauth.startSignIn(member, "mail2", "u1");
    expect(started.ok).toBe(true);
    expect(context.oauth.remove(member, "mail2")).toBe(true);
    expect(context.sources.secrets.list(member)).toEqual([]);
  });
});

describe("a pasted client and the authorization server (task df618608)", () => {
  const SECRET = `${LEAK}client-secret`;
  const pasted = { oauth: { clientId: "pasted-client", clientSecret: SECRET } };

  // Every request from `from` on that carries the pasted secret: in a body,
  // in a header, or inside a Basic header.
  function carriers(context: ReturnType<typeof setup>, from: number) {
    return context.rig.calls.slice(from).filter(({ init }) => {
      const body = typeof init.body === "string" ? init.body : "";
      const headers = [...new Headers(init.headers).values()];
      const decoded = headers.map((v) =>
        /^Basic /i.test(v)
          ? Buffer.from(v.replace(/^Basic /i, ""), "base64").toString()
          : v,
      );
      return [body, ...headers, ...decoded].some((v) =>
        decodeURIComponent(v.replace(/\+/g, " ")).includes(SECRET),
      );
    });
  }

  function clientSecretValue(context: ReturnType<typeof setup>) {
    return context.sources.secrets.readSecretValues(
      member,
      oauthSecretNames("mail").clientSecret,
    );
  }

  function move(context: ReturnType<typeof setup>, url: string) {
    const result = context.oauth.update(member, "mail", { url });
    expect(result.ok && result.change.ok).toBe(true);
  }

  it("drops the client when the new URL names another authorization server, and never sends it there", async () => {
    const context = setup();
    register(context.oauth, pasted);
    await signIn(context);
    // The enabling condition: the first sign-in sent the pasted client.
    expect(carriers(context, 0).length).toBeGreaterThan(0);
    move(context, OTHER_URL);
    const from = context.rig.calls.length;
    const authorizationUrl = await signIn(context);
    expect(new URL(authorizationUrl).origin).toBe(OTHER_ISSUER);
    expect(carriers(context, from).map((c) => c.url)).toEqual([]);
    expect(new URL(authorizationUrl).searchParams.get("client_id")).not.toBe(
      "pasted-client",
    );
    expect(clientSecretValue(context)).toBeNull();
    expect(context.sources.servers.list(member)[0].oauth).toEqual({
      clientId: "client-other-1",
      signedIn: true,
      signInNeeded: false,
    });
  });

  it("keeps the client when the new URL names the same authorization server", async () => {
    const context = setup();
    register(context.oauth, pasted);
    await signIn(context);
    move(context, MIRROR_URL);
    const from = context.rig.calls.length;
    await signIn(context);
    expect(carriers(context, from).map((c) => c.url)).toEqual([
      `${ISSUER}/token`,
    ]);
    const auth = context.rig.tokenAuth.at(-1)!;
    expect(Buffer.from(auth.replace(/^Basic /, ""), "base64").toString()).toBe(
      `pasted-client:${SECRET}`,
    );
    expect(context.rig.registeredRedirects).toEqual([]);
  });

  it("drops a client that never signed in when the URL changes", () => {
    const context = setup();
    register(context.oauth, pasted);
    expect(clientSecretValue(context)?.value).toBe(SECRET);
    move(context, MIRROR_URL);
    expect(context.sources.secrets.list(member)).toEqual([]);
    expect(
      context.sources.servers.oauthOf(member, "mail")?.oauth,
    ).toMatchObject({ clientId: null, pasted: false, clientSecret: null });
  });

  it("keeps the client dropped when the other authorization server then needs a pasted client", async () => {
    const context = setup({ otherRegistration: false });
    register(context.oauth, pasted);
    await signIn(context);
    move(context, OTHER_URL);
    const from = context.rig.calls.length;
    expect(await context.oauth.startSignIn(member, "mail", "u1")).toEqual({
      ok: false,
      reason: "client_needed",
    });
    expect(carriers(context, from).map((c) => c.url)).toEqual([]);
    expect(clientSecretValue(context)).toBeNull();
    expect(
      context.sources.servers.oauthOf(member, "mail")?.oauth,
    ).toMatchObject({ clientId: null, pasted: false, clientSecret: null });
  });

  it("drops the client when the same URL starts naming another authorization server", async () => {
    const context = setup();
    register(context.oauth, pasted);
    await signIn(context);
    context.rig.mcpIssuer = OTHER_ISSUER;
    const from = context.rig.calls.length;
    await signIn(context);
    expect(carriers(context, from).map((c) => c.url)).toEqual([]);
    expect(clientSecretValue(context)).toBeNull();
    expect(context.sources.servers.list(member)[0].oauth).toEqual({
      clientId: "client-other-1",
      signedIn: true,
      signInNeeded: false,
    });
  });

  // The same branch without a pasted client: a sign-in that finds another
  // issuer and is never finished must not leave the old server's refresh
  // token for the new server's token endpoint.
  it("never sends a refresh token to another authorization server after a sign-in started there", async () => {
    const context = setup();
    register(context.oauth);
    await signIn(context);
    const oldRefresh = context.rig.refreshValue();
    context.rig.mcpIssuer = OTHER_ISSUER;
    const from = context.rig.calls.length;
    const started = await context.oauth.startSignIn(member, "mail", "u1");
    // The enabling condition: the sign-in reached the other server.
    expect(started.ok && new URL(started.authorizationUrl).origin).toBe(
      OTHER_ISSUER,
    );
    clock += 3600_000;
    await context.oauth.refreshDue();
    const sent = context.rig.calls
      .slice(from)
      .filter(({ init }) =>
        (typeof init.body === "string" ? init.body : "").includes(oldRefresh),
      )
      .map((c) => c.url);
    expect(sent).toEqual([]);
  });
});

describe("a secret delete that fails", () => {
  it("leaves the registration listing its secrets, so they stay away from agents", async () => {
    const context = setup();
    register(context.oauth);
    await signIn(context);
    const owned = context.sources.servers.oauthOwnedSecrets(member);
    expect(owned).toEqual([oauthSecretNames("mail").refreshToken]);
    const failing = spyOn(context.sources.secrets, "remove").mockImplementation(
      () => {
        throw new Error("disk");
      },
    );
    try {
      expect(() => context.oauth.remove(member, "mail")).toThrow();
      expect(() =>
        context.oauth.update(member, "mail", { oauth: null }),
      ).toThrow();
      expect(() =>
        context.oauth.update(member, "mail", {
          url: "https://elsewhere.example.test/mcp",
        }),
      ).toThrow();
    } finally {
      failing.mockRestore();
    }
    expect(context.sources.servers.oauthOwnedSecrets(member)).toEqual(owned);
    expect(context.sources.servers.list(member)[0].url).toBe(MCP_URL);
  });
});

describe("the callback route", () => {
  function callbackCtx(userId: string, query: URLSearchParams) {
    return {
      identity: { scope: "user", userId },
      memberId: userId,
      params: {},
      body: undefined,
      rawBody: "",
      query,
      req: new Request("https://office.example.test/api/mcp-oauth/callback"),
    } as unknown as RouteHandlerContext;
  }

  async function landing(
    context: ReturnType<typeof setup>,
    userId: string,
    query: URLSearchParams,
    audits: string[][],
    owners: string[] = [],
  ): Promise<string> {
    const handlers = mcpServersHandlers({
      store: context.sources.servers,
      oauth: context.oauth,
      auditSignIn: (_ctx, targets) => audits.push(targets),
      isOfficeOwnerUserId: (id) => owners.includes(id),
      userIdForUsername: () => null,
      usernameForUserId: (id) => ({ u1: "alice", u2: "morgan" })[id] ?? null,
    });
    const result = await handlers["mcpOAuth.callback"](
      callbackCtx(userId, query),
    );
    if (result.kind !== "bytes") throw new Error(result.kind);
    return new TextDecoder().decode(result.body);
  }

  it("sends the browser back with a fixed code, audits a finished sign-in only", async () => {
    const context = setup();
    register(context.oauth);
    const started = await context.oauth.startSignIn(member, "mail", "u1");
    if (!started.ok) throw new Error(started.reason);
    const { code, state } = context.rig.authorize(started.authorizationUrl);
    const audits: string[][] = [];
    expect(
      await landing(
        context,
        "u1",
        new URLSearchParams({ code, state: "x" }),
        audits,
      ),
    ).toContain("/integrations?mcpSignIn=state_unknown");
    expect(
      await landing(
        context,
        "u2",
        new URLSearchParams({ code, state }),
        audits,
      ),
    ).toContain("/integrations?mcpSignIn=wrong_member");
    expect(audits).toEqual([]);
    const page = await landing(
      context,
      "u1",
      new URLSearchParams({ code, state }),
      audits,
    );
    expect(page).toContain("/integrations?mcpSignIn=ok");
    expect(page).not.toContain(LEAK);
    // The row names the member's scope by username.
    expect(audits).toEqual([["mail", "alice"]]);
  });

  // Lead ruling, 2026-10-13: an owner starts the sign-in for a member's
  // server and finishes it; the tokens land in the member's scope and the row
  // names the member.
  it("lets an owner sign in to a member's server, and refuses once demoted", async () => {
    const context = setup();
    register(context.oauth);
    const first = await context.oauth.startSignIn(member, "mail", "u2");
    if (!first.ok) throw new Error(first.reason);
    const one = context.rig.authorize(first.authorizationUrl);
    const audits: string[][] = [];
    expect(
      await landing(
        context,
        "u1",
        new URLSearchParams({ code: one.code, state: one.state }),
        audits,
        ["u2"],
      ),
    ).toContain("/integrations?mcpSignIn=wrong_member");
    expect(
      await landing(
        context,
        "u2",
        new URLSearchParams({ code: one.code, state: one.state }),
        audits,
        ["u2"],
      ),
    ).toContain("/integrations?mcpSignIn=ok");
    expect(audits).toEqual([["mail", "alice"]]);
    expect(
      context.sources.secrets.readSecretValues(
        member,
        oauthSecretNames("mail").refreshToken,
      ),
    ).not.toBeNull();

    const second = await context.oauth.startSignIn(member, "mail", "u2");
    if (!second.ok) throw new Error(second.reason);
    const two = context.rig.authorize(second.authorizationUrl);
    const bodies = context.rig.tokenBodies.length;
    expect(
      await landing(
        context,
        "u2",
        new URLSearchParams({ code: two.code, state: two.state }),
        audits,
      ),
    ).toContain("/integrations?mcpSignIn=wrong_member");
    expect(context.rig.tokenBodies.length).toBe(bodies);
    expect(audits).toHaveLength(1);
  });

  it("refuses an office flow once the member is no longer an owner", async () => {
    const context = setup();
    expect(
      context.oauth.create(office, {
        name: "mail",
        url: MCP_URL,
        secret: null,
        oauth: {},
      }).ok,
    ).toBe(true);
    const started = await context.oauth.startSignIn(office, "mail", "u1");
    if (!started.ok) throw new Error(started.reason);
    const { code, state } = context.rig.authorize(started.authorizationUrl);
    expect(
      await landing(context, "u1", new URLSearchParams({ code, state }), []),
    ).toContain("/integrations?mcpSignIn=wrong_member");
    expect(context.rig.tokenBodies).toEqual([]);
  });
});
