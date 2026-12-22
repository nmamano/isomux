import { expect, test } from "bun:test";
import {
  CHECK_REASON,
  CLICK_REASON,
  FILL_REASON,
  PRESS_REASON,
  checkNotPerformedReason,
  clickNotPerformedReason,
  fillNotPerformedReason,
  pressNotPerformedReason,
} from "./browser-input";

// Call logs as Playwright 1.66.1 reports them for a click that timed out
// before it dispatched input (recorded 2026-10-08 on 1.62.1 against real
// Chrome, the same on 1.66.1 on 2026-12-21).
const log = (...lines: string[]) =>
  ["TimeoutError: click: Timeout 3500ms exceeded.", "Call log:", ...lines].join(
    "\n",
  );
const resolved = [
  "  - waiting for locator('#x')",
  '    - locator resolved to <button id="x">X</button>',
  "  - attempting click action",
  "    2 × waiting for element to be visible, enabled and stable",
];

test("a click that never became clickable names the last state it saw", () => {
  expect(clickNotPerformedReason(log("  - waiting for locator('#x')"))).toBe(
    CLICK_REASON.missing,
  );
  expect(
    clickNotPerformedReason(log(...resolved, "      - element is not visible")),
  ).toBe(CLICK_REASON.hidden);
  expect(
    clickNotPerformedReason(log(...resolved, "      - element is not enabled")),
  ).toBe(CLICK_REASON.disabled);
  expect(
    clickNotPerformedReason(
      log(
        ...resolved,
        "      - element is visible, enabled and stable",
        "      - scrolling into view if needed",
        "      - done scrolling",
        "      - <div></div> intercepts pointer events",
      ),
    ),
  ).toBe(CLICK_REASON.covered);
  expect(
    clickNotPerformedReason(log(...resolved, "      - element is not stable")),
  ).toBe(CLICK_REASON.moving);
  expect(
    clickNotPerformedReason(
      log(...resolved, "      - element is outside of the viewport"),
    ),
  ).toBe(CLICK_REASON.outside);
  // Recorded 2026-11-25 on 1.65.1 against real Chrome, the same on 1.66.1 on
  // 2026-12-21, for a button with the inert attribute and for one inside an
  // inert div.
  expect(
    clickNotPerformedReason(
      log(
        "  - waiting for locator('#x')",
        '    - locator resolved to <button inert="" id="x">X</button>',
        "  - attempting click action",
        "    2 × waiting for element to be visible, enabled and stable",
        "      - element is inert",
        "    - retrying click action",
        "    - waiting 20ms",
        "    2 × waiting for element to be visible, enabled and stable",
        "      - element is inert",
        "    - retrying click action",
        "      - waiting 100ms",
      ),
    ),
  ).toBe(CLICK_REASON.inert);
  // The latest retry wins over an earlier state.
  expect(
    clickNotPerformedReason(
      log(
        ...resolved,
        "      - element is not visible",
        "    - retrying click action",
        "      - element is not enabled",
      ),
    ),
  ).toBe(CLICK_REASON.disabled);
  // An unknown or cut log gives the generic reason, never log text.
  for (const message of [log(...resolved), "TimeoutError", ""])
    expect(clickNotPerformedReason(message)).toBe(CLICK_REASON.unknown);
});

test("a colored call log gives the same reasons as a plain one", () => {
  // Playwright wraps each call-log line in dim escapes when color is allowed
  // (shape captured 2026-10-08 from a real run).
  const dim = (line: string) => "\u001b[2m" + line + "\u001b[22m";
  const colored = (...lines: string[]) =>
    [
      "TimeoutError: click: Timeout 3500ms exceeded.",
      "Call log:",
      ...lines.map(dim),
    ].join("\n");
  expect(
    clickNotPerformedReason(
      colored(
        ...resolved,
        "      - element is visible, enabled and stable",
        "      - <span></span> intercepts pointer events",
      ),
    ),
  ).toBe(CLICK_REASON.covered);
  expect(
    clickNotPerformedReason(colored("  - waiting for locator('#x')")),
  ).toBe(CLICK_REASON.missing);
  expect(
    clickNotPerformedReason(
      colored(...resolved, "      - element is not enabled"),
    ),
  ).toBe(CLICK_REASON.disabled);
  expect(clickNotPerformedReason(colored(...resolved))).toBe(
    CLICK_REASON.unknown,
  );
});

