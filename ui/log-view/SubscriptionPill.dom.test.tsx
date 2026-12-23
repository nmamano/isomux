// The usage pill shows a row per limit the server picked (task 17ac8da6): its
// tag, a bar and its number, so a member sees the 5-hour and the weekly limit
// at once. The popover lists every window. Tags and labels are backend data,
// so these assertions take them from the fixture.
import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, render, within } =
  await import("@testing-library/react");
const { createElement } = await import("react");
const { SubscriptionPill, windowLine } = await import("./SubscriptionPill.tsx");
const { bandColor } = await import("./ContextBattery.tsx");
type SubscriptionUsageWire =
  import("../../shared/types.ts").SubscriptionUsageWire;
type SignIn = import("../../shared/contract-shapes.ts").SignIn;
const { translatorFor } = await import("../../shared/i18n/translate.ts");

const EN = translatorFor("en");

// Display order is not the pill's order, and the headline window (5-hour) is
// not the first one. Weekly is on the popover only.
const USAGE: SubscriptionUsageWire = {
  plan: "max",
  windows: [
    { label: "Weekly", shortLabel: "WK", usedPercent: 30, resetsAtMs: null },
    { label: "5-hour", shortLabel: "5h", usedPercent: 80, resetsAtMs: null },
    {
      label: "Weekly (Opus)",
      shortLabel: "WK",
      usedPercent: 55,
      resetsAtMs: null,
      modelFamily: "opus",
    },
  ],
  primaryIndex: 1,
  shownIndexes: [1, 2],
  sampledAtMs: 1_785_000_000_000,
  observedAtMs: 1_785_000_000_000,
};
const [WEEKLY, FIVE_HOUR, OPUS] = USAGE.windows;

function pill(usage: SubscriptionUsageWire | null) {
  const view = render(createElement(SubscriptionPill, { usage }));
  return within(view.container).getByTestId("subscription-pill");
}

// What each row shows, top to bottom.
function rowsOf(button: HTMLElement) {
  return within(button)
    .queryAllByTestId("subscription-pill-row")
    .map((row) => ({
      text: row.textContent,
      fill:
        within(row).queryByTestId("subscription-pill-fill")?.style.width ??
        null,
      color: row.style.color,
    }));
}

function withWindow(
  index: number,
  change: Partial<SubscriptionUsageWire["windows"][number]>,
): SubscriptionUsageWire {
  return {
    ...USAGE,
    windows: USAGE.windows.map((w, i) =>
      i === index ? { ...w, ...change } : w,
    ),
  };
}

describe("SubscriptionPill rows", () => {
  it("shows the server's rows in its order, each with its own tag, bar, number and band", () => {
    // Enabling condition: the two rows are in different bands.
    expect(bandColor(80)).not.toBe(bandColor(55));
    expect(rowsOf(pill(USAGE))).toEqual([
      { text: "5h80%", fill: "80%", color: bandColor(80) },
      { text: "WK55%", fill: "55%", color: bandColor(55) },
    ]);
  });

  it("rounds the number only, and keeps an out-of-range reading on the bar", () => {
    // 49.6 rounds into the next band, so a rounded color would differ.
    expect(bandColor(49.6)).not.toBe(bandColor(50));
    expect(rowsOf(pill(withWindow(1, { usedPercent: 49.6 })))[0]).toEqual({
      text: "5h50%",
      fill: "49.6%",
      color: bandColor(49.6),
    });
    expect(rowsOf(pill(withWindow(1, { usedPercent: 130 })))[0]).toEqual({
      text: "5h100%",
      fill: "100%",
      color: bandColor(100),
    });
  });

  // A server from before the field sends no tag; a window of unknown length
  // has none.
  it("shows a row with no tag when the window has none", () => {
    for (const shortLabel of [null, undefined])
      expect(
        rowsOf(pill(withWindow(1, { shortLabel }))).map((r) => r.text),
      ).toEqual(["80%", "WK55%"]);
  });

  // The UI build goes live before the restart that sends shownIndexes.
  it("shows the headline window alone when the server names no rows", () => {
    const { shownIndexes: _none, ...older } = USAGE;
    expect(rowsOf(pill(older)).map((r) => r.text)).toEqual(["5h80%"]);
  });

  it("shows two empty rows with no reading", () => {
    const rows = rowsOf(pill(null));
    expect(rows.map((r) => r.text)).toEqual(["5h?", "WK?"]);
    for (const row of rows) {
      expect(["0%", "0", "0px", null]).toContain(row.fill);
      expect(row.color).toBe("var(--text-ghost)");
    }
  });

  it("names the shown windows, and no other, to a screen reader", () => {
    const used = (label: string, percent: number) =>
      EN.t("subscription.window.used", { label, percent });
    const name =
      pill(withWindow(1, { usedPercent: 130 })).getAttribute("aria-label") ??
      "";
    expect({
      // The number of the row, not the raw reading.
      fiveHour: name.includes(used(FIVE_HOUR.label, 100)),
      opus: name.includes(used(OPUS.label, 55)),
      weekly: name.includes(used(WEEKLY.label, 30)),
    }).toEqual({ fiveHour: true, opus: true, weekly: false });
  });
});

