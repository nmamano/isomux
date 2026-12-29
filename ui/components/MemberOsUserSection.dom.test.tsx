// Settings > Members > a member > OS user (task b94dfd25 4c-i). The
// properties:
// - where the root command cannot run, only the reason shows (one line per
//   reason, no command); nothing renders when the read fails or the answer
//   has no support field (an older server);
// - there, a disabled field shows the OS user the member's agents run as:
//   their own, else the office's while off; none when broken or unknown
//   (task 83ebaa3c); the off line names the office's OS user when known;
// - not ready (a runner that is gone, a move that a stop cut, an office
//   move) is one text per case that leads to the enable command: nothing
//   stands between the two, and the rows and notes come after the command,
//   before the disable command (task 677f6aa9);
// - a command with the container placeholder adds the hint to name the
//   container;
// - the section shows the state, and the command for the state: enable
//   while off, disable otherwise; Copy copies that command;
// - one status row (member-os-user-status, task 77b253f0) while the state
//   can change: running (an attempt runs, or the files move) before waiting
//   (after a Copy) before failed (the last attempt failed or stopped). A
//   transition shows the row alone: no state line, no command, Copy, Run,
//   command hint or picker (a wait keeps the commands to copy again, and
//   while not ready also the text over the enable command). A failure shows
//   a short reason, the full message folded in a closed <details>;
// - a Run that succeeded with warnings (task 1c868335) shows a warning row
//   under the state line, and is a final state. The warning that programs of
//   the OS user still run is the row's title, a sentence that names the user
//   as a value; every other warning is folded in a closed <details> (task
//   ddeb916a). A conversation that stayed is a sentence in the open too, and
//   its whole line, with the reason and the path, is folded (task c49ffa9f);
// - a trusted-check failure (task caa5ca07) shows a plain sentence for the
//   first reason's check family instead of that raw reason, with every raw
//   reason folded in a closed <details>, even a single one; a reason that
//   names no known check keeps the raw headline;
// - each line that names an OS user (state lines, the root-capable warning,
//   the disable hint) shows each name as a value, not body text; one hint
//   sits in each disable command's block, marked for an adopted user only
//   (task dac873da);
// - the page reads again every OS_USER_POLL_MS only while the state can
//   change (an attempt running, after a Copy until the state changes, or a
//   runner that is gone and can come back by itself), and stops on a final
//   state, on unmount and at OS_USER_POLL_CAP_MS; a Copy or a Run after the cap
//   reads again;
// - Run (4c-iii): with a password field where sudo asks for one, a button
//   only where it does not, nothing without run; each command's own verb,
//   the field cleared and the state read again after a start; no Run while
//   a run goes on or with an empty field; a wrong password says how many
//   tries are left, and a lock says so.
import { afterEach, beforeEach, expect, it, jest } from "bun:test";
import { readFileSync } from "node:fs";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { dataChips, textOutsideData } from "../test-support/data-values.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { MemberOsUserSection, OS_USER_POLL_MS, OS_USER_POLL_CAP_MS } =
  await import("./MemberOsUserSection.tsx");
const { onLanguage } = await import("../test-support/language-fixture.tsx");
const { setApiShim, ApiError } = await import("../api.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
import type { MemberOsUserWire } from "../../shared/contract-shapes.ts";
import type { SupportedLanguageCode } from "../../shared/languages.ts";
import {
  CHECK_IDS,
  describeFailure,
  type CheckId,
} from "../../shared/trusted-checks.ts";
import {
  describeFailureLines,
  describeFailures,
} from "../../server/split/trusted-checks.ts";
import {
  moveLeftReason,
  moveLeftWarnings,
} from "../../server/member-move-left.ts";
import { outputWarnings } from "../../server/member-os-user-run.ts";

const t = translatorFor("en").t;
const ROUTE = "/api/users/Mia/os-user";
const COMMANDS = {
  enable: "sudo /usr/local/sbin/isomux-member-user enable 0a1b2c3d",
  disable: "sudo /usr/local/sbin/isomux-member-user disable 0a1b2c3d",
};

// What the next reads answer: the head of the queue, the last one repeats.
let answers: (MemberOsUserWire | "fail")[] = [];
let reads = 0;
// The owner's Run (4c-iii): each POST, and what the next one answers.
const RUN_ROUTE = "/api/users/Mia/os-user/run";
let posts: unknown[] = [];
let runAnswer: (() => unknown) | null = null;
setApiShim(async (method, path, body) => {
  if (method === "POST" && path === RUN_ROUTE) {
    posts.push(body);
    if (runAnswer) return runAnswer();
    return { action: (body as { action: string }).action };
  }
  if (method === "GET" && path === ROUTE) {
    reads++;
    const next = answers.length > 1 ? answers.shift()! : answers[0];
    if (next === "fail" || next === undefined)
      throw new ApiError(500, "boom", "internal");
    return next;
  }
  throw new Error(`unexpected ${method} ${path}`);
});

const savedClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
let copied: string[] = [];
beforeEach(() => {
  answers = [];
  reads = 0;
  posts = [];
  runAnswer = null;
  copied = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copied.push(text);
      },
    },
  });
});
afterEach(() => {
  jest.useRealTimers();
  if (savedClipboard)
    Object.defineProperty(navigator, "clipboard", savedClipboard);
  else delete (navigator as unknown as Record<string, unknown>).clipboard;
});

function view(over: Partial<MemberOsUserWire> = {}): MemberOsUserWire {
  return {
    state: "off",
    commands: COMMANDS,
    run: null,
    support: { ok: true },
    ...over,
  };
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await act(async () => {});
};

async function mount(language: SupportedLanguageCode | null = null) {
  const rendered = render(
    onLanguage(
      language,
      createElement(MemberOsUserSection, {
        username: "Mia",
        hintStyle: {},
      }),
    ),
  );
  await settle();
  const q = (id: string) =>
    rendered.container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  return { rendered, q };
}

const commandLines = (m: Awaited<ReturnType<typeof mount>>) =>
  [
    ...m.rendered.container.querySelectorAll<HTMLElement>(
      '[data-testid="member-os-user-command"]',
    ),
  ].map((el) => el.textContent);
const statusKinds = (m: Awaited<ReturnType<typeof mount>>) =>
  [
    ...m.rendered.container.querySelectorAll<HTMLElement>(
      '[data-testid="member-os-user-status"]',
    ),
  ].map((el) => el.dataset.kind ?? "");

// Advance the fake clock by `ms` and let the reads it starts answer.
async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
  await settle();
}

it("shows only the reason where the command cannot run, and nothing when the read fails or has no support", async () => {
  const lines = new Set<string>();
  const reasons = [
    "not_linux",
    "kubernetes",
    "render",
    "no_system_install",
    "no_command",
  ] as const;
  for (const reason of reasons) {
    answers = [view({ support: { ok: false, reason }, commands: null })];
    const closed = await mount();
    const line = closed.q("member-os-user-unsupported");
    expect({ reason, shown: line?.dataset.reason }).toEqual({
      reason,
      shown: reason,
    });
    lines.add(line?.textContent ?? "");
    expect(closed.q("member-os-user-command")).toBeNull();
    expect(closed.q("member-os-user-state")).toBeNull();
    closed.rendered.unmount();
  }
  // One line per reason.
  expect(lines.size).toBe(reasons.length);
  expect(lines.has("")).toBe(false);

  answers = ["fail"];
  const failed = await mount();
  expect(failed.q("member-os-user")).toBeNull();
  failed.rendered.unmount();
  // An older server answers without support.
  const { support: _support, ...old } = view();
  answers = [old as MemberOsUserWire];
  const older = await mount();
  expect(older.q("member-os-user")).toBeNull();
});

it("shows the OS user the member's agents run as in a disabled field where it cannot change", async () => {
  const unsupported = {
    ok: false as const,
    reason: "no_system_install" as const,
  };
  const cases: {
    over: Partial<MemberOsUserWire>;
    name: string | null;
  }[] = [
    { over: { state: "off", officeOsUser: "svc-office" }, name: "svc-office" },
    {
      over: {
        state: "on",
        osUser: { name: "isomux-mia", uid: 2001 },
        officeOsUser: "svc-office",
      },
      name: "isomux-mia",
    },
    {
      over: {
        state: "not_ready",
        osUser: { name: "isomux-mia", uid: 2001 },
      },
      name: "isomux-mia",
    },
    // A damaged record says nothing about which user runs them.
    {
      over: { state: "broken", reason: "bad json", officeOsUser: "svc-office" },
      name: null,
    },
    // An older server, or a uid with no passwd entry.
    { over: { state: "off" }, name: null },
  ];
  for (const { over, name } of cases) {
    answers = [view({ ...over, support: unsupported, commands: null })];
    const m = await mount();
    // The enabling condition: the unsupported branch rendered.
    expect(m.q("member-os-user-unsupported")?.dataset.reason).toBe(
      "no_system_install",
    );
    const field = m.q("member-os-user-name") as HTMLInputElement | null;
    expect({
      state: over.state,
      tag: field?.tagName ?? null,
      value: field?.value ?? null,
      disabled: field?.disabled ?? null,
      label: field ? !!field.getAttribute("aria-label") : null,
    }).toEqual({
      state: over.state,
      tag: name === null ? null : "INPUT",
      value: name,
      disabled: name === null ? null : true,
      label: name === null ? null : true,
    });
    m.rendered.unmount();
  }
});

