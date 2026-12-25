// The phone button of a chat, when calls are not set up (task 997aa51e),
// through the real App and store: a press opens Integrations on Voice, with its
// Calls row marked, and Close returns to the chat with its unsent message.
// What the button does in each state is in ui/voice-call/CallButton.dom.test.tsx.

import { expect, it } from "bun:test";
import { setUpDomTestFile, stubGlobal } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
const { saveDraft, saveDraftAttachments } =
  await import("./view-persistence.ts");
const {
  ask,
  boot,
  chatFromInbox,
  inboxButton,
  setAsks,
  setExtraApi,
  setUpInboxTests,
} = await import("./test-support/inbox-fixture.tsx");

setUpInboxTests();

it("a press opens Voice with the Calls row marked, and Close returns to the draft, ready to call", async () => {
  stubGlobal("isSecureContext", true);
  stubGlobal("RTCPeerConnection", class {});
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {},
  });
  let google: object | null = null;
  setExtraApi((method, path) =>
    method === "GET" && path === "/api/voice"
      ? Promise.resolve({ keys: { openai: null, google } })
      : undefined,
  );
  setAsks([ask("q1", "a1")]);
  saveDraft("member", "a1", "a long thought");
  saveDraftAttachments("member", "a1", [
    {
      filename: "stored-shot.png",
      originalName: "shot.png",
      mediaType: "image/png",
      size: 3,
      id: "s1",
      uploading: false,
    },
  ]);
  const view = await boot();
  const click = async (selector: string) => {
    const el = view.container.querySelector<HTMLElement>(selector);
    expect({ selector, found: el !== null }).toEqual({ selector, found: true });
    await act(async () => fireEvent.click(el!));
    await act(async () => {});
  };
  // The state of the Calls row that is marked for the member.
  const calls = () =>
    view.container
      .querySelector("[data-voice-calls][data-voice-marked]")
      ?.getAttribute("data-voice-calls") ?? null;
  await act(async () => fireEvent.click(inboxButton(view)!));
  await chatFromInbox(view, "a1");

  await click("[data-call-start][data-call-setup]");
  expect(window.location.pathname).toBe("/integrations");
  expect(calls()).toBe("key");
  expect(view.container.querySelector("[data-call-bar]")).toBeNull();

  // The member adds the key in the Variables tab, and picks no engine.
  await click('[data-integrations-tab="variables"]');
  google = { source: "member_variable", name: "GEMINI_VOICE_API_KEY" };
  await click('[data-integrations-tab="voice"]');
  expect(calls()).toBe("ready");

  await click("[data-page-close]");
  expect(document.title).toContain("Scout");
  const boxes = view.container.querySelectorAll("textarea");
  expect(boxes[boxes.length - 1].value).toBe("a long thought");
  expect(view.container.textContent).toContain("shot.png");
  const button = view.container.querySelector("[data-call-start]");
  expect(button?.hasAttribute("data-call-setup")).toBe(false);
});