describe("SubscriptionPill popover", () => {
  it("lists every window with nothing to choose, and dims the ones not on the pill", () => {
    const button = pill(USAGE);
    fireEvent.click(button);
    const popover = document.getElementById(
      button.getAttribute("aria-controls") ?? "",
    )!;
    expect(popover === null).toBe(false);
    const lines = USAGE.windows.map((w) => {
      const text = windowLine(EN, w, null);
      const line = [...popover.querySelectorAll<HTMLElement>("*")].find(
        (el) => el.textContent === text,
      );
      return { text, listed: !!line, color: line?.style.color ?? null };
    });
    expect(lines.map((l) => l.listed)).toEqual([true, true, true]);
    const [weekly, fiveHour, opus] = lines.map((l) => l.color);
    expect(weekly).toBe("var(--text-dim)");
    expect(fiveHour).not.toBe(weekly);
    expect(opus).not.toBe(weekly);
    expect(popover.getAttribute("role")).toBe("tooltip");
    expect(popover.querySelectorAll("button").length).toBe(0);
  });
});

// A marker on each bar shows how much of the window's period has passed (task
// 5589b120), so a member sees whether the use is ahead of the time.
describe("SubscriptionPill elapsed marker", () => {
  const MIN = 60_000;
  const NOW = USAGE.sampledAtMs;
  const WEEK_MINS = 7 * 24 * 60;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  // The rows are 5-hour (75% passed) and Weekly (Opus) (25% passed). Weekly,
  // not on the pill, is the first window and has its own share (50%).
  function timed(
    fiveHour: Partial<SubscriptionUsageWire["windows"][number]> = {},
    opus: Partial<SubscriptionUsageWire["windows"][number]> = {},
  ): SubscriptionUsageWire {
    const left = (durationMins: number, share: number) => ({
      durationMins,
      resetsAtMs: NOW + durationMins * share * MIN,
    });
    return {
      ...USAGE,
      windows: [
        { ...WEEKLY, ...left(WEEK_MINS, 0.5) },
        { ...FIVE_HOUR, ...left(300, 0.25), ...fiveHour },
        { ...OPUS, ...left(WEEK_MINS, 0.75), ...opus },
      ],
    };
  }

  // Each row's marker place in percent, or null with no marker.
  function markersOf(button: HTMLElement) {
    return within(button)
      .getAllByTestId("subscription-pill-row")
      .map((row) => {
        const left = within(row).queryByTestId("subscription-pill-elapsed")
          ?.style.left;
        if (left === undefined) return null;
        expect(left).toMatch(/^[\d.]+%$/);
        return parseFloat(left);
      });
  }

  it("is on each row at its own window's share", () => {
    expect(markersOf(pill(timed()))).toEqual([75, 25]);
  });

  it("is missing only on a row whose period is not known", () => {
    const shown = {
      noReset: markersOf(pill(timed({ resetsAtMs: null }))),
      noLength: markersOf(pill(timed({}, { durationMins: null }))),
      // A server from before the field.
      absentLength: markersOf(pill(timed({}, { durationMins: undefined }))),
      noReading: markersOf(pill(null)),
    };
    expect(shown).toEqual({
      noReset: [null, 25],
      noLength: [75, null],
      absentLength: [75, null],
      noReading: [null, null],
    });
  });

  it("moves with the time while nothing else changes, and goes when the period ends", () => {
    const button = pill(timed({ resetsAtMs: NOW + 90_000 }));
    const at = (ms: number) => {
      act(() => {
        jest.advanceTimersByTime(ms);
      });
      return markersOf(button);
    };
    const [start, week] = markersOf(button);
    expect(start).toBeCloseTo(99.5, 5);
    const [minute, weekMinute] = at(MIN);
    expect(minute).toBeCloseTo(100 * (1 - 0.5 / 300), 5);
    expect(weekMinute).toBeGreaterThan(week!);
    const [ended, weekLater] = at(MIN);
    expect(ended).toBeNull();
    // The other row's marker keeps moving.
    expect(weekLater).toBeGreaterThan(weekMinute!);
    expect(at(MIN)[1]).toBeGreaterThan(weekLater!);
  });

  it("is explained in the popover only while one is shown", () => {
    const hintWith = (usage: SubscriptionUsageWire | null) => {
      const button = pill(usage);
      fireEvent.click(button);
      const popover = document.getElementById(
        button.getAttribute("aria-controls") ?? "",
      )!;
      return within(popover).queryAllByTestId("subscription-pill-elapsed-hint")
        .length;
    };
    expect({
      both: hintWith(timed()),
      one: hintWith(timed({ resetsAtMs: null })),
      // Weekly has a known period, but it is not on the pill.
      none: hintWith(timed({ resetsAtMs: null }, { resetsAtMs: null })),
      noReading: hintWith(null),
    }).toEqual({ both: 1, one: 1, none: 0, noReading: 0 });
  });

  // The color of a row says how its use compares with its marker (task
  // bf24c7e2), not how much is used.
  const NEUTRAL = "var(--text-primary)";
  const AHEAD = "var(--orange-text)";
  const WAY_AHEAD = "var(--red-text)";

  // The 5-hour window with this much used when this much of it has passed.
  const pace = (usedPercent: number, passed: number) => ({
    usedPercent,
    resetsAtMs: NOW + ((100 - passed) / 100) * 300 * MIN,
  });

  // Each window's popover line color, in display order. Opens the popover at
  // NOW when it is closed.
  function lineColors(button: HTMLElement, usage: SubscriptionUsageWire) {
    if (button.getAttribute("aria-expanded") !== "true")
      fireEvent.click(button);
    const popover = document.getElementById(
      button.getAttribute("aria-controls") ?? "",
    )!;
    return usage.windows.map((w) => {
      const text = windowLine(EN, w, NOW);
      const line = [...popover.querySelectorAll<HTMLElement>("*")].find(
        (el) => el.textContent === text,
      );
      return line ? line.style.color : "no such line";
    });
  }

  for (const [used, passed, color] of [
    // Not ahead, however much is used.
    [40, 50, NEUTRAL],
    [50, 50, NEUTRAL],
    [80, 90, NEUTRAL],
    // Ahead by less than 25 points. The last three round to a number of
    // another color, and the color does not follow the number.
    [30, 25, AHEAD],
    [98, 80, AHEAD],
    [50.4, 50, AHEAD],
    [74.6, 50, AHEAD],
    [99.6, 90, AHEAD],
    // Ahead by 25 points or more, however little is used.
    [75, 50, WAY_AHEAD],
    [40, 5, WAY_AHEAD],
    // Used up.
    [100, 90, WAY_AHEAD],
    [130, 90, WAY_AHEAD],
  ] as const)
    it(`colors ${used}% used with ${passed}% passed by pace: ${color}`, () => {
      const button = pill(timed(pace(used, passed)));
      expect(markersOf(button)[0]).toBeCloseTo(passed, 5);
      expect(rowsOf(button)[0].color).toBe(color);
    });

  it("gives a window's popover line the color of its row", () => {
    // Weekly is way ahead too, but it is not on the pill.
    const usage = timed(pace(40, 50));
    usage.windows[0] = { ...usage.windows[0], usedPercent: 90 };
    const button = pill(usage);
    // Each row goes by its own marker: 55% used is way ahead of 25%.
    expect(rowsOf(button).map((r) => r.color)).toEqual([NEUTRAL, WAY_AHEAD]);
    expect(lineColors(button, usage)).toEqual([
      "var(--text-dim)",
      NEUTRAL,
      WAY_AHEAD,
    ]);
  });

  it("changes color as the marker passes the use, and goes back to the used share when the period ends", () => {
    const usage = timed(pace(80, 79.9));
    const button = pill(usage);
    const colors = () => ({
      row: rowsOf(button)[0].color,
      line: lineColors(button, usage)[1],
    });
    const after = (minutes: number) => {
      act(() => {
        jest.advanceTimersByTime(minutes * MIN);
      });
      return colors();
    };
    expect(colors()).toEqual({ row: AHEAD, line: AHEAD });
    expect(after(1)).toEqual({ row: NEUTRAL, line: NEUTRAL });
    // With no marker the line has the panel's own text color.
    const ended = after(60);
    expect(markersOf(button)[0]).toBeNull();
    expect(ended).toEqual({ row: bandColor(80), line: "" });
  });
});