it("names the office's OS user in the off line when the server sends it", async () => {
  answers = [view({ officeOsUser: "svc-office" })];
  const named = await mount();
  expect(named.q("member-os-user-state")?.dataset.state).toBe("off");
  expect(named.q("member-os-user-state")?.textContent).toContain("svc-office");
  named.rendered.unmount();
  // Without it, the off line still shows, with no placeholder left.
  answers = [view()];
  const plain = await mount();
  const line = plain.q("member-os-user-state")?.textContent ?? "";
  expect(plain.q("member-os-user-state")?.dataset.state).toBe("off");
  expect(line).toBe(t("settings.osUser.off"));
});

it("shows the enable command while off, and the disable command with the failed attempt's message otherwise", async () => {
  answers = [view()];
  const off = await mount();
  expect(off.q("member-os-user-state")?.dataset.state).toBe("off");
  expect(off.q("member-os-user-command")?.textContent).toBe(COMMANDS.enable);
  expect(off.q("member-os-user-status")).toBeNull();
  off.rendered.unmount();

  answers = [
    view({
      state: "on",
      osUser: { name: "isomux-mia", uid: 2001 },
      attempt: {
        action: "disable",
        status: "failed",
        at: 1,
        message: "the member's runner is not connected",
      },
    }),
  ];
  const on = await mount();
  expect(on.q("member-os-user-state")?.dataset.state).toBe("on");
  expect(on.q("member-os-user-state")?.textContent).toContain("isomux-mia");
  expect(on.q("member-os-user-command")?.textContent).toBe(COMMANDS.disable);
  expect(on.q("member-os-user-status")?.dataset.kind).toBe("failed");
  expect(on.q("member-os-user-status")?.textContent).toContain(
    "the member's runner is not connected",
  );
  on.rendered.unmount();

  // No command where the root command cannot run: no command block.
  answers = [view({ commands: null })];
  const none = await mount();
  expect(none.q("member-os-user")).not.toBeNull();
  expect(none.q("member-os-user-command")).toBeNull();
});

// Task 677f6aa9: the three cases of not ready. Each is an enable that has to
// run again, so its text leads to the enable command; the way out comes last.
const NOT_READY_USER = { name: "isomux-mia", uid: 2001 };
const NOT_READY: { name: string; over: Partial<MemberOsUserWire> }[] = [
  { name: "runner gone", over: {} },
  { name: "unfinished", over: { unfinished: true } },
  { name: "moved in", over: { movedIn: true } },
];
const notReadyView = (over: Partial<MemberOsUserWire> = {}) =>
  view({ state: "not_ready", osUser: NOT_READY_USER, ...over });
// The parts of the block, in the order of the page.
const partsOf = (m: Awaited<ReturnType<typeof mount>>) =>
  [
    ...m.rendered.container.querySelectorAll<HTMLElement>(
      ["state", "command", "status", "root-capable", "shared", "disable-hint"]
        .map((id) => `[data-testid="member-os-user-${id}"]`)
        .join(","),
    ),
  ].map((el) =>
    el.dataset.testid === "member-os-user-command"
      ? (el.textContent ?? "")
      : el.dataset.testid!.replace("member-os-user-", ""),
  );
// The words the page shows after the state's text and before the first
// command: a second text there is a second style in one instruction.
const wordsBeforeCommand = (m: Awaited<ReturnType<typeof mount>>) => {
  const state = m.q("member-os-user-state");
  const command = m.q("member-os-user-command");
  if (!state || !command) return "(no state or no command)";
  const walker = document.createTreeWalker(m.rendered.container, 4);
  let words = "";
  let after = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (command.contains(node)) return words;
    if (state.contains(node)) after = true;
    else if (after) words += node.textContent ?? "";
  }
  return "(the command is not after the state)";
};
// A text that introduces what follows it ends in a colon, in each language.
const LEADS = /[:\uFF1A]$/;

it("not ready: one text per case leads to the enable command, in each language, and the rows and notes come after it, before the disable command", async () => {
  const extras: {
    with: string;
    over: Partial<MemberOsUserWire>;
    rows: string[];
  }[] = [
    { with: "nothing", over: {}, rows: [] },
    {
      with: "a failure and both notes",
      over: {
        adopted: true,
        rootCapable: true,
        sharedWith: [{ name: "Bob", owner: false }],
        attempt: {
          action: "enable",
          status: "failed",
          at: 1,
          message: "cannot start the runner",
        },
      },
      rows: ["root-capable", "shared", "status"],
    },
    {
      with: "a warning",
      over: {
        attempt: {
          action: "enable",
          status: "warned",
          at: 1,
          warnings: ["a warning"],
        },
      },
      rows: ["status"],
    },
  ];
  const texts = new Set<string>();
  for (const { name, over } of NOT_READY)
    for (const extra of extras) {
      answers = [notReadyView({ ...over, ...extra.over })];
      const m = await mount();
      const label = `${name}, with ${extra.with}`;
      const parts = partsOf(m);
      expect({
        label,
        first: parts.slice(0, 2),
        rows: parts.slice(2, -2).sort(),
        last: parts.slice(-2),
        between: wordsBeforeCommand(m),
      }).toEqual({
        label,
        first: ["state", COMMANDS.enable],
        rows: extra.rows,
        last: ["disable-hint", COMMANDS.disable],
        between: "",
      });
      texts.add(m.q("member-os-user-state")?.textContent ?? "");
      m.rendered.unmount();
    }
  // One text per case, whatever shows with it.
  expect(texts.size).toBe(NOT_READY.length);
  for (const language of ["en", "es", "ca", "zh"] as const)
    for (const { name, over } of NOT_READY) {
      answers = [notReadyView(over)];
      const m = await mount(language);
      const text = m.q("member-os-user-state")?.textContent ?? "";
      expect({ language, name, text, leads: LEADS.test(text) }).toEqual({
        language,
        name,
        text,
        leads: true,
      });
      m.rendered.unmount();
    }
});

it("not ready: a Copy keeps the text and both commands, with the wait after the enable command, until the command runs", async () => {
  jest.useFakeTimers();
  for (const { name, over } of NOT_READY) {
    copied = [];
    answers = [
      notReadyView(over),
      notReadyView({
        ...over,
        attempt: { action: "enable", status: "running", at: 5 },
      }),
    ];
    const m = await mount();
    const text = m.q("member-os-user-state")?.textContent ?? "";
    expect({ name, empty: text === "" }).toEqual({ name, empty: false });
    await click(
      m
        .q("member-os-user-command")!
        .parentElement!.querySelector<HTMLButtonElement>("button")!,
    );
    expect({
      name,
      copied,
      text: m.q("member-os-user-state")?.textContent ?? null,
      kinds: statusKinds(m),
      parts: partsOf(m),
    }).toEqual({
      name,
      copied: [COMMANDS.enable],
      text,
      kinds: ["waiting"],
      parts: [
        "state",
        COMMANDS.enable,
        "status",
        "disable-hint",
        COMMANDS.disable,
      ],
    });
    // The command runs: its row alone, as from any other state.
    await advance(OS_USER_POLL_MS);
    expect({
      name,
      kinds: statusKinds(m),
      leaks: transitionLeaks(m),
    }).toEqual({ name, kinds: ["running"], leaks: NO_LEAKS });
    m.rendered.unmount();
  }
});

// A runner that is gone can come back by itself (the office just started),
// and then the text must not go on asking for a command that stops the
// member's agents. The other two cases end only by a command.
it("not ready: reads again without a Copy only while the runner is gone, and stops once it is back", async () => {
  jest.useFakeTimers();
  const on = view({ state: "on", osUser: NOT_READY_USER });
  answers = [notReadyView(), notReadyView(), on];
  const m = await mount();
  await advance(OS_USER_POLL_MS);
  expect({
    reads,
    state: m.q("member-os-user-state")?.dataset.state,
    kinds: statusKinds(m),
  }).toEqual({ reads: 2, state: "not_ready", kinds: [] });
  await advance(OS_USER_POLL_MS);
  expect({
    reads,
    state: m.q("member-os-user-state")?.dataset.state,
    lines: commandLines(m),
  }).toEqual({ reads: 3, state: "on", lines: [COMMANDS.disable] });
  await advance(OS_USER_POLL_MS * 5);
  expect(reads).toBe(3);
  m.rendered.unmount();

  for (const { name, over } of NOT_READY.slice(1)) {
    answers = [notReadyView(over), on];
    reads = 0;
    const still = await mount();
    await advance(OS_USER_POLL_MS * 5);
    expect({
      name,
      reads,
      state: still.q("member-os-user-state")?.dataset.state,
    }).toEqual({ name, reads: 1, state: "not_ready" });
    still.rendered.unmount();
  }
});

