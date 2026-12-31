// Voice is one card with two tabs, Office-wide and Personal (task 6b3e5565),
// and its notes stand once under the card, for both. The tabs themselves (the
// keys, the look, one stop) are the ones of Model providers:
// IntegrationsView.provider-tabs.dom.test.tsx. What a panel shows and saves:
// VoiceSection.dom.test.tsx and VoiceSection.office.dom.test.tsx.

import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { dataChips } from "../test-support/data-values.ts";
import { savedMarkKind } from "../test-support/saved-mark.ts";

setUpDomTestFile();

const { ApiError, setApiShim } = await import("../api.ts");
const { IntegrationsFake } =
  await import("../test-support/integrations-fake.ts");
const { act, fireEvent } = await import("@testing-library/react");
const { USERS, card, click, open, page, pick, stateFor, tab } =
  await import("../test-support/integrations-page-fixture.ts");
const { openTab, panels, reachable, scopeTab } =
  await import("../test-support/provider-tabs-fixture.ts");
const { selfUserRecord } = await import("../test-support/language-fixture.tsx");
afterAll(() => setApiShim(null));

type View = Awaited<ReturnType<typeof open>>;
type UserRecord = import("../../shared/types.ts").UserRecord;
type VoiceChoice = import("../../shared/voice.ts").VoiceChoice;
type Scope = "office" | "personal";
type Kind = "voiceInput" | "voiceOutput";

const OFFICE = "/api/office/voice";

let fake: InstanceType<typeof IntegrationsFake>;
const serve = (owner: boolean) => {
  fake = new IntegrationsFake(
    { username: owner ? "Ricky" : "Stephen", owner },
    ["Ricky", "Stephen", "Lena"],
  ).install();
};
beforeEach(() => serve(true));

// The viewer with their own full record, which holds their picks.
function viewer(
  owner: boolean,
  picks: Partial<UserRecord> = {},
  officeVoice?: VoiceChoice,
  users: Map<string, unknown> = USERS,
) {
  const [id, name, role] = owner
    ? (["u1", "Ricky", "owner"] as const)
    : (["u2", "Stephen", "member"] as const);
  const state = stateFor(
    name,
    id,
    role,
    new Map([
      ...users,
      [
        name.toLowerCase(),
        { ...selfUserRecord(null), id, name, role, ...picks },
      ],
    ]),
  );
  return {
    ...state,
    sessionContext: { ...state.sessionContext!, officeVoice },
  };
}
const openVoice = (
  state: ReturnType<typeof viewer> = viewer(true),
  request: Record<string, unknown> = {},
) => open(state, { request: { tab: "voice", ...request } });

const radio = (view: View, scope: Scope, kind: Kind, value: string) => {
  const name = scope === "office" ? `officeV${kind.slice(1)}` : kind;
  const el = card(view, scope).querySelector<HTMLInputElement>(
    `input[name="${name}"][value="${value}"]`,
  );
  if (!el) throw new Error(`no ${scope} ${kind}=${value}`);
  return el;
};

// Every note but the mic's, which is about one panel's own mic: its name, and
// "(out of reach)" for one that the open tab does not show.
const notes = (view: View) =>
  [...view.container.querySelectorAll<HTMLElement>("[data-voice-note]")]
    .filter((el) => !el.dataset.voiceNote!.startsWith("mic-"))
    .map((el) => {
      expect(el.textContent.trim()).not.toBe("");
      return reachable(el)
        ? el.dataset.voiceNote!
        : `${el.dataset.voiceNote} (out of reach)`;
    })
    .sort();
const FREE = ["google-free"];
const SENT = ["google-free", "where"];
const ALL = ["google-free", "google-limit", "where"];

// The marked rows, by the choice or the state that each one holds.
const markedRows = (view: View) =>
  [...view.container.querySelectorAll<HTMLElement>("[data-voice-marked]")].map(
    (el) => {
      const row = [
        ...(el.querySelector('input[name="voiceInput"]') ? ["mic"] : []),
        ...(el.querySelector('input[name="voiceOutput"]') ? ["read"] : []),
        ...(el.hasAttribute("data-voice-calls") ? ["calls"] : []),
      ].join("+");
      return reachable(el) ? row : `${row} (out of reach)`;
    },
  );

