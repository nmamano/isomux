import { expect, test } from "bun:test";
import type { BrowserResult } from "./browser-actions";
import { readBrowserFrames } from "./browser-frames";
import {
  endLosses,
  hasUnchecked,
  maskBrowserResult,
  newPasswordMemory,
  readBeforeInput,
  refusesWhileShown,
  rememberPasswords,
  scanPasswordFields,
  type PasswordMemory,
} from "./browser-passwords";
import {
  BOTH_MASKED,
  clientClosed,
  contextDestroyed,
  FRAME_SECRET,
  PASSWORD_MASKED,
  PasswordDocument,
  shownIn,
} from "./test-support/password-frame-fixture";

// Task 5a6b5acb. The real-Chrome cases (the field list, a shown field, the
// session's refusals) are in browser-frames.live.test.ts and
// browser-extension-interactions.live.test.ts.

test("a press that can copy, cut or paste is refused while a password shows; plain keys are not", () => {
  const refused = [
    "Control+c",
    "Control+C",
    "ControlOrMeta+KeyC",
    "Meta+x",
    "ControlOrMeta+v",
    "Control+Insert",
    "Shift+Insert",
    "Shift+Delete",
    "Control+Shift+ArrowLeft",
    "Alt+Control+a",
  ];
  const allowed = [
    "a",
    "C",
    "Enter",
    "Tab",
    "Home",
    "Delete",
    "Backspace",
    "Insert",
    "Shift+Home",
    "Shift+ArrowLeft",
  ];
  expect(refused.filter((key) => !refusesWhileShown(key))).toEqual([]);
  expect(allowed.filter((key) => refusesWhileShown(key))).toEqual([]);
});

test("the memory keeps the newest 64 values and 16 fields", () => {
  const memory = newPasswordMemory();
  const values = Array.from({ length: 70 }, (_, i) => `value-${i}`);
  const fields = Array.from({ length: 20 }, (_, i) => `input[id="f${i}"]`);
  for (let i = 0; i < 70; i++)
    rememberPasswords(memory, {
      values: [values[i]],
      fields: i < 20 ? [fields[i]] : [],
    });
  expect([...memory.values].sort()).toEqual(values.slice(6).sort());
  expect([...memory.fields].sort()).toEqual(fields.slice(4).sort());
});

test("a result masks a remembered value in every string it carries, in raw and URL forms", () => {
  const secret = "Hunter 2@x!";
  const memory = newPasswordMemory();
  rememberPasswords(memory, { values: [secret], fields: [] });
  const query =
    "?a=" +
    encodeURIComponent(secret) +
    "&" +
    new URLSearchParams({ b: secret }).toString();
  const url = "https://example.test/next" + query;
  const ok: BrowserResult = {
    ok: true,
    url,
    title: `Welcome ${secret}`,
    text: `Hello ${secret} again`,
    snapshot: `- heading "Welcome ${secret}"`,
    dialogs: [
      { type: "alert", message: `Your password is ${secret}`, accepted: false },
    ],
    tabs: [
      {
        target: "t",
        scope: { kind: "agent", agentId: "a" },
        browser: "Chrome",
        member: "m",
        title: `Welcome ${secret}`,
        url,
      },
    ],
    filename: "example.test-next.png",
    caption: "https://example.test/next",
  };
  const failure: BrowserResult = {
    ok: false,
    status: 500,
    code: "action_failed",
    error: `The page said ${secret}`,
  };
  const forms = [
    secret,
    encodeURIComponent(secret),
    new URLSearchParams({ b: secret }).toString().slice(2),
  ];
  for (const result of [ok, failure]) {
    const masked = JSON.stringify(maskBrowserResult(result, memory));
    expect(forms.filter((form) => masked.includes(form))).toEqual([]);
  }
  // The rest of each string stays.
  const masked = maskBrowserResult(ok, memory) as typeof ok;
  expect(masked.url).toStartWith("https://example.test/next?a=");
  expect(masked.title).toStartWith("Welcome ");
  expect(masked.caption).toBe("https://example.test/next");
  expect(masked.dialogs![0].message).toStartWith("Your password is ");
});

const TAB = "tab-1";

