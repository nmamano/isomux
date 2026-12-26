// Company sign-in, "Connect company account" and "Connect this account to me"
// after a test (task ab6183d8, part 1).
//
// What this freezes:
//   - the way back from the provider connects nothing: it makes one offer, that
//     names the account, for the session that brought it;
//   - a click connects exactly the offer that the page showed, for ten minutes,
//     once, and only for the caller's own member;
//   - an account has one member, and a member one account, that nobody replaces
//     in silence.
//
// The decisions themselves are searched in formal/company-sign-in; this file
// proves that the routes ask them. Zero LLM.

import {
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  setSystemTime,
} from "bun:test";
import { MIN } from "./email-sign-in-fixture.ts";
import {
  Browser,
  GOOGLE,
  OKTA,
  ORIGIN,
  account,
  anotherSession,
  api,
  bringAccount,
  chooseAccess,
  code,
  confirmOffer,
  connect,
  goLive,
  idOf,
  liveOffice,
  newProvider,
  offered,
  officePath,
  putEnabled,
  putSettings,
  requestOf,
  resetCompanyFixture,
  runTest,
  settings,
  shownOffice,
  storedFiles,
  warmUp,
} from "./company-sign-in-fixture.ts";
import { installProviders, type TestPerson } from "./oidc-test-provider.ts";
import { settingsDoorForSearch } from "../../ui/routes.ts";

beforeAll(warmUp, 30_000);
afterEach(resetCompanyFixture);

const person = (sub: string): TestPerson => ({
  sub,
  name: sub,
  email: `${sub}@acme.example`,
  claims: { email_verified: true },
});
const landing = (res: Response) =>
  new URL(officePath(res.headers.get("location"))!, ORIGIN);
const NOT_OFFERED: [number, unknown] = [409, "not_offered"];