it("not ready: stops reading at OS_USER_POLL_CAP_MS, and a Copy after that waits and reads until the state changes", async () => {
  jest.useFakeTimers();
  answers = [notReadyView()];
  const m = await mount();
  await advance(OS_USER_POLL_CAP_MS + OS_USER_POLL_MS);
  const atCap = reads;
  expect(atCap).toBeGreaterThan(1);
  await advance(OS_USER_POLL_MS * 10);
  expect(reads).toBe(atCap);

  await click(
    m
      .q("member-os-user-command")!
      .parentElement!.querySelector<HTMLButtonElement>("button")!,
  );
  expect(statusKinds(m)).toEqual(["waiting"]);
  await advance(OS_USER_POLL_MS);
  expect({ more: reads - atCap, kinds: statusKinds(m) }).toEqual({
    more: 1,
    kinds: ["waiting"],
  });
  answers = [view({ state: "on", osUser: NOT_READY_USER })];
  await advance(OS_USER_POLL_MS);
  expect({
    more: reads - atCap,
    state: m.q("member-os-user-state")?.dataset.state,
    kinds: statusKinds(m),
  }).toEqual({ more: 2, state: "on", kinds: [] });
});

it("not ready: a Run after OS_USER_POLL_CAP_MS is read until it ends", async () => {
  jest.useFakeTimers();
  answers = [notReadyView({ run: "no_password" })];
  const m = await mount();
  await advance(OS_USER_POLL_CAP_MS + OS_USER_POLL_MS);
  const atCap = reads;
  await advance(OS_USER_POLL_MS * 10);
  // The enabling condition: the page reads no more.
  expect(reads).toBe(atCap);
  answers = [
    notReadyView({
      run: "no_password",
      attempt: { action: "enable", status: "running", at: 5 },
    }),
    view({ state: "on", osUser: NOT_READY_USER }),
  ];
  await click(runButtons(m)[0]);
  expect({ posts, kinds: statusKinds(m) }).toEqual({
    posts: [{ action: "enable" }],
    kinds: ["running"],
  });
  await advance(OS_USER_POLL_MS);
  expect({
    state: m.q("member-os-user-state")?.dataset.state,
    kinds: statusKinds(m),
  }).toEqual({ state: "on", kinds: [] });
});

it("asks for the container's name only when the command holds the placeholder", async () => {
  answers = [view({ commandHint: "container_name" })];
  const hinted = await mount();
  expect(hinted.q("member-os-user-command-hint")).not.toBeNull();
  hinted.rendered.unmount();
  answers = [view()];
  const plain = await mount();
  expect(plain.q("member-os-user-command-hint")).toBeNull();
  plain.rendered.unmount();
  // No command, no hint.
  answers = [view({ commandHint: "container_name", commands: null })];
  const none = await mount();
  expect(none.q("member-os-user-command-hint")).toBeNull();
});

it("reads again while an attempt runs, and stops when it ends and on unmount", async () => {
  jest.useFakeTimers();
  const running = view({
    attempt: { action: "enable", status: "running", at: 1 },
  });
  const done = view({ state: "on", osUser: { name: "isomux-mia", uid: 2001 } });
  answers = [running, running, done];
  const m = await mount();
  expect(reads).toBe(1);
  expect(m.q("member-os-user-status")?.dataset.kind).toBe("running");
  await advance(OS_USER_POLL_MS);
  expect(reads).toBe(2);
  await advance(OS_USER_POLL_MS);
  expect(reads).toBe(3);
  expect(m.q("member-os-user-state")?.dataset.state).toBe("on");
  // A final state: no more reads.
  await advance(OS_USER_POLL_MS * 5);
  expect(reads).toBe(3);
  m.rendered.unmount();

  // Unmounted while running: no read after.
  answers = [running];
  reads = 0;
  const again = await mount();
  expect(reads).toBe(1);
  again.rendered.unmount();
  await advance(OS_USER_POLL_MS * 3);
  expect(reads).toBe(1);
});

it("after a Copy, waits and reads until the state changes", async () => {
  jest.useFakeTimers();
  const off = view();
  const started = view({
    attempt: { action: "enable", status: "running", at: 5 },
  });
  // The run is cancelled (a restart): the page reads off again, as before
  // the Copy. The wait is over all the same.
  answers = [off, off, started, off];
  const m = await mount();
  // Nothing can change before a Copy: no reads.
  await advance(OS_USER_POLL_MS * 3);
  expect(reads).toBe(1);
  expect(m.q("member-os-user-status")).toBeNull();
  const copy = m.rendered.container.querySelector<HTMLButtonElement>(
    '[data-testid="member-os-user"] button',
  )!;
  await act(async () => {
    fireEvent.click(copy);
  });
  await settle();
  expect(copied).toEqual([COMMANDS.enable]);
  // Waiting is the status: the state line goes, the command stays to copy
  // again.
  expect(statusKinds(m)).toEqual(["waiting"]);
  expect(m.q("member-os-user-state")).toBeNull();
  expect(commandLines(m)).toEqual([COMMANDS.enable]);
  await advance(OS_USER_POLL_MS);
  expect(reads).toBe(2);
  expect(statusKinds(m)).toEqual(["waiting"]);
  await advance(OS_USER_POLL_MS);
  expect(reads).toBe(3);
  // The command began: running replaces waiting.
  expect(statusKinds(m)).toEqual(["running"]);
  await advance(OS_USER_POLL_MS);
  expect(reads).toBe(4);
  expect(m.q("member-os-user-state")?.dataset.state).toBe("off");
  // Not waiting again, and no more reads.
  expect(statusKinds(m)).toEqual([]);
  await advance(OS_USER_POLL_MS * 5);
  expect(reads).toBe(4);
});

it("stops reading at OS_USER_POLL_CAP_MS", async () => {
  jest.useFakeTimers();
  answers = [view({ attempt: { action: "enable", status: "running", at: 1 } })];
  await mount();
  await advance(OS_USER_POLL_CAP_MS + OS_USER_POLL_MS);
  const atCap = reads;
  expect(atCap).toBeGreaterThan(1);
  await advance(OS_USER_POLL_MS * 10);
  expect(reads).toBe(atCap);
});

// Task b94dfd25 4c-iii: Run on the page.
const runButtons = (m: Awaited<ReturnType<typeof mount>>) => [
  ...m.rendered.container.querySelectorAll<HTMLButtonElement>(
    '[data-testid="member-os-user-run"]',
  ),
];
const passwordFields = (m: Awaited<ReturnType<typeof mount>>) => [
  ...m.rendered.container.querySelectorAll<HTMLInputElement>(
    '[data-testid="member-os-user-password"]',
  ),
];
const typeInto = async (field: HTMLInputElement, text: string) => {
  await act(async () => {
    fireEvent.change(field, { target: { value: text } });
  });
};
const click = async (button: HTMLButtonElement) => {
  await act(async () => {
    fireEvent.click(button);
  });
  await settle();
};

it("shows a password field and Run beside each command where sudo asks for a password, and runs that command's verb", async () => {
  answers = [
    view({
      state: "not_ready",
      osUser: { name: "isomux-mia", uid: 2001 },
      run: "password",
    }),
  ];
  const m = await mount();
  const fields = passwordFields(m);
  const buttons = runButtons(m);
  expect([fields.length, buttons.length]).toEqual([2, 2]);
  for (const field of fields) {
    // The sudo card's masked field (MaskedInput), which password managers
    // skip.
    expect(field.hasAttribute("data-masked-credential")).toBe(true);
    expect(field.autocomplete).toBe("off");
  }
  // Copy stays beside Run.
  expect(
    m.rendered.container.querySelectorAll(
      '[data-testid="member-os-user-command"]',
    ).length,
  ).toBe(2);
  // An empty field: no run.
  expect(buttons.map((b) => b.disabled)).toEqual([true, true]);
  await typeInto(fields[1], "s3cret");
  expect(runButtons(m)[1].disabled).toBe(false);
  const before = reads;
  await click(runButtons(m)[1]);
  expect(posts).toEqual([{ action: "disable", password: "s3cret" }]);
  // Cleared, and the state is read again.
  expect(passwordFields(m)[1].value).toBe("");
  expect(reads).toBeGreaterThan(before);
  await typeInto(passwordFields(m)[0], "other");
  await click(runButtons(m)[0]);
  expect(posts.at(-1)).toEqual({ action: "enable", password: "other" });
});

