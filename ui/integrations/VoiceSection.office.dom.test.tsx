// The office's voice default on the Integrations Voice tab (task d1333d7b): the
// Office-wide card, which an owner sets and a member sees disabled, and the
// "Office default" choice that a personal or a member's card gets where a
// default applies. The rest of the card is VoiceSection.dom.test.tsx; what the
// server keeps and sends is server/test-support/routes-office-voice.test.ts.
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { dataChips } from "../test-support/data-values.ts";
import { savedMarkKind } from "../test-support/saved-mark.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { VoiceSection } = await import("./VoiceSection.tsx");
const { asMember, onLanguage, selfUserRecord, withOfficeVoice } =
  await import("../test-support/language-fixture.tsx");
const { setApiShim, ApiError } = await import("../api.ts");
const { createElement } = await import("react");
const { VOICE_CENTS_PER_MINUTE, VOICE_NAMES } =
  await import("../../shared/voice.ts");
const { en } = await import("../../shared/i18n/en.ts");

type VoiceChoice = import("../../shared/voice.ts").VoiceChoice;
type UserRecord = import("../../shared/types.ts").UserRecord;
type AppState = import("../store.tsx").AppState;
type Key = { source: string; name: string } | null;

const OFFICE = "/api/office/voice";
const STEPHEN = "/api/users/Stephen/voice";
const ME = "/api/me/preferences";
const GOOGLE_KEY = "GEMINI_VOICE_API_KEY";
const officeKey: Key = { source: "office_variable", name: GOOGLE_KEY };

let reads: Record<string, () => Promise<unknown>> = {};
let patches: [string, unknown][] = [];
let failSaves = false;
beforeEach(() => {
  reads = {
    "/api/voice": async () => ({ keys: { openai: null, google: officeKey } }),
  };
  patches = [];
  failSaves = false;
  setApiShim(async (method, path, body) => {
    if (method === "GET" && reads[path]) return reads[path]();
    if (method === "PATCH") {
      patches.push([path, body]);
      if (failSaves) throw new ApiError(500, "internal", "Disk full");
      return undefined;
    }
    return {};
  });
});
afterAll(() => setApiShim(null));

const officeHas = (voice: Record<string, unknown>, google: Key = officeKey) => {
  reads[OFFICE] = async () => ({
    voiceInput: "browser",
    voiceOutput: "browser",
    voiceName: null,
    keys: { openai: null, google },
    ...voice,
  });
};

function page(
  target: "self" | "office" | "Stephen",
  over: Partial<UserRecord> = {},
  state: Partial<AppState> = {},
) {
  const self = { ...selfUserRecord(null), ...over };
  const props =
    target === "self"
      ? {}
      : target === "office"
        ? { target: { kind: "office" } }
        : { target: { kind: "member", username: target } };
  return onLanguage(null, createElement(VoiceSection, props as never), {
    users: new Map([[self.name.toLowerCase(), self]]),
    ...state,
  });
}
type View = ReturnType<typeof render>;
async function settle() {
  await act(async () => {});
}
async function show(...args: Parameters<typeof page>): Promise<View> {
  const view = render(page(...args));
  await settle();
  return view;
}

const inputs = (view: View, name: string) => [
  ...view.container.querySelectorAll<HTMLInputElement>(
    `input[type="radio"][name="${name}"]`,
  ),
];
const values = (view: View, name: string) =>
  inputs(view, name).map((el) => el.value);
const checked = (view: View, name: string) =>
  inputs(view, name)
    .filter((el) => el.checked)
    .map((el) => el.value);
