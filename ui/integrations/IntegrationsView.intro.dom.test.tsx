// The lines above the cards (task 8d8c95f0): each tab's own intro, and for a
// member one line more on what owners set up and what they can add. An owner
// never gets that line, and Browser Use shows its intro alone to both roles.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const { setApiShim } = await import("../api.ts");
const { IntegrationsFake } =
  await import("../test-support/integrations-fake.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const { MEMBER, OWNER, open, page, tab } =
  await import("../test-support/integrations-page-fixture.ts");
afterAll(() => setApiShim(null));

const { t } = translatorFor("en");

const INTRO = {
  providers: "integrations.tabIntro.providers",
  mcp: "integrations.tabIntro.mcp",
  secrets: "integrations.tabIntro.secrets",
  variables: "integrations.tabIntro.variables",
  voice: "integrations.tabIntro.voice",
  browser: "browser.intro",
  computer: "computer.intro",
} as const;
type Tab = keyof typeof INTRO;
const TABS = Object.keys(INTRO) as Tab[];

type View = Awaited<ReturnType<typeof open>>;
type State = typeof OWNER;
const NO_SESSION = { ...OWNER, sessionContext: null } as unknown as State;

function serve(owner: boolean) {
  new IntegrationsFake({ username: owner ? "Ricky" : "Stephen", owner }, [
    "Ricky",
    "Stephen",
  ]).install();
}
beforeEach(() => window.localStorage.clear());
afterEach(() => window.localStorage.clear());

// What stands above the open tab's intro in its column: "none", the member's
// line, or any other text as it reads.
function aboveIntro(view: View, id: Tab): string {
  const intros = [...view.container.querySelectorAll("p")].filter((p) =>
    p.textContent.startsWith(t(INTRO[id])),
  );
  expect([id, intros.length]).toEqual([id, 1]);
  const above = intros[0]!.previousElementSibling;
  if (!above) return "none";
  return above.textContent === t("integrations.memberIntro")
    ? "member line"
    : above.textContent;
}

describe("the lines above the cards", () => {
  for (const [role, state] of [
    ["owner", OWNER],
    ["member", MEMBER],
  ] as const)
    it(`${role}: each tab's intro${role === "member" ? ", under the member's line except on Browser Use" : " alone"}`, async () => {
      serve(role === "owner");
      const view = await open(state);
      const above: Record<string, string> = {};
      for (const id of TABS) {
        await tab(view, id);
        above[id] = aboveIntro(view, id);
      }
      expect(above).toEqual(
        Object.fromEntries(
          TABS.map((id) => [
            id,
            role === "member" && id !== "browser" ? "member line" : "none",
          ]),
        ),
      );
    });

  // The page can draw before the session says who is viewing. It then holds
  // the lines this device drew last, so the cards do not move when the
  // session arrives (AGENTS.md "UI rules"); a first visit holds an owner's.
  it("before the session, holds the lines the device drew last", async () => {
    // Draws the page with no session, then with one: the lines in each.
    const load = async (state: State) => {
      serve(state === OWNER);
      const view = await open(NO_SESSION);
      const held = aboveIntro(view, "providers");
      await act(async () => view.rerender(page(state)));
      const loaded = aboveIntro(view, "providers");
      view.unmount();
      return [held, loaded];
    };
    expect(await load(OWNER)).toEqual(["none", "none"]);
    // The first load as a member on this device has nothing to go by.
    expect(await load(MEMBER)).toEqual(["none", "member line"]);
    expect(await load(MEMBER)).toEqual(["member line", "member line"]);
    // An owner signs in on the same device.
    expect(await load(OWNER)).toEqual(["member line", "none"]);
    expect(await load(OWNER)).toEqual(["none", "none"]);
  });
});
