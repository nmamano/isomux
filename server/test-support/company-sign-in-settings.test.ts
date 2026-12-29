// Company sign-in, the settings (task ab6183d8, part 1): the draft, the test
// and the switch, over the real routes and against a test provider.
//
// What this freezes:
//   - hidden: no route, no link on the wall, no way back;
//   - a refused draft saves nothing, and the secret never comes back out;
//   - the switch turns on only for exactly the values that passed a test, and
//     the live values work until the next ones pass;
//   - each fault of the provider gives its own reason, and no test with a
//     fault passes;
//   - settings that cannot be read are never read as "not set up".
//
// Seam: startTestServer() with a configured Public URL and
// oidc-test-provider.ts in front of the global fetch. Zero LLM.

import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { _testResetProviderCache } from "../company-sign-in/provider.ts";
import { _testSetCompanySignInReady } from "../../shared/company-sign-in.ts";
import { wallPage } from "./email-sign-in-fixture.ts";
import {
  adminSession,
  Browser,
  CALLBACK,
  ENTRA,
  GOOGLE,
  OKTA,
  ORIGIN,
  SECRET,
  TENANT,
  anotherSession,
  api,
  chooseAccess,
  code,
  goLive,
  liveOffice,
  newProvider,
  putEnabled,
  putSettings,
  requestOf,
  resetCompanyFixture,
  runTest,
  settings,
  shownOffice,
  signedIn,
  storedFiles,
  warmUp,
} from "./company-sign-in-fixture.ts";
import {
  installProviders,
  strayRequests,
  type Faults,
} from "./oidc-test-provider.ts";
import { settingsDoorForSearch } from "../../ui/routes.ts";

beforeAll(warmUp, 30_000);
afterEach(resetCompanyFixture);

const hasLink = (html: string) => /href="\/auth\/company[?"]/.test(html);
const it_admin = {
  sub: "it-admin",
  name: "Ira Admin",
  email: "it-admin@acme.example",
  claims: { email_verified: true, groups: ["isomux", "staff"] },
};

describe("company sign-in: hidden", () => {
  it("answers 404 on every route and shows nothing, also with a provider that is live", async () => {
    const { srv, owner, p } = await liveOffice();
    expect(hasLink(await wallPage(srv))).toBe(true);
    const session = owner.rawSessionId;
    const routes: [string, string, unknown?][] = [
      ["GET", "/api/company-sign-in"],
      ["PUT", "/api/company-sign-in", requestOf(p)],
      ["PUT", "/api/company-sign-in/enabled", { enabled: true }],
      ["PUT", "/api/company-sign-in/access", {}],
      ["PUT", "/api/company-sign-in/only-company", { on: false }],
      ["POST", "/api/company-sign-in/test"],
      ["GET", "/api/users/Morgan/company-account"],
      ["POST", "/api/users/Morgan/company-account/connect"],
      ["POST", "/api/users/Morgan/company-account/confirm", { offer: "x" }],
      ["DELETE", "/api/users/Morgan/company-account"],
      ["PUT", "/api/users/Morgan/company-account/mark"],
      ["DELETE", "/api/users/Morgan/company-account/mark"],
    ];

    _testSetCompanySignInReady(false);
    const statuses: number[] = [];
    for (const [method, path, body] of routes)
      statuses.push((await api(srv, path, { method, session, body })).status);
    expect(statuses).toEqual(routes.map(() => 404));
    expect(hasLink(await wallPage(srv))).toBe(false);
    const b = new Browser(srv);
    expect((await b.get("/auth/company")).status).toBe(401);
    expect((await b.get("/auth/company/callback?code=a&state=b")).status).toBe(
      401,
    );
    expect(p.requests).toEqual([]);
  });
});