const radio = (view: View, name: string, value: string) => {
  const el = inputs(view, name).find((input) => input.value === value);
  if (!el) throw new Error(`no ${name}=${value}`);
  return el;
};
async function choose(view: View, name: string, value: string) {
  fireEvent.click(radio(view, name, value));
  await settle();
}
const voices = (view: View, name = "voiceName") => {
  const el = view.container.querySelector<HTMLSelectElement>(
    `select[name="${name}"]`,
  );
  if (!el) throw new Error(`no ${name}`);
  return el;
};
const list = (view: View, name?: string) => {
  const el = voices(view, name);
  return { value: el.value, disabled: el.disabled };
};
// The controls that take a click (happy-dom has no :enabled).
const enabled = (view: View) =>
  [
    ...view.container.querySelectorAll<HTMLInputElement>("input, select"),
  ].filter((el) => !el.disabled).length;
const ENGINES = ["browser", "google", "openai"];

describe("the Office-wide card", () => {
  it("shows the default, saves each change of an owner to the office, and Browser clears an engine", async () => {
    officeHas({ voiceOutput: "google", voiceName: "Leda" });
    const view = await show("office");
    // Its own names: with those of the personal card, the browser would make
    // one group of the two.
    expect([
      values(view, "officeVoiceInput"),
      values(view, "officeVoiceOutput"),
    ]).toEqual([ENGINES, ENGINES]);
    expect(checked(view, "officeVoiceInput")).toEqual(["browser"]);
    expect(checked(view, "officeVoiceOutput")).toEqual(["google"]);
    expect(list(view, "officeVoiceName")).toEqual({
      value: "Leda",
      disabled: false,
    });

    await choose(view, "officeVoiceInput", "openai");
    fireEvent.change(voices(view, "officeVoiceName"), {
      target: { value: "Puck" },
    });
    await settle();
    expect(list(view, "officeVoiceName").value).toBe("Puck");
    await choose(view, "officeVoiceOutput", "browser");
    expect(patches).toEqual([
      [OFFICE, { voiceInput: "openai" }],
      [OFFICE, { voiceName: "Puck" }],
      [OFFICE, { voiceOutput: "browser" }],
    ]);
    expect([
      checked(view, "officeVoiceInput"),
      checked(view, "officeVoiceOutput"),
    ]).toEqual([["openai"], ["browser"]]);
    view.unmount();
  });

  it("a save that fails goes back, and its row says so", async () => {
    officeHas({ voiceInput: "google" });
    failSaves = true;
    const view = await show("office");
    await choose(view, "officeVoiceInput", "openai");
    expect(patches).toHaveLength(1);
    expect(checked(view, "officeVoiceInput")).toEqual(["google"]);
    expect([
      savedMarkKind(radio(view, "officeVoiceInput", "google")),
      savedMarkKind(radio(view, "officeVoiceOutput", "google")),
    ]).toEqual(["error", "idle"]);
    view.unmount();
  });

  it("a member sees the same default, with every control disabled", async () => {
    officeHas({ voiceInput: "openai", voiceOutput: "google" });
    const controls = (view: View) =>
      [...view.container.querySelectorAll("input, select")].map((el) => [
        el.getAttribute("name"),
        (el as HTMLInputElement).value,
        (el as HTMLInputElement).checked,
      ]);
    const owner = await show("office");
    const drawn = controls(owner);
    expect([drawn.length, enabled(owner)]).toEqual([7, 7]);
    owner.unmount();
    const { record, state } = asMember();
    const view = await show("office", record, state);
    expect(controls(view)).toEqual(drawn);
    expect(enabled(view)).toBe(0);
    view.unmount();
  });

  // Nothing here is about the reader's own mic or their own key.
  it("Calls and the key lines are about the office's keys, in the office's words", async () => {
    const own = await show("self", { voiceOutput: "google" });
    const where = (view: View) =>
      view.container.querySelector('[data-voice-note="where"]')!.textContent;
    const ownWhere = where(own);
    own.unmount();
    const lines: Record<string, string> = {};
    for (const [who, over, state] of [
      ["owner", {}, {}],
      ["member", asMember().record, asMember().state],
    ] as const)
      for (const [source, calls] of [
        ["office_variable", "ready"],
        ["server", "ready"],
        ["office_secret", "key"],
        ["none", "key"],
      ] as const) {
        officeHas(
          { voiceOutput: "google" },
          source === "none" ? null : { source, name: GOOGLE_KEY },
        );
        const view = await show("office", over, state);
        const row = view.container.querySelector("[data-voice-calls]")!;
        const line = view.container.querySelectorAll("[data-key-engine]");
        expect({
          who,
          source,
          calls: row.getAttribute("data-voice-calls"),
          marked: row.hasAttribute("data-voice-marked"),
          lines: [...line].map((el) => el.getAttribute("data-key-source")),
          named: dataChips(line[0]),
        }).toEqual({
          who,
          source,
          calls,
          marked: false,
          lines: [source],
          named: [GOOGLE_KEY],
        });
        lines[`${who} ${source}`] = line[0].textContent;
        expect(where(view)).not.toBe(ownWhere);
        view.unmount();
      }
    // With no key an owner adds it, and a member asks an owner.
    expect(lines["member none"]).not.toBe(lines["owner none"]);
    expect(lines["owner none"]).not.toBe(lines["owner office_secret"]);
  });
});

