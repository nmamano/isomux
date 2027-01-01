// The Integrations Voice tab (tasks 4481e64b, 29f0c0b1): what the mic and read
// aloud use, saved per member on each change, what each engine costs, whether
// calls are ready, and where the key of each engine in use comes from. It names the source only, never a
// value.
import { beforeEach, afterAll, expect, it } from "bun:test";
import { setUpDomTestFile, stubGlobal } from "../test-support/dom.ts";
import { dataChips } from "../test-support/data-values.ts";
import { savedMarkKind, savedMarkOf } from "../test-support/saved-mark.ts";

setUpDomTestFile();

const { fireEvent, render, act } = await import("@testing-library/react");
const { VoiceSection } = await import("./VoiceSection.tsx");
const { asMember, onLanguage, selfUserRecord } =
  await import("../test-support/language-fixture.tsx");
const { appShell } = await import("../test-support/app-shell.ts");
const { ANDROID_ISOMUX_APP } = await import("../test-support/ios-browsers.ts");
const { openAppChannel } = await import("../app-channel.ts");
const { runTestFileResets } = await import("../test-file-resets.ts");
const { setApiShim, ApiError } = await import("../api.ts");
const { createElement } = await import("react");
const { DEFAULT_VOICE_NAMES, VOICE_CENTS_PER_MINUTE, VOICE_NAMES } =
  await import("../../shared/voice.ts");
const { formatNumber } = await import("../../shared/i18n/number.ts");

type UserRecord = import("../../shared/types.ts").UserRecord;

type Engine = "openai" | "google";
type Key = { source: string; name: string } | null;
const VOICE_KEY = {
  openai: "OPENAI_VOICE_API_KEY",
  google: "GEMINI_VOICE_API_KEY",
};
const GENERAL_KEY = { openai: "OPENAI_API_KEY", google: "GEMINI_API_KEY" };
// The row that puts an engine in use.
const ON = {
  openai: { voiceInput: "openai" },
  google: { voiceOutput: "google" },
} as const;

let keys: Record<Engine, Key> = { openai: null, google: null };
// When set, GET /api/voice answers with it.
let statusRead: Promise<unknown> | null = null;
let patches: unknown[] = [];
// When set, each PATCH waits for its own answer: settle it with null (saved)
// or an Error (failed).
let held: ((failure: Error | null) => void)[] | null = null;

beforeEach(() => {
  keys = { openai: null, google: null };
  patches = [];
  statusRead = null;
  held = null;
  setApiShim(async (method, path, body) => {
    if (method === "GET" && path === "/api/voice")
      return statusRead ?? { keys };
    if (method === "PATCH" && path === "/api/me/preferences") {
      patches.push(body);
      if (held) {
        const queue = held;
        const failure = await new Promise<Error | null>((resolve) =>
          queue.push(resolve),
        );
        if (failure) throw failure;
      }
      return undefined;
    }
    return {};
  });
});

afterAll(() => setApiShim(null));

function page(
  over: Partial<UserRecord> = {},
  state: Partial<import("../store.tsx").AppState> = {},
  language: "es" | "ca" | null = null,
) {
  const self = { ...selfUserRecord(language), ...over };
  return onLanguage(language, createElement(VoiceSection), {
    users: new Map([[self.name.toLowerCase(), self]]),
    ...state,
  });
}

// The status read and a save answer from the shim's microtasks.
async function settle() {
  await act(async () => {});
}

const radio = (c: HTMLElement, name: string, value: string) => {
  const el = c.querySelector(
    `input[type="radio"][name="${name}"][value="${value}"]`,
  );
  if (!(el instanceof HTMLInputElement)) throw new Error(`no ${name}=${value}`);
  return el;
};

const callsRow = (c: HTMLElement) =>
  c.querySelector<HTMLElement>("[data-voice-calls]");
const keyLine = (c: HTMLElement, engine: Engine) =>
  c.querySelector(`[data-key-engine="${engine}"]`);

