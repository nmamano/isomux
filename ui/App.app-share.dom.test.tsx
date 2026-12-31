// A share of the phone app that comes before the office's data (task 49e075ad),
// through the real App: it goes behind the agent's saved draft, and leads to its
// chat. The rest: ui/app-share.dom.test.tsx.

import { afterEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";
import { appShell } from "./test-support/app-shell.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
const { openAppChannel } = await import("./app-channel.ts");
const { saveDraft } = await import("./view-persistence.ts");
const { boot, setAsks, setUpInboxTests } =
  await import("./test-support/inbox-fixture.tsx");

setUpInboxTests();
afterEach(() => {
  delete window.isomuxApp;
});

it("adds the text to the saved draft, and opens the chat", async () => {
  setAsks([]);
  saveDraft("member", "a1", "From before");
  const shell = appShell();
  openAppChannel();
  shell.say({ type: "share", id: "s1", text: "From the phone" });
  const view = await boot();
  const row = document.querySelector<HTMLElement>(
    '[data-app-share-agent="a1"]',
  );
  await act(async () => fireEvent.click(row!));
  expect(document.title).toContain("Scout");
  const composers = view.container.querySelectorAll("textarea");
  expect(composers[composers.length - 1].value).toBe(
    "From before\n\nFrom the phone",
  );
  expect(shell.messages.at(-1)).toEqual({ type: "share-end", id: "s1" });
});
