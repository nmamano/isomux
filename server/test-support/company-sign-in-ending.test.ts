// Company sign-in, a sign-in that ends by itself, and the notice in the office
// before a member is paused (task ab6183d8, part 2, slice 4).
//
// What this freezes:
//   - Okta's own server ends each sign-in after 90 days, whatever the checks
//     do. The office is first: the member is on hold and not refused, and a
//     wrong clock costs nobody their sign-in;
//   - a member hears of it 30 days before, and of a new client or a new
//     provider at once, with the time at which they are paused;
//   - an owner who connected the account of a test hears that its values wait.
//
// The checks are in company-sign-in-check.test.ts. Zero LLM.

import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import {
  companyStanding,
  getCompanyAccount,
  getCompanyToken,
} from "../company-sign-in/accounts.ts";
import { companyCheckTurn, failingChecks } from "../company-sign-in/check.ts";
import { startOfficeCompanyChecks } from "../company-sign-in/office-checks.ts";
import { pausedMembers } from "../company-sign-in/paused.ts";
import {
  chooseAccess,
  Browser,
  ENTRA,
  OKTA,
  account,
  confirmOffer,
  connect,
  connectedOffice,
  fx,
  goLive,
  idOf,
  later,
  newProvider,
  notice,
  noticesOn,
  putEnabled,
  putSettings,
  requestOf,
  resetCompanyFixture,
  runTest,
  settings,
  signedIn,
  staff,
  turnAfter,
  until,
  warmUp,
} from "./company-sign-in-fixture.ts";
import { installProviders } from "./oidc-test-provider.ts";

const HOUR = 60;
const DAY = 24 * HOUR;
const MIN = 60_000;
beforeAll(warmUp, 30_000);
afterEach(resetCompanyFixture);

// Okta without an authorization server of its own.
function orgServer() {
  const p = newProvider();
  p.tokenAddress = `${OKTA}/oauth2/v1/token`;
  return p;
}
// Goes to a day after now, with a turn of the check there. A session that
// nobody uses for 30 days ends, so these are used on the way.
function days(...sessions: string[]) {
  const from = Date.now();
  return async (day: number) => {
    const goal = from + day * DAY * MIN;
    const left = () => (goal - Date.now()) / MIN;
    while (left() > 0) {
      await turnAfter(Math.min(left(), 20 * DAY));
      sessions.forEach(signedIn);
    }
  };
}
const holdFrom = (name: string) =>
  getCompanyAccount(idOf(name))!.lastGoodAt + DAY * MIN;

describe("the end of a sign-in", () => {
  it.each([
    ["Okta's own server", OKTA, `${OKTA}/oauth2/v1/token`, true],
    [
      "an authorization server at Okta",
      `${OKTA}/oauth2/default`,
      `${OKTA}/oauth2/default/v1/token`,
      false,
    ],
    ["another provider", OKTA, `${OKTA}/token`, false],
    [
      "the same path for another issuer",
      `${OKTA}/idp`,
      `${OKTA}/oauth2/v1/token`,
      false,
    ],
  ])("at %s", async (_name, issuer, tokenAddress, ends) => {
    const p = newProvider(issuer);
    p.tokenAddress = tokenAddress;
    const { srv, sessions } = await connectedOffice(["Anna"], p);
    const to = days(sessions.Anna);
    await to(89);
    // The last good answer is of now, so only the 90 days can end it.
    later(22.5 * HOUR);
    expect(signedIn(sessions.Anna)).toBe("Anna");
    later(0.75 * HOUR);
    expect(signedIn(sessions.Anna)).toBe(ends ? null : "Anna");
    if (!ends) return;

    // The provider would refuse the token now, and the office does not ask.
    p.endRefreshTokensOf("anna");
    p.requests.length = 0;
    await turnAfter(2 * HOUR);
    expect(p.requests).toEqual([]);
    expect(companyStanding(idOf("Anna"))).toBe("hold");
    expect(pausedMembers().map((m) => m.cause)).toEqual(["sign_in_again"]);
    expect(failingChecks()).toEqual([]);
    const b = new Browser(srv);
    await b.signIn(p);
    expect([b.user(), signedIn(sessions.Anna)]).toEqual(["Anna", "Anna"]);
  });

  it.each([
    ["counts from a new sign-in that brings a token", {}, "Anna"],
    // The provider still counts from the first one.
    ["stays at one that brings none", { noRefreshToken: true }, null],
  ] as const)("%s, also after a restart", async (_name, faults, who) => {
    const { srv, p, sessions } = await connectedOffice(["Anna"], orgServer());
    const to = days(sessions.Anna);
    await to(40);
    p.faults = faults;
    const b = new Browser(srv);
    await b.signIn(p);
    expect(b.user()).toBe("Anna");
    p.faults = {};
    fx.server = await srv.restart();
    await to(89);
    later(23.25 * HOUR);
    expect(signedIn(sessions.Anna)).toBe(who);
  });

  it("is known for the account that an owner connects by a test", async () => {
    const { srv, owner } = await connectedOffice([], orgServer());
    const { test } = await settings(srv, owner);
    const offer = test?.ok ? test.offer : null;
    expect(
      await confirmOffer(srv, owner.rawSessionId, "Morgan", offer),
    ).toEqual([204, undefined]);
    const left = getCompanyToken(idOf("Morgan"))!.endsAt! - Date.now();
    expect(Math.abs(left - (90 * DAY - HOUR) * MIN)).toBeLessThan(MIN);
  });

  // A machine can start with a wrong clock and correct it later.
  it("takes nothing away while the clock is a year ahead", async () => {
    const { p } = await connectedOffice(["Anna"], orgServer());
    await turnAfter(365 * DAY);
    expect(companyStanding(idOf("Anna"))).toBe("hold");
    expect(p.seen("token")).toEqual([]);
    await turnAfter(-365 * DAY + 16);
    expect(companyStanding(idOf("Anna"))).toBe("open");
    expect(p.seen("token")).toHaveLength(1);
  });
});