// The member's three states read differently: set, saved as a secret (the
// server cannot use it), not set. Each says where to set the key.
it("words a usable key, a secret and no key differently, each with a Variables link", async () => {
  for (const engine of ["openai", "google"] as const) {
    const textFor = async (source: string | null) => {
      keys[engine] = source ? { source, name: VOICE_KEY[engine] } : null;
      const view = render(page(ON[engine]));
      await settle();
      const line = keyLine(view.container, engine)!;
      expect(line.getAttribute("data-key-source")).toBe(source ?? "none");
      expect(
        line.querySelector('a[href="/integrations/variables"]'),
        String(source),
      ).not.toBeNull();
      const text = line.textContent;
      view.unmount();
      return text;
    };
    const usable = await textFor("member_variable");
    const secret = await textFor("member_secret");
    const none = await textFor(null);
    expect(new Set([usable, secret, none]).size).toBe(3);
  }
});

// An env var name is a protocol value, so it is matched literally. With no
// key the tab points at the voice key only: OPENAI_API_KEY changes how Codex
// signs in.
it("names the variable it found, and only the voice key when none is set", async () => {
  for (const engine of ["openai", "google"] as const) {
    const lineFor = async (key: Key) => {
      keys[engine] = key;
      const view = render(page(ON[engine]));
      await settle();
      const text = keyLine(view.container, engine)!.textContent;
      view.unmount();
      return text;
    };
    const [voice, general] = [VOICE_KEY[engine], GENERAL_KEY[engine]];
    expect(await lineFor({ source: "member_variable", name: voice })).toContain(
      voice,
    );
    const fallback = await lineFor({
      source: "office_variable",
      name: general,
    });
    expect(fallback).toContain(general);
    expect(fallback).not.toContain(voice);
    const none = await lineFor(null);
    expect(none).toContain(voice);
    expect(none).not.toContain(general);
  }
});

// Calls use Google whatever the rows pick, so its line is always there, once.
it("shows one key line for Google, under Calls, and one for OpenAI where a row uses it", async () => {
  for (const [prefs, engines] of [
    [{}, ["google"]],
    [ON.google, ["google"]],
    [{ voiceInput: "google", voiceOutput: "google" }, ["google"]],
    [ON.openai, ["google", "openai"]],
    [{ voiceOutput: "openai" }, ["google", "openai"]],
    [{ ...ON.openai, ...ON.google }, ["google", "openai"]],
  ] as const) {
    const view = render(page(prefs));
    await settle();
    const lines = (root: ParentNode) =>
      [...root.querySelectorAll("[data-key-engine]")].map((el) =>
        el.getAttribute("data-key-engine"),
      );
    expect({ prefs, shown: lines(view.container) }).toEqual({
      prefs,
      shown: [...engines],
    });
    expect(lines(callsRow(view.container)!)).toEqual(["google"]);
    view.unmount();
  }
});

// The notes that the member sees: one that only keeps its place is not one.
const notes = (c: HTMLElement) =>
  [...c.querySelectorAll<HTMLElement>("[data-voice-note]")]
    .filter((note) => {
      for (let el: HTMLElement | null = note; el; el = el.parentElement)
        if (
          el.hidden ||
          el.style.visibility === "hidden" ||
          el.style.display === "none"
        )
          return false;
      return true;
    })
    .map((note) => {
      expect(note.textContent.trim()).toBeTruthy();
      return note.getAttribute("data-voice-note");
    })
    .sort();