it("shows Run alone where sudo asks for no password, and nothing where the page cannot run", async () => {
  answers = [view({ run: "no_password" })];
  const free = await mount();
  expect(passwordFields(free)).toHaveLength(0);
  expect(runButtons(free)).toHaveLength(1);
  expect(runButtons(free)[0].disabled).toBe(false);
  await click(runButtons(free)[0]);
  expect(posts).toEqual([{ action: "enable" }]);
  free.rendered.unmount();
  answers = [view({ run: null })];
  const none = await mount();
  expect([runButtons(none).length, passwordFields(none).length]).toEqual([
    0, 0,
  ]);
  expect(none.q("member-os-user-command")?.textContent).toBe(COMMANDS.enable);
});

it("says how many tries are left after a wrong password, and that the member is locked after the last", async () => {
  answers = [view({ run: "password" })];
  const m = await mount();
  expect(passwordFields(m)).toHaveLength(1);
  runAnswer = () => {
    throw new ApiError(422, "not_started", "not started", {
      reason: "sudo: 1 incorrect password attempt",
      attemptsLeft: 2,
    });
  };
  await typeInto(passwordFields(m)[0], "wrong");
  await click(runButtons(m)[0]);
  const wrong = m.q("member-os-user-run-error")?.textContent ?? "";
  expect(wrong).toContain("sudo: 1 incorrect password attempt");
  expect(wrong).toContain("2");
  runAnswer = () => {
    throw new ApiError(429, "locked_out", "locked", { retryAfterS: 900 });
  };
  await typeInto(passwordFields(m)[0], "wrong");
  await click(runButtons(m)[0]);
  const locked = m.q("member-os-user-run-error")?.textContent ?? "";
  expect(locked).not.toBe("");
  expect(locked).not.toBe(wrong);
  // The wait in minutes, from the answer's retryAfterS.
  expect(locked).toContain("15");
});

// Slice 5c-3 (task 78733adf): a member who came with an office move. The
// page says why she is not ready, with its own hints; the disable command is
// the one the server sends (it deletes her moved home); Run sits beside the enable
// command only, since a plain disable of her is refused.
it("a member who came with an office move: her own state and disable hint, the enable and the server's disable command, and Run beside enable only", async () => {
  const osUser = { name: "isomux-mia", uid: 2001 };
  const DISABLE_MOVED = `${COMMANDS.disable} --delete-moved-home`;
  const texts = async (over: Partial<MemberOsUserWire>) => {
    answers = [
      view({ state: "not_ready", osUser, run: "no_password", ...over }),
    ];
    const m = await mount();
    const commands = [
      ...m.rendered.container.querySelectorAll<HTMLElement>(
        '[data-testid="member-os-user-command"]',
      ),
    ];
    const out = {
      stateEl: m.q("member-os-user-state"),
      hint: m.q("member-os-user-disable-hint")?.textContent ?? "",
      lines: commands.map((el) => el.textContent),
      // The command each Run sits beside: the command block that holds its
      // form.
      runs: runButtons(m).map(
        (b) =>
          b
            .closest("form")
            ?.parentElement?.querySelector(
              '[data-testid="member-os-user-command"]',
            )?.textContent ?? null,
      ),
      m,
    };
    return out;
  };
  const moved = await texts({
    movedIn: true,
    commands: { enable: COMMANDS.enable, disable: DISABLE_MOVED },
  });
  expect({
    state: moved.stateEl?.dataset.state,
    movedIn: moved.stateEl?.dataset.movedIn,
    lines: moved.lines,
    runs: moved.runs,
  }).toEqual({
    state: "not_ready",
    movedIn: "true",
    lines: [COMMANDS.enable, DISABLE_MOVED],
    runs: [COMMANDS.enable],
  });
  await click(runButtons(moved.m)[0]);
  expect(posts).toEqual([{ action: "enable" }]);
  moved.m.rendered.unmount();
  // The enabling case: a plain not-ready member, Run beside both.
  const plain = await texts({});
  expect(plain.runs).toEqual([COMMANDS.enable, COMMANDS.disable]);
  expect(plain.stateEl?.dataset.movedIn).toBeUndefined();
  // Her disable deletes files, so its hint is her own.
  expect(moved.hint).not.toBe("");
  expect(moved.hint).not.toBe(plain.hint);
});

// Task e15a82e7: the owner picks the member's OS user. While off, a server
// that sends newUserName gets a picker (member-os-user-pick): the office's
// user (the current one, picked at first, no command), each candidate
// ("existing:<name>"), a new user ("new", a name field that starts with
// newUserName) and, where candidates come (the installer's install), another
// existing user by name ("other"). The command line and Run carry the pick;
// a name off the pattern gives no command and no Run. On: an adopted user
// says so, and a root-capable one shows the warning.
const pickOf = (m: Awaited<ReturnType<typeof mount>>) =>
  m.q("member-os-user-pick") as HTMLSelectElement | null;
const optionValues = (m: Awaited<ReturnType<typeof mount>>) =>
  [...(pickOf(m)?.options ?? [])].map((o) => o.value);
const pick = async (m: Awaited<ReturnType<typeof mount>>, value: string) => {
  await act(async () => {
    fireEvent.change(pickOf(m)!, { target: { value } });
  });
  await settle();
};
const picker = (over: Partial<MemberOsUserWire> = {}) =>
  view({
    officeOsUser: "svc-office",
    newUserName: "isomux-mia",
    candidates: [
      { name: "bob", uid: 1001 },
      { name: "carol", uid: 1500 },
    ],
    run: "no_password",
    ...over,
  });

it("picks the office's user first, with no command, then lists each candidate, a new user and another existing user", async () => {
  answers = [picker()];
  const m = await mount();
  expect(pickOf(m)?.value).toBe("office");
  expect(optionValues(m)).toEqual([
    "office",
    "existing:bob",
    "existing:carol",
    "new",
    "other",
  ]);
  // The office's user is named in its option.
  expect(pickOf(m)?.options[0].textContent).toContain("svc-office");
  expect(commandLines(m)).toEqual([]);
  expect(runButtons(m).length).toBe(0);
});

it("a candidate gives the enable command with --existing-user, and Run sends it", async () => {
  answers = [picker()];
  const m = await mount();
  await pick(m, "existing:carol");
  expect(commandLines(m)).toEqual([`${COMMANDS.enable} --existing-user carol`]);
  await click(runButtons(m)[0]);
  expect(posts).toEqual([
    { action: "enable", osUser: "carol", existing: true },
  ]);
});

it("a new user starts with the default name, follows the field, and gives no command or Run for a name off the pattern", async () => {
  answers = [picker()];
  const m = await mount();
  await pick(m, "new");
  const field = m.q("member-os-user-new-name") as HTMLInputElement;
  expect(field.value).toBe("isomux-mia");
  expect(commandLines(m)).toEqual([`${COMMANDS.enable} --user isomux-mia`]);
  await typeInto(field, "isomux-mia2");
  expect(commandLines(m)).toEqual([`${COMMANDS.enable} --user isomux-mia2`]);
  await click(runButtons(m)[0]);
  expect(posts).toHaveLength(1);
  const sentBody = posts[0] as Record<string, unknown>;
  expect([
    sentBody.action,
    sentBody.osUser,
    sentBody.existing === true,
  ]).toEqual(["enable", "isomux-mia2", false]);
  for (const bad of ["Mia Lopez", "mia;id", "-x", ""]) {
    await typeInto(m.q("member-os-user-new-name") as HTMLInputElement, bad);
    expect({ bad, lines: commandLines(m) }).toEqual({ bad, lines: [] });
    expect({
      bad,
      runs: runButtons(m).filter((b) => !b.disabled).length,
    }).toEqual({ bad, runs: 0 });
  }
});

it("another existing user is typed by name: --existing-user with that name, nothing while the field is empty", async () => {
  answers = [picker({ candidates: [] })];
  const m = await mount();
  // An empty list still offers another existing user (an LDAP box).
  expect(optionValues(m)).toEqual(["office", "new", "other"]);
  await pick(m, "other");
  const field = m.q("member-os-user-existing-name") as HTMLInputElement;
  expect(field.value).toBe("");
  expect(commandLines(m)).toEqual([]);
  await typeInto(field, "dana");
  expect(commandLines(m)).toEqual([`${COMMANDS.enable} --existing-user dana`]);
  await click(runButtons(m)[0]);
  expect(posts).toEqual([{ action: "enable", osUser: "dana", existing: true }]);
});

it("offers no existing user where no candidates come (a container), only a new one", async () => {
  answers = [picker({ candidates: undefined })];
  const m = await mount();
  expect(optionValues(m)).toEqual(["office", "new"]);
  await pick(m, "new");
  expect(commandLines(m)).toEqual([`${COMMANDS.enable} --user isomux-mia`]);
});