test("a scan fails when any frame's fields cannot be read in time", async () => {
  const scan = (root: PasswordDocument) =>
    scanPasswordFields(root.frame, newPasswordMemory(), Date.now() + 100);
  const failing = () => new PasswordDocument(1, new Error("read failed"));

  const answered = await scan(
    new PasswordDocument(1, "at once", [new PasswordDocument(2)]),
  );
  expect(answered.values).toEqual([FRAME_SECRET, FRAME_SECRET]);
  expect(answered.shown).toBe(false);
  await expect(scan(failing())).rejects.toThrow();
  await expect(
    scan(new PasswordDocument(1, "at once", [failing()])),
  ).rejects.toThrow();
  const started = performance.now();
  await expect(
    scan(
      new PasswordDocument(1, "at once", [new PasswordDocument(2, "never")]),
    ),
  ).rejects.toThrow();
  // The read floor is 1000 ms, as for a snapshot's password read.
  expect(performance.now() - started).toBeLessThan(1500);
});

// Task 9a36ee35: the read directly before an input decides what a later read
// masks. A document that got the input with no answer masks every text field,
// because a scan after the input sees only that the field is type=text now.
// The document ids and the losses are the module's own; the tests look at
// what a snapshot shows.
const before = (
  root: PasswordDocument,
  memory: PasswordMemory,
  opts: { own?: PasswordDocument; inputMs?: number; otherMs?: number } = {},
) =>
  readBeforeInput({
    root: root.frame,
    own: opts.own?.frame,
    memory,
    tab: TAB,
    inputMs: opts.inputMs ?? 30,
    otherMs: opts.otherMs ?? 30,
  });
const snapshot = async (
  root: PasswordDocument,
  memory: PasswordMemory,
  opts: { tab?: string; framePath?: number[] } = {},
) =>
  shownIn(
    await readBrowserFrames(
      root.frame,
      "snapshot",
      20_000,
      1000,
      { framePath: opts.framePath ?? [] },
      memory,
      opts.tab ?? TAB,
    ),
  );

test("a document that answered before the input masks only its password; one that did not masks every text field, for good", async () => {
  const memory = newPasswordMemory();
  const answered = new PasswordDocument(100);
  await before(answered, memory);
  answered.show();
  expect(hasUnchecked(memory, TAB)).toBe(false);
  expect(await snapshot(answered, memory)).toEqual(PASSWORD_MASKED);

  const silentMemory = newPasswordMemory();
  const silent = new PasswordDocument(200, "never");
  await before(silent, silentMemory);
  expect(silent.reads).toBe(1);
  silent.show();
  // The late answer, and every read after it, see only text fields.
  silent.answer = "at once";
  silent.waiting[0].answer();
  await Bun.sleep(0);
  expect(hasUnchecked(silentMemory, TAB)).toBe(true);
  for (let i = 0; i < 2; i++)
    expect(await snapshot(silent, silentMemory)).toEqual(BOTH_MASKED);
  // An input whose read answers does not clear it either.
  await before(silent, silentMemory);
  expect(await snapshot(silent, silentMemory)).toEqual(BOTH_MASKED);
  // Another tab of the browser, and the next document of this one.
  expect((await snapshot(new PasswordDocument(300), silentMemory)).search).toBe(
    true,
  );
  expect((await snapshot(silent, silentMemory, { tab: "tab-2" })).search).toBe(
    true,
  );
});

test("the action's own frame gets the main frame's time, the other frames theirs", async () => {
  const memory = newPasswordMemory();
  const own = new PasswordDocument(2, 150);
  const other = new PasswordDocument(3, 150);
  const root = new PasswordDocument(1, "at once", [own, other]);
  await before(root, memory, { own, inputMs: 5000, otherMs: 20 });
  for (const doc of [root, own, other]) doc.show();
  // The other frame's late answer.
  await Bun.sleep(150);
  for (const doc of [own, other]) doc.answer = "at once";
  expect(await snapshot(root, memory)).toEqual(PASSWORD_MASKED);
  expect(await snapshot(root, memory, { framePath: [0] })).toEqual(
    PASSWORD_MASKED,
  );
  expect(await snapshot(root, memory, { framePath: [1] })).toEqual(BOTH_MASKED);
});