// Nil, 2026-12-24: "the instructions for specific voice providers should only
// appear when selecting that option". The other notes stand under the card, for
// both tabs: IntegrationsView.voice-tabs.dom.test.tsx.
// A device with no recognizer for the browser's mic says so in its place (task
// b198ae59), and so does one whose recognizer has not the member's language.
const RECOGNIZERS = {
  none: undefined,
  any: class {},
  "no model": class {
    static available = async () => "unavailable";
  },
};
it("shows the mic's note for the mic that is picked and for this device, and no other note", async () => {
  for (const [recognizer, prefs, shown] of [
    ["any", {}, ["mic-browser"]],
    ["none", {}, ["mic-browser-missing"]],
    ["no model", {}, ["mic-browser-missing"]],
    ["any", ON.openai, ["mic-recorded"]],
    ["none", ON.openai, ["mic-recorded"]],
    ["none", { voiceInput: "google" }, ["mic-recorded"]],
    ["any", ON.google, ["mic-browser"]],
    ["none", ON.google, ["mic-browser-missing"]],
  ] as const) {
    stubGlobal("SpeechRecognition", RECOGNIZERS[recognizer]);
    const saved = render(page(prefs));
    await settle();
    expect({ recognizer, prefs, notes: notes(saved.container) }).toEqual({
      recognizer,
      prefs,
      notes: [...shown],
    });
    saved.unmount();

    // The same for a pick, before its save lands.
    held = [];
    const picked = render(page());
    await settle();
    for (const [name, value] of Object.entries<string>(prefs))
      fireEvent.click(radio(picked.container, name, value));
    expect({ recognizer, prefs, picked: notes(picked.container) }).toEqual({
      recognizer,
      prefs,
      picked: [...shown],
    });
    picked.unmount();
    held = null;
  }
});

// The page can be open before the app speaks, and the app says hello again.
it("in our app, the built-in mic's note follows the app's hello", async () => {
  const real = navigator.userAgent;
  stubGlobal("SpeechRecognition", class {});
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    value: ANDROID_ISOMUX_APP,
  });
  try {
    const shell = appShell(["call"]);
    openAppChannel();
    const view = render(page());
    await settle();
    const seen = [notes(view.container)];
    for (const takes of [["dictate"], []]) {
      act(() => shell.say({ type: "hello", phone: "android", takes }));
      seen.push(notes(view.container));
    }
    expect(seen).toEqual([
      ["mic-browser-missing"],
      ["mic-browser"],
      ["mic-browser-missing"],
    ]);
    view.unmount();
  } finally {
    delete window.isomuxApp;
    runTestFileResets();
    Object.defineProperty(navigator, "userAgent", {
      configurable: true,
      value: real,
    });
  }
});

// This device says nothing about the ones that another member uses.
it("on another member's card, the browser mic's note is the usual one on every device", async () => {
  stubGlobal("SpeechRecognition", undefined);
  setApiShim(async () => ({
    voiceInput: "browser",
    voiceOutput: "browser",
    voiceName: null,
    keys,
  }));
  const view = render(
    onLanguage(
      null,
      createElement(VoiceSection, {
        target: { kind: "member", username: "Stephen" },
      } as never),
    ),
  );
  await settle();
  expect(notes(view.container)).toEqual(["mic-browser"]);
  view.unmount();
});

// Nil, 2026-12-22: "Include price comparison in the integration menu". The
// price is beside the choice, before the member picks.
const priceIn = (c: HTMLElement, name: string, value: string) =>
  radio(c, name, value)
    .closest("label")!
    .querySelector(`[data-voice-price="${value}"]`)!.textContent;

it("shows what each engine costs beside its name", async () => {
  const view = render(page());
  await settle();
  const price = (name: string, value: string) =>
    priceIn(view.container, name, value);
  expect(price("voiceOutput", "google")).toContain(
    String(VOICE_CENTS_PER_MINUTE.readAloud.google),
  );
  expect(price("voiceOutput", "openai")).toContain(
    String(VOICE_CENTS_PER_MINUTE.readAloud.openai),
  );
  expect(price("voiceInput", "google")).toContain(
    String(VOICE_CENTS_PER_MINUTE.mic.google),
  );
  expect(price("voiceInput", "openai")).toContain(
    String(VOICE_CENTS_PER_MINUTE.mic.openai),
  );
  for (const name of ["voiceInput", "voiceOutput"])
    expect(price(name, "browser")).not.toMatch(/[1-9]/);
  // Calls have one engine: a price, and nothing to pick.
  const calls = callsRow(view.container)!;
  expect(
    calls.querySelector('[data-voice-price="google"]')!.textContent,
  ).toContain(String(VOICE_CENTS_PER_MINUTE.call.google));
  expect(calls.querySelector("input, select, button")).toBeNull();
  view.unmount();
});