describe("company sign-in: the draft", () => {
  it("refuses values that cannot work, each with its code, and saves none", async () => {
    const { srv, owner } = await shownOffice();
    const good = requestOf(newProvider());
    const google = { ...good, issuer: GOOGLE };
    const entra = (tenant: string) => ({
      ...good,
      issuer: `https://login.microsoftonline.com/${tenant}/v2.0`,
    });
    const cases: [string, object][] = [
      ["invalid_issuer", { ...good, issuer: "acme.okta.com" }],
      ["invalid_issuer", { ...good, issuer: "http://acme.okta.com" }],
      ["invalid_issuer", { ...good, issuer: "http://127.0.0.1:8080" }],
      ["invalid_issuer", { ...good, issuer: "https://acme.okta.com/?a=b" }],
      ["invalid_issuer", { ...good, issuer: "https://a:b@acme.okta.com" }],
      ["issuer_needs_tenant", entra("common")],
      ["issuer_needs_tenant", entra("organizations")],
      ["issuer_needs_tenant", entra("consumers")],
      ["invalid_client_id", { ...good, clientId: " " }],
      ["secret_needed", { ...good, clientSecret: undefined }],
      ["domain_needed", google],
    ];
    const answers: unknown[] = [];
    for (const [, body] of cases) {
      const r = await putSettings(srv, owner, body);
      answers.push([r.status, code(r)]);
    }
    expect(answers).toEqual(cases.map(([wanted]) => [422, wanted]));
    expect((await settings(srv, owner)).draft).toBeNull();

    // The same values without the fault are fine.
    for (const body of [
      good,
      { ...google, domain: "acme.example" },
      entra(TENANT),
    ])
      expect((await putSettings(srv, owner, body)).status).toBe(200);
    expect((await settings(srv, owner)).draft?.issuer).toBe(ENTRA);
  });

  it("never gives the secret back, keeps it in a private file, and wants a new one for another client", async () => {
    const { srv, owner } = await shownOffice();
    const { clientSecret, ...rest } = requestOf(newProvider());
    const first = await putSettings(srv, owner, { ...rest, clientSecret });
    expect(first.status).toBe(200);
    const now = await settings(srv, owner);
    expect(now.draft).toMatchObject({ ...rest, secretSet: true });
    expect(now.redirectUri).toBe(CALLBACK);
    expect(JSON.stringify([first.body, now])).not.toContain(SECRET);

    const files = storedFiles(srv);
    expect(files.map((f) => f.mode)).toEqual(files.map(() => 0o600));
    expect(files.filter((f) => f.text.includes(SECRET))).toHaveLength(1);
    expect(files.find((f) => f.text.includes(SECRET))!.path).not.toEndWith(
      "settings.json",
    );

    // The stored secret belongs to its issuer and client.
    const claim = { ...rest, groupsClaim: "isomux_groups" };
    expect((await putSettings(srv, owner, claim)).status).toBe(200);
    expect((await settings(srv, owner)).draft).toMatchObject({
      groupsClaim: "isomux_groups",
      secretSet: true,
    });
    for (const other of [
      { ...rest, clientId: "another" },
      { ...rest, issuer: "https://evil.example" },
    ]) {
      const r = await putSettings(srv, owner, other);
      expect([r.status, code(r)]).toEqual([422, "secret_needed"]);
    }
    expect((await settings(srv, owner)).draft).toMatchObject(claim);
  });
});