test("a read that fails after the input keeps the document masked, whatever Playwright calls the failure", async () => {
  // Playwright words every failed command as a navigation, also one that the
  // office gave up on while the document is still there.
  for (const error of [contextDestroyed(), clientClosed()]) {
    const memory = newPasswordMemory();
    const root = new PasswordDocument(100, "never");
    await before(root, memory);
    root.waiting[0].fail(error);
    await Bun.sleep(0);
    const next = root.forNextClient();
    next.show();
    expect(await snapshot(next, memory)).toEqual(BOTH_MASKED);
  }
});

test("a read that fails before the input is made again: the document that takes the input stays readable", async () => {
  const memory = newPasswordMemory();
  const root = new PasswordDocument(100, "never");
  const done = before(root, memory, { inputMs: 5000 });
  await Bun.sleep(0);
  root.timeOrigin = 101;
  root.answer = "at once";
  root.waiting[0].fail(contextDestroyed());
  await done;
  root.show();
  expect(await snapshot(root, memory)).toEqual(PASSWORD_MASKED);

  // Reads that fail at once do not run in a tight loop.
  const failing = new PasswordDocument(200, contextDestroyed());
  await before(failing, newPasswordMemory(), { inputMs: 200 });
  expect(failing.reads).toBeGreaterThan(1);
  expect(failing.reads).toBeLessThan(50);
});

test("an answer that comes after the input, or in a scan that fails, still masks its values in later addresses", async () => {
  const address = (memory: PasswordMemory) =>
    (
      maskBrowserResult(
        {
          ok: true,
          url: `https://example.test/next?a=${FRAME_SECRET}`,
          title: "Next",
        },
        memory,
      ) as { url: string }
    ).url;
  // The late answer is the only read of the document.
  const late = newPasswordMemory();
  const root = new PasswordDocument(100, "never");
  await before(root, late);
  root.show();
  root.waiting[0].answer();
  await Bun.sleep(0);
  expect(address(late)).not.toContain(FRAME_SECRET);

  // The main document answers the scan after the input, its child does not.
  const partial = newPasswordMemory();
  const child = new PasswordDocument(2);
  const main = new PasswordDocument(1, "never", [child]);
  await before(main, partial);
  main.show();
  main.answer = "at once";
  child.answer = "never";
  await expect(
    scanPasswordFields(main.frame, partial, Date.now() + 20, TAB, true),
  ).rejects.toThrow();
  expect(address(partial)).not.toContain(FRAME_SECRET);
});

test("an answer from another page of the tab does not end the loss of the page that gave none", async () => {
  const memory = newPasswordMemory();
  const opener = new PasswordDocument(100, "never");
  await before(opener, memory);
  opener.show();
  const popup = new PasswordDocument(200);
  await snapshot(popup, memory);
  await before(popup, memory);
  opener.waiting[0].fail(clientClosed());
  await Bun.sleep(0);
  expect(await snapshot(opener.forNextClient(), memory)).toEqual(BOTH_MASKED);
});

test("a silent child frame masks itself, not the main document or a sibling that answered that input", async () => {
  const memory = newPasswordMemory();
  const good = new PasswordDocument(2);
  const silent = new PasswordDocument(3);
  const root = new PasswordDocument(1, "at once", [good, silent]);
  // Every frame answers the first input: that says nothing about the second.
  await before(root, memory);
  silent.answer = "never";
  await before(root, memory);
  for (const doc of [root, good, silent]) doc.show();
  silent.waiting[0].fail(clientClosed());
  await Bun.sleep(0);
  // The next client cannot tell which frame gave no answer.
  const next = root.forNextClient();
  expect(await snapshot(next, memory)).toEqual(PASSWORD_MASKED);
  expect(await snapshot(next, memory, { framePath: [0] })).toEqual(
    PASSWORD_MASKED,
  );
  expect(await snapshot(next, memory, { framePath: [1] })).toEqual(BOTH_MASKED);
});

test("an answer from a page with a replaced performance object counts as none", async () => {
  for (const timeOrigin of [0, NaN, undefined as unknown as number]) {
    const memory = newPasswordMemory();
    const root = new PasswordDocument(timeOrigin);
    await before(root, memory);
    root.show();
    expect(await snapshot(root, memory)).toEqual(BOTH_MASKED);
  }
});