it("writes a price with the decimal mark of the reader's language", async () => {
  for (const language of ["es", "ca"] as const) {
    const view = render(page({}, {}, language));
    await settle();
    const cents = formatNumber(
      language,
      VOICE_CENTS_PER_MINUTE.readAloud.google,
    );
    expect(cents).toContain(",");
    expect(priceIn(view.container, "voiceOutput", "google")).toContain(cents);
    view.unmount();
  }
});

// A page build reaches the browser before the server restarts, so the answer
// can still have the shape of the older server.
it("claims nothing about a key while the status is unknown: loading, a failed read, an older server", async () => {
  const unknown = {
    loading: () => new Promise(() => {}),
    failed: () => Promise.reject(new ApiError(503, "x", "down")),
    older: () => Promise.resolve({ keySource: null, keyName: null }),
  };
  for (const [name, read] of Object.entries(unknown)) {
    statusRead = read();
    const view = render(page({ ...ON.openai, ...ON.google }));
    await settle();
    for (const engine of ["openai", "google"] as const) {
      const line = keyLine(view.container, engine);
      expect({ name, link: !!line?.querySelector("a") }).toEqual({
        name,
        link: true,
      });
      expect({ name, text: line!.textContent }).not.toMatchObject({
        text: expect.stringContaining(VOICE_KEY[engine]),
      });
      // The dots end with the read, also when it fails.
      expect({
        name,
        dots: !!line!.querySelector("[data-loading-dots]"),
      }).toEqual({ name, dots: name === "loading" });
    }
    view.unmount();
  }
});

// The record holds one voice name. A name that the list does not have would
// leave the select on another voice than the one that reads.
it("lists the voices of the picked engine, and shows the one that reads", async () => {
  const voices = (c: HTMLElement) => {
    const select = c.querySelector('select[name="voiceName"]');
    if (!(select instanceof HTMLSelectElement)) throw new Error("no voices");
    return {
      value: select.value,
      names: [...select.options].map((o) => o.value),
    };
  };
  for (const [voiceOutput, voiceName, value] of [
    ["openai", "cedar", "cedar"],
    ["openai", undefined, DEFAULT_VOICE_NAMES.openai],
    ["openai", "Puck", DEFAULT_VOICE_NAMES.openai],
    ["google", "cedar", DEFAULT_VOICE_NAMES.google],
  ] as const) {
    const view = render(page({ voiceOutput, voiceName }));
    await settle();
    expect(radio(view.container, "voiceOutput", voiceOutput).checked).toBe(
      true,
    );
    expect(voices(view.container)).toEqual({
      value,
      names: [...VOICE_NAMES[voiceOutput]],
    });
    view.unmount();
  }

  // A pick of the other engine changes the list at once and leaves the name.
  const view = render(page({ voiceOutput: "google", voiceName: "Puck" }));
  await settle();
  fireEvent.click(radio(view.container, "voiceOutput", "openai"));
  await settle();
  expect(voices(view.container).value).toBe(DEFAULT_VOICE_NAMES.openai);
  expect(patches).toEqual([{ voiceOutput: "openai" }]);
  view.unmount();
});

it("shows the saved choices, Browser when none is saved", async () => {
  const fresh = render(page());
  await settle();
  expect(radio(fresh.container, "voiceInput", "browser").checked).toBe(true);
  expect(radio(fresh.container, "voiceOutput", "browser").checked).toBe(true);
  expect(fresh.container.querySelector('select[name="voiceName"]')).toBeNull();
  fresh.unmount();

  const picked = render(page({ voiceInput: "openai", voiceOutput: "google" }));
  await settle();
  expect(radio(picked.container, "voiceInput", "openai").checked).toBe(true);
  expect(radio(picked.container, "voiceOutput", "google").checked).toBe(true);
  const select = picked.container.querySelector('select[name="voiceName"]');
  expect(select instanceof HTMLSelectElement).toBe(true);
  expect((select as HTMLSelectElement).value).toBe(DEFAULT_VOICE_NAMES.google);
  picked.unmount();
});

