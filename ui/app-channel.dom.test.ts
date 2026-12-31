// The page's side of the messages with our phone app (task 49e075ad). What a
// call tells it: voice-call/active-call-away.dom.test.tsx; the page's color:
// theme-provider.dom.test.tsx.

import { afterEach, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";
import { appShell } from "./test-support/app-shell.ts";
import { THEMES } from "./themes.ts";

setUpDomTestFile();

const { onCallEnd, openAppChannel, tellCall, tellTheme } =
  await import("./app-channel.ts");
const { runTestFileResets } = await import("./test-file-resets.ts");

beforeEach(() => runTestFileResets());
afterEach(() => {
  delete window.isomuxApp;
});

function pageShow(persisted: boolean) {
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));
}

it("says hello when it can hear the answer, and then the newest color and call", () => {
  const shell = appShell();
  tellTheme("#111111");
  tellTheme("#222222");
  tellCall("Call with Ana's agent");
  expect(shell.messages).toEqual([]);
  openAppChannel();
  expect(shell.messages[0]).toEqual({
    type: "hello",
    signedIn: true,
    takes: ["call-end", "share"],
  });
  expect(shell.messages).toHaveLength(3);
  expect([shell.theme, shell.call]).toEqual([
    "#222222",
    "Call with Ana's agent",
  ]);
});

it("tells each change once", () => {
  const shell = appShell();
  openAppChannel();
  shell.messages.length = 0;
  for (const text of ["Call with Ana", "Call with Ana", null, null])
    tellCall(text);
  tellTheme("#111111");
  tellTheme("#111111");
  tellTheme("#222222");
  expect(shell.messages).toEqual([
    { type: "call", on: true, text: "Call with Ana" },
    { type: "call", on: false },
    { type: "theme", color: "#111111" },
    { type: "theme", color: "#222222" },
  ]);
});

it("sends an app only what it understands", () => {
  const shell = appShell(["call", "badge"]);
  openAppChannel();
  tellTheme("#111111");
  tellCall("Call with Ana");
  expect(shell.messages.map(({ type }) => type)).toEqual(["hello", "call"]);
});

// The app starts from zero with each hello.
it("says hello again when Back brings the page out of the browser's memory, and only then", () => {
  const shell = appShell();
  openAppChannel();
  tellTheme("#111111");
  tellCall("Call with Ana");
  // Each page gets this one after its load too.
  pageShow(false);
  expect(shell.hellos).toBe(1);
  shell.theme = null;
  pageShow(true);
  expect(shell.hellos).toBe(2);
  expect([shell.theme, shell.call]).toEqual(["#111111", "Call with Ana"]);
});

it("ends the call at call-end, and skips what it does not know", () => {
  const shell = appShell();
  openAppChannel();
  let ends = 0;
  onCallEnd(() => ends++);
  for (const [i, data] of [
    "no JSON",
    "null",
    "7",
    '"call-end"',
    '["call-end"]',
    '{"type":"later"}',
    '{"type":"hello"}',
    '{"type":"hello","takes":"call"}',
    undefined,
  ].entries()) {
    shell.sayRaw(data);
    tellCall(`Call ${i}`);
  }
  expect(ends).toBe(0);
  shell.say({ type: "call-end", why: "a field from a later app" });
  expect(ends).toBe(1);
  onCallEnd(null);
  shell.say({ type: "call-end" });
  expect(ends).toBe(1);
});

// The app takes no other form, and says nothing of it.
it("each theme has a color that the app takes", () => {
  for (const { id, vars } of THEMES)
    expect([id, vars["--bg-base"]]).toEqual([
      id,
      expect.stringMatching(/^#[0-9a-f]{6}$/),
    ]);
});
