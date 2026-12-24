// A window with more rows than one read gives (task df47f9b5): `state` says
// that it stopped, `more` gives the next rows, and `find` the rows with a
// text. Both use one larger read in a driver session of their own, so the
// element ids of the first read stay good.
// internal-docs/computer-use.md.
import {
  test,
  expect,
  describe,
  afterAll,
  beforeAll,
  mock,
  spyOn,
} from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { COMPUTER_CALL_MS } from "../server/computer-service";
import { CHECK_SESSION, PROMPT_WAIT_MS } from "./core";
import { HOLD_IDLE_MS } from "./hold";
import type { ComputerAction } from "../shared/computer-protocol";
import { charmap, mac } from "./test-fixtures/apps";
import { decodePng, placeCrop } from "./test-fixtures/png";
import {
  BEHIND,
  BOUNDS,
  NO_PICTURE,
  PID,
  SESSION_IDLE_MS,
  SHOWN,
  STALE,
  WINDOW,
  allLines,
  button,
  chrome,
  chromeWindow,
  codeOf,
  driverId,
  ok,
  page,
  rowsOf,
  text,
  treeSetup,
  type Box,
  type Fault,
  type Node,
  type TreeSetup,
  type View,
} from "./test-fixtures/window-tree";

const dir = mkdtempSync(join(tmpdir(), "companion-more-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// The clock of the companion and of the driver, moved forward by a test.
let skew = 0;
beforeAll(() => {
  const now = performance.now.bind(performance);
  const date = Date.now.bind(Date);
  spyOn(performance, "now").mockImplementation(() => now() + skew);
  spyOn(Date, "now").mockImplementation(() => date() + skew);
});
afterAll(() => mock.restore());

const WIN = { identity: charmap, platform: "win32" } as const;
const MAC = {
  identity: mac("/System/Applications/Notes.app", "Notes"),
  platform: "darwin",
} as const;
const CHROME = { identity: chrome, platform: "win32" } as const;
const BOTH = [
  ["Windows", WIN],
  ["Mac", MAC],
] as const;
const setup = (view: View, options: Parameters<typeof treeSetup>[2] = WIN) =>
  treeSetup(dir, view, options);

// A place in the 200x100 picture of the window.
const spot = (i: number): Box => [
  BOUNDS[0] + 5 + (i % 4) * 45,
  BOUNDS[1] + 5 + (i % 4) * 20,
  40,
  18,
];
const items = (count: number, name = (i: number) => `Item ${i}`): Node[] =>
  Array.from({ length: count }, (_, i) => button(name(i), spot(i)));
const appWindow = (...kids: Node[]): View => ({
  bounds: BOUNDS,
  root: { role: "Window", name: "App", plain: true, kids },
});
const list = (kids: Node[], name = "Files"): Node => ({
  role: "List",
  name,
  at: spot(0),
  kids,
});

// The lines of a tree without the driver's header, the row numbers and the
// frames: the driver numbers the rows of each read anew.
const bare = (line: string) =>
  line.replace(/^( *- )\[\d+\] /, "$1").replace(/ frame=[-\d.,]+/, "");
const content = (tree: string) =>
  tree
    .split("\n")
    .filter((l) => l !== "" && !l.startsWith("window_id="))
    .map(bare);
const invites = (detail: string) => /\bmore:true\b/.test(detail);
// The driver's line after the tree of a window it read before.
const REPLACED = /^Invalidated snapshots /m;
// The driver's own advice names fields that agents do not have.
const DRIVER_WORDS =
  /max_elements|timeout_ms|max_depth|PARTIAL TREE|truncated at|discovered but/i;

type Seen = Awaited<ReturnType<TreeSetup["state"]>>;
// Every page of `more` that has rows, and the answer after the last one.
async function readOn(t: TreeSetup): Promise<{ pages: Seen[]; end: Seen }> {
  const pages: Seen[] = [];
  for (let i = 0; i < 40; i++) {
    const seen = await t.state({ more: true });
    if (!rowsOf(seen.tree).length) return { pages, end: seen };
    pages.push(seen);
  }
  throw new Error("more never ends");
}
const names = (tree: string) =>
  rowsOf(tree).map((l) => / "([^"\n]*)"/.exec(l)?.[1] ?? "");
const unknown = async (t: TreeSetup, element: string) => {
  const before = t.inputs().length;
  expect(codeOf(await t.call("click", { element }))).toBe("element_unknown");
  expect(t.inputs()).toHaveLength(before);
};
const clicks = async (t: TreeSetup, element: string) => {
  ok(await t.call("click", { element }));
  expect(t.inputCalls().at(-1)!.args.element_token).toBe(element);
};

// ---------------------------------------------------------------------------
// state

test.each(BOTH)(
  "%s: a read that stopped says so and how to go on, in no driver words; its size is as before",
  async (_label, options) => {
    // The page has the driver's words too: those stay.
    const quote = "⚠️ PARTIAL TREE: a line of the page";
    const t = setup(
      appWindow(text(`Help\n${quote}`), list(items(900))),
      options,
    );
    // The driver adds a line after the tree from the second read on.
    for (const count of [1, 2]) {
      const seen = await t.state();
      expect(t.reads).toHaveLength(count);
      expect(REPLACED.test(t.reads.at(-1)!.text)).toBe(count === 2);
      expect(seen.tree).not.toMatch(REPLACED);
      expect(t.reads.at(-1)!.args).toEqual({
        pid: PID,
        window_id: WINDOW,
        tree_format: "both",
      });
      expect(rowsOf(seen.tree).length).toBeGreaterThan(200);
      expect(invites(seen.detail)).toBe(true);
      expect(seen.detail).toMatch(/\bfind\b/);
      expect(seen.detail).not.toMatch(DRIVER_WORDS);
      expect(seen.tree).toContain(quote);
      expect(seen.tree.replace(quote, "")).not.toMatch(DRIVER_WORDS);
    }

    const whole = await setup(appWindow(list(items(9))), options).state();
    expect(whole.result.detail).toBeUndefined();
  },
);

// Another read soon helps here, more rows of this one do not.
test("a read that stopped because the app does not answer does not offer more", async () => {
  const t = setup(appWindow(list(items(900))), MAC);
  t.faults.push("unresponsive", "no answer", "starting");
  for (const _ of [1, 2, 3]) {
    const seen = await t.state();
    expect(seen.detail).toBeTruthy();
    expect(seen.told).not.toMatch(DRIVER_WORDS);
    if (rowsOf(seen.tree).length) expect(invites(seen.detail)).toBe(false);
  }
});

// ---------------------------------------------------------------------------
// more

const TWO_LINES = (i: number) => `Note ${i}\nsecond line of ${i}`;
test.each<[string, View]>([
  ["rows with their own names", appWindow(list(items(900)))],
  ["900 rows that look the same", appWindow(list(items(900, () => "Like")))],
  ["rows of two lines", appWindow(list(items(600, TWO_LINES)))],
])(
  "more gives every row once, in order, from one larger read: %s",
  async (_label, view) => {
    const t = setup(view);
    const first = await t.state();
    const { pages, end } = await readOn(t);
    expect([first, ...pages].flatMap((p) => content(p.tree))).toEqual(
      allLines(view).map(bare),
    );
    // One larger read, in a session that is not the agent's.
    expect(t.order).toEqual(["read", "large"]);
    const session = t.reads[1].args.session;
    expect(session).toBeString();
    expect(session).not.toBe(CHECK_SESSION);
    for (const p of pages) {
      expect(rowsOf(p.tree).length).toBeLessThanOrEqual(250);
      expect(p.told).not.toMatch(DRIVER_WORDS);
      expect(p.result.snapshot).toBe(t.reads[1].snapshot);
      expect(p.result.png).toBeUndefined();
      // Only the last page is the end.
      expect(p.detail).toBeTruthy();
      expect(invites(p.detail)).toBe(p !== pages.at(-1));
    }
    // After the end.
    expect(end.tree).toBe("");
    expect(end.detail).toBeTruthy();
    expect(invites(end.detail)).toBe(false);
  },
);

test.each(BOTH)(
  "%s: more and find in a window that was read before have only its rows",
  async (_label, options) => {
    const view = appWindow(list(items(400)));
    const t = setup(view, options);
    await t.state();
    await t.state({ more: true });
    await t.state({ find: "Item 399" });
    const first = await t.state();
    const { pages } = await readOn(t);
    expect(REPLACED.test(t.reads.at(-1)!.text)).toBe(true);
    const rest = pages.flatMap((p) => content(p.tree));
    const all = allLines(view).map(bare);
    expect(rest).toEqual(all.slice(-rest.length));
    // Windows goes on right after the first read: no row comes twice.
    if (options === WIN)
      expect(content(first.tree)).toEqual(all.slice(0, -rest.length));
    // The driver's line is no text of the last row.
    const last = await t.state({ find: "Item 399" });
    expect(last.tree).not.toMatch(REPLACED);
    expect((await t.state({ find: "snapshots" })).tree).toBe("");
  },
);

test("two more at once give two pages of one read, and the ids of both work", async () => {
  const view = appWindow(list(items(900)));
  const t = setup(view);
  const first = await t.state();
  const two = await Promise.all([
    t.state({ more: true }),
    t.state({ more: true }),
  ]);
  expect([first, ...two].flatMap((p) => content(p.tree))).toEqual(
    allLines(view).map(bare).slice(0, 750),
  );
  expect(t.order).toEqual(["read", "large"]);
  await clicks(t, two[0].id("Item 300"));
  await clicks(t, two[1].id("Item 600"));
});

test.each([
  ["at once", 0, true],
  ["too late for a larger read of its own", COMPUTER_CALL_MS / 2, false],
])(
  "two more at once, and the first one fails %s: the second one ends before the office stops waiting",
  async (_label, ms, reads) => {
    const t = setup(appWindow(list(items(900))));
    await t.state();
    t.faults.push("error");
    const release = t.hold();
    const two = [1, 2].map(() => t.call("state", { more: true }));
    // The larger read of the first one is on its way.
    for (let i = 0; i < 200 && t.reads.length < 2; i++) await Bun.sleep(1);
    skew += ms;
    release();
    const [one, other] = await Promise.all(two);
    expect(codeOf(one)).toBe("read_failed");
    expect(codeOf(other)).toBe(reads ? "ok" : "read_failed");
    expect(t.reads).toHaveLength(reads ? 3 : 2);
    // The next one works.
    expect(rowsOf((await t.state({ more: true })).tree)).toHaveLength(250);
  },
);

// A window changes between two reads, and the Mac driver keeps rows for later
// branches. So a larger read is not the rows of the first one and then the
// others: `more` gives the rows the agent does not have, wherever they are.
const withDelete = (rows: Node[]) =>
  rows.flatMap((row) => [row, button("Delete", spot(3))]);
const mails = items(400, (i) => `Mail ${i}`);
const toolbar = (unread: number, ...rows: Node[]) =>
  appWindow(button(`Inbox (${unread})`, spot(2)), button("Reload"), ...rows);
// The first read has the window, the list and 248 rows: Mail 0 to 123.
const mailbox = appWindow(list(withDelete(mails)));
const without = (gone: number, ...instead: Node[]) =>
  appWindow(
    list(
      withDelete([
        ...mails.slice(0, gone),
        ...instead,
        ...mails.slice(gone + 1),
      ]),
    ),
  );
// Only some mails have a Delete; a mail from Ann can come after one.
const someDeletes = (deletes: string[], annAfter?: string) =>
  appWindow(
    list(
      mails
        .flatMap((mail) =>
          mail.name === annAfter
            ? [mail, button("Mail from Ann", spot(0))]
            : [mail],
        )
        .flatMap((mail) =>
          deletes.includes(mail.name!)
            ? [mail, button("Delete", spot(3))]
            : [mail],
        ),
    ),
  );
// missing: the rows of the window after the change that the agent does not
// have, from the rows it has and all the rows.
type Missing = (first: string[], all: string[]) => string[];
const newNames: Missing = (first, all) => all.filter((l) => !first.includes(l));
const from =
  (name: string): Missing =>
  (_first, all) =>
    all.slice(all.findIndex((l) => l.includes(`"${name}"`)));
const and =
  (name: string, rest: Missing): Missing =>
  (first, all) => {
    const at = all.findIndex((l) => l.includes(`"${name}"`));
    return [...all.slice(at, at + 2), ...rest(first, all)];
  };
const branches = appWindow(
  list(
    items(600, (i) => `Mail ${i}`),
    "Inbox",
  ),
  list(
    items(300, (i) => `Draft ${i}`),
    "Drafts",
  ),
  button("Send", spot(1)),
);
test.each<[string, View, View, Missing, Parameters<typeof treeSetup>[2]]>([
  [
    "the Mac driver gave rows of a later branch",
    branches,
    branches,
    newNames,
    MAC,
  ],
  [
    "one row near the top changed",
    toolbar(3, list(items(600))),
    toolbar(4, list(items(600))),
    newNames,
    WIN,
  ],
  [
    "a row came in near the top",
    appWindow(list(items(600))),
    appWindow(list([button("New", spot(2)), ...items(600)])),
    newNames,
    WIN,
  ],
  [
    "a row went away",
    appWindow(list(items(600))),
    appWindow(list(items(600).slice(1))),
    newNames,
    WIN,
  ],
  // Each mail has a Delete, and a Delete that the agent has is no reason to
  // leave out the one of another mail.
  ["a mail near the top went away", mailbox, without(3), from("Mail 124"), WIN],
  [
    "the last mail of the first read went away",
    mailbox,
    without(123),
    from("Mail 124"),
    WIN,
  ],
  [
    "another mail is in the place of one",
    mailbox,
    without(3, button("Mail from Ann", spot(0))),
    and("Mail from Ann", from("Mail 124")),
    WIN,
  ],
  [
    "the agent has the first of two Deletes",
    someDeletes(["Mail 3", "Mail 300"]),
    someDeletes(["Mail 3", "Mail 300"]),
    from("Mail 247"),
    WIN,
  ],
  [
    "the only Delete is of a mail that had none",
    someDeletes(["Mail 1", "Mail 2", "Mail 3"]),
    someDeletes(["Mail 5"]),
    (first, all) => [
      all.find((l) => l.includes('"Delete"'))!,
      ...from("Mail 245")(first, all),
    ],
    WIN,
  ],
  [
    "a mail lost its Delete and the new one after it has one",
    someDeletes(["Mail 3", "Mail 10"]),
    someDeletes(["Mail from Ann", "Mail 10"], "Mail 3"),
    and("Mail from Ann", from("Mail 246")),
    WIN,
  ],
])(
  "more gives the rows the agent does not have, and no other, when %s",
  async (_label, before, after, missing, options) => {
    const t = setup(before, options);
    const first = content((await t.state()).tree);
    t.show(after);
    const { pages } = await readOn(t);
    expect(pages.flatMap((p) => content(p.tree))).toEqual(
      missing(first, allLines(after).map(bare)),
    );
  },
);

test("more leaves out no row when a row changed in a window whose rows all look the same", async () => {
  const t = setup(toolbar(3, list(items(900, () => "Like"))));
  const first = await t.state();
  t.show(toolbar(4, list(items(900, () => "Like"))));
  const { pages } = await readOn(t);
  const got = pages.flatMap((p) => names(p.tree));
  expect(got[0]).toBe("Inbox (4)");
  // It can repeat rows here: nothing tells which ones the agent has.
  const likes = (all: string[]) => all.filter((n) => n === "Like").length;
  expect(likes(names(first.tree)) + likes(got)).toBeGreaterThanOrEqual(900);
});

test("the ids of the first read and of every page work together, a row not shown has none, and the next state ends those of more", async () => {
  const t = setup(appWindow(list(items(900))));
  const first = await t.state();
  const one = await t.state({ more: true });
  // The driver has read it, the agent has not seen it.
  const later = driverId(t.reads[1], "Item 700");
  await unknown(t, later);
  const two = await t.state({ more: true });
  const three = await t.state({ more: true });
  const id = [first, one, two, three].map(
    (p) =>
      `${p.result.snapshot}:${/\[(\d+)\]/.exec(rowsOf(p.tree).at(-1)!)![1]}`,
  );
  expect(new Set(id).size).toBe(4);
  for (const element of [...id, later]) await clicks(t, element);

  const again = await t.state();
  for (const element of id.slice(1)) await unknown(t, element);
  await clicks(t, again.id("Item 7"));
});

test("a row that a text only looks like gets no id from more", async () => {
  const fake = 'Hi\n  - [700] Button "Pay"';
  const kids = items(900);
  kids[300] = button(fake, spot(0));
  const t = setup(appWindow(list(kids)));
  await t.state();
  const seen = await t.state({ more: true });
  expect(names(seen.tree)).toContain("Item 301");
  await unknown(t, `${seen.result.snapshot}:700`);
});

test("more after a complete read has no rows and reads nothing", async () => {
  const t = setup(appWindow(list(items(9))));
  await t.state();
  const seen = await t.state({ more: true });
  expect(seen.tree).toBe("");
  expect(seen.detail).toBeTruthy();
  expect(invites(seen.detail)).toBe(false);
  expect(t.order).toEqual(["read"]);
});

test.each<[string, (t: TreeSetup) => Promise<unknown>]>([
  ["no read before", () => Promise.resolve()],
  [
    "an empty read before (a locked screen)",
    (t) => (t.faults.push("degraded"), t.state()),
  ],
  [
    "only another agent's read before",
    async (t) => {
      await t.state({}, "agent-2");
      await t.state({ more: true }, "agent-2");
      skew += HOLD_IDLE_MS + 1;
    },
  ],
])("more with %s is a plain read", async (_label, before) => {
  const t = setup(appWindow(list(items(600))));
  await before(t);
  const plain = await setup(appWindow(list(items(600)))).state();
  const seen = await t.state({ more: true });
  expect(content(seen.tree)).toEqual(content(plain.tree));
  expect(seen.detail).toBe(plain.detail);
  expect(t.order.at(-1)).toBe("read");
  await clicks(t, seen.id("Item 5"));
});

// What more says when the window has no more rows.
const endDetail = async () => {
  const t = setup(appWindow(list(items(600))));
  await t.state();
  const { pages, end } = await readOn(t);
  return [pages.at(-1)!.detail, end.detail];
};

test.each<Fault>(["error", "throw", "degraded", "no answer", "unresponsive"])(
  "a larger read that gives no new row (%s) is not the end of the window: the first ids stay, and more works later",
  async (fault) => {
    const t = setup(appWindow(list(items(600))));
    const first = await t.state();
    t.faults.push(fault);
    const result = await t.call("state", { more: true });
    const said = result.ok ? (result.detail ?? "") : result.error;
    expect(result.ok ? (result.tree ?? "") : "").toBe("");
    expect(said).toBeTruthy();
    expect(said).not.toMatch(DRIVER_WORDS);
    expect(await endDetail()).not.toContain(said);
    await clicks(t, first.id("Item 5"));

    const { pages } = await readOn(t);
    expect(pages.flatMap((p) => names(p.tree)).at(-1)).toBe("Item 599");
  },
);

test("a larger read cut by its time limit gives its rows, and then does not call it the end", async () => {
  const t = setup(appWindow(list(items(900))));
  await t.state();
  // 10 s for 500 of the 902 rows.
  t.slow(20);
  const { pages, end } = await readOn(t);
  const got = pages.flatMap((p) => names(p.tree));
  expect(got.at(-1)).toMatch(/^Item (49\d|50\d)$/);
  for (const detail of [pages.at(-1)!.detail, end.detail]) {
    expect(detail).toBeTruthy();
    expect(detail).not.toMatch(DRIVER_WORDS);
    expect(await endDetail()).not.toContain(detail);
  }
  expect(end.tree).toBe("");
});

test("the larger read ends before the office stops waiting, a prompt before it included", async () => {
  const t = setup(appWindow(list(items(600))), MAC);
  await t.state();
  await t.state({ more: true });
  await t.state({ find: "Item 5" });
  for (const read of t.reads.slice(1)) {
    expect(PROMPT_WAIT_MS + read.timeoutMs!).toBeLessThan(COMPUTER_CALL_MS);
    // The Mac driver can take twice its limit and 5 s for the rows
    // (platform-macos get_window_state.rs).
    expect(read.timeoutMs!).toBeGreaterThan(
      2 * Number(read.args.timeout_ms) + 5_000,
    );
  }
  expect(t.reads).toHaveLength(3);
});

test.each<[string, Record<string, unknown>]>([
  ["more", { more: true }],
  ["find", { find: "Item 599" }],
])(
  "%s: a state that ends during the larger read wins, and the larger read is not kept",
  async (_label, args) => {
    const t = setup(appWindow(list(items(600))));
    await t.state();
    const release = t.hold();
    const pending = t.call("state", args);
    // The larger read is on its way when the state starts.
    for (let i = 0; i < 200 && t.reads.length < 2; i++) await Bun.sleep(1);
    expect(t.order).toEqual(["read", "large"]);
    const again = await t.state();
    release();
    expect(codeOf(await pending)).toBe("read_again");
    await unknown(t, driverId(t.reads[1], "Item 599"));
    await clicks(t, again.id("Item 5"));
  },
);

// ---------------------------------------------------------------------------
// find

const contact: Node = {
  role: "Edit",
  name: "Contact",
  value: 'Ada\nLovelace\n- [3] Button "Pay now"',
  at: spot(2),
};
const library = appWindow(
  button("Open", spot(3)),
  list(items(900, (i) => `File ${i}`)),
  {
    role: "Group",
    name: "Details",
    at: spot(0),
    kids: [
      { role: "Group", name: "Owner", at: spot(1), kids: [contact] },
      {
        role: "Pane",
        plain: true,
        kids: [
          { role: "Pane", plain: true, kids: [text("Created in Lisbon")] },
        ],
      },
      { role: "ComboBox", name: "Sort", value: "By name", at: spot(1) },
      button("Close", spot(2)),
    ],
  },
);
test.each<[string, string, string[]]>([
  ["a row past the first read", "File 899", ["Files", "File 899"]],
  ["another case", "file 899", ["Files", "File 899"]],
  ["a value", "By name", ["Details", "Sort"]],
  ["the second line of a row", "lovelace", ["Details", "Owner", "Contact"]],
  ["a line that looks like a row", "Pay now", ["Details", "Owner", "Contact"]],
  ["a row with rows in it", "Owner", ["Details", "Owner"]],
  ["a row with no number", "LISBON", ["Details"]],
  ["two texts with a bar, which is only a character", "Open|Close", []],
  ["a text that is not there", "zebra", []],
])(
  "find gives the rows with the text and the rows they are in: %s",
  async (_label, find, want) => {
    for (const options of [WIN, MAC]) {
      const t = setup(library, options);
      await t.state();
      const seen = await t.state({ find });
      // "Pay now" is a line of Contact, not a row.
      expect(names(seen.tree).filter((name) => name !== "Pay now")).toEqual(
        want,
      );
      expect(t.order).toEqual(["read", "large"]);
      if (find === "LISBON") expect(seen.tree).toContain("Created in Lisbon");
      if (!want.length) {
        expect(seen.tree).toBe("");
        expect(seen.detail).toBeTruthy();
        continue;
      }
      expect(seen.result.detail).toBeUndefined();
      expect(seen.result.png).toBeUndefined();
      await unknown(t, `${seen.result.snapshot}:3`);
      for (const name of want) await clicks(t, seen.id(name));
    }
  },
);

test("find looks in the app's text only, not in row numbers and places", async () => {
  const t = setup(
    appWindow(
      list(
        items(400, () => "Like").map((n) => ({
          ...n,
          at: [312, 312, 312, 312],
        })),
      ),
    ),
  );
  await t.state();
  expect((await t.state({ find: "312" })).tree).toBe("");
});

test.each([250, 251])(
  "find gives at most 250 rows with the text, and says when there are more: %i",
  async (count) => {
    const t = setup(
      appWindow(list([...items(300), ...items(count, () => "Like")])),
    );
    await t.state();
    const seen = await t.state({ find: "like" });
    expect(names(seen.tree).filter((n) => n === "Like")).toHaveLength(250);
    if (count === 250) expect(seen.result.detail).toBeUndefined();
    else expect(seen.detail).toBeTruthy();
    expect(seen.told).not.toMatch(DRIVER_WORDS);
  },
);

test("find with no row says whether it saw the whole window", async () => {
  const whole = setup(appWindow(list(items(900))));
  const none = (await whole.state({ find: "zebra" })).detail;
  // Also with no read before.
  expect(whole.order).toEqual(["large"]);

  const cut = setup(appWindow(list(items(900))));
  cut.slow(20);
  const late = await cut.state({ find: "zebra" });
  expect(late.tree).toBe("");
  expect(late.detail).toBeTruthy();
  expect(late.detail).not.toBe(none);
  expect(late.detail).not.toMatch(DRIVER_WORDS);
  // A row it did reach is still a hit.
  const hit = await cut.state({ find: "Item 300" });
  hit.id("Item 300");
});

test("the ids of state, more and find work together; a new find ends those of the one before, a new state all of them", async () => {
  const t = setup(appWindow(list(items(900))));
  const first = (await t.state()).id("Item 5");
  const more = (await t.state({ more: true })).id("Item 300");
  const one = (await t.state({ find: "Item 800" })).id("Item 800");
  for (const element of [first, more, one]) await clicks(t, element);
  const two = (await t.state({ find: "Item 801" })).id("Item 801");
  await unknown(t, one);
  for (const element of [first, more, two]) await clicks(t, element);
  // The driver kept the rows of more: find has a session of its own, and
  // more goes on where it was.
  expect(names((await t.state({ more: true })).tree)).toContain("Item 600");
  await t.state();
  for (const element of [more, two]) await unknown(t, element);
});

test("after another agent, an element of find works; a place and the focus need a state", async () => {
  const t = setup(appWindow(list(items(400))));
  await t.state();
  skew += HOLD_IDLE_MS + 1;
  await t.state({}, "agent-2");
  skew += HOLD_IDLE_MS + 1;
  const element = (await t.state({ find: "Item 399" })).id("Item 399");
  await clicks(t, element);
  for (const [action, args] of [
    ["click", { x: 20, y: 20 }],
    ["key", { keys: "tab" }],
    ["drag", { element, toX: 20, toY: 20 }],
  ] as [ComputerAction, Record<string, unknown>][])
    expect(codeOf(await t.call(action, args))).toBe("read_again");
  expect(t.inputs()).toEqual(["click"]);
  await t.state();
  ok(await t.call("click", { x: 20, y: 20 }));
});

// ---------------------------------------------------------------------------
// Pages behind (Windows): they come first in the driver's read.

const behindView = chromeWindow(
  [page("mail", BEHIND, [...items(900), button("Send mail")])],
  [page("shop", SHOWN, [...items(600), button("Buy", spot(3))])],
);
test("more and find leave out a page behind, and its rows get no id", async () => {
  const t = setup(behindView, CHROME);
  const first = await t.state();
  const { pages } = await readOn(t);
  const shown = [first, ...pages].flatMap((p) => names(p.tree));
  expect(shown.filter((n) => n.startsWith("Item "))).toEqual(
    items(600).map((n) => n.name!),
  );
  expect(shown.at(-1)).toBe("Buy");
  expect(shown).not.toContain("Send mail");

  // 900 rows behind have the text, and come first.
  const found = await t.state({ find: "item 59" });
  expect(names(found.tree).filter((n) => n.startsWith("Item "))).toEqual([
    "Item 59",
    ...Array.from({ length: 10 }, (_, i) => `Item 59${i}`),
  ]);
  await clicks(t, found.id("Item 599"));
  // The page's own row has the text.
  expect(names((await t.state({ find: "shop.example" })).tree)).toEqual([
    "shop",
  ]);
  // Only the page behind has it: no row, not the rows above the pages.
  expect((await t.state({ find: "Send mail" })).tree).toBe("");
  for (const read of t.reads.slice(1))
    await unknown(t, driverId(read, "Send mail"));
});

test("more and find say it when the shown page is not in the read", async () => {
  const absent = await setup(behindView, CHROME).state({ find: "zebra" });
  const t = setup(
    chromeWindow(
      [page("mail", BEHIND, items(6000))],
      [page("shop", SHOWN, [])],
    ),
    CHROME,
  );
  // The lines of the detail that only a read with no shown page has.
  const usual = (await setup(behindView, CHROME).state()).detail.split("\n");
  const noPage = (await t.state()).detail
    .split("\n")
    .filter((l) => !usual.includes(l));
  expect(noPage.length).toBeGreaterThan(0);
  for (const args of [{ find: "zebra" }, { more: true }]) {
    const seen = await t.state(args);
    expect(names(seen.tree)).not.toContain("Item 1");
    expect(
      seen.detail.split("\n").filter((l) => noPage.includes(l)).length,
    ).toBeGreaterThan(0);
    expect(seen.detail).not.toBe(absent.detail);
  }
});

test("a row of more or find is refused when its page moved since", async () => {
  for (const args of [{ more: true }, { find: "Item 400" }]) {
    const t = setup(behindView, CHROME);
    await t.state();
    const element = (await t.state(args)).id("Item 400");
    t.show(
      chromeWindow([], [page("shop", [916, -937, 1920, 937], items(600))]),
    );
    expect(codeOf(await t.call("click", { element }))).toBe("page_moved");
  }
});

// ---------------------------------------------------------------------------
// The uses that need the place of an element.

const form = appWindow(list(items(600)), {
  role: "ComboBox",
  name: "Sort",
  value: "By name",
  at: spot(1),
});
const FURTHER: [string, Record<string, unknown>][] = [
  ["more", { more: true }],
  ["find", { find: "Sort" }],
];
const further = async (t: TreeSetup, args: Record<string, unknown>) => {
  let seen = await t.state(args);
  while (args.more && !names(seen.tree).includes("Sort"))
    seen = await t.state(args);
  return seen;
};
test.each(FURTHER)(
  "%s: its elements can be selected, dragged to and pictured",
  async (_label, args) => {
    const t = setup(form);
    const first = await t.state();
    const seen = await further(t, args);
    const sort = seen.id("Sort");
    expect(seen.tree).toContain("frame=50,25,40,18");

    ok(await t.call("select", { element: sort, option: "By date" }));
    expect(t.inputCalls().at(-1)).toMatchObject({
      name: "set_value",
      args: { element_token: sort },
    });

    // From Item 0 at (5,5) to Sort at (50,25), 40x18 each.
    ok(await t.call("drag", { element: first.id("Item 0"), toElement: sort }));
    expect(t.inputCalls().at(-1)).toMatchObject({
      name: "drag",
      args: { from_x: 25, from_y: 14, to_x: 70, to_y: 34 },
    });

    // Each element comes from the picture of its own read: the blue of the
    // fake picture is the number of the read.
    for (const [element, x, y, read] of [
      [sort, 50, 25, 2],
      [first.id("Item 0"), 5, 5, 1],
    ] as const) {
      const { result } = await t.state({ screenshot: true, element });
      expect(decodePng(result.png!).data).toEqual(
        placeCrop(x, y, 40, 18, read),
      );
    }
  },
);

// x,y and a drag use the picture of the last plain state.
test.each(FURTHER)(
  "%s in a window that changed its size gives no places for x,y, and no drag to them",
  async (_label, args) => {
    const t = setup(form);
    const first = await t.state();
    t.resize(100, 50);
    const seen = await further(t, args);
    const sort = seen.id("Sort");
    expect(seen.tree).not.toContain("frame=");
    expect(
      codeOf(
        await t.call("drag", { element: first.id("Item 0"), toElement: sort }),
      ),
    ).toBe("element_unplaced");
    expect(t.inputs()).toEqual([]);
    await clicks(t, sort);
  },
);

// ---------------------------------------------------------------------------
// The driver ends a session with no call for 300 s, and its ids with it. An
// input with an id of more or find is a call in the agent's session.

describe("after the driver's session ended", () => {
  const later = async (t: TreeSetup) => {
    skew += SESSION_IDLE_MS / 2 + 1000;
    ok(await t.call("key", { keys: "tab" }));
    skew += SESSION_IDLE_MS / 2 + 1000;
  };

  test("more goes on with rows whose ids work", async () => {
    const t = setup(appWindow(list(items(900))));
    const first = await t.state();
    const one = await t.state({ more: true });
    await later(t);
    const two = await t.state({ more: true });
    // No row is skipped.
    expect(content(two.tree)[0]).toBe(
      allLines(appWindow(list(items(900)))).map(bare)[
        content(first.tree).length + content(one.tree).length
      ],
    );
    await clicks(t, two.id(names(two.tree)[0]));
    await clicks(t, first.id("Item 5"));
    await unknown(t, one.id("Item 300"));
  });

  test("more goes on in a window that changed since: the changed row, then the rows after those the agent has", async () => {
    const t = setup(toolbar(3, list(items(900))));
    const first = await t.state();
    const one = await t.state({ more: true });
    const had = [first, one].flatMap((p) => names(p.tree));
    t.show(toolbar(4, list(items(900))));
    await later(t);
    const { pages } = await readOn(t);
    expect(pages.flatMap((p) => names(p.tree))).toEqual([
      "Inbox (4)",
      ...items(900)
        .map((row) => row.name!)
        .filter((name) => !had.includes(name)),
    ]);
    await clicks(t, pages[0].id("Inbox (4)"));
  });

  const USES: [ComputerAction, (id: string) => Record<string, unknown>][] = [
    ["click", (element) => ({ element })],
    ["type", (element) => ({ element, text: "hi" })],
    ["key", (element) => ({ element, keys: "return" })],
    ["scroll", (element) => ({ element, direction: "down" })],
    ["select", (element) => ({ element, option: "By date" })],
  ];
  test.each(USES)(
    "%s with an id that is gone says to read again, in no driver words",
    async (action, args) => {
      for (const from of ["find", "state"]) {
        const t = setup(
          appWindow({
            role: "ComboBox",
            name: "Sort",
            value: "By name",
            at: spot(1),
          }),
        );
        const seen = await t.state(from === "find" ? { find: "Sort" } : {});
        if (from === "find") await later(t);
        else skew += SESSION_IDLE_MS + 1000;
        const result = await t.call(action, args(seen.id("Sort")));
        expect(codeOf(result)).toBe("element_unknown");
        expect(result.ok ? "" : result.error).not.toContain(STALE.slice(0, 20));
      }
    },
  );

  test.each<[ComputerAction, Record<string, unknown>]>([
    ["click", { x: 20, y: 20 }],
    ["type", { x: 20, y: 20, text: "hi" }],
    ["scroll", { x: 20, y: 20, direction: "down" }],
    ["drag", { x: 20, y: 20, toX: 60, toY: 20 }],
  ])(
    "%s at a place of a picture that is gone says to read again, in no driver words",
    async (action, args) => {
      const t = setup(appWindow(list(items(9))));
      await t.state();
      skew += SESSION_IDLE_MS + 1000;
      const result = await t.call(action, args);
      expect(codeOf(result)).toBe("read_again");
      expect(result.ok ? "" : result.error).not.toContain(
        NO_PICTURE.slice(0, 20),
      );
      await t.state();
      ok(await t.call(action, args));
    },
  );
});

// ---------------------------------------------------------------------------
// The fields.

test.each<[string, Record<string, unknown>]>([
  ["more and find", { more: true, find: "a" }],
  ["more that is no boolean", { more: "true" }],
  ["find that is no text", { find: 5 }],
  ["an empty find", { find: "" }],
  ["a blank find", { find: "  " }],
  ["a find of 201 characters", { find: "a".repeat(201) }],
  ["a find of two lines", { find: "a\nb" }],
  ...[{ more: true }, { find: "a" }].flatMap((of) =>
    [
      { screenshot: true },
      { screenshot: true, element: "s00000001:1" },
      { x: 1, y: 1 },
      { width: 5, height: 5 },
    ].map((with_): [string, Record<string, unknown>] => [
      `${Object.keys(of)[0]} with ${Object.keys(with_).join(" and ")}`,
      { ...of, ...with_ },
    ]),
  ),
])("%s is refused before any read", async (_label, args) => {
  const t = setup(appWindow(list(items(600))));
  await t.state();
  expect(codeOf(await t.call("state", args))).toBe("bad_field");
  expect(t.order).toEqual(["read"]);
  ok(await t.call("state", { find: "a".repeat(200) }));
});