it("saves each change at once", async () => {
  const view = render(page({ voiceOutput: "google", voiceName: "Puck" }));
  await settle();
  expect(
    (
      view.container.querySelector(
        'select[name="voiceName"]',
      ) as HTMLSelectElement
    ).value,
  ).toBe("Puck");

  fireEvent.click(radio(view.container, "voiceInput", "openai"));
  await settle();
  fireEvent.change(view.container.querySelector('select[name="voiceName"]')!, {
    target: { value: "Leda" },
  });
  await settle();
  fireEvent.click(radio(view.container, "voiceOutput", "browser"));
  await settle();
  expect(patches).toEqual([
    { voiceInput: "openai" },
    { voiceName: "Leda" },
    { voiceOutput: "browser" },
  ]);
  view.unmount();
});

// Task b2bfd028: each row saves at once and has its own mark.
it("marks the row that saved", async () => {
  const view = render(page());
  await settle();
  const mic = () => radio(view.container, "voiceInput", "openai");
  const readAloud = () => radio(view.container, "voiceOutput", "google");
  expect([savedMarkKind(mic()), savedMarkKind(readAloud())]).toEqual([
    "idle",
    "idle",
  ]);
  fireEvent.click(mic());
  await settle();
  expect(patches).toEqual([{ voiceInput: "openai" }]);
  expect([savedMarkKind(mic()), savedMarkKind(readAloud())]).toEqual([
    "saved",
    "idle",
  ]);
  view.unmount();
});

it("shows a failure in the row that failed, and the choice goes back", async () => {
  held = [];
  const view = render(page());
  await settle();
  const mic = () => radio(view.container, "voiceInput", "browser");
  const readAloud = () => radio(view.container, "voiceOutput", "google");
  fireEvent.click(readAloud());
  await settle();
  expect(held.length).toBe(1);
  await act(async () => held![0](new ApiError(500, "internal", "Disk full")));
  await settle();
  expect(readAloud().checked).toBe(false);
  expect(savedMarkKind(readAloud())).toBe("error");
  expect(savedMarkOf(readAloud()).textContent?.trim()).not.toBe("");
  expect(savedMarkKind(mic())).toBe("idle");
  // The failure shows once, in its row.
  expect(
    view.container.querySelectorAll('[data-saved-mark="error"]').length,
  ).toBe(1);
  view.unmount();
});

it("keeps a row's mark and choice on its latest write when an earlier write fails after it", async () => {
  held = [];
  const view = render(page({ voiceOutput: "google", voiceName: "Puck" }));
  await settle();
  const select = () =>
    view.container.querySelector(
      'select[name="voiceName"]',
    ) as HTMLSelectElement;
  fireEvent.change(select(), { target: { value: "Leda" } });
  await settle();
  fireEvent.change(select(), { target: { value: "Zephyr" } });
  await settle();
  expect(patches).toEqual([{ voiceName: "Leda" }, { voiceName: "Zephyr" }]);
  expect(held.length).toBe(2);
  // The later write lands first, then the earlier one fails.
  await act(async () => held![1](null));
  await settle();
  expect(savedMarkKind(select())).toBe("saved");
  await act(async () => held![0](new ApiError(500, "internal", "Disk full")));
  await settle();
  expect(savedMarkKind(select())).toBe("saved");
  // Nor does the stale failure take back the newer choice.
  expect(select().value).toBe("Zephyr");
  view.unmount();
});