describe("Connect company account", () => {
  it("names the account, and connects it only on the click", async () => {
    const { srv, p } = await liveOffice();
    const anna = await srv.seedMember("Anna");
    const session = anna.rawSessionId;
    p.person = person("anna.k");
    const res = await bringAccount(srv, session, "Anna", p);
    expect(res.status).toBe(303);
    // The office opens the page of the account there.
    expect(settingsDoorForSearch(landing(res).search)).toBe("company-account");
    expect((await account(srv, session, "Anna")).connected).toBe(false);
    const offer = await offered(srv, session, "Anna");
    expect(offer).toMatchObject({
      name: "anna.k",
      email: "anna.k@acme.example",
    });

    expect((await confirmOffer(srv, session, "Anna", offer!.id))[0]).toBe(204);
    expect(await account(srv, session, "Anna")).toMatchObject({
      connected: true,
      email: "anna.k@acme.example",
    });
    // Once.
    expect(await offered(srv, session, "Anna")).toBeNull();
    expect(await confirmOffer(srv, session, "Anna", offer!.id)).toEqual(
      NOT_OFFERED,
    );
    // And it signs Anna in on another device.
    const other = new Browser(srv);
    await other.signIn(p);
    expect(other.user()).toBe("Anna");
  });

  it("starts only from this office, for the caller's own member", async () => {
    const { srv, owner, p } = await liveOffice();
    const anna = await srv.seedMember("Anna");
    const b = new Browser(srv, anna.rawSessionId);
    const path = (name: string) => `/api/users/${name}/company-account/connect`;
    p.person = person("mallory");
    expect(
      (await b.post(path("Anna"), undefined, "https://evil.example")).status,
    ).toBe(403);
    expect((await b.post(path("Morgan"))).status).toBe(403);
    // An owner connects nobody else, neither at the start nor at the click.
    const o = new Browser(srv, owner.rawSessionId);
    expect((await o.post(path("Anna"))).status).toBe(403);
    expect((await o.post(path("Nobody"))).status).toBe(404);
    await bringAccount(srv, owner.rawSessionId, "Morgan", p);
    const offer = await offered(srv, owner.rawSessionId, "Morgan");
    expect(offer).not.toBeNull();
    // Nor does it show as Anna's.
    expect(await offered(srv, owner.rawSessionId, "Anna")).toBeNull();
    expect(
      (await confirmOffer(srv, owner.rawSessionId, "Anna", offer!.id))[0],
    ).toBe(403);
    expect((await account(srv, owner.rawSessionId, "Anna")).connected).toBe(
      false,
    );
  });

  it("offers an account only to the session that brought it, and only the newest one", async () => {
    const { srv, owner, p } = await liveOffice();
    const anna = await srv.seedMember("Anna");
    const session = anna.rawSessionId;
    p.person = person("anna.k");
    await bringAccount(srv, session, "Anna", p);
    const first = (await offered(srv, session, "Anna"))!;

    const second = await anotherSession("Anna");
    expect(await offered(srv, second, "Anna")).toBeNull();
    expect(await offered(srv, owner.rawSessionId, "Anna")).toBeNull();
    expect(await confirmOffer(srv, second, "Anna", first.id)).toEqual(
      NOT_OFFERED,
    );

    // Another tab of this session brings another account.
    p.person = person("mallory");
    await bringAccount(srv, session, "Anna", p);
    for (const offer of [first.id, undefined, null, ""])
      expect((await confirmOffer(srv, session, "Anna", offer))[0]).not.toBe(
        204,
      );
    expect((await account(srv, session, "Anna")).connected).toBe(false);
    const newest = (await offered(srv, session, "Anna"))!;
    expect(newest.email).toBe("mallory@acme.example");
    expect((await confirmOffer(srv, session, "Anna", newest.id))[0]).toBe(204);
  });

  it("forgets an offer after ten minutes and after a restart", async () => {
    const { srv, p } = await liveOffice();
    const session = (await srv.seedMember("Anna")).rawSessionId;
    p.person = person("anna.k");
    const bring = async () => {
      await bringAccount(srv, session, "Anna", p);
      return (await offered(srv, session, "Anna"))!.id;
    };
    const late = await bring();
    setSystemTime(new Date(Date.now() + 10 * MIN + 1000));
    expect(await offered(srv, session, "Anna")).toBeNull();
    expect(await confirmOffer(srv, session, "Anna", late)).toEqual(NOT_OFFERED);

    const open = await bring();
    const again = await srv.restart();
    expect(await offered(again, session, "Anna")).toBeNull();
    expect(await confirmOffer(again, session, "Anna", open)).toEqual(
      NOT_OFFERED,
    );
  });

  it("gives an account one member and a member one account", async () => {
    const { srv, owner, p } = await liveOffice();
    const anna = (await srv.seedMember("Anna")).rawSessionId;
    const bo = (await srv.seedMember("Bo")).rawSessionId;
    p.person = person("anna.k");
    await connect(srv, anna, "Anna", p);
    const click = async (session: string, name: string) => {
      await bringAccount(srv, session, name, p);
      const offer = await offered(srv, session, name);
      return confirmOffer(srv, session, name, offer?.id);
    };
    expect(await click(bo, "Bo")).toEqual([409, "account_taken"]);
    p.person = person("anna.other");
    expect(await click(anna, "Anna")).toEqual([409, "member_has_account"]);
    expect((await account(srv, anna, "Anna")).email).toBe(
      "anna.k@acme.example",
    );

    // An owner disconnects it, and then another one fits.
    const gone = await api(srv, "/api/users/Anna/company-account", {
      method: "DELETE",
      session: owner.rawSessionId,
    });
    expect(gone.status).toBe(204);
    expect((await click(anna, "Anna"))[0]).toBe(204);
  });

  // An owner gives it to them (company-sign-in-decide.test.ts).
  it.each(["in the 30 days", "after them"])(
    "gives nobody the account of a removed member, %s",
    async (when) => {
      const { srv, owner, p } = await liveOffice();
      const anna = (await srv.seedMember("Anna")).rawSessionId;
      const bo = (await srv.seedMember("Bo")).rawSessionId;
      p.person = person("anna.k");
      await connect(srv, anna, "Anna", p);
      const id = idOf("Anna");
      const session = owner.rawSessionId;
      await api(srv, "/api/users/Anna", { method: "DELETE", session });
      if (when === "after them")
        await api(srv, `/api/removed-members/${id}`, {
          method: "DELETE",
          session,
        });
      await bringAccount(srv, bo, "Bo", p);
      const offer = await offered(srv, bo, "Bo");
      expect(await confirmOffer(srv, bo, "Bo", offer?.id)).toEqual([
        409,
        "account_removed",
      ]);
      expect((await account(srv, bo, "Bo")).connected).toBe(false);
    },
  );

  it("connects no Google account without a refresh token, when an owner disconnected it before the click", async () => {
    const p = newProvider(GOOGLE);
    const { srv, owner } = await liveOffice(p);
    const session = (await srv.seedMember("Anna")).rawSessionId;
    const { claims, ...anna } = person("anna.k");
    p.person = { ...anna, claims: { ...claims, hd: "acme.example" } };
    await connect(srv, session, "Anna", p);
    // Google gives no second one, and the office holds the first.
    p.faults = { refreshTokenOnlyWithConsent: true };
    await bringAccount(srv, session, "Anna", p);
    const offer = (await offered(srv, session, "Anna"))!;
    await api(srv, "/api/users/Anna/company-account", {
      method: "DELETE",
      session: owner.rawSessionId,
    });
    expect(await confirmOffer(srv, session, "Anna", offer.id)).toEqual(
      NOT_OFFERED,
    );
    expect((await account(srv, session, "Anna")).connected).toBe(false);
  });

  it("connects nothing of a provider that changed before the click", async () => {
    const { srv, owner, p } = await liveOffice();
    const session = (await srv.seedMember("Anna")).rawSessionId;
    p.person = person("anna.k");
    await bringAccount(srv, session, "Anna", p);
    const offer = (await offered(srv, session, "Anna"))!;
    const next = newProvider(OKTA, { clientId: "next-client" });
    next.person = person("it-admin");
    installProviders(next);
    await goLive(srv, owner, next);
    expect(await confirmOffer(srv, session, "Anna", offer.id)).toEqual([
      409,
      "provider_changed",
    ]);
  });

  it("answers why it cannot start", async () => {
    const { srv, owner } = await shownOffice();
    const start = async () => {
      const r = await api(srv, "/api/users/Morgan/company-account/connect", {
        method: "POST",
        session: owner.rawSessionId,
      });
      return [r.status, code(r)];
    };
    expect(await start()).toEqual([409, "not_set_up"]);
    const p = newProvider();
    p.person = person("it-admin");
    installProviders(p);
    await goLive(srv, owner, p);
    expect((await start())[0]).toBe(200);
    await putEnabled(srv, owner, false);
    expect(await start()).toEqual([409, "not_set_up"]);
  });
});