it("Copy copies the command with the pick", async () => {
  answers = [picker()];
  const m = await mount();
  await pick(m, "existing:bob");
  // The Copy button beside the command line.
  const copy = m
    .q("member-os-user-command")
    ?.parentElement?.querySelector<HTMLButtonElement>("button");
  expect(copy ? copy.tagName : null).toBe("BUTTON");
  await click(copy!);
  expect(copied).toEqual([`${COMMANDS.enable} --existing-user bob`]);
});

// Task 04b00bcd: the section hint says their agents cannot read the
// office's files; a root-capable account can, so the hint goes where the
// root-capable warning shows (in every state that carries rootCapable).
it("on: says an adopted user is the person's own, and warns only for a root-capable one", async () => {
  const osUser = { name: "bob", uid: 1001 };
  const stateOf = async (over: Partial<MemberOsUserWire>) => {
    answers = [view({ state: "on", osUser, ...over })];
    const m = await mount();
    expect(m.q("member-os-user-state")?.dataset.state).toBe(over.state ?? "on");
    const out = {
      adopted: m.q("member-os-user-state")?.dataset.adopted ?? null,
      warning: m.q("member-os-user-root-capable") !== null,
      hint: m.q("member-os-user-hint") !== null,
      lines: commandLines(m),
      picker: pickOf(m) !== null,
    };
    m.rendered.unmount();
    return out;
  };
  expect(await stateOf({})).toEqual({
    adopted: null,
    warning: false,
    hint: true,
    lines: [COMMANDS.disable],
    picker: false,
  });
  expect(await stateOf({ adopted: true })).toEqual({
    adopted: "true",
    warning: false,
    hint: true,
    lines: [COMMANDS.disable],
    picker: false,
  });
  expect(await stateOf({ adopted: true, rootCapable: true })).toEqual({
    adopted: "true",
    warning: true,
    hint: false,
    lines: [COMMANDS.disable],
    picker: false,
  });
  // Not only "on": a root-capable account that is not ready yet gets the
  // warning, so not the hint; a plain one that is not ready keeps the hint.
  const notReady = async (over: Partial<MemberOsUserWire>) => {
    const { warning, hint } = await stateOf({ state: "not_ready", ...over });
    return { warning, hint };
  };
  expect(await notReady({ adopted: true, rootCapable: true })).toEqual({
    warning: true,
    hint: false,
  });
  expect(await notReady({ adopted: true })).toEqual({
    warning: false,
    hint: true,
  });
});

// Task 77b253f0: one status row while the state can change.
const all = (m: Awaited<ReturnType<typeof mount>>, id: string) => [
  ...m.rendered.container.querySelectorAll<HTMLElement>(
    `[data-testid="${id}"]`,
  ),
];
// What a transition must not show beside its status row.
const transitionLeaks = (m: Awaited<ReturnType<typeof mount>>) => ({
  state: m.q("member-os-user-state") !== null,
  // The rows that each said part of a transition before.
  oldRows:
    all(m, "member-os-user-attempt").length +
    all(m, "member-os-user-waiting").length,
  commands: commandLines(m).length,
  // Copy and Run are the section's only buttons.
  buttons: m.rendered.container.querySelectorAll("button").length,
  passwords: passwordFields(m).length,
  commandHint: m.q("member-os-user-command-hint") !== null,
  picker: pickOf(m) !== null,
  disableHints: all(m, "member-os-user-disable-hint").length,
});
const NO_LEAKS = {
  state: false,
  oldRows: 0,
  commands: 0,
  buttons: 0,
  passwords: 0,
  commandHint: false,
  picker: false,
  disableHints: 0,
};

it("while a command runs or the files move, shows one running row alone: no state line, command, Copy, Run, hint or picker", async () => {
  const bob = { name: "bob", uid: 1001 };
  const cases: { name: string; over: Partial<MemberOsUserWire> }[] = [
    // A turn-on from off, with the picker that off shows.
    {
      name: "enable running",
      over: picker({
        commandHint: "container_name",
        run: "password",
        attempt: { action: "enable", status: "running", at: 1 },
      }),
    },
    {
      name: "disable running",
      over: {
        state: "on",
        osUser: bob,
        adopted: true,
        commandHint: "container_name",
        run: "password",
        attempt: { action: "disable", status: "running", at: 1 },
      },
    },
    {
      name: "moving, no attempt",
      over: {
        state: "moving",
        osUser: bob,
        adopted: true,
        commandHint: "container_name",
        run: "no_password",
      },
    },
    {
      name: "moving, enable running",
      over: {
        state: "moving",
        osUser: bob,
        commandHint: "container_name",
        run: "no_password",
        attempt: { action: "enable", status: "running", at: 1 },
      },
    },
  ];
  const texts: Record<string, string> = {};
  for (const { name, over } of cases) {
    answers = [view(over)];
    const m = await mount();
    // The enabling condition: the supported section rendered.
    expect({ name, section: m.q("member-os-user") !== null }).toEqual({
      name,
      section: true,
    });
    expect({ name, kinds: statusKinds(m) }).toEqual({
      name,
      kinds: ["running"],
    });
    expect({ name, leaks: transitionLeaks(m) }).toEqual({
      name,
      leaks: NO_LEAKS,
    });
    texts[name] = m.q("member-os-user-status")?.textContent ?? "";
    m.rendered.unmount();
  }
  // The row says which way it goes: the attempt's action names it, a move
  // with no attempt has its own line.
  expect(texts["enable running"]).not.toBe("");
  expect(texts["disable running"]).not.toBe(texts["enable running"]);
  expect(texts["moving, enable running"]).toBe(texts["enable running"]);
  expect(texts["moving, no attempt"]).not.toBe(texts["enable running"]);
  expect(texts["moving, no attempt"]).not.toBe(texts["disable running"]);
});

it("keeps the root-capable warning while the command runs", async () => {
  answers = [
    view({
      state: "on",
      osUser: { name: "bob", uid: 1001 },
      adopted: true,
      rootCapable: true,
      attempt: { action: "disable", status: "running", at: 1 },
    }),
  ];
  const m = await mount();
  expect(statusKinds(m)).toEqual(["running"]);
  expect(m.q("member-os-user-root-capable")).not.toBeNull();
});

// Task dac873da: a name in a line is a value, not body text. Each line that
// names an OS user puts each name in one value element (the kit's Data,
// [data-integrations-data]) and no name in the text around it.
const valuesIn = (el: HTMLElement | null) => {
  if (!el) return null;
  return { values: dataChips(el).sort(), rest: textOutsideData(el) };
};

it("each line that names an OS user shows each name as a value", async () => {
  const mia = { name: "isomux-mia", uid: 2001 };
  const bob = { name: "bob", uid: 1001 };
  const NAMES = ["isomux-mia", "svc-office", "bob"];
  const cases: {
    name: string;
    over: Partial<MemberOsUserWire>;
    line: string;
    values: string[];
  }[] = [
    {
      name: "off",
      over: { state: "off", officeOsUser: "svc-office" },
      line: "member-os-user-state",
      values: ["svc-office"],
    },
    {
      name: "on",
      over: { state: "on", osUser: mia },
      line: "member-os-user-state",
      values: ["isomux-mia"],
    },
    {
      name: "unfinished",
      over: { state: "not_ready", osUser: mia, unfinished: true },
      line: "member-os-user-state",
      values: ["isomux-mia"],
    },
    {
      name: "root-capable",
      over: { state: "on", osUser: bob, adopted: true, rootCapable: true },
      line: "member-os-user-root-capable",
      values: ["bob"],
    },
    // The disable hint names the office's OS user they go back to and
    // their own OS user.
    {
      name: "disable, made",
      over: { state: "on", osUser: mia, officeOsUser: "svc-office" },
      line: "member-os-user-disable-hint",
      values: ["isomux-mia", "svc-office"],
    },
    {
      name: "disable, adopted",
      over: {
        state: "on",
        osUser: bob,
        adopted: true,
        officeOsUser: "svc-office",
      },
      line: "member-os-user-disable-hint",
      values: ["bob", "svc-office"],
    },
    // The office's OS user unknown: only their own is a value.
    {
      name: "disable, made, office unnamed",
      over: { state: "on", osUser: mia },
      line: "member-os-user-disable-hint",
      values: ["isomux-mia"],
    },
    {
      name: "disable, adopted, office unnamed",
      over: { state: "on", osUser: bob, adopted: true },
      line: "member-os-user-disable-hint",
      values: ["bob"],
    },
  ];
  for (const { name, over, line, values } of cases) {
    answers = [view(over)];
    const m = await mount();
    const got = valuesIn(m.q(line));
    expect({ name, values: got?.values ?? null }).toEqual({ name, values });
    expect({
      name,
      bareNames: NAMES.filter((n) => got?.rest.includes(n)),
      placeholder: /[{}]/.test(got?.rest ?? ""),
    }).toEqual({ name, bareNames: [], placeholder: false });
    m.rendered.unmount();
  }
});