// The pill says which sign-in the agent runs on (task a715382d): a line in
// the popover and the hover title, and a structural hook for the office
// shade. No line and no hook while the server has not said.
describe("SubscriptionPill sign-in", () => {
  const { t } = EN;
  const LINES = {
    individual: t("subscription.signIn.individual"),
    office: t("subscription.signIn.office"),
  };

  function signInPill(usage: SubscriptionUsageWire | null, signIn?: SignIn) {
    const view = render(
      createElement(SubscriptionPill, {
        usage,
        ...(signIn ? { signIn } : {}),
      }),
    );
    return within(view.container).getByTestId("subscription-pill");
  }

  // Which of the two lines a text holds.
  const linesIn = (text: string) => ({
    individual: text.includes(LINES.individual),
    office: text.includes(LINES.office),
  });

  function popoverText(button: HTMLElement): string {
    fireEvent.click(button);
    const id = button.getAttribute("aria-controls");
    expect(id).not.toBeNull();
    return document.getElementById(id!)?.textContent ?? "";
  }

  it("has two distinct lines in the catalog", () => {
    expect(LINES.individual).not.toBe("subscription.signIn.individual");
    expect(LINES.office).not.toBe("subscription.signIn.office");
    expect(LINES.individual).not.toBe(LINES.office);
  });

  for (const [state, usage] of [
    ["with a reading", USAGE],
    ["with no reading", null],
  ] as const) {
    for (const signIn of ["individual", "office"] as const) {
      it(`${state}: names the ${signIn} sign-in in the popover and the title`, () => {
        const button = signInPill(usage, signIn);
        const only = {
          individual: signIn === "individual",
          office: signIn === "office",
        };
        expect({
          hook: button.getAttribute("data-sign-in"),
          title: linesIn(button.getAttribute("title") ?? ""),
          popover: linesIn(popoverText(button)),
        }).toEqual({
          hook: signIn,
          title: only,
          popover: only,
        });
      });
    }

    it(`${state}: says nothing of the sign-in while it is not known`, () => {
      const button = signInPill(usage);
      const none = { individual: false, office: false };
      expect({
        hook: button.getAttribute("data-sign-in"),
        title: linesIn(button.getAttribute("title") ?? ""),
        popover: linesIn(popoverText(button)),
      }).toEqual({ hook: null, title: none, popover: none });
    });
  }
});