describe("the account of a test", () => {
  const offerOf = async (...args: Parameters<typeof settings>) => {
    const { test } = await settings(...args);
    return (test as { offer?: string | null } | null)?.offer ?? null;
  };

  it("is offered to the owner who ran it, before and after the switch goes on", async () => {
    for (const switchFirst of [false, true]) {
      const { srv, owner } = await shownOffice();
      const p = newProvider();
      p.person = person("morgan.m");
      installProviders(p);
      await putSettings(srv, owner, requestOf(p));
      await runTest(srv, owner, p);
      expect((await account(srv, owner.rawSessionId, "Morgan")).connected).toBe(
        false,
      );
      await chooseAccess(srv, owner, { allowedGroups: null });
      const offer = await offerOf(srv, owner);
      if (switchFirst) await putEnabled(srv, owner, true);
      expect(
        (await confirmOffer(srv, owner.rawSessionId, "Morgan", offer))[0],
      ).toBe(204);
      expect((await settings(srv, owner)).test).toMatchObject({
        connected: true,
      });
      // The test spent the first refresh token: the office keeps the next one.
      const kept = storedFiles(srv)
        .map((f) => f.text)
        .join();
      expect(p.liveRefreshTokens().map((t) => kept.includes(t))).toEqual([
        true,
      ]);
      await putEnabled(srv, owner, true);
      const b = new Browser(srv);
      await b.signIn(p);
      expect(b.user()).toBe("Morgan");
      await resetCompanyFixture();
    }
  });

  it("is not offered after a test that failed, nor connected after the draft changed", async () => {
    const { srv, owner } = await shownOffice();
    const session = owner.rawSessionId;
    const p = newProvider();
    p.person = person("morgan.m");
    installProviders(p);
    await putSettings(srv, owner, requestOf(p));
    await runTest(srv, owner, p);
    const passed = await offerOf(srv, owner);
    expect(passed).toBeString();
    await putSettings(srv, owner, requestOf(p, { groupsClaim: "roles" }));
    expect(await confirmOffer(srv, session, "Morgan", passed)).toEqual([
      409,
      "provider_changed",
    ]);
    p.faults = { noRefreshToken: true };
    await runTest(srv, owner, p);
    expect(await offerOf(srv, owner)).toBeNull();
    expect((await account(srv, session, "Morgan")).connected).toBe(false);
  });
});