it("keeps a newer failure in the row's mark when an earlier write lands after it", async () => {
  held = [];
  const view = render(page({ voiceOutput: "google", voiceName: "Puck" }));
  await settle();
  const select = () =>
    view.container.querySelector(
      'select[name="voiceName"]',
    ) as HTMLSelectElement;
  fireEvent.change(select(), { target: { value: "Leda" } });
  await settle();
  fireEvent.change(select(), { target: { value: "Zephyr" } });
  await settle();
  expect(held.length).toBe(2);
  // The later write fails first, then the earlier one lands.
  await act(async () => held![1](new ApiError(500, "internal", "Disk full")));
  await settle();
  expect(savedMarkKind(select())).toBe("error");
  await act(async () => held![0](null));
  await settle();
  expect(savedMarkKind(select())).toBe("error");
  view.unmount();
});

// Nil at sign-off of task a1d3fa5f (task 93191798): a member whose pack lacks
// environment has no Variables tab, so the key line has no link to it; a pack
// without environment write cannot add the key, so the "no key" line sends
// the member to an owner. Each row: the line's text, and whether it links.
it("links to Variables with environment read, and sends a member without environment write to an owner", async () => {
  const lineFor = async (
    source: string | null,
    environment?: "read" | "write" | "none",
  ) => {
    keys.google = source ? { source, name: VOICE_KEY.google } : null;
    const member = asMember(environment);
    const view = render(page({ ...member.record, ...ON.google }, member.state));
    await settle();
    const line = keyLine(view.container, "google")!;
    // The text without the link's own.
    const bare = line.cloneNode(true) as HTMLElement;
    for (const a of bare.querySelectorAll("a")) a.remove();
    const row = {
      environment: environment ?? "no pack",
      text: bare.textContent.trim(),
      link: line.querySelector('a[href="/integrations/variables"]') !== null,
    };
    view.unmount();
    return row;
  };

  // No key.
  const full = await lineFor(null);
  const writer = await lineFor(null, "write");
  const reader = await lineFor(null, "read");
  const without = await lineFor(null, "none");
  expect(full.link).toBe(true);
  expect(writer).toEqual({ ...full, environment: "write" });
  expect(reader.link).toBe(true);
  expect(reader.text).not.toBe(full.text);
  expect(reader.text).toContain(VOICE_KEY.google);
  expect(without).toEqual({ ...reader, environment: "none", link: false });

  // A key found: the line stays, only the link goes.
  const found = await lineFor("member_variable");
  expect(found.link).toBe(true);
  expect(await lineFor("member_variable", "read")).toEqual({
    ...found,
    environment: "read",
  });
  expect(await lineFor("member_variable", "none")).toEqual({
    ...found,
    environment: "none",
    link: false,
  });
});

// AGENTS.md "UI rules" (task ea76bd44): a value inside a sentence is Data -
// the variable's name and the member's name, on the member's own card and on
// another member's. Sorted, so a translation may move them.
it("shows the variable and the member named in the key line as data", async () => {
  const dataIn = (el: Element) => dataChips(el).sort();
  const linesFor = async (
    source: string | null,
    options: { member?: boolean; environment?: "read" } = {},
  ) => {
    keys.google = source ? { source, name: VOICE_KEY.google } : null;
    const target = options.member
      ? ({ kind: "member", username: "Stephen" } as const)
      : undefined;
    if (target)
      setApiShim(async (method, path) => {
        if (method === "GET" && path === "/api/users/Stephen/voice")
          return {
            voiceInput: "browser",
            voiceOutput: "google",
            voiceName: DEFAULT_VOICE_NAMES.google,
            keys,
          };
        return {};
      });
    const member = options.environment
      ? asMember(options.environment)
      : { record: {}, state: {} };
    const self = { ...selfUserRecord(null), ...member.record, ...ON.google };
    const view = render(
      onLanguage(null, createElement(VoiceSection, { target } as never), {
        users: new Map([[self.name.toLowerCase(), self]]),
        ...member.state,
      }),
    );
    await settle();
    const section = view.container.querySelector("[data-integrations-card]")!;
    const key = keyLine(view.container, "google")!;
    // The Data outside the key line.
    const rest = dataChips(section, { except: "[data-key-source]" }).sort();
    const row = { source: source ?? "none", key: dataIn(key), rest };
    view.unmount();
    return row;
  };
  const KEY = VOICE_KEY.google;
  // The member's own card.
  for (const source of [
    "member_variable",
    "office_variable",
    "server",
    "member_secret",
    null,
  ])
    expect(await linesFor(source)).toEqual({
      source: source ?? "none",
      key: [KEY],
      rest: [],
    });
  // No key and no environment write: the line sends the member to an owner.
  expect(await linesFor(null, { environment: "read" })).toEqual({
    source: "none",
    key: [KEY],
    rest: [],
  });
  // Another member's card: their name too.
  for (const source of ["member_variable", null])
    expect(await linesFor(source, { member: true })).toEqual({
      source: source ?? "none",
      key: [KEY, "Stephen"],
      rest: [],
    });
});

