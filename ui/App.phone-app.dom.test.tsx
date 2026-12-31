// The office's page in our phone app (task 49e075ad), through the real App: it
// looks after the phone's notifications with no visit to Settings, and tells
// the unseen Inbox count. What a look does: app-push.dom.test.ts.

import { afterEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const { ask, boot, setAsks, setUpChatSidebarTests, requests } =
  await import("./test-support/chat-sidebar-fixture.tsx");
const { appShell } = await import("./test-support/app-shell.ts");
const { openAppChannel } = await import("./app-channel.ts");

setUpChatSidebarTests();
afterEach(() => {
  delete window.isomuxApp;
});

it("looks after this member's phone at the load and at a new address, and sends the badge", async () => {
  const looks = () =>
    requests.filter(({ path }) => path === "/api/users/member/push-devices")
      .length;
  const shell = appShell(["badge"]);
  openAppChannel();
  setAsks([ask("ask1", "a1")]);
  const view = await boot();
  expect(
    shell.messages.filter(({ type }) => type === "badge").at(-1)?.count,
  ).toBe(1);
  // A version of the app that has no notifications.
  expect(looks()).toBe(0);
  for (const seen of [1, 2]) {
    await act(async () =>
      shell.say({ type: "hello", takes: ["badge", "notifications"] }),
    );
    expect(looks()).toBe(seen);
  }
  view.unmount();
});