describe("company sign-in: the switch", () => {
  it("needs a provider, a passed test of exactly these values, and a choice of who may come in", async () => {
    const { srv, owner } = await shownOffice();
    const p = newProvider();
    p.person = it_admin;
    installProviders(p);
    const on = async () => {
      const r = await putEnabled(srv, owner, true);
      return [r.status, code(r)];
    };
    const test = () =>
      api(srv, "/api/company-sign-in/test", {
        method: "POST",
        session: owner.rawSessionId,
      });

    expect(await on()).toEqual([409, "provider_needed"]);
    const early = await test();
    expect([early.status, code(early)]).toEqual([409, "not_set_up"]);
    await putSettings(srv, owner, requestOf(p));
    expect(await on()).toEqual([409, "test_needed"]);
    expect((await settings(srv, owner)).blockers[0]).toBe("test_needed");

    p.faults = { noRefreshToken: true };
    await runTest(srv, owner, p);
    expect(await on()).toEqual([409, "test_needed"]);

    p.faults = {};
    await runTest(srv, owner, p);
    // A change after the test needs its own test, the secret's too.
    p.clientSecret = "a-new-secret";
    await putSettings(srv, owner, requestOf(p));
    expect(await on()).toEqual([409, "test_needed"]);
    // And a change while the test runs.
    let release = () => {};
    p.holdToken = new Promise((done) => (release = done));
    const running = runTest(srv, owner, p);
    while (p.tokenRequestsHeld < 1) await Bun.sleep(5);
    await putSettings(srv, owner, requestOf(p, { groupsClaim: "roles" }));
    release();
    p.holdToken = null;
    await running;
    // The result speaks of values that are gone, so the page has none.
    expect((await settings(srv, owner)).test).toBeNull();
    expect(await on()).toEqual([409, "test_needed"]);
    expect(await settings(srv, owner)).toMatchObject({
      enabled: false,
      live: false,
    });
    expect(hasLink(await wallPage(srv))).toBe(false);

    await runTest(srv, owner, p);
    // "Everyone" is a choice too.
    expect((await settings(srv, owner)).blockers).toEqual(["groups_needed"]);
    expect(await on()).toEqual([409, "groups_needed"]);
    await chooseAccess(srv, owner, { allowedGroups: null });
    expect((await on())[0]).toBe(200);
    expect(await settings(srv, owner)).toMatchObject({
      enabled: true,
      live: true,
      blockers: [],
      provider: { issuer: OKTA, groupsClaim: "roles" },
    });
    expect(hasLink(await wallPage(srv))).toBe(true);

    expect((await putEnabled(srv, owner, false)).status).toBe(200);
    expect(hasLink(await wallPage(srv))).toBe(false);
  });

  it("stays off without a Public URL", async () => {
    const { srv, owner } = await shownOffice({ publicUrl: false, mail: false });
    await putSettings(srv, owner, requestOf(newProvider()));
    const now = await settings(srv, owner);
    expect(now.redirectUri).toBeNull();
    expect(now.blockers).toContain("public_url_needed");
    const r = await putEnabled(srv, owner, true);
    expect([r.status, code(r)]).toEqual([409, "public_url_needed"]);
  });

  it("keeps the live values at work until the next ones pass their test, also after a restart", async () => {
    const { srv: before, owner, p } = await liveOffice();
    const next = newProvider(OKTA, { clientId: "next-client", secret: "n3xt" });
    await putSettings(before, owner, requestOf(next));
    const srv = await before.restart();
    expect(await settings(srv, owner)).toMatchObject({
      live: true,
      provider: { clientId: "office-client" },
      draft: { clientId: "next-client" },
    });
    // The wall still sends people to the old client, with its own secret: the
    // person comes back, and is nobody here.
    p.person = it_admin;
    expect((await new Browser(srv).signIn(p)).status).toBe(403);
    // The way back from a draft: the live values, whose secret the office has.
    const { clientSecret: _typed, ...live } = requestOf(p);
    expect((await putSettings(srv, owner, live)).status).toBe(200);
    expect((await settings(srv, owner)).draft).toBeNull();

    installProviders(next);
    next.person = it_admin;
    await goLive(srv, owner, next);
    expect(await settings(srv, owner)).toMatchObject({
      live: true,
      provider: { clientId: "next-client" },
      draft: null,
    });
    const secrets = storedFiles(srv).filter((f) => f.text.includes(SECRET));
    expect(secrets).toEqual([]);
  });

  // A new secret for the same client: the live values are no way back here,
  // because the draft's secret is the newest one that fits them.
  it("drops the new values with what their tests found, and goes on with the live ones", async () => {
    const { srv, owner, p } = await liveOffice();
    const typo = { clientSecret: "a-TYPED-wr0ng-secret" };
    const test = async () => (await settings(srv, owner)).test;
    await putSettings(srv, owner, requestOf(p, typo));
    await runTest(srv, owner, p);
    expect(await test()).toMatchObject({ ok: false, reason: "bad_client" });

    // Only null drops them.
    for (const draft of [requestOf(p), false, "null"]) {
      const r = await putSettings(srv, owner, { draft });
      expect([r.status, code(r)]).toEqual([422, "invalid_request"]);
    }
    expect((await settings(srv, owner)).draft).toMatchObject({
      issuer: OKTA,
    });

    // The second time there is nothing to drop.
    for (let i = 0; i < 2; i++) {
      const r = await putSettings(srv, owner, { draft: null });
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({
        enabled: true,
        live: true,
        provider: { issuer: OKTA, clientId: "office-client" },
        draft: null,
        blockers: [],
        test: null,
      });
    }
    expect(
      storedFiles(srv).filter((f) => f.text.includes(typo.clientSecret)),
    ).toEqual([]);
    // The live secret is the one that works.
    await runTest(srv, owner, p);
    expect((await test())?.ok).toBe(true);
  });

  // MUTANT: the page of a member that was open before the switch learns it
  // only from a new connection, and their account then pushes the page down.
  it("tells every open page when it turns on and off, and a hidden one nothing", async () => {
    const { srv, owner } = await shownOffice();
    const p = newProvider();
    p.person = it_admin;
    installProviders(p);
    type Context = { type: string; context: { companySignIn?: boolean } };
    const says = (sock: Awaited<ReturnType<typeof srv.connectWs>>) =>
      (sock.messages as Context[])
        .filter((m) => m.type === "session_context")
        .map((m) => m.context.companySignIn === true);
    const until = async (done: () => boolean) => {
      const end = Date.now() + 1000;
      while (!done() && Date.now() < end) await Bun.sleep(5);
    };
    const open = await srv.connectWs(owner.rawSessionId);
    await open.waitFor("session_context");
    expect(says(open)).toEqual([false]);

    await goLive(srv, owner, p);
    const fresh = await srv.connectWs(owner.rawSessionId);
    await fresh.waitFor("session_context");
    expect(says(fresh)).toEqual([true]);
    await until(() => says(open).at(-1) === true);
    expect(says(open).at(-1)).toBe(true);

    await putEnabled(srv, owner, false);
    await until(() => says(open).at(-1) === false);
    expect(says(open).at(-1)).toBe(false);

    await putEnabled(srv, owner, true);
    _testSetCompanySignInReady(false);
    const hidden = await srv.connectWs(owner.rawSessionId);
    await hidden.waitFor("session_context");
    expect(says(hidden)).toEqual([false]);
    for (const sock of [open, fresh, hidden]) sock.close();
  });
});

