import { expect, test } from "bun:test";
import type { Frame } from "playwright-core";
import type { BrowserResult } from "./browser-actions";
import {
  maskBrowserResult,
  newPasswordMemory,
  refusesWhileShown,
  rememberPasswords,
  scanPasswordFields,
} from "./browser-passwords";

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

// A Playwright object whose every call answers `answer` (or rejects with it),
// whatever the scan reads with it.
function fake(answer: () => Promise<unknown>): unknown {
  return new Proxy(() => {}, {
    get: (_target, prop) =>
      prop === "then"
        ? (resolve: (v: unknown) => void, reject: (e: unknown) => void) =>
            answer().then(resolve, reject)
        : () => fake(answer),
  });
}

function scanFrame(answer: () => Promise<unknown>, children: Frame[] = []) {
  return {
    childFrames: () => children,
    isDetached: () => false,
    locator: () => fake(answer),
  } as unknown as Frame;
}

test("a scan fails when any frame's fields cannot be read in time", async () => {
  const empty = () => Promise.resolve(0);
  const failing = () => Promise.reject(new Error("frame read failed"));
  const silent = () => new Promise<never>(() => {});
  const scan = (root: Frame) =>
    scanPasswordFields(root, newPasswordMemory(), Date.now() + 100);

  // A frame with no password field: a scan that answers.
  expect(await scan(scanFrame(empty, [scanFrame(empty)]))).toEqual({
    values: [],
    fields: [],
    shown: false,
  });
  await expect(scan(scanFrame(failing))).rejects.toThrow();
  await expect(scan(scanFrame(empty, [scanFrame(failing)]))).rejects.toThrow();
  const started = performance.now();
  await expect(scan(scanFrame(empty, [scanFrame(silent)]))).rejects.toThrow();
  // The read floor is 1000 ms, as for a snapshot's password read.
  expect(performance.now() - started).toBeLessThan(1500);
});