describe("the notice", () => {
  it("comes 30 days before the end, also to a page that is open, and goes with a sign-in", async () => {
    const { srv, owner, p, sessions } = await connectedOffice(
      ["Anna"],
      orgServer(),
    );
    startOfficeCompanyChecks();
    await companyCheckTurn();
    const to = days(sessions.Anna, owner.rawSessionId);
    await to(58);
    expect(await notice(srv, sessions.Anna)).toBeNull();
    const tab = await srv.connectWs(sessions.Anna);
    await tab.waitFor("session_context");
    // No longer steps: a hold would close the page.
    await turnAfter(23 * HOUR);
    await turnAfter(23 * HOUR);
    expect(noticesOn(tab)).toEqual([null]);
    await turnAfter(23 * HOUR);
    const want = {
      kind: "sign-in-again",
      at: getCompanyToken(idOf("Anna"))!.endsAt!,
    } as const;
    await until(() => noticesOn(tab).length > 1);
    expect(noticesOn(tab)).toEqual([null, want]);
    expect(await notice(srv, sessions.Anna)).toEqual(want);
    // An owner with no company account.
    expect(await notice(srv, owner.rawSessionId)).toBeNull();
    await turnAfter(16);
    expect(noticesOn(tab)).toHaveLength(2);

    await new Browser(srv).signIn(p);
    await until(() => noticesOn(tab).at(-1) === null);
    expect(await notice(srv, sessions.Anna)).toBeNull();
  });

  it.each([
    ["24 hours after the last good answer", 0],
    // 23 hours are left of the 90 days then.
    ["at the end of the sign-in, when that is earlier", 89],
  ])("says for a new client that the pause is %s", async (_name, day) => {
    const { srv, owner, people, sessions } = await connectedOffice(
      ["Anna"],
      orgServer(),
    );
    const to = days(sessions.Anna, owner.rawSessionId);
    await to(day);
    const { endsAt } = getCompanyToken(idOf("Anna"))!;
    const next = newProvider(OKTA, { clientId: "next-client" });
    installProviders(next);
    next.person = staff("it-admin");
    await goLive(srv, owner, next);
    const want = {
      kind: "sign-in-again",
      at: day ? endsAt! : holdFrom("Anna"),
    } as const;
    expect(await notice(srv, sessions.Anna)).toEqual(want);
    await putEnabled(srv, owner, false);
    expect(await notice(srv, sessions.Anna)).toBeNull();
    await putEnabled(srv, owner, true);
    expect(await notice(srv, sessions.Anna)).toEqual(want);
    next.person = people.Anna;
    await new Browser(srv).signIn(next);
    expect(await notice(srv, sessions.Anna)).toBeNull();
  });

  it("asks for the new account after a change of the provider, and the page of the account offers it", async () => {
    const { srv, owner, sessions } = await connectedOffice(["Anna"]);
    sessions.Bo = (await srv.seedMember("Bo")).rawSessionId;
    const earlier = async (name: string) =>
      (await account(srv, sessions[name], name)).earlier;
    expect(await earlier("Anna")).toBe(false);
    const next = newProvider(ENTRA);
    installProviders(next);
    next.person = staff("it-admin");
    await goLive(srv, owner, next);
    expect(await notice(srv, sessions.Anna)).toEqual({
      kind: "connect-again",
      at: holdFrom("Anna"),
    });
    expect(await notice(srv, sessions.Bo)).toBeNull();
    expect([await earlier("Anna"), await earlier("Bo")]).toEqual([true, false]);
    // Nothing to do while it is off.
    await putEnabled(srv, owner, false);
    expect(await earlier("Anna")).toBe(false);
    await putEnabled(srv, owner, true);

    next.person = staff("anna");
    await connect(srv, sessions.Anna, "Anna", next);
    expect(await notice(srv, sessions.Anna)).toBeNull();
    expect(await account(srv, sessions.Anna, "Anna")).toMatchObject({
      connected: true,
      earlier: false,
    });
  });

  it.each([
    ["the same provider", OKTA, "sign-in-again"],
    ["another provider", ENTRA, "connect-again"],
  ] as const)(
    "tells an owner with the account of a test that its values wait, at %s",
    async (_name, issuer, dropped) => {
      const { srv, owner } = await connectedOffice([]);
      const session = owner.rawSessionId;
      const next = newProvider(issuer, { clientId: "next-client" });
      installProviders(next);
      next.person = staff("morgan");
      const test = async () => {
        await putSettings(srv, owner, requestOf(next));
        await runTest(srv, owner, next);
        return (await settings(srv, owner)).test;
      };
      const passed = await test();
      expect(
        await confirmOffer(
          srv,
          session,
          "Morgan",
          passed?.ok ? passed.offer : null,
        ),
      ).toEqual([204, undefined]);
      const waits = {
        kind: "take-new-values",
        at: holdFrom("Morgan"),
      } as const;
      expect(await notice(srv, session)).toEqual(waits);
      // Nothing fails: the values wait for this owner.
      await companyCheckTurn();
      expect(failingChecks()).toEqual([]);

      await putSettings(srv, owner, { draft: null });
      expect(await notice(srv, session)).toEqual({ ...waits, kind: dropped });
      await test();
      expect(await notice(srv, session)).toEqual(waits);
      await chooseAccess(srv, owner, { allowedGroups: null });
      expect((await putEnabled(srv, owner, true)).status).toBe(200);
      expect(await notice(srv, session)).toBeNull();
    },
  );
});