describe("company sign-in: the test", () => {
  it("shows whom the provider named, and does not change anybody", async () => {
    const { srv, owner } = await shownOffice();
    const p = newProvider();
    p.person = it_admin;
    installProviders(p);
    await putSettings(srv, owner, requestOf(p));
    const res = await runTest(srv, owner, p);
    expect(res.status).toBe(303);
    const { search } = new URL(res.headers.get("location")!, ORIGIN);
    expect(settingsDoorForSearch(search)).toBe("company-sign-in");
    expect((await settings(srv, owner)).test).toMatchObject({
      ok: true,
      name: "Ira Admin",
      email: "it-admin@acme.example",
      emailVerified: true,
      groups: ["isomux", "staff"],
      connected: false,
    });
    // The refresh is part of the test.
    expect(p.seen("token").map((r) => r.params.get("grant_type"))).toEqual([
      "authorization_code",
      "refresh_token",
    ]);
    // Only the browser session that ran it sees the result.
    const rawSessionId = await anotherSession("Morgan");
    expect((await settings(srv, { ...owner, rawSessionId })).test).toBeNull();
  });

  it("asks the userinfo endpoint for what the ID token lacks, and only for the same person", async () => {
    const { srv, owner } = await shownOffice();
    const p = newProvider();
    p.person = it_admin;
    // Okta's ID token.
    p.faults = { idToken: { email_verified: undefined, groups: undefined } };
    installProviders(p);
    await putSettings(srv, owner, requestOf(p));
    await runTest(srv, owner, p);
    expect((await settings(srv, owner)).test).toMatchObject({
      ok: true,
      emailVerified: true,
      groups: ["isomux", "staff"],
    });
    // "Verified" is about the address beside it, not about the ID token's.
    p.faults.idToken = { ...p.faults.idToken, email: "typed@acme.example" };
    await runTest(srv, owner, p);
    const { test } = await settings(srv, owner);
    expect(test).toMatchObject({ ok: true });
    expect(
      test?.ok && test.emailVerified && test.email !== it_admin.email,
    ).toBe(false);

    p.faults.userinfoSub = "somebody-else";
    await runTest(srv, owner, p);
    expect((await settings(srv, owner)).test).toMatchObject({
      ok: false,
      reason: "bad_token",
    });
  });

  it("names what is wrong for each fault of the provider", async () => {
    const { srv, owner } = await shownOffice();
    const wrong: [string, Faults][] = [
      ["bad_client", { codeError: { error: "invalid_client", status: 401 } }],
      // Keycloak's answer to a wrong secret. With 400 the client is known and may
      // not use this grant.
      [
        "bad_client",
        { codeError: { error: "unauthorized_client", status: 401 } },
      ],
      ["provider_error", { codeError: { error: "unauthorized_client" } }],
      ["not_assigned", { authorizeError: { error: "access_denied" } }],
      ["provider_error", { authorizeError: { error: "server_error" } }],
      ["provider_error", { codeError: { error: "server_error", status: 500 } }],
      ["no_refresh_token", { noRefreshToken: true }],
      ["refresh_failed", { refreshError: { error: "invalid_grant" } }],
      ["refresh_failed", { refreshSub: "somebody-else" }],
      // The checks see only what a refresh names.
      ["groups_differ", { refreshClaims: { groups: undefined } }],
      ["groups_differ", { refreshClaims: { groups: ["isomux"] } }],
      ["groups_differ", { refreshClaims: { groups: ["isomux", "other"] } }],
      ["unreachable", { down: "token" }],
      ["bad_token", { signature: "unknown-key" }],
      ["bad_token", { signature: "none" }],
      ["bad_token", { idToken: { iss: "https://evil.example" } }],
      ["bad_token", { idToken: { aud: "another-client" } }],
      ["bad_token", { idToken: { nonce: "another" } }],
      ["bad_token", { idToken: { nonce: undefined } }],
      ["bad_token", { idToken: { exp: 1_000_000 } }],
    ];
    const p = newProvider();
    p.person = it_admin;
    installProviders(p);
    await putSettings(srv, owner, requestOf(p));
    const reasons: unknown[] = [];
    for (const [, faults] of wrong) {
      p.faults = faults;
      await runTest(srv, owner, p);
      const { test } = await settings(srv, owner);
      reasons.push(test && !test.ok ? test.reason : test);
    }
    expect(reasons).toEqual(wrong.map(([wanted]) => wanted));
    const on = await putEnabled(srv, owner, true);
    expect([on.status, code(on)]).toEqual([409, "test_needed"]);

    p.faults = { refreshClaims: { groups: ["staff", "isomux"] } };
    await runTest(srv, owner, p);
    expect((await settings(srv, owner)).test?.ok).toBe(true);
  });

  it("shows the provider's own words to the owner, cut, as text", async () => {
    const { srv, owner } = await shownOffice();
    const p = newProvider();
    const description = `<b>AADSTS50105</b> ${"x".repeat(900)}`;
    p.faults = { authorizeError: { error: "access_denied", description } };
    installProviders(p);
    await putSettings(srv, owner, requestOf(p));
    const res = await runTest(srv, owner, p);
    expect(await res.text()).not.toContain("<b>");
    const { test } = await settings(srv, owner);
    if (!test || test.ok) throw new Error("the test passed");
    expect(test.detail).toStartWith("<b>AADSTS50105</b>");
    expect(test.detail!.length).toBeLessThanOrEqual(300);
  });

  it("refuses a provider whose document is wrong before the browser leaves", async () => {
    const { srv, owner } = await shownOffice();
    const p = newProvider();
    p.person = it_admin;
    installProviders(p);
    await putSettings(srv, owner, requestOf(p));
    const start = async (faults: Faults) => {
      p.faults = faults;
      _testResetProviderCache();
      const r = await api(srv, "/api/company-sign-in/test", {
        method: "POST",
        session: owner.rawSessionId,
      });
      return [r.status, r.status === 200 ? null : code(r)];
    };
    expect(await start({ down: "all" })).toEqual([502, "unreachable"]);
    for (const document of [
      { issuer: "https://evil.example" },
      { token_endpoint: "http://acme.okta.com/token" },
      { token_endpoint: "http://127.0.0.1:4000/token" },
      { jwks_uri: "http://acme.okta.com/keys" },
      { authorization_endpoint: "http://acme.okta.com/authorize" },
    ])
      expect({ document, answer: await start({ document }) }).toEqual({
        document,
        answer: [502, "bad_issuer"],
      });
    expect(await start({})).toEqual([200, null]);
    // The library lets a Microsoft document name any issuer.
    const entra = newProvider(ENTRA);
    installProviders(entra);
    await putSettings(srv, owner, requestOf(entra));
    entra.faults = { document: { issuer: ENTRA.replace(TENANT, "other") } };
    const other = await api(srv, "/api/company-sign-in/test", {
      method: "POST",
      session: owner.rawSessionId,
    });
    expect([other.status, code(other)]).toEqual([502, "bad_issuer"]);
    expect(strayRequests).toEqual([]);
  });

  it("sends the secret in the body when the provider takes it there, else in the header", async () => {
    const { srv, owner } = await shownOffice();
    // Percent-encoded in a header; Okta refuses that.
    const p = newProvider(OKTA, { secret: "a-b_c-SECRET" });
    p.person = it_admin;
    installProviders(p);
    await putSettings(srv, owner, requestOf(p));
    const inBody = async (methods: string[] | undefined) => {
      p.faults = methods
        ? { document: { token_endpoint_auth_methods_supported: methods } }
        : {};
      p.requests.length = 0;
      _testResetProviderCache();
      await runTest(srv, owner, p);
      expect((await settings(srv, owner)).test?.ok).toBe(true);
      return p.seen("token").map((r) => r.params.has("client_secret"));
    };
    expect(await inBody(undefined)).toEqual([true, true]);
    expect(await inBody(["client_secret_basic"])).toEqual([false, false]);
  });

  it("holds a Google account to the company's domain", async () => {
    const { srv, owner } = await shownOffice();
    const p = newProvider(GOOGLE);
    installProviders(p);
    await putSettings(srv, owner, requestOf(p));
    const test = async (hd: string | undefined) => {
      p.person = { ...it_admin, claims: { email_verified: true, hd } };
      await runTest(srv, owner, p);
      const { test } = await settings(srv, owner);
      return test && (test.ok || test.reason);
    };
    expect(await test("acme.example")).toBe(true);
    // Google gives a refresh token a second time only at its consent page.
    p.faults = { refreshTokenOnlyWithConsent: true };
    expect(await test("acme.example")).toBe(true);
    expect(await test("evil.example")).toBe("wrong_domain");
    // A private Google account has no hd.
    expect(await test(undefined)).toBe("wrong_domain");
  });

  it("takes Entra's two claims, and its marker for too many groups stops only an office that chose groups", async () => {
    const { srv, owner } = await shownOffice();
    const p = newProvider(ENTRA);
    installProviders(p);
    await putSettings(srv, owner, requestOf(p));
    const claims = { tid: TENANT, oid: "oid-1", xms_edov: true };
    p.person = { ...it_admin, claims };
    await runTest(srv, owner, p);
    expect((await settings(srv, owner)).test).toMatchObject({
      ok: true,
      groups: [],
      emailVerified: true,
    });
    // Entra has no email_verified: only its own claim counts.
    for (const xms_edov of [undefined, false, "0"]) {
      p.person = {
        ...it_admin,
        claims: { ...claims, xms_edov, email_verified: true },
      };
      await runTest(srv, owner, p);
      expect((await settings(srv, owner)).test).toMatchObject({
        ok: true,
        emailVerified: false,
      });
    }
    p.person = {
      ...it_admin,
      claims: { ...claims, _claim_names: { groups: "src1" } },
    };
    await runTest(srv, owner, p);
    const now = async () => {
      const { test, blockers } = await settings(srv, owner);
      if (!test) throw new Error("no result");
      return [test.ok ? [test.groups, test.entry] : test.reason, blockers];
    };
    // Not the same as no groups.
    expect(await now()).toEqual([["too-many", null], ["groups_needed"]]);
    await chooseAccess(srv, owner, { allowedGroups: null });
    expect(await now()).toEqual([["too-many", "member"], []]);

    // That test says nothing about a rule with a group, the next one does.
    for (const rule of [
      { allowedGroups: ["staff"], ownersGroup: null },
      { allowedGroups: null, ownersGroup: "boss" },
    ]) {
      await chooseAccess(srv, owner, rule);
      expect(await now()).toEqual([
        ["too-many", "too_many_groups"],
        ["test_needed"],
      ]);
      const on = await putEnabled(srv, owner, true);
      expect([on.status, code(on)]).toEqual([409, "test_needed"]);
    }
    await runTest(srv, owner, p);
    expect((await now())[0]).toBe("too_many_groups");
    p.person = { ...it_admin, claims: { ...claims, groups: ["boss"] } };
    await runTest(srv, owner, p);
    expect(await now()).toEqual([[["boss"], "owner"], []]);
  });
});

it("fails closed when the settings cannot be read, and keeps the file", async () => {
  const { srv: before, owner, p } = await liveOffice();
  // Nobody else is in then.
  const session = await adminSession(before, "Morgan");
  const file = join(before.stateRoot, "company-sign-in/settings.json");
  const good = readFileSync(file, "utf8");
  writeFileSync(file, good.slice(0, -20));
  const srv = await before.restart();
  expect(signedIn(owner.rawSessionId)).toBeNull();
  for (const [method, path, body] of [
    ["GET", "/api/company-sign-in"],
    ["PUT", "/api/company-sign-in", requestOf(p)],
    ["PUT", "/api/company-sign-in/enabled", { enabled: false }],
  ] as const) {
    const r = await api(srv, path, { method, session, body });
    expect([path, r.status, code(r)]).toEqual([
      path,
      503,
      "records_unreadable",
    ]);
  }
  expect(readFileSync(file, "utf8")).toBe(good.slice(0, -20));

  writeFileSync(file, good);
  expect((await settings(await srv.restart(), owner)).live).toBe(true);
});