describe("which tab is open", () => {
  it("an owner starts on Office-wide, a member on Personal, and a chat's phone or mic button on Personal with its own row", async () => {
    const at = (scope: Scope) => ({
      open: [scope],
      office: scope === "office" ? "shown" : "held",
      personal: scope === "personal" ? "shown" : "held",
    });
    for (const [owner, request, scope, marked] of [
      [true, {}, "office", []],
      [false, {}, "personal", []],
      [true, { voiceRow: "calls" }, "personal", ["calls"]],
      [false, { voiceRow: "calls" }, "personal", ["calls"]],
      [true, { voiceRow: "mic" }, "personal", ["mic"]],
      [false, { voiceRow: "mic" }, "personal", ["mic"]],
    ] as const) {
      serve(owner);
      const view = await openVoice(viewer(owner), request);
      expect({
        owner,
        request,
        open: openTab(view),
        ...panels(view),
        marked: markedRows(view),
      }).toEqual({
        owner,
        request,
        ...at(scope),
        marked: [...marked],
      });
      view.unmount();
    }
  });

  it("opens on Personal for a member picked on another tab, and the tab names them", async () => {
    const view = await open(viewer(true));
    await tab(view, "variables");
    await pick(view, "Stephen");
    await tab(view, "voice");
    expect({
      open: openTab(view),
      member: card(view, "personal").getAttribute("data-integrations-member"),
      named: dataChips(scopeTab(view, "personal")),
    }).toEqual({ open: ["personal"], member: "Stephen", named: ["Stephen"] });
    await click(card(view, "personal").querySelector("[data-back-to-yours]"));
    expect({
      open: openTab(view),
      named: dataChips(scopeTab(view, "personal")),
    }).toEqual({ open: ["personal"], named: [] });
  });

  // With Office-wide open, the owner sees nothing else of either.
  it("marks the Personal tab for a voice change by someone else, and says once that a picked member left", async () => {
    fake.changes = [
      { time: Date.now(), by: "Lena", kind: "voice", action: "set" },
    ];
    const view = await openVoice();
    const dots = () =>
      [...view.container.querySelectorAll("[data-changes-dot]")].map((el) =>
        el.closest("[data-scope-tab]")?.getAttribute("data-scope-tab"),
      );
    expect({ open: openTab(view), dots: dots() }).toEqual({
      open: ["office"],
      dots: ["personal"],
    });
    await pick(view, "Lena");
    expect(dots()).toEqual([]);

    await click(scopeTab(view, "office"));
    const without = new Map(USERS);
    without.delete("lena");
    view.rerender(page(viewer(true, {}, undefined, without)));
    await act(async () => {});
    expect(
      [...view.container.querySelectorAll("[data-member-gone]")].map((el) => [
        reachable(el),
        dataChips(el),
      ]),
    ).toEqual([[true, ["Lena"]]]);
  });
});

// A mark is visible while it says something, and a descendant's own
// `visibility: visible` shows through a panel that is held out of sight.
it("a save that failed keeps its mark through a tab change, and shows nothing over the other tab", async () => {
  const shim = fake.handle.bind(fake);
  setApiShim(async (method, path, body) => {
    if (method === "PATCH") throw new ApiError(500, "internal", "Disk full");
    return shim(method, path, body);
  });
  const view = await openVoice();
  for (const scope of ["office", "personal"] as const) {
    await click(scopeTab(view, scope));
    fireEvent.click(radio(view, scope, "voiceInput", "openai"));
    await act(async () => {});
    const mark = () =>
      savedMarkKind(radio(view, scope, "voiceInput", "openai"));
    expect({ scope, mark: mark() }).toEqual({ scope, mark: "error" });

    await click(scopeTab(view, scope === "office" ? "personal" : "office"));
    const held = card(view, scope).closest<HTMLElement>("[inert]");
    expect({
      scope,
      hidden: held?.style.visibility,
      through: [...(held?.querySelectorAll<HTMLElement>("*") ?? [])].filter(
        (el) => el.style.visibility === "visible",
      ).length,
    }).toEqual({ scope, hidden: "hidden", through: 0 });

    await click(scopeTab(view, scope));
    expect({ scope, mark: mark() }).toEqual({ scope, mark: "error" });
  }
  // The panels were never built again.
  expect(fake.requests("GET", OFFICE)).toHaveLength(1);
});

