// The office's page in our phone app (task 49e075ad), through the real App: it
// looks after the phone's notifications with no visit to Settings. What a
// look does: app-push.dom.test.ts.

import { afterEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const { boot, setUpChatSidebarTests, requests } =
  await import("./test-support/chat-sidebar-fixture.tsx");
const { appShell } = await import("./test-support/app-shell.ts");
const { openAppChannel } = await import("./app-channel.ts");

setUpChatSidebarTests();
afterEach(() => {
  delete window.isomuxApp;
});

it("looks after this member's phone at each hello of the app", async () => {
  const looks = () =>
    requests.filter(({ path }) => path === "/api/users/member/push-devices")
      .length;
  const shell = appShell([]);
  openAppChannel();
  const view = await boot();
  // A version of the app that has no notifications.
  expect(looks()).toBe(0);
  for (const seen of [1, 2]) {
    await act(async () =>
      shell.say({ type: "hello", takes: ["notifications"] }),
    );
    expect(looks()).toBe(seen);
  }
  view.unmount();
});