// One hint above each disable command, in that command's block. It says
// what turning off does, which differs for an adopted user (the account
// stays as it was) and for a member who came with a move; the hint is
// marked data-adopted for an adopted user only. The old separate adopted
// note is gone.
it("shows one disable hint in each disable command's block, marked for an adopted user only", async () => {
  const mia = { name: "isomux-mia", uid: 2001 };
  // The command lines in the smallest block around each hint, and its mark.
  const hintBlocks = (m: Awaited<ReturnType<typeof mount>>) =>
    all(m, "member-os-user-disable-hint").map((hint) => {
      let el: HTMLElement | null = hint.parentElement;
      while (el && !el.querySelector('[data-testid="member-os-user-command"]'))
        el = el.parentElement;
      return {
        commands: [
          ...(el?.querySelectorAll<HTMLElement>(
            '[data-testid="member-os-user-command"]',
          ) ?? []),
        ].map((c) => c.textContent),
        adopted: hint.dataset.adopted ?? null,
      };
    });
  const DISABLE_MOVED = `${COMMANDS.disable} --delete-moved-home`;
  const cases: {
    name: string;
    over: Partial<MemberOsUserWire>;
    lines: string[];
    blocks: string[][];
  }[] = [
    {
      name: "on",
      over: { state: "on" },
      lines: [COMMANDS.disable],
      blocks: [[COMMANDS.disable]],
    },
    // Enable and disable both show: the hint goes with disable only.
    {
      name: "not ready",
      over: { state: "not_ready" },
      lines: [COMMANDS.enable, COMMANDS.disable],
      blocks: [[COMMANDS.disable]],
    },
    {
      name: "unfinished",
      over: { state: "not_ready", unfinished: true },
      lines: [COMMANDS.enable, COMMANDS.disable],
      blocks: [[COMMANDS.disable]],
    },
    // Off: the enable command only, so no disable hint.
    {
      name: "off",
      over: { state: "off" },
      lines: [COMMANDS.enable],
      blocks: [],
    },
    // No disable command, no hint.
    {
      name: "no commands",
      over: { state: "on", commands: null },
      lines: [],
      blocks: [],
    },
  ];
  const hintText: Record<string, string> = {};
  for (const adopted of [false, true]) {
    for (const { name, over, lines, blocks } of cases) {
      // Off has no adopted user.
      if (adopted && name === "off") continue;
      answers = [
        view({
          osUser: mia,
          run: "no_password",
          ...(adopted ? { adopted: true as const } : {}),
          ...over,
        }),
      ];
      const m = await mount();
      const label = `${name}${adopted ? ", adopted" : ""}`;
      // The enabling condition: the commands of the state rendered.
      expect({ label, lines: commandLines(m) }).toEqual({ label, lines });
      expect({
        label,
        blocks: hintBlocks(m),
        oldNote: all(m, "member-os-user-adopted").length,
      }).toEqual({
        label,
        blocks: blocks.map((commands) => ({
          commands,
          adopted: adopted ? "true" : null,
        })),
        oldNote: 0,
      });
      if (name === "on")
        hintText[label] = m.q("member-os-user-disable-hint")?.textContent ?? "";
      m.rendered.unmount();
    }
  }
  // Turning off an adopted user does not do what it does to a made one,
  // with the office's OS user unnamed (above) and named (below).
  expect(hintText["on"]).not.toBe("");
  expect(hintText["on, adopted"]).not.toBe("");
  expect(hintText["on, adopted"]).not.toBe(hintText["on"]);
  const namedHint = async (adopted: boolean) => {
    answers = [
      view({
        state: "on",
        osUser: mia,
        officeOsUser: "svc-office",
        ...(adopted ? { adopted: true as const } : {}),
      }),
    ];
    const m = await mount();
    const text = m.q("member-os-user-disable-hint")?.textContent ?? "";
    m.rendered.unmount();
    return text;
  };
  const namedMade = await namedHint(false);
  expect(namedMade).toContain("svc-office");
  expect(await namedHint(true)).not.toBe(namedMade);

  // A member who came with a move: her own disable command gets a hint
  // too, unmarked (an adopted member cannot come with a move:
  // server/office-move-members.ts refuses to move one).
  answers = [
    view({
      state: "not_ready",
      osUser: mia,
      movedIn: true,
      commands: { enable: COMMANDS.enable, disable: DISABLE_MOVED },
    }),
  ];
  const moved = await mount();
  expect(commandLines(moved)).toEqual([COMMANDS.enable, DISABLE_MOVED]);
  expect(hintBlocks(moved)).toEqual([
    { commands: [DISABLE_MOVED], adopted: null },
  ]);
  expect(moved.q("member-os-user-disable-hint")?.textContent).not.toBe(
    hintText["on"],
  );
});

// The failure row: the row's own text, without the folded details.
const failureShort = (m: Awaited<ReturnType<typeof mount>>) => {
  const row = m.q("member-os-user-status");
  if (!row) return null;
  const copy = row.cloneNode(true) as HTMLElement;
  copy
    .querySelector('[data-testid="member-os-user-attempt-details"]')
    ?.remove();
  return copy.textContent ?? "";
};
const failedView = (message: string | undefined) =>
  view({
    officeOsUser: "svc-office",
    attempt: {
      action: "enable",
      status: "failed",
      at: 1,
      ...(message === undefined ? {} : { message }),
    },
  });
// The row's text around an empty message, and the clip.
const FRAME = t("settings.osUser.failedWith", { message: "" }).length;
const CLIP = 200;
const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

it("a failure with many reasons shows the state line and the first reason only, with the rest in closed details", async () => {
  // Reasons joined as member-hosts.ts joins them, none a trusted check (those
  // get plain words, below).
  const reasons = Array.from(
    { length: 300 },
    (_, i) =>
      `cannot install the runtime at /home/office/isomux/node_modules/pkg/file-${i}.d.ts: EACCES`,
  );
  answers = [failedView(reasons.join("; "))];
  const m = await mount();
  // The state stays: a failure is not a transition.
  expect(m.q("member-os-user-state")?.dataset.state).toBe("off");
  expect(statusKinds(m)).toEqual(["failed"]);
  const row = m.q("member-os-user-status")!;
  expect(row.getAttribute("role")).toBe("alert");
  const short = failureShort(m)!;
  expect(short).toContain(reasons[0]);
  expect(short).not.toContain("file-1.d.ts");
  expect(short.length).toBeLessThanOrEqual(FRAME + CLIP + 1);
  const details = all(m, "member-os-user-attempt-details");
  expect(details.length).toBe(1);
  expect(details[0].tagName).toBe("DETAILS");
  expect((details[0] as HTMLDetailsElement).open).toBe(false);
  const full = details[0].textContent ?? "";
  expect(full).toContain(reasons[1]);
  expect(full).toContain(reasons[299]);
  // One reason per line, not the joined wall.
  expect(full).not.toContain(`; ${reasons[1]}`);
});

it("clips one long reason, cuts at the first line, and never splits a character", async () => {
  const cases: { name: string; message: string; first: string }[] = [
    {
      name: "one long reason",
      message: "x".repeat(600),
      first: "x".repeat(50),
    },
    {
      name: "two lines",
      message: "the runner did not start\nstack line 1\nstack line 2",
      first: "the runner did not start",
    },
    // A cut at any count of UTF-16 units splits one of these two.
    { name: "emoji even", message: "😀".repeat(300), first: "😀" },
    { name: "emoji odd", message: `a${"😀".repeat(300)}`, first: "a😀" },
  ];
  for (const { name, message, first } of cases) {
    answers = [failedView(message)];
    const m = await mount();
    const short = failureShort(m) ?? "";
    expect({ name, kinds: statusKinds(m) }).toEqual({
      name,
      kinds: ["failed"],
    });
    expect({ name, first: short.includes(first) }).toEqual({
      name,
      first: true,
    });
    // In characters: the clip counts code points.
    expect({
      name,
      bounded: Array.from(short).length <= FRAME + CLIP + 1,
    }).toEqual({
      name,
      bounded: true,
    });
    expect({ name, lone: LONE_SURROGATE.test(short) }).toEqual({
      name,
      lone: false,
    });
    expect({ name, short: short.includes("stack line") }).toEqual({
      name,
      short: false,
    });
    const details = all(m, "member-os-user-attempt-details");
    expect({ name, details: details.length }).toEqual({ name, details: 1 });
    expect({
      name,
      full: details[0]?.textContent?.includes(
        message.split("\n")[1] ?? message,
      ),
    }).toEqual({ name, full: true });
    m.rendered.unmount();
  }
});

