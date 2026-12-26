// Company sign-in, the day on which the client secret ends (task ab6183d8,
// part 3): who keeps it, and the owners' card about it, over the real routes and
// in the real office.
//
// What this freezes:
//   - the day belongs to one secret: a kept one keeps it, a new one has none;
//   - it is a reminder only: another day asks for no test and changes no way in,
//     and a damaged one closes nothing;
//   - the card says the day, comes 30 and 7 days before it, and each time once.
//
// When the card opens, for whom, and when it closes: company-sign-in/
// owner-cards.test.ts. The field and the line on the page:
// ui/components/CompanySignInCard.secret.dom.test.tsx. Zero LLM.

import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { companyCheckTurn } from "../company-sign-in/check.ts";
import { startOfficeCompanyChecks } from "../company-sign-in/office-checks.ts";
import { formatDay } from "../../shared/i18n/time.ts";
import {
  ENTRA,
  GOOGLE,
  api,
  chooseAccess,
  code,
  fx,
  goLive,
  later,
  newProvider,
  putEnabled,
  putSettings,
  requestOf,
  runTest,
  settings,
  shownOffice,
  staff,
  storedFiles,
  turnAfter,
  warmUp,
} from "./company-sign-in-fixture.ts";
import {
  block,
  cards,
  comes,
  openOffice,
  type Office,
  person,
  resetNewPeople,
} from "./new-people-fixture.ts";
import { installProviders } from "./oidc-test-provider.ts";

const DAY = 24 * 60;
beforeAll(warmUp, 30_000);
afterEach(resetNewPeople);

// The day that is so many days from now, in UTC.
const inDays = (days: number) =>
  new Date(Date.now() + days * DAY * 60_000).toISOString().slice(0, 10);
const [ONE, OTHER] = ["2027-01-20", "2028-02-29"];
type Req = Parameters<typeof requestOf>[1];
const file = (o: Pick<Office, "srv">, name: string) =>
  join(o.srv.stateRoot, "company-sign-in", name);
const restarted = async (
  o: Office,
  beforeBoot?: () => void,
): Promise<Office> => {
  const srv = (fx.server = await o.srv.restart({ beforeBoot }));
  startOfficeCompanyChecks();
  await companyCheckTurn();
  return { ...o, srv };
};
// A save of the live values, but for `over`. The secret stays, unless `over` has
// one.
async function saved(o: Pick<Office, "srv" | "owner" | "p">, over: Req) {
  const { clientSecret: _kept, ...live } = requestOf(o.p);
  const r = await putSettings(o.srv, o.owner, { ...live, ...over });
  expect([r.status, code(r)]).toEqual([200, undefined]);
  return settings(o.srv, o.owner);
}