test("a frame deeper than a scan goes masks its text fields after an input", async () => {
  const memory = newPasswordMemory();
  const deepest = new PasswordDocument(50);
  let root = deepest;
  const depth = 12;
  for (let i = 0; i < depth; i++)
    root = new PasswordDocument(49 - i, "at once", [root]);
  await before(root, memory);
  deepest.show();
  // The condition: the read before the input left this frame out.
  expect(deepest.reads).toBe(0);
  const framePath = Array.from({ length: depth }, () => 0);
  expect(await snapshot(root, memory, { framePath })).toEqual(BOTH_MASKED);
  expect(await snapshot(root, memory)).toEqual(PASSWORD_MASKED);
});

test("a goto to a new document ends the tab's losses, not the mark of a document it knows", async () => {
  const memory = newPasswordMemory();
  const known = new PasswordDocument(100, "never");
  await before(known, memory);
  known.show();
  known.waiting[0].answer();
  await Bun.sleep(0);
  const lost = new PasswordDocument(200, "never");
  await before(lost, memory);
  lost.waiting[0].fail(clientClosed());
  await Bun.sleep(0);
  const next = new PasswordDocument(300);
  expect((await snapshot(next, memory)).search).toBe(false);
  endLosses(memory, TAB);
  expect((await snapshot(new PasswordDocument(400), memory)).search).toBe(true);
  // Back in the first document, as from the back/forward cache.
  expect(await snapshot(known.forNextClient(), memory)).toEqual(BOTH_MASKED);
});

test("a scan of every frame of the tab's only page ends its losses and marks what it read; with a second page it ends none", async () => {
  const memory = newPasswordMemory();
  const first = new PasswordDocument(100, "never");
  await before(first, memory);
  first.waiting[0].fail(clientClosed());
  await Bun.sleep(0);
  const root = first.forNextClient();
  root.show();
  const scan = (onlyPage: boolean) =>
    scanPasswordFields(root.frame, memory, Date.now() + 100, TAB, onlyPage);
  await scan(false);
  expect((await snapshot(new PasswordDocument(200), memory)).search).toBe(
    false,
  );
  await scan(true);
  expect((await snapshot(new PasswordDocument(300), memory)).search).toBe(true);
  expect(await snapshot(root, memory)).toEqual(BOTH_MASKED);
});

test("a text read makes a password read only in a tab with an unchecked document, and withholds the text when that read fails", async () => {
  const text = (root: PasswordDocument, memory: PasswordMemory) =>
    readBrowserFrames(root.frame, "text", 20_000, 100, undefined, memory, TAB);
  const memory = newPasswordMemory();
  const root = new PasswordDocument(100, "never");
  expect(await text(root, memory)).toContain("Your password is");
  expect(root.reads).toBe(0);
  await before(root, memory);
  root.show();
  const failure = await text(root, memory).then(
    (value) => value,
    () => "failed",
  );
  expect(failure).toBe("failed");
  root.waiting[0].answer();
  root.answer = "at once";
  await Bun.sleep(0);
  const read = await text(root, memory);
  expect(read).toContain("Your password is");
  expect(read).not.toContain(FRAME_SECRET);
});

test("a value from an unchecked document is masked in the query and fragment of an address only", () => {
  const memory = newPasswordMemory();
  memory.addressValues.push("nil name", "abc");
  const query = "?u=nil%20name&v=nil+name&n=abc#at=nil%20name";
  const url = "https://example.test/nil%20name/" + query;
  const result: BrowserResult = {
    ok: true,
    url,
    title: "nil name",
    text: "nil name",
    tabs: [
      {
        target: "t",
        scope: { kind: "agent", agentId: "a" },
        browser: "Chrome",
        member: "m",
        title: "nil name",
        url,
      },
    ],
  };
  const masked = maskBrowserResult(result, memory) as typeof result;
  for (const address of [masked.url, masked.tabs![0].url]) {
    expect(address).toStartWith("https://example.test/nil%20name/?u=");
    const rest = address.slice(address.indexOf("?"));
    expect(rest).not.toContain("nil%20name");
    expect(rest).not.toContain("nil+name");
    expect(rest).toContain("#at=");
  }
  expect(masked.title).toBe("nil name");
  expect(masked.text).toBe("nil name");
  expect(masked.tabs![0].title).toBe("nil name");
});
