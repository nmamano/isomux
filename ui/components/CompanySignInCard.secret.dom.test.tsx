// Settings -> Office -> Sign-in -> Company sign-in (task ab6183d8): the day on
// which the client secret ends.
//
// What this freezes:
//   - the day goes out only when the owner changed it, or typed a new secret and
//     its day: the office drops the day of an old secret by itself;
//   - an owner who used the day once sees its field without a click;
//   - the line on the card is about the live secret while the switch is on.
//
// The values around it are in CompanySignInCard.dom.test.tsx, and what the
// office does with the day in server/test-support/company-sign-in-secret-end.test.ts.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import type {
  CompanyProviderWire,
  CompanySignInWire,
} from "../../shared/contract-shapes.ts";
import { formatDay } from "../../shared/i18n/time.ts";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { setApiShim } = await import("../api.ts");
const { click, discardPrompt, sidebarRow, type } =
  await import("../test-support/drill-in-fixture.tsx");
const {
  OKTA,
  button,
  card,
  field,
  find,
  openForm,
  pick,
  sent,
  there,
  endCard,
  resetCard,
} = await import("../test-support/company-card-fixture.tsx");
type View = Awaited<ReturnType<typeof card>>;

beforeEach(resetCard);
afterEach(endCard);
afterAll(() => setApiShim(null));

const inDays = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const [ONE, OTHER] = ["2031-01-20", "2032-02-29"];
const withDay = (secretEndsOn: string | null): CompanyProviderWire => ({
  ...OKTA,
  secretEndsOn,
});
const day = (view: View) => field(view, "secretEndsOn");
const secret = (view: View) => field(view, "clientSecret");
// Whether what is under "More" shows.
const more = (view: View) => day(view)?.closest("details")?.open;
// What a click on "Save and test" sends of the secret and its day.
async function saves(view: View): Promise<Record<string, unknown> | null> {
  await click(button(view, "test"));
  const put = sent().find(([method]) => method === "PUT");
  if (!put) return null;
  const { clientSecret, secretEndsOn } = put[2] as Record<string, unknown>;
  return {
    ...(clientSecret === undefined ? {} : { clientSecret }),
    ...(secretEndsOn === undefined ? {} : { secretEndsOn }),
  };
}