describe("the day", () => {
  it("stays with its secret, and a new secret has none until an owner says it", async () => {
    const { srv, owner } = await shownOffice();
    const good = requestOf(newProvider());
    const { clientSecret: secret, ...kept } = good;
    const other = newProvider(ENTRA, { secret: "of-entra" });
    const steps: [string, object, string | null][] = [
      ["none", good, null],
      ["a day for the kept secret", { ...kept, secretEndsOn: ONE }, ONE],
      ["other values", { ...kept, groupsClaim: "roles" }, ONE],
      ["the same secret again", { ...kept, clientSecret: secret }, ONE],
      ["another day", { ...kept, secretEndsOn: OTHER }, OTHER],
      ["a new secret", { ...kept, clientSecret: "n3xt" }, null],
      ["a new one with its day", { ...good, secretEndsOn: ONE }, ONE],
      ["no day", { ...kept, secretEndsOn: null }, null],
      [
        "a day that is over",
        { ...kept, secretEndsOn: "2020-01-01" },
        "2020-01-01",
      ],
      ["another provider", requestOf(other), null],
      ["its day", requestOf(other, { secretEndsOn: ONE }), ONE],
      [
        "Google, whose secrets have no end",
        requestOf(newProvider(GOOGLE), { secretEndsOn: ONE }),
        null,
      ],
    ];
    for (const [what, body, want] of steps) {
      const r = await putSettings(srv, owner, body);
      expect([what, r.status]).toEqual([what, 200]);
      const { draft } = await settings(srv, owner);
      expect([what, draft?.secretEndsOn]).toEqual([what, want]);
    }
  });

  it("is refused when it is none, and nothing is saved", async () => {
    const { srv, owner } = await shownOffice();
    const good = requestOf(newProvider(), { secretEndsOn: ONE });
    await putSettings(srv, owner, good);
    const before = storedFiles(srv);
    for (const secretEndsOn of [
      "2027-02-29",
      "2027-13-01",
      "2027-1-5",
      "1999-12-31",
      "2101-01-01",
      "2027-01-20T10:00:00Z",
      "soon",
      "",
      7,
      true,
      [ONE],
    ]) {
      const r = await putSettings(srv, owner, { ...good, secretEndsOn });
      expect([secretEndsOn, r.status, code(r)]).toEqual([
        secretEndsOn,
        422,
        "invalid_secret_end",
      ]);
    }
    expect(storedFiles(srv)).toEqual(before);
    for (const secretEndsOn of ["2000-01-01", "2028-02-29", "2100-12-31"])
      expect(
        (await putSettings(srv, owner, { ...good, secretEndsOn })).status,
      ).toBe(200);
  });

  it("changes nothing but itself: no test, no draft, no other secret, no page that is old", async () => {
    const o = await openOffice();
    const before = await settings(o.srv, o.owner);
    const secret = readFileSync(file(o, "client-secret"), "utf8");
    expect(await saved(o, { secretEndsOn: ONE })).toEqual({
      ...before,
      provider: { ...before.provider!, secretEndsOn: ONE },
    });
    expect(readFileSync(file(o, "client-secret"), "utf8")).toBe(secret);
    expect((await comes(o, person("Nora"))).user).toBe("Nora");
    const now = await restarted(o);
    expect((await settings(now.srv, now.owner)).provider?.secretEndsOn).toBe(
      ONE,
    );

    // New values that passed their test keep that too.
    const { draft } = await saved(now, { groupsClaim: "roles" });
    expect(draft?.secretEndsOn).toBe(ONE);
    await runTest(now.srv, now.owner, now.p);
    const tested = await settings(now.srv, now.owner);
    expect(tested.blockers).not.toContain("test_needed");
    const then = await saved(now, {
      groupsClaim: "roles",
      secretEndsOn: OTHER,
    });
    expect([then.draft?.secretEndsOn, then.blockers]).toEqual([
      OTHER,
      tested.blockers,
    ]);
    // The live secret is the same one, and its day is that of the live values.
    expect(then.provider?.secretEndsOn).toBe(ONE);
  });

  it("is the live one again when an owner types the live secret, after a draft with another", async () => {
    const o = await openOffice();
    await saved(o, { secretEndsOn: ONE });
    const { draft } = await saved(o, {
      clientSecret: "n3xt",
      secretEndsOn: OTHER,
    });
    expect(draft?.secretEndsOn).toBe(OTHER);
    const now = await saved(o, { clientSecret: o.p.clientSecret });
    expect([now.draft, now.provider?.secretEndsOn]).toEqual([null, ONE]);
  });

  it.each<[string, Record<string, unknown>]>([
    [
      "from before there was a day",
      { secretEndsOn: undefined, secretTold: undefined },
    ],
    ["with a damaged day", { secretEndsOn: "2027-99-99" }],
    ["with a day of another kind", { secretEndsOn: 7, secretTold: 7 }],
  ])("a file %s keeps everybody in", async (_what, broken) => {
    const o = await openOffice();
    await saved(o, { secretEndsOn: inDays(5) });
    const now = await restarted(o, () => {
      const stored = JSON.parse(readFileSync(file(o, "settings.json"), "utf8"));
      expect(stored.live.secretEndsOn).toBe(inDays(5));
      stored.live = { ...stored.live, ...broken };
      writeFileSync(file(o, "settings.json"), JSON.stringify(stored));
    });
    const { enabled, provider } = await settings(now.srv, now.owner);
    expect([enabled, provider?.secretEndsOn]).toEqual([true, null]);
    expect((await comes(now, person("Nora"))).user).toBe("Nora");
    expect(await cards(now.srv, now.session)).toEqual([]);
  });
});

