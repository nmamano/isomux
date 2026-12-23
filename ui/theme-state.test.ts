// The theme's state (task 4cbcebd8): the theme is the member's preference, a
// pick shows at once and is saved, one PATCH at a time. The races are the
// point: the server's event for a save and the answer to its PATCH come on
// two connections, in no order, so a quick second pick must never flash back
// to the first one. `shownAfter` records what the browser drew after each
// event. The provider that runs this reducer is in
// ui/theme-provider.dom.test.tsx.

import { describe, expect, it } from "bun:test";
import { THEME_IDS, type ThemeId } from "../shared/theme-ids.ts";
import {
  initialThemeState,
  nextTheme,
  themeReducer,
  type ThemeEvent,
  type ThemeState,
} from "./theme-state.ts";

// Events that answer the PATCH in flight take its number from the state.
type Step = ThemeEvent | "saved" | "saveFailed";
const pick = (theme: ThemeId): Step => ({ type: "pick", theme });
const record = (theme: ThemeId | undefined): Step => ({
  type: "record",
  theme,
});
const REASON = "fixture: refused";

function eventOf(state: ThemeState, step: Step): ThemeEvent {
  if (typeof step === "object") return step;
  if (state.save.kind !== "saving")
    throw new Error(`${step} with no save in flight`);
  return step === "saved"
    ? { type: "saved", seq: state.save.seq }
    : { type: "saveFailed", seq: state.save.seq, reason: REASON };
}

function run(start: ThemeState, steps: Step[]) {
  let state = start;
  const shownAfter: ThemeId[] = [];
  // Each PATCH the provider would send, in order.
  const sent: ThemeId[] = [];
  let seq: number | null = null;
  for (const step of steps) {
    state = themeReducer(state, eventOf(state, step));
    shownAfter.push(state.shown);
    if (state.save.kind === "saving" && state.save.seq !== seq) {
      seq = state.save.seq;
      sent.push(state.save.sending);
    }
  }
  return {
    state,
    shownAfter,
    sent,
    end: {
      shown: state.shown,
      picked: state.picked,
      record: state.record,
      save: state.save.kind,
    },
  };
}

// A browser with no earlier pick, on a dark system.
const fresh = () => initialThemeState(null, "dark");
// A member whose record already holds `theme`.
const on = (theme: ThemeId) => run(fresh(), [record(theme)]).state;

describe("the start", () => {
  it("shows the browser's kept theme as a pick, else the system's as no pick", () => {
    const kept = initialThemeState("nord", "light");
    const none = initialThemeState(null, "light");
    expect([kept, none].map((s) => [s.shown, s.picked, s.save.kind])).toEqual([
      ["nord", true, "idle"],
      ["light", false, "idle"],
    ]);
  });
});

describe("a pick", () => {
  it("shows at once, and is the member's once saved", () => {
    const r = run(fresh(), [pick("nord"), "saved"]);
    expect(r.shownAfter).toEqual(["nord", "nord"]);
    expect(r.sent).toEqual(["nord"]);
    expect(r.end).toEqual({
      shown: "nord",
      picked: true,
      record: "nord",
      save: "idle",
    });
  });

  it("of the theme that already shows is saved too: the record may have none", () => {
    // Dark shows because the system is dark; the member picks Dark.
    const r = run(fresh(), [record(undefined), pick("dark"), "saved"]);
    expect(r.sent).toEqual(["dark"]);
    expect(r.end).toEqual({
      shown: "dark",
      picked: true,
      record: "dark",
      save: "idle",
    });
  });

  it("during a save waits for it, and only the last one is sent", () => {
    const r = run(on("light"), [
      pick("nord"),
      pick("dracula"),
      pick("dark"),
      "saved",
      "saved",
    ]);
    expect(r.shownAfter).toEqual(["nord", "dracula", "dark", "dark", "dark"]);
    expect(r.sent).toEqual(["nord", "dark"]);
    expect(r.end).toMatchObject({ record: "dark", save: "idle" });
  });

  it("back to the theme in flight sends nothing more", () => {
    const r = run(on("light"), [
      pick("nord"),
      pick("dark"),
      pick("nord"),
      "saved",
    ]);
    expect(r.sent).toEqual(["nord"]);
    expect(r.end).toMatchObject({ shown: "nord", save: "idle" });
  });
});