// The warning row: its title (the row without the folded details), and the
// lines in the details.
const warningRow = (m: Awaited<ReturnType<typeof mount>>) => {
  const row = m.q("member-os-user-status")!;
  const details = all(m, "member-os-user-attempt-details");
  const title = row.cloneNode(true) as HTMLElement;
  title
    .querySelector('[data-testid="member-os-user-attempt-details"]')
    ?.remove();
  return {
    names: dataChips(title),
    words: textOutsideData(title).trim(),
    details: details.map((el) => ({
      tag: el.tagName,
      open: (el as HTMLDetailsElement).open,
    })),
    folded: details.flatMap((el) =>
      [...el.querySelectorAll('[data-testid="member-os-user-warning"]')].map(
        (line) => line.textContent,
      ),
    ),
    lines: all(m, "member-os-user-warning").length,
  };
};
const CLOSED = [{ tag: "DETAILS", open: false }];

it("a run that ends with warnings says in its title that programs still run, folds every other warning in closed details, and is read no more", async () => {
  jest.useFakeTimers();
  const long = `cannot restore their units: ${"x".repeat(600)}`;
  const still = "some processes of isomux-mia are still running";
  // A longer line says more than the title would.
  const more = `${still}: pid 7`;
  const words: Record<string, string> = {};
  for (const [label, warnings, names, folded] of [
    ["still running alone", [still], ["isomux-mia"], []],
    [
      "still running, said twice",
      [long, still, "a; b", still],
      ["isomux-mia"],
      [long, "a; b"],
    ],
    ["one other", [long], [], [long]],
    ["others", [long, more], [], [long, more]],
  ] as [string, string[], string[], string[]][]) {
    reads = 0;
    answers = [
      view({ attempt: { action: "disable", status: "running", at: 1 } }),
      view({
        attempt: { action: "disable", status: "warned", at: 2, warnings },
      }),
    ];
    const m = await mount();
    expect(statusKinds(m)).toEqual(["running"]);
    await advance(OS_USER_POLL_MS);
    expect(reads).toBe(2);
    expect(statusKinds(m)).toEqual(["warning"]);
    expect(m.q("member-os-user-state")?.dataset.state).toBe("off");
    const row = warningRow(m);
    expect({ label, ...row }).toEqual({
      label,
      names,
      words: row.words,
      details: folded.length > 0 ? CLOSED : [],
      folded,
      lines: folded.length,
    });
    words[label] = row.words;
    // The owner can run the next command.
    expect(commandLines(m)).toEqual([COMMANDS.enable]);
    await advance(OS_USER_POLL_MS * 5);
    expect(reads).toBe(2);
    m.rendered.unmount();
  }
  // The title is a sentence of its own, not the raw line, and the same one
  // with and without other warnings.
  expect(words["still running alone"]).not.toBe("");
  expect(words["still running alone"]).not.toContain("some processes of");
  expect(words["still running, said twice"]).toBe(words["still running alone"]);
  expect(words["one other"]).not.toBe("");
  expect(words["one other"]).not.toBe(words["still running alone"]);
});

// The page knows the line by its text, so the root command's text is a
// contract: a reworded line would fold with the others. install.sh holds the
// same script (deploy/install-sh.test.ts).
it("knows each line by which the root command says that processes still run", async () => {
  const script = readFileSync(
    new URL("../../deploy/isomux-member-user.sh", import.meta.url),
    "utf8",
  );
  // Where the command finds them: after the wait for a kill, and after the
  // container helper's stop.
  const lines = [
    /^wait_until_gone\(\) \{\n[^}]*?^ {2}echo "(.*)" >&2$/m,
    /^ {2}helper stop "\$os_user" \|\| echo "(.*)" >&2$/m,
  ].map((site) => site.exec(script)?.[1] ?? "(site not found)");
  for (const line of lines) {
    const warnings = outputWarnings(
      `${line.replaceAll("$os_user", "isomux-mia")}\n`,
    );
    expect({ line, warnings: warnings.length }).toEqual({ line, warnings: 1 });
    answers = [
      view({
        attempt: { action: "disable", status: "warned", at: 2, warnings },
      }),
    ];
    const m = await mount();
    const { names, folded } = warningRow(m);
    expect({ line, names, folded }).toEqual({
      line,
      names: ["isomux-mia"],
      folded: [],
    });
    m.rendered.unmount();
  }
});

// Nil, 2026-12-24: the page says that the conversation stayed and where; why,
// and the path, are under Details.
it("a conversation that stayed shows in the open, with its agent and side, whatever else the command warned of, and its reason and path only in the closed details", async () => {
  const PATH = "/srv/stand-in/s-1.jsonl";
  const reason = moveLeftReason("links");
  const still = "some processes of isomux-mia are still running";
  const unrelated = "cannot restore their units: the stand-in refused";
  // What the row shows for these warnings.
  const shown = async (warnings: string[]) => {
    answers = [
      view({
        attempt: { action: "disable", status: "warned", at: 2, warnings },
      }),
    ];
    const m = await mount();
    const stayed = all(m, "member-os-user-stayed");
    const read = {
      ...warningRow(m),
      stayed: stayed.map(textOutsideData),
      stayedNames: stayed.map((el) => dataChips(el)),
    };
    m.rendered.unmount();
    return read;
  };
  const stillWords = (await shown([still])).words;
  // The sentences with the agent taken out: each side, named or not.
  const sentences = new Set<string>();
  for (const [side, own, other] of [
    ["office", /\boffice\b/, /\bmember\b/],
    ["member", /\bmember\b/, /\boffice\b/],
  ] as const) {
    const line = (agent: string | null) =>
      moveLeftWarnings(
        [{ kind: "conversation", agent, reason: "links", path: PATH }],
        side,
      )[0]!;
    const count = moveLeftWarnings(
      [{ kind: "more_conversations", count: 3 }],
      side,
    )[0]!;
    const [scout, pip, unnamed] = [line("Scout"), line("Pip"), line(null)];
    for (const [label, warnings, agents, runs] of [
      ["alone", [scout], ["Scout"], false],
      ["no agent", [unnamed], [null], false],
      ["with still running", [scout, still], ["Scout"], true],
      ["with an unrelated one", [unrelated, scout], ["Scout"], false],
      [
        "several, two of one agent",
        [scout, scout, unrelated, unnamed, pip, count, still],
        ["Scout", "Scout", null, "Pip"],
        true,
      ],
    ] as [string, string[], (string | null)[], boolean][]) {
      const row = await shown(warnings);
      const named = agents.filter((agent) => agent !== null);
      const folded = warnings.filter((warning) => warning !== still);
      expect({ side, label, ...row }).toEqual({
        side,
        label,
        names: [...(runs ? ["isomux-mia"] : []), ...named],
        // Nothing else is in the open: no general title, no raw line.
        words: (runs ? stillWords : "") + row.stayed.join(""),
        details: CLOSED,
        folded,
        lines: folded.length,
        stayed: row.stayed,
        stayedNames: agents.map((agent) => (agent === null ? [] : [agent])),
      });
      for (const words of row.stayed) {
        expect(words).toMatch(own);
        expect(words).not.toMatch(other);
        expect(words).not.toMatch(/[{}]|undefined|null/);
        expect(words).not.toContain(reason);
        expect(words).not.toContain(PATH);
        sentences.add(words);
      }
    }
  }
  expect(sentences.size).toBe(4);
});

it("a short failure shows whole with no details, and a failure with no message or a stop shows its line", async () => {
  answers = [failedView("the member's runner is not connected")];
  const short = await mount();
  expect(statusKinds(short)).toEqual(["failed"]);
  expect(failureShort(short)).toContain("the member's runner is not connected");
  expect(all(short, "member-os-user-attempt-details").length).toBe(0);
  short.rendered.unmount();

  const lines = new Set<string>();
  for (const attempt of [
    { action: "enable" as const, status: "failed" as const, at: 1 },
    { action: "enable" as const, status: "stopped" as const, at: 1 },
  ]) {
    answers = [view({ attempt })];
    const m = await mount();
    expect({
      s: attempt.status,
      state: m.q("member-os-user-state")?.dataset.state,
    }).toEqual({ s: attempt.status, state: "off" });
    expect({ s: attempt.status, kinds: statusKinds(m) }).toEqual({
      s: attempt.status,
      kinds: ["failed"],
    });
    expect(m.q("member-os-user-status")?.getAttribute("role")).toBe("alert");
    expect(all(m, "member-os-user-attempt-details").length).toBe(0);
    lines.add(failureShort(m) ?? "");
    m.rendered.unmount();
  }
  expect(lines.size).toBe(2);
  expect(lines.has("")).toBe(false);
});