describe("the office default on a member's own card", () => {
  const OFFICE_BOTH = {
    voiceInput: "openai",
    voiceOutput: "google",
    voiceName: "Leda",
  } as const satisfies VoiceChoice;

  it("is the first choice of a row where a default applies, in use until the member picks", async () => {
    for (const [office, own, mic, readAloud] of [
      // No default, or none that a key of theirs can run: the row as it was.
      [{}, {}, [ENGINES, "browser"], [ENGINES, "browser"]],
      [{ voiceName: "Leda" }, {}, [ENGINES, "browser"], [ENGINES, "browser"]],
      [
        { voiceInput: "openai" },
        {},
        [["office", ...ENGINES], "office"],
        [ENGINES, "browser"],
      ],
      [
        OFFICE_BOTH,
        { voiceInput: "browser", voiceOutput: "google" },
        [["office", ...ENGINES], "browser"],
        [["office", ...ENGINES], "google"],
      ],
    ] as const) {
      const view = await show("self", own, withOfficeVoice(office));
      const row = (name: string) => [values(view, name), checked(view, name)];
      expect({
        office,
        own,
        mic: row("voiceInput"),
        readAloud: row("voiceOutput"),
      }).toEqual({
        office,
        own,
        mic: [[...mic[0]], [mic[1]]],
        readAloud: [[...readAloud[0]], [readAloud[1]]],
      });
      view.unmount();
    }
  });

  it("names the engine and its price, and the notes and key lines are the ones of that engine", async () => {
    const view = await show("self", {}, withOfficeVoice(OFFICE_BOTH));
    for (const [name, engine, cents] of [
      ["voiceInput", "openai", VOICE_CENTS_PER_MINUTE.mic.openai],
      ["voiceOutput", "google", VOICE_CENTS_PER_MINUTE.readAloud.google],
    ] as const) {
      const text = radio(view, name, "office").closest("label")!.textContent;
      expect([
        name,
        text.includes(en[`integrations.voice.${engine}`]),
        text.includes(String(cents)),
      ]).toEqual([name, true, true]);
    }
    expect(
      [...view.container.querySelectorAll("[data-key-engine]")]
        .map((el) => el.getAttribute("data-key-engine"))
        .sort(),
    ).toEqual(["google", "openai"]);
    expect(
      view.container.querySelector('[data-voice-note="google-limit"]') !== null,
    ).toBe(true);
    view.unmount();
  });

  it("a pick saves the engine, and the way back clears the pick, with the voice for read aloud", async () => {
    const picked = { voiceName: "Puck" } as const;
    const office = withOfficeVoice(OFFICE_BOTH);
    const view = await show("self", {}, office);
    await choose(view, "voiceInput", "google");
    await choose(view, "voiceInput", "office");
    expect(checked(view, "voiceInput")).toEqual(["office"]);
    await choose(view, "voiceOutput", "google");
    fireEvent.change(voices(view), { target: { value: picked.voiceName } });
    await settle();
    expect(patches.splice(0)).toEqual([
      [ME, { voiceInput: "google" }],
      [ME, { voiceInput: null }],
      [ME, { voiceOutput: "google" }],
      [ME, picked],
    ]);
    // The record catches up.
    view.rerender(page("self", { voiceOutput: "google", ...picked }, office));
    await settle();
    expect(list(view)).toEqual({ value: "Puck", disabled: false });
    await choose(view, "voiceOutput", "office");
    expect(patches).toEqual([[ME, { voiceOutput: null, voiceName: null }]]);
    expect(checked(view, "voiceOutput")).toEqual(["office"]);
    expect(list(view)).toEqual({ value: "Leda", disabled: true });
    view.unmount();
  });

  // A voice picked while the row follows the office would have no way back: the
  // choice that clears it is already checked.
  it("the voice list shows the voice in use, and is disabled while the row follows the office", async () => {
    for (const [office, own, shown] of [
      [OFFICE_BOTH, {}, "Leda"],
      // A name that the engine has is the member's own.
      [OFFICE_BOTH, { voiceName: "Puck" }, "Puck"],
      [
        { voiceOutput: "openai", voiceName: "cedar" },
        { voiceName: "Puck" },
        "cedar",
      ],
    ] as const) {
      const view = await show("self", own, withOfficeVoice(office));
      expect({ own, list: list(view) }).toEqual({
        own,
        list: { value: shown, disabled: true },
      });
      expect(voices(view).options).toHaveLength(
        VOICE_NAMES[office.voiceOutput].length,
      );
      // Their own pick of the same engine keeps the voice, and opens the list.
      await choose(view, "voiceOutput", office.voiceOutput);
      expect({ own, list: list(view) }).toEqual({
        own,
        list: { value: shown, disabled: false },
      });
      view.unmount();
    }
  });

  // session_context comes again: an owner's change shows with no reload.
  it("follows a change of the default while the card is open", async () => {
    const view = await show("self", {}, withOfficeVoice({}));
    expect(checked(view, "voiceOutput")).toEqual(["browser"]);
    view.rerender(page("self", {}, withOfficeVoice(OFFICE_BOTH)));
    await settle();
    expect(checked(view, "voiceOutput")).toEqual(["office"]);
    expect(list(view).value).toBe("Leda");
    view.rerender(
      page(
        "self",
        {},
        withOfficeVoice({ voiceOutput: "openai", voiceName: "cedar" }),
      ),
    );
    await settle();
    expect(list(view).value).toBe("cedar");
    view.rerender(page("self", {}, withOfficeVoice({})));
    await settle();
    expect([values(view, "voiceOutput"), checked(view, "voiceOutput")]).toEqual(
      [ENGINES, ["browser"]],
    );
    expect(patches).toEqual([]);
    view.unmount();
  });
});