// The server sends each saved theme back as a record event. Every order of
// answer and event for two quick picks, from a member on Light.
describe("our own saves coming back never flash an earlier pick", () => {
  const orders: [string, Step[]][] = [
    [
      "each event before its answer",
      [record("nord"), "saved", record("dark"), "saved"],
    ],
    [
      "each event after its answer",
      ["saved", record("nord"), "saved", record("dark")],
    ],
    [
      "the first event before, the second after",
      [record("nord"), "saved", "saved", record("dark")],
    ],
  ];
  for (const [name, steps] of orders)
    it(name, () => {
      const r = run(on("light"), [pick("nord"), pick("dark"), ...steps]);
      expect(r.shownAfter).toEqual([
        "nord",
        "dark",
        ...steps.map((): ThemeId => "dark"),
      ]);
      expect(r.sent).toEqual(["nord", "dark"]);
      expect(r.end).toEqual({
        shown: "dark",
        picked: true,
        record: "dark",
        save: "idle",
      });
    });
});

describe("a pick on another device", () => {
  it("shows at once with no save in flight", () => {
    const r = run(on("light"), [record("dracula")]);
    expect(r.end).toEqual({
      shown: "dracula",
      picked: true,
      record: "dracula",
      save: "idle",
    });
    expect(r.sent).toEqual([]);
  });

  it("that lands after ours, during our save, shows once the save is done", () => {
    const r = run(on("light"), [pick("nord"), record("dracula"), "saved"]);
    expect(r.shownAfter).toEqual(["nord", "nord", "dracula"]);
    expect(r.end).toMatchObject({ record: "dracula", save: "idle" });
  });

  it("that landed before ours gives way to it", () => {
    const r = run(on("light"), [
      pick("nord"),
      record("dracula"),
      record("nord"),
      "saved",
    ]);
    expect(r.shownAfter).toEqual(["nord", "nord", "nord", "nord"]);
    expect(r.end).toMatchObject({ record: "nord", save: "idle" });
  });

  it("gives way to a newer pick that waited here", () => {
    const r = run(on("light"), [
      pick("nord"),
      record("dracula"),
      pick("dark"),
      "saved",
      "saved",
    ]);
    expect(r.shownAfter).toEqual(["nord", "nord", "dark", "dark", "dark"]);
    expect(r.sent).toEqual(["nord", "dark"]);
  });

  it("during our save gives way to picking the theme in flight again, which is sent again", () => {
    const r = run(on("light"), [
      pick("nord"),
      record("dracula"),
      pick("nord"),
      "saved",
      "saved",
    ]);
    expect(r.shownAfter).toEqual(["nord", "nord", "nord", "nord", "nord"]);
    expect(r.sent).toEqual(["nord", "nord"]);
    expect(r.end).toMatchObject({ record: "nord", save: "idle" });
  });
});

describe("the record that loads", () => {
  it("shows its theme over this browser's own earlier pick, and saves nothing", () => {
    const r = run(initialThemeState("light", "dark"), [record("nord")]);
    expect(r.end).toEqual({
      shown: "nord",
      picked: true,
      record: "nord",
      save: "idle",
    });
    expect(r.sent).toEqual([]);
  });

  it("with no theme leaves the browser as it is", () => {
    for (const start of [initialThemeState("light", "dark"), fresh()]) {
      const r = run(start, [record(undefined)]);
      expect([r.end.shown, r.end.picked, r.end.save]).toEqual([
        start.shown,
        start.picked,
        "idle",
      ]);
    }
  });

  it("with no theme, during the first pick's save, does not undo the pick", () => {
    const r = run(fresh(), [pick("nord"), record(undefined), "saved"]);
    expect(r.shownAfter).toEqual(["nord", "nord", "nord"]);
  });

  it("again with the same theme moves nothing (an unrelated edit of the record)", () => {
    // Another window's toggle moved this browser on; the record did not move.
    const r = run(on("nord"), [
      { type: "storage", theme: "light", system: "dark" },
      record("nord"),
    ]);
    expect(r.shownAfter).toEqual(["light", "light"]);
  });
});