test("a known setChecked failure maps to a fixed reason, and any other error to none", () => {
  // First message lines of isChecked and forced setChecked errors in Playwright 1.66.1
  // against real Chrome (recorded 2026-10-15 on 1.62.1, the same on 1.66.1 on
  // 2026-12-21). A call log follows them.
  const failure = (first: string) =>
    [first, "Call log:", "  - waiting for locator('#x')"].join("\n");
  expect(
    checkNotPerformedReason(failure("setChecked: Element is not visible")),
  ).toBe(CHECK_REASON.hidden);
  expect(
    checkNotPerformedReason(
      failure("setChecked: Element is outside of the viewport"),
    ),
  ).toBe(CHECK_REASON.outside);
  for (const method of ["setChecked", "isChecked"])
    expect(
      checkNotPerformedReason(
        failure(`${method}: Error: Not a checkbox or radio button`),
      ),
    ).toBe(CHECK_REASON.notCheckable);
  expect(
    checkNotPerformedReason(
      failure(
        "setChecked: Cannot uncheck radio button. Radio buttons can only be unchecked by selecting another radio button in the same group.",
      ),
    ),
  ).toBe(CHECK_REASON.radio);
  expect(
    checkNotPerformedReason(
      failure("setChecked: Clicking the checkbox did not change its state"),
    ),
  ).toBe(CHECK_REASON.unchanged);
  expect(
    checkNotPerformedReason(
      "\u001b[2msetChecked: Element is not visible\u001b[22m",
    ),
  ).toBe(CHECK_REASON.hidden);
  for (const message of [
    "setChecked: Timeout 3000ms exceeded.",
    "setChecked: Target page, context or browser has been closed",
    // A reason only from the first line, never from page-supplied log text.
    failure("setChecked: Execution context was destroyed") +
      "\n  - Clicking the checkbox did not change its state",
    "",
  ])
    expect(checkNotPerformedReason(message)).toBeUndefined();
});

// Call logs of a fill, a focus and a press that timed out, as Playwright
// 1.66.1 reports them against real Chrome (recorded 2026-11-27 on 1.65.1,
// task d376e203, with a 700 ms timeout; the same on 1.66.1 on 2026-12-21).
const fillLog = (state: string) => [
  "TimeoutError: fill: Timeout 700ms exceeded.",
  "Call log:",
  "  - waiting for locator('#x').first()",
  '    - locator resolved to <input id="x"/>',
  '    - fill("x")',
  "  - attempting fill action",
  "    2 × waiting for element to be visible, enabled and editable",
  `      - ${state}`,
  "    - retrying fill action",
  "    - waiting 20ms",
  "    2 × waiting for element to be visible, enabled and editable",
  `      - ${state}`,
  "    - retrying fill action",
  "      - waiting 100ms",
  "    - waiting for element to be visible, enabled and editable",
  `    - ${state}`,
  "  - retrying fill action",
  "    - waiting 500ms",
];

test("a fill that timed out names the state that kept it from the field, and only when no check was in flight", () => {
  const missing = (verb: string) =>
    [
      `TimeoutError: ${verb}: Timeout 700ms exceeded.`,
      "Call log:",
      "  - waiting for locator('#x').first()",
    ].join("\n");
  // The keyed path times out in focus, the other one in fill.
  expect(fillNotPerformedReason(missing("focus"))).toBe(FILL_REASON.missing);
  expect(fillNotPerformedReason(missing("fill"))).toBe(FILL_REASON.missing);
  for (const [state, reason] of [
    ["element is not visible", FILL_REASON.hidden],
    ["element is not enabled", FILL_REASON.disabled],
    ["element is not editable", FILL_REASON.readOnly],
  ] as const)
    expect({
      state,
      reason: fillNotPerformedReason(fillLog(state).join("\n")),
    }).toEqual({ state, reason });
  // A check that was still running when the deadline came can have passed
  // and set the value by script, as a date input takes it.
  expect(
    fillNotPerformedReason(
      [
        ...fillLog("element is not visible"),
        "    - waiting for element to be visible, enabled and editable",
      ].join("\n"),
    ),
  ).toBeUndefined();
  // A log that names no state, or no log, proves nothing.
  for (const message of [
    fillLog("element is not visible").slice(0, 6).join("\n"),
    "TimeoutError",
    "",
  ])
    expect(fillNotPerformedReason(message)).toBeUndefined();
  // Color escapes do not change the reason.
  expect(
    fillNotPerformedReason(
      fillLog("element is not editable")
        .map((line) => "\u001b[2m" + line + "\u001b[22m")
        .join("\n"),
    ),
  ).toBe(FILL_REASON.readOnly);
});

test("a press that timed out before its key names the missing element, else the focus", () => {
  expect(
    pressNotPerformedReason(
      [
        "TimeoutError: press: Timeout 700ms exceeded.",
        "Call log:",
        "  - waiting for locator('#x')",
      ].join("\n"),
    ),
  ).toBe(PRESS_REASON.missing);
  for (const message of [
    [
      "TimeoutError: press: Timeout 700ms exceeded.",
      "Call log:",
      "  - waiting for locator('#x')",
      '    - locator resolved to <input id="x"/>',
    ].join("\n"),
    "",
  ])
    expect(pressNotPerformedReason(message)).toBe(PRESS_REASON.unknown);
});