describe("the field", () => {
  it("shows the saved day, and shows at once where there is one", async () => {
    for (const [state, want] of [
      [{}, ["", false]],
      [{ provider: withDay(null) }, ["", false]],
      [{ provider: withDay(ONE) }, [ONE, true]],
      [{ provider: withDay(ONE), draft: withDay(OTHER) }, [OTHER, true]],
      [{ provider: withDay(ONE), draft: withDay(null) }, ["", false]],
    ] as [Partial<CompanySignInWire>, unknown[]][]) {
      const view = await card(state);
      if (!state.provider) await openForm(view);
      const got: unknown[] = [day(view)?.type, day(view)?.value, more(view)];
      expect([state, ...got]).toEqual([state, "date", ...want]);
      view.unmount();
    }
  });

  it("is not there for Google, whose secrets have no end", async () => {
    const google = {
      ...withDay(null),
      issuer: "https://accounts.google.com",
      domain: "acme.example",
    };
    const view = await card({ provider: google });
    expect(day(view) !== null).toBe(false);
    view.unmount();
  });

  it.each<
    [string, string | null, (view: View) => Promise<unknown>, object | null]
  >([
    ["nothing", ONE, async () => {}, null],
    ["a day", null, (v) => type(day(v), ONE), { secretEndsOn: ONE }],
    ["another day", ONE, (v) => type(day(v), OTHER), { secretEndsOn: OTHER }],
    ["no day any more", ONE, (v) => type(day(v), ""), { secretEndsOn: null }],
    [
      "a new secret, which has no day",
      ONE,
      async (v) => {
        await type(secret(v), "n3xt");
        expect(day(v)?.value).toBe("");
      },
      { clientSecret: "n3xt" },
    ],
    [
      "a new secret and then its day",
      ONE,
      async (v) => {
        await type(secret(v), "n3xt");
        await type(day(v), OTHER);
        expect(day(v)?.value).toBe(OTHER);
      },
      { clientSecret: "n3xt", secretEndsOn: OTHER },
    ],
    [
      "the day and then its new secret",
      ONE,
      async (v) => {
        await type(day(v), OTHER);
        await type(secret(v), "n3xt");
        expect(day(v)?.value).toBe(OTHER);
      },
      { clientSecret: "n3xt", secretEndsOn: OTHER },
    ],
    [
      "a new secret that the owner took back",
      ONE,
      async (v) => {
        await type(secret(v), "n3xt");
        await type(secret(v), "");
        expect(day(v)?.value).toBe(ONE);
      },
      null,
    ],
  ])("sends %s", async (_what, before, change, want) => {
    const view = await card({ provider: withDay(before), blockers: [] });
    await change(view);
    expect(await saves(view)).toEqual(want as Record<string, unknown> | null);
    view.unmount();
  });

  it("is empty for another client or provider, which has another secret", async () => {
    const view = await card({ provider: withDay(ONE), blockers: [] });
    await type(field(view, "clientId"), "other-client");
    expect(day(view)?.value).toBe("");
    await type(day(view), OTHER);
    expect(day(view)?.value).toBe(OTHER);
    await pick(view, "other");
    expect(day(view)?.value).toBe("");
    view.unmount();
  });

  it("moves nothing while the owner types a secret", async () => {
    for (const [before, open] of [
      [ONE, true],
      [null, false],
    ] as const) {
      const view = await card({ provider: withDay(before), blockers: [] });
      await type(secret(view), "n3xt");
      expect([before, more(view)]).toEqual([before, open]);
      view.unmount();
    }
  });

  it("asks before the owner leaves another day unsaved", async () => {
    const view = await card({ provider: withDay(ONE), blockers: [] }, true);
    await type(day(view), OTHER);
    await click(sidebarRow(view, "office:general"));
    expect(discardPrompt(view) !== null).toBe(true);
    expect(day(view)?.value).toBe(OTHER);
    view.unmount();
  });
});

describe("the line", () => {
  const LIVE = { enabled: true, live: true, blockers: [] };
  it("says from 30 days before that the live secret ends, and then that it did", async () => {
    for (const [what, state, want] of [
      ["far away", { ...LIVE, provider: withDay(inDays(32)) }, null],
      ["no day", { ...LIVE, provider: withDay(null) }, null],
      ["soon", { ...LIVE, provider: withDay(inDays(29)) }, "soon"],
      ["tomorrow", { ...LIVE, provider: withDay(inDays(1)) }, "soon"],
      ["over", { ...LIVE, provider: withDay(inDays(-1)) }, "over"],
      ["long over", { ...LIVE, provider: withDay("2020-01-01") }, "over"],
      ["off", { provider: withDay(inDays(5)), blockers: [] }, null],
      [
        "only the new values",
        { ...LIVE, provider: withDay(null), draft: withDay(inDays(5)) },
        null,
      ],
      [
        "the live values, while new ones wait",
        { ...LIVE, provider: withDay(inDays(5)), draft: withDay(null) },
        "soon",
      ],
    ] as [string, Partial<CompanySignInWire>, string | null][]) {
      const view = await card(state);
      const line = find(view, "secret-ends");
      expect([what, line?.dataset.companySecretEnds ?? null]).toEqual([
        what,
        want,
      ]);
      if (want)
        expect(line?.textContent).toContain(
          formatDay("en", state.provider!.secretEndsOn!),
        );
      view.unmount();
    }
  });

  it("goes with a new secret that is live", async () => {
    const view = await card({
      ...LIVE,
      provider: withDay(inDays(5)),
      draft: withDay(null),
    });
    expect(there(view, "secret-ends")).toBe(true);
    await click(button(view, "use-new"));
    expect(there(view, "secret-ends")).toBe(false);
    view.unmount();
  });
});