describe("a save that fails", () => {
  it("goes back to the record's theme, says why, and sends nothing more", () => {
    const r = run(on("light"), [pick("nord"), pick("dark"), "saveFailed"]);
    expect(r.end).toEqual({
      shown: "light",
      picked: true,
      record: "light",
      save: "failed",
    });
    expect(r.state.save).toEqual({ kind: "failed", reason: REASON });
    expect(r.sent).toEqual(["nord"]);
  });

  it("with no theme on the record goes back to what the browser had: a kept pick, or the system's", () => {
    const back = [initialThemeState("dracula", "dark"), fresh()].map(
      (start) => {
        const r = run(start, [pick("nord"), "saveFailed"]);
        return [r.end.shown, r.end.picked];
      },
    );
    expect(back).toEqual([
      ["dracula", true],
      ["dark", false],
    ]);
  });

  it("after an earlier pick was saved goes back to that one, even before the record loads", () => {
    const r = run(fresh(), [
      pick("nord"),
      pick("light"),
      "saved",
      "saveFailed",
    ]);
    expect(r.sent).toEqual(["nord", "light"]);
    expect(r.end).toEqual({
      shown: "nord",
      picked: true,
      record: "nord",
      save: "failed",
    });
  });

  it("after another device's pick goes to that one", () => {
    const r = run(on("light"), [pick("nord"), record("dracula"), "saveFailed"]);
    expect(r.end).toMatchObject({ shown: "dracula", save: "failed" });
  });

  it("stays said until the next pick or a change of the record", () => {
    const failed = run(on("light"), [pick("nord"), "saveFailed"]).state;
    expect(run(failed, [record("light")]).end.save).toBe("failed");
    expect(run(failed, [pick("nord")]).end).toMatchObject({
      shown: "nord",
      save: "saving",
    });
    expect(run(failed, [record("dracula")]).end).toMatchObject({
      shown: "dracula",
      save: "idle",
    });
  });
});

describe("an answer to a PATCH that is no longer in flight", () => {
  it("changes nothing", () => {
    const first = run(on("light"), [pick("nord"), pick("dark")]).state;
    if (first.save.kind !== "saving") throw new Error("no save in flight");
    const old = first.save.seq;
    const second = run(first, ["saved"]).state;
    // The second PATCH is out, under its own number.
    expect(second.save).toMatchObject({ kind: "saving", sending: "dark" });
    for (const late of [
      { type: "saved", seq: old },
      { type: "saveFailed", seq: old, reason: REASON },
    ] as const)
      expect(themeReducer(second, late)).toEqual(second);
  });
});

describe("another window of this browser, and the system", () => {
  it("another window's theme shows as a pick; its cleared key goes back to the system; neither saves", () => {
    const r = run(fresh(), [
      { type: "storage", theme: "nord", system: "dark" },
    ]);
    expect([r.end.shown, r.end.picked]).toEqual(["nord", true]);
    const cleared = run(r.state, [
      { type: "storage", theme: null, system: "light" },
    ]);
    expect([cleared.end.shown, cleared.end.picked]).toEqual(["light", false]);
    expect([...r.sent, ...cleared.sent]).toEqual([]);
  });

  it("another window's theme during a save does not undo the pick", () => {
    // The other window shows the event of our first save and keeps that theme;
    // this window already shows the second pick.
    const r = run(on("light"), [
      pick("nord"),
      pick("dark"),
      { type: "storage", theme: "nord", system: "dark" },
      "saved",
      { type: "storage", theme: "nord", system: "dark" },
      "saved",
    ]);
    expect(r.shownAfter).toEqual([
      "nord",
      "dark",
      "dark",
      "dark",
      "dark",
      "dark",
    ]);
    expect(r.end).toMatchObject({ record: "dark", save: "idle" });
  });

  it("the system's change shows only while nobody picked", () => {
    const light: Step = { type: "system", theme: "light" };
    expect(run(fresh(), [light]).end).toMatchObject({
      shown: "light",
      picked: false,
    });
    expect(run(on("nord"), [light]).end).toMatchObject({
      shown: "nord",
      picked: true,
    });
  });
});

it("the wall window visits every theme once and comes back to the first", () => {
  const seen: ThemeId[] = [];
  let theme: ThemeId = "light";
  do {
    seen.push(theme);
    theme = nextTheme(theme);
  } while (theme !== "light" && seen.length <= THEME_IDS.length);
  expect([...seen].sort()).toEqual([...THEME_IDS].sort());
});