describe("the card", () => {
  const ids = async (o: Office) =>
    (await cards(o.srv, o.session)).map((a) => a.id);
  async function dismiss(o: Office): Promise<void> {
    const [id, ...more] = await ids(o);
    expect([id === undefined, more]).toEqual([false, []]);
    const r = await api(o.srv, `/api/asks/${id}/dismiss`, {
      method: "POST",
      session: o.session,
      body: {},
    });
    expect(r.status).toBeLessThan(300);
  }
  // The live secret ends in so many days, and a turn of the check.
  async function ends(o: Office, days: number | null): Promise<void> {
    await saved(o, { secretEndsOn: days === null ? null : inDays(days) });
    await companyCheckTurn();
  }

  it("says the day, comes twice, and each time once, over a restart too", async () => {
    const o = await openOffice();
    await ends(o, 40);
    const day = inDays(40);
    expect(await ids(o)).toEqual([]);
    await turnAfter(11 * DAY);
    const [card] = await cards(o.srv, o.session);
    expect(card).toMatchObject({ priority: "P2" });
    expect([
      card.page,
      card.companyPausedCard,
      card.companyWaitingCard,
    ]).toEqual([undefined, undefined, undefined]);
    expect(card.prompt).toContain(formatDay("en", day));
    await dismiss(o);
    await turnAfter(DAY);
    expect(await ids(o)).toEqual([]);
    const now = await restarted(o);
    expect(await ids(now)).toEqual([]);
    later(15 * DAY);
    // The session of the owner is kept alive by its use.
    await ids(now);
    await turnAfter(7 * DAY);
    expect((await cards(now.srv, now.session))[0].prompt).toContain(
      formatDay("en", day),
    );
    await dismiss(now);
    const last = await restarted(now);
    await turnAfter(3 * DAY);
    expect(await ids(last)).toEqual([]);
    await turnAfter(10 * DAY);
    expect(await ids(last)).toEqual([]);
  });

  it.each<[string, (o: Office) => Promise<unknown>]>([
    ["the day is gone", (o) => saved(o, { secretEndsOn: null })],
    ["the day is far away now", (o) => saved(o, { secretEndsOn: inDays(90) })],
    ["company sign-in is off", (o) => putEnabled(o.srv, o.owner, false)],
    [
      "another provider is live",
      async (o) => {
        const next = newProvider(ENTRA);
        next.person = staff("it-admin");
        installProviders(next);
        await goLive(o.srv, o.owner, next);
      },
    ],
  ])("closes when %s", async (_what, change) => {
    const o = await openOffice();
    await ends(o, 20);
    expect(await ids(o)).toHaveLength(1);
    await change(o);
    await companyCheckTurn();
    expect(await ids(o)).toEqual([]);
  });

  it("is only about the live secret, and comes again for another day and for a new one", async () => {
    const o = await openOffice();
    await saved(o, { clientSecret: "n3xt", secretEndsOn: inDays(5) });
    await companyCheckTurn();
    expect(await ids(o)).toEqual([]);
    await putSettings(o.srv, o.owner, { draft: null });

    await ends(o, 20);
    await dismiss(o);
    // New values that wait say nothing about the live secret.
    await ends(o, 21);
    await saved(o, { clientSecret: "n3xt", secretEndsOn: inDays(90) });
    await companyCheckTurn();
    expect((await cards(o.srv, o.session))[0]?.prompt).toContain(
      formatDay("en", inDays(21)),
    );
    await putSettings(o.srv, o.owner, { draft: null });
    await dismiss(o);
    // The owner corrects the day.
    await ends(o, 22);
    await dismiss(o);
    // Another claim, with the same secret: the owners know its day.
    await saved(o, { groupsClaim: "roles" });
    await runTest(o.srv, o.owner, o.p);
    await chooseAccess(o.srv, o.owner, { allowedGroups: null });
    expect((await putEnabled(o.srv, o.owner, true)).status).toBe(200);
    expect(await settings(o.srv, o.owner)).toMatchObject({
      draft: null,
      provider: { groupsClaim: "roles", secretEndsOn: inDays(22) },
    });
    await companyCheckTurn();
    expect(await ids(o)).toEqual([]);

    // A new secret that ends on the same day.
    o.p.clientSecret = "n3xt";
    await saved(o, {
      groupsClaim: "roles",
      clientSecret: "n3xt",
      secretEndsOn: inDays(22),
    });
    await runTest(o.srv, o.owner, o.p);
    expect((await putEnabled(o.srv, o.owner, true)).status).toBe(200);
    await companyCheckTurn();
    expect(await ids(o)).toHaveLength(1);
  });

  // Values that waited while the owners were told of the live secret.
  it.each<[string, NonNullable<Req>, number]>([
    [
      "the same secret and day bring no second one",
      { secretEndsOn: inDays(20) },
      0,
    ],
    ["another day brings one", { secretEndsOn: inDays(22) }, 1],
    [
      "another secret brings one",
      { clientSecret: "n3xt", secretEndsOn: inDays(20) },
      1,
    ],
  ])("when new values go live, %s", async (_what, waits, count) => {
    const o = await openOffice();
    await saved(o, { secretEndsOn: inDays(20) });
    const { draft } = await saved(o, { groupsClaim: "roles", ...waits });
    expect(draft?.secretEndsOn).toBe(waits.secretEndsOn!);
    await companyCheckTurn();
    await dismiss(o);
    o.p.clientSecret = waits.clientSecret ?? o.p.clientSecret;
    await runTest(o.srv, o.owner, o.p);
    await chooseAccess(o.srv, o.owner, { allowedGroups: null });
    expect((await putEnabled(o.srv, o.owner, true)).status).toBe(200);
    expect((await settings(o.srv, o.owner)).draft).toBeNull();
    await companyCheckTurn();
    expect(await ids(o)).toHaveLength(count);
  });

  it("comes also when the disk is full, and once when it works again", async () => {
    const o = await openOffice();
    await saved(o, { secretEndsOn: inDays(20) });
    const before = await settings(o.srv, o.owner);
    const end = block(o.srv, "company-sign-in/settings.json");
    await companyCheckTurn();
    const [card, ...more] = await ids(o);
    expect([card === undefined, more]).toEqual([false, []]);
    await companyCheckTurn();
    expect(await ids(o)).toEqual([card]);
    end();
    await companyCheckTurn();
    expect(await ids(o)).toEqual([card]);
    expect(await settings(o.srv, o.owner)).toEqual(before);
  });
});