// The viewer here is an owner whose own default would say something else.
it("an owner on a member's card reads that member's picks and default, and gives them the way back", async () => {
  reads[STEPHEN] = async () => ({
    voiceInput: "google",
    voiceOutput: "google",
    // What is heard: they picked cedar, and Google has no cedar.
    voiceName: "Kore",
    picked: { voiceInput: null, voiceOutput: "google", voiceName: "cedar" },
    office: { voiceInput: "google" },
    keys: { openai: null, google: officeKey },
  });
  const view = await show(
    "Stephen",
    {},
    withOfficeVoice({ voiceInput: "openai", voiceOutput: "openai" }),
  );
  expect([values(view, "voiceInput"), checked(view, "voiceInput")]).toEqual([
    ["office", ...ENGINES],
    ["office"],
  ]);
  expect(
    radio(view, "voiceInput", "office").closest("label")!.textContent,
  ).toContain(en["integrations.voice.google"]);
  expect([values(view, "voiceOutput"), checked(view, "voiceOutput")]).toEqual([
    ENGINES,
    ["google"],
  ]);
  expect(list(view)).toEqual({ value: "Kore", disabled: false });
  await choose(view, "voiceOutput", "openai");
  expect(list(view).value).toBe("cedar");
  await choose(view, "voiceInput", "browser");
  await choose(view, "voiceInput", "office");
  expect(checked(view, "voiceInput")).toEqual(["office"]);
  expect(patches).toEqual([
    [STEPHEN, { voiceOutput: "openai" }],
    [STEPHEN, { voiceInput: "browser" }],
    [STEPHEN, { voiceInput: null }],
  ]);
  view.unmount();
});