// Task 49d3a134: a call needs a Google key that the server can use, and
// nothing of the other rows.
it("Calls says whether its key is there, whatever the mic and read aloud use", async () => {
  // The row with no key line: the engine, the price, the state.
  const row = (c: HTMLElement) => {
    const copy = callsRow(c)!.cloneNode(true) as HTMLElement;
    for (const el of copy.querySelectorAll("[data-key-engine]")) el.remove();
    return copy.textContent.trim();
  };
  const texts: Record<string, Set<string>> = {};
  for (const prefs of [{}, ON.openai, ON.google, { voiceInput: "google" }])
    for (const [source, state] of [
      ["member_variable", "ready"],
      ["office_variable", "ready"],
      ["server", "ready"],
      ["member_secret", "key"],
      ["office_secret", "key"],
      [null, "key"],
      ["failed", "unknown"],
      ["loading", "loading"],
    ] as const) {
      keys.google = source ? { source, name: GENERAL_KEY.google } : null;
      keys.openai = { source: "member_variable", name: VOICE_KEY.openai };
      statusRead =
        source === "failed"
          ? Promise.reject(new ApiError(503, "x", "down"))
          : source === "loading"
            ? new Promise(() => {})
            : null;
      const view = render(page(prefs as Partial<UserRecord>));
      await settle();
      const calls = callsRow(view.container)!;
      expect({
        prefs,
        source,
        state: calls.getAttribute("data-voice-calls"),
        dots: calls.querySelector("[data-loading-dots]") !== null,
      }).toEqual({ prefs, source, state, dots: state === "loading" });
      (texts[state] ??= new Set()).add(row(view.container));
      view.unmount();
    }
  // The key line says what is missing, so only a ready row has a word more.
  for (const state of ["ready", "key", "unknown"])
    expect({ state, texts: texts[state].size }).toEqual({ state, texts: 1 });
  expect(texts.key).toEqual(texts.unknown);
  expect(texts.ready).not.toEqual(texts.key);
});

// The call route refuses a pack without voice at write, and there is no phone
// button. The mic and read aloud still need the key.
it("a pack that cannot call has no Calls row, and Google's key line only where a row uses Google", async () => {
  for (const voice of ["write", "read", undefined] as const)
    for (const prefs of [{}, ON.google]) {
      const member = asMember("write");
      const { voice: _, ...areas } = member.record.pack!.areas;
      const pack = {
        ...member.record.pack!,
        areas: { ...areas, ...(voice ? { voice } : {}) },
      };
      const view = render(
        page({ ...member.record, pack, ...prefs }, member.state),
      );
      await settle();
      const google = voice === "write" || prefs === ON.google;
      expect({
        voice,
        prefs,
        calls: callsRow(view.container) !== null,
        key: view.container.querySelectorAll('[data-key-engine="google"]')
          .length,
      }).toEqual({
        voice,
        prefs,
        calls: voice === "write",
        key: google ? 1 : 0,
      });
      view.unmount();
    }
});