// Task caa5ca07: a trusted-check failure in plain words. The sentence each
// check id's family gets (the component keeps the same map).
type CheckSentence = `settings.osUser.check.${
  | "write"
  | "owner"
  | "open"
  | "root"
  | "office"
  | "group"
  | "admin"
  | "primaryGroup"
  | "unchecked"}`;
const CHECK_SENTENCE: Record<CheckId, CheckSentence> = {
  "private-agent-write": "settings.osUser.check.write",
  "share-agent-write": "settings.osUser.check.write",
  "private-owner": "settings.osUser.check.owner",
  "share-owner": "settings.osUser.check.owner",
  "share-group": "settings.osUser.check.owner",
  "share-setgid": "settings.osUser.check.owner",
  "share-entry-type": "settings.osUser.check.owner",
  "office-home-closed": "settings.osUser.check.open",
  "state-root-closed": "settings.osUser.check.open",
  "agent-not-root": "settings.osUser.check.root",
  "agent-not-server": "settings.osUser.check.office",
  "server-group-private": "settings.osUser.check.group",
  "member-privileged-group": "settings.osUser.check.admin",
  "member-group-private": "settings.osUser.check.primaryGroup",
  missing: "settings.osUser.check.unchecked",
  "acl-unreadable": "settings.osUser.check.unchecked",
  "agent-user": "settings.osUser.check.unchecked",
};
// The failure row's folded reasons, one entry per line.
const foldedLines = (m: Awaited<ReturnType<typeof mount>>) => {
  const details = all(m, "member-os-user-attempt-details");
  if (details.length !== 1) return null;
  return {
    open: (details[0] as HTMLDetailsElement).open,
    text: details[0].textContent ?? "",
  };
};

it("a trusted-check failure says its check's family in plain words, with the raw reason in closed details even when it is the only one", async () => {
  // Enabling: every family reads differently, so a wrong family shows.
  expect(new Set(Object.values(CHECK_SENTENCE).map((k) => t(k))).size).toBe(9);
  const seen: Record<string, unknown> = {};
  const want: Record<string, unknown> = {};
  for (const [i, check] of CHECK_IDS.entries()) {
    const reason = describeFailure({
      check,
      ...(i % 2 ? { path: `/home/office/isomux/f-${i}` } : {}),
      detail: `the agent user can write it ${i}`,
    });
    answers = [failedView(reason)];
    const m = await mount();
    const folded = foldedLines(m);
    seen[check] = {
      kinds: statusKinds(m),
      headline: failureShort(m),
      open: folded?.open,
      raw: folded?.text.includes(reason),
    };
    want[check] = {
      kinds: ["failed"],
      headline: t(CHECK_SENTENCE[check]),
      open: false,
      raw: true,
    };
    m.rendered.unmount();
  }
  expect(seen).toEqual(want);
});

it("many trusted-check failures, as the server joins them, show one plain sentence and every raw line in closed details", async () => {
  const failures = Array.from({ length: 300 }, (_, i) => ({
    check: "private-agent-write" as const,
    path: `/home/office/isomux/node_modules/pkg/file-${i}.d.ts`,
    detail: "the agent user can write it",
  }));
  const lines = describeFailureLines(failures);
  // Enabling: the server cuts the list and says how many more.
  expect(lines.length).toBe(6);
  answers = [failedView(describeFailures(failures))];
  const m = await mount();
  expect(statusKinds(m)).toEqual(["failed"]);
  expect(failureShort(m)).toBe(t("settings.osUser.check.write"));
  const folded = foldedLines(m);
  expect(folded?.open).toBe(false);
  expect(lines.filter((line) => !folded?.text.includes(line))).toEqual([]);
  // One reason per line, not the joined wall.
  expect(folded?.text.includes("; ")).toBe(false);
});

it("the first reason decides the headline when reasons mix", async () => {
  const owner = describeFailure({
    check: "private-owner",
    path: "/home/office/isomux/state",
    detail: "owned by uid 1002",
  });
  const write = describeFailure({
    check: "private-agent-write",
    path: "/home/office/isomux/code",
    detail: "the agent user can write it",
  });
  const raw = "cannot reach the runner: connect ECONNREFUSED";
  const cases: { message: string; headline: string }[] = [
    {
      message: `${owner}; ${write}`,
      headline: t("settings.osUser.check.owner"),
    },
    {
      message: `${write}; ${owner}`,
      headline: t("settings.osUser.check.write"),
    },
    {
      message: `${owner}\n${write}`,
      headline: t("settings.osUser.check.owner"),
    },
    {
      message: `${raw}; ${write}`,
      headline: t("settings.osUser.failedWith", { message: raw }),
    },
  ];
  const seen: unknown[] = [];
  for (const { message } of cases) {
    answers = [failedView(message)];
    const m = await mount();
    const folded = foldedLines(m);
    seen.push({
      message,
      headline: failureShort(m),
      open: folded?.open,
      both:
        folded !== null &&
        message.split(/\n|; /).every((r) => folded.text.includes(r)),
    });
    m.rendered.unmount();
  }
  expect(seen).toEqual(
    cases.map(({ message, headline }) => ({
      message,
      headline,
      open: false,
      both: true,
    })),
  );
});

it("a reason shaped like a check but naming none keeps the raw headline", async () => {
  const seen: unknown[] = [];
  const reasons = [
    "runtime-install: no space left on device",
    "private-ownerx at /home/office/isomux: wrong owner",
  ];
  for (const reason of reasons) {
    answers = [failedView(reason)];
    const m = await mount();
    seen.push({
      reason,
      headline: failureShort(m),
      details: all(m, "member-os-user-attempt-details").length,
    });
    m.rendered.unmount();
  }
  expect(seen).toEqual(
    reasons.map((reason) => ({
      reason,
      headline: t("settings.osUser.failedWith", { message: reason }),
      details: 0,
    })),
  );
});

it("a Copy after a failure shows the wait, not the old failure", async () => {
  jest.useFakeTimers();
  answers = [failedView("the member's runner is not connected")];
  const m = await mount();
  expect(statusKinds(m)).toEqual(["failed"]);
  const copy = m
    .q("member-os-user-command")
    ?.parentElement?.querySelector<HTMLButtonElement>("button");
  expect(copy ? copy.tagName : null).toBe("BUTTON");
  await click(copy!);
  expect(copied).toEqual([COMMANDS.enable]);
  expect(statusKinds(m)).toEqual(["waiting"]);
  expect(all(m, "member-os-user-attempt-details").length).toBe(0);
  expect(commandLines(m)).toEqual([COMMANDS.enable]);
});

// Task 12c796b2: members may share an OS user, and an owner may have one.
// No refusal: a note (member-os-user-shared) names the other members on the
// user, as values, when the member runs as a shared user or the owner picks
// one; a candidate's option names its members.
it("names the other members on a shared OS user, and on a picked candidate, as values", async () => {
  const mia = { name: "isomux-family", uid: 2001 };
  answers = [
    view({
      state: "on",
      osUser: mia,
      sharedWith: [{ name: "Bob", owner: false }],
    }),
  ];
  const on = await mount();
  expect(valuesIn(on.q("member-os-user-shared"))?.values ?? []).toContain(
    "Bob",
  );
  on.rendered.unmount();

  // The control: a user of her own has no note.
  answers = [view({ state: "on", osUser: mia })];
  const alone = await mount();
  expect(alone.q("member-os-user-shared")).toBeNull();
  alone.rendered.unmount();

  answers = [
    picker({
      candidates: [
        { name: "bob", uid: 1001 },
        {
          name: "isomux-family",
          uid: 1600,
          members: [{ name: "Carla", owner: false }],
        },
      ],
    }),
  ];
  const m = await mount();
  const option = [...(pickOf(m)?.options ?? [])].find(
    (o) => o.value === "existing:isomux-family",
  );
  expect(option?.textContent).toContain("Carla");
  expect(m.q("member-os-user-shared")).toBeNull();
  await pick(m, "existing:isomux-family");
  expect(valuesIn(m.q("member-os-user-shared"))?.values ?? []).toContain(
    "Carla",
  );
  await pick(m, "existing:bob");
  expect(m.q("member-os-user-shared")).toBeNull();
});

// Task 505d8d4f: a member with their own OS user has no sandbox for their
// apps, so turning it on stops their public apps. The owner reads it first.
it("names the member's public apps that turning it on would stop, only when there are some", async () => {
  answers = [view({ publicApps: ["habits", "dashboard"] })];
  const some = await mount();
  expect(valuesIn(some.q("member-os-user-public-apps"))?.values).toEqual([
    "dashboard",
    "habits",
  ]);
  some.rendered.unmount();
  answers = [view()];
  const none = await mount();
  expect(none.q("member-os-user-state")).not.toBeNull();
  expect(none.q("member-os-user-public-apps")).toBeNull();
  none.rendered.unmount();
});