// Nothing is set on a guess. A failed read says so, as on Variables and
// Secrets: a card that only stays dim looks broken.
it("a card that reads a route takes no pick until the answer, and says when the read failed", async () => {
  for (const [target, path] of [
    ["office", OFFICE],
    ["Stephen", STEPHEN],
  ] as const) {
    let fail: (e: Error) => void = () => {};
    reads[path] = () => new Promise((_, reject) => (fail = reject));
    const view = await show(target);
    const state = () => ({
      target,
      drawn: view.container.querySelectorAll("input").length,
      enabled: enabled(view),
      alert: !!view.queryByRole("alert")?.textContent.trim(),
      dots: view.container.querySelector("[data-loading-dots]") !== null,
    });
    expect(state()).toEqual({
      target,
      drawn: 6,
      enabled: 0,
      alert: false,
      dots: true,
    });
    await act(async () => fail(new ApiError(503, "x", "down")));
    expect(state()).toMatchObject({
      target,
      enabled: 0,
      alert: true,
      dots: false,
    });
    view.unmount();
  }
});

// The session already knows the viewer's part of the default, so the card
// draws it at once and the answer seldom moves anything. It is a guess: the
// answer wins, also when it says that there is none.
it("a card that waits for its route draws the default that the viewer has, and the answer replaces it", async () => {
  const none = { voiceInput: "browser", voiceOutput: "browser" };
  const keys = { openai: null, google: officeKey };
  for (const [target, path, prefix, drawn, answers] of [
    [
      "office",
      OFFICE,
      "officeV",
      ["google", "openai"],
      [
        [{ ...none, voiceInput: "openai" }, ["openai", "browser"]],
        [none, ["browser", "browser"]],
      ],
    ],
    [
      "Stephen",
      STEPHEN,
      "v",
      ["office", "office"],
      [
        [
          {
            voiceInput: "openai",
            voiceOutput: "google",
            picked: { voiceInput: "openai", voiceOutput: null },
            office: { voiceOutput: "google" },
          },
          ["openai", "office"],
        ],
        [
          {
            ...none,
            picked: { voiceInput: null, voiceOutput: null },
            office: {},
          },
          ["browser", "browser"],
        ],
      ],
    ],
  ] as const) {
    for (const [answer, after] of answers) {
      let land: (res: unknown) => void = () => {};
      reads[path] = () => new Promise((resolve) => (land = resolve));
      const view = await show(
        target,
        {},
        withOfficeVoice({ voiceInput: "google", voiceOutput: "openai" }),
      );
      const picks = () => [
        ...checked(view, `${prefix}oiceInput`),
        ...checked(view, `${prefix}oiceOutput`),
      ];
      expect({ target, picks: picks(), enabled: enabled(view) }).toEqual({
        target,
        picks: [...drawn],
        enabled: 0,
      });
      await act(async () => land({ voiceName: null, keys, ...answer }));
      expect({ target, picks: picks() }).toEqual({
        target,
        picks: [...after],
      });
      expect(enabled(view)).toBeGreaterThan(0);
      view.unmount();
    }
  }
});