// Nil, 2026-12-25: "The same notes show in both cards. Show them once, under
// both cards". And 2026-12-24: a note only for an engine that is in use, here
// on either tab. Calls are always on Google, so the free key's note stays.
describe("the notes under the card", () => {
  it("stand once under both panels, for what either one uses, whichever tab is open", async () => {
    for (const [owner, office, own, shown] of [
      [true, {}, {}, FREE],
      [true, { voiceInput: "google" }, {}, SENT],
      [false, { voiceOutput: "google" }, {}, ALL],
      [true, {}, { voiceOutput: "openai" }, SENT],
      [true, { voiceOutput: "google" }, { voiceOutput: "google" }, ALL],
      [false, { voiceInput: "openai" }, { voiceOutput: "google" }, ALL],
    ] as const) {
      serve(owner);
      fake.officeVoice = { ...fake.officeVoice, ...office };
      const view = await openVoice(viewer(owner, own));
      for (const scope of ["office", "personal"] as const) {
        await click(scopeTab(view, scope));
        expect({ office, own, owner, scope, notes: notes(view) }).toEqual({
          office,
          own,
          owner,
          scope,
          notes: [...shown],
        });
      }
      const under = [
        ...view.container.querySelectorAll('[data-voice-note^="google"]'),
      ].every(
        (el) =>
          (card(view, "personal").compareDocumentPosition(el) &
            Node.DOCUMENT_POSITION_FOLLOWING) !==
          0,
      );
      expect(under).toBe(true);
      view.unmount();
    }
  });

  it("follow a pick at once and the member on the card, in the same words for everyone", async () => {
    // Stephen picked nothing, and an office default applies to them.
    fake.voices.set("stephen", {
      voiceOutput: "google",
      picked: { voiceInput: null, voiceOutput: null, voiceName: null },
      office: { voiceOutput: "google" },
    });
    const view = await openVoice();
    const words = new Set<string>();
    const seen = () => {
      const where = view.container.querySelector('[data-voice-note="where"]');
      if (where) words.add(where.textContent);
      return notes(view);
    };
    expect(seen()).toEqual(FREE);

    // Before the save lands.
    const release = fake.hold(OFFICE);
    await click(radio(view, "office", "voiceOutput", "google"));
    expect(seen()).toEqual(ALL);
    await act(async () => release());
    expect(seen()).toEqual(ALL);
    await click(radio(view, "office", "voiceOutput", "browser"));
    expect(seen()).toEqual(FREE);

    await click(scopeTab(view, "personal"));
    await click(radio(view, "personal", "voiceInput", "openai"));
    expect(seen()).toEqual(SENT);
    await click(radio(view, "personal", "voiceInput", "browser"));
    expect(seen()).toEqual(FREE);

    await pick(view, "Stephen");
    expect(seen()).toEqual(ALL);
    // Nothing of theirs stays while the next member's answer is out, or after.
    const lena = fake.hold("/api/users/Lena/voice");
    await pick(view, "Lena");
    expect(seen()).toEqual(FREE);
    await act(async () => lena());
    expect(seen()).toEqual(FREE);
    await pick(view, "Stephen");
    expect(seen()).toEqual(ALL);
    await pick(view, "");
    expect(seen()).toEqual(FREE);
    expect(words.size).toBe(1);
  });

  // The panel draws the default that the session knows until its route
  // answers. After a failed read it shows no choice, so no note is about one.
  it("claim nothing about a panel whose read failed", async () => {
    const shim = fake.handle.bind(fake);
    let fail: () => void = () => {};
    setApiShim((method, path, body) =>
      path === OFFICE
        ? new Promise((_, reject) => {
            fail = () => reject(new ApiError(503, "x", "down"));
          })
        : shim(method, path, body),
    );
    const view = await openVoice(
      viewer(
        true,
        { voiceInput: "browser", voiceOutput: "browser" },
        { voiceOutput: "google" },
      ),
    );
    expect(notes(view)).toEqual(ALL);
    await act(async () => fail());
    expect(card(view, "office").querySelectorAll('[role="alert"]').length).toBe(
      1,
    );
    expect(notes(view)).toEqual(FREE);
  });
});
