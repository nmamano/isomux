// The office page clears this device's rings of asks and permission waits
// that are no longer open (task e1479b89), through the real App and store.
// What one run closes is ui/ask-notifications.dom.test.tsx.
//
// Pins: nothing closes before the asks are in, else a page load would clear
// the rings of open asks; every open ask of the member counts, also one the
// page cannot show; a change on the visible page clears at once, one on a
// hidden page when it comes back.

import { afterEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const { shimEmit } = await import("./ws.ts");
const { ask, boot, setAsksGet, setUpInboxTests } =
  await import("./test-support/inbox-fixture.tsx");

setUpInboxTests();

const setVisibility = (state: "hidden" | "visible") =>
  act(async () => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => state,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
const emit = (message: object) => act(async () => shimEmit(message as never));
const settle = () =>
  act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });

afterEach(() => {
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
  delete (document as unknown as Record<string, unknown>).visibilityState;
});

it("clears the rings of what is closed once the asks are in, then as they close", async () => {
  // Shown long ago.
  let open = [
    "ring:q1",
    "ring:q2",
    "ring:hidden-agent",
    "ring:gone",
    "ring:permission:p1",
    // A wait with no card has its agent's id.
    "ring:permission:a1",
    "ring:permission:p0",
    "turn-end:a1",
  ];
  const registration = {
    pushManager: { getSubscription: async () => null },
    getNotifications: async () =>
      open.map((tag) => ({
        tag,
        data: { url: "/", at: 0 },
        close: () => void (open = open.filter((t) => t !== tag)),
      })),
  };
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      ready: Promise.resolve(registration),
      getRegistration: async () => registration,
      addEventListener: () => {},
      removeEventListener: () => {},
      controller: null,
    },
  });
  let answer!: (asks: unknown) => void;
  setAsksGet(() => new Promise((resolve) => (answer = resolve)));
  await boot();
  await emit({
    type: "interaction_added",
    interaction: {
      id: "p1",
      agentId: "a1",
      kind: "permission",
      title: "Bash",
      instruction: "Pick one",
      choices: [],
    },
  });
  await emit({
    type: "agent_updated",
    agentId: "a1",
    changes: { pendingPrompt: "permission" },
  });
  await settle();
  expect(open).toHaveLength(8);

  // The client has no agent "hidden": it shows no card, but the ask is open.
  answer([ask("q1", "a1"), ask("q2", "a1"), ask("hidden-agent", "hidden")]);
  await settle();
  expect(open).toEqual([
    "ring:q1",
    "ring:q2",
    "ring:hidden-agent",
    "ring:permission:p1",
    "ring:permission:a1",
    "turn-end:a1",
  ]);

  await emit({ type: "ask_removed", id: "q1" });
  await emit({
    type: "agent_updated",
    agentId: "a1",
    changes: { pendingPrompt: null },
  });
  await emit({
    type: "interaction_removed",
    interactionId: "p1",
    agentId: "a1",
  });
  await settle();
  expect(open).toEqual(["ring:q2", "ring:hidden-agent", "turn-end:a1"]);

  await setVisibility("hidden");
  await emit({ type: "ask_removed", id: "q2" });
  await settle();
  expect(open).toContain("ring:q2");
  await setVisibility("visible");
  await settle();
  expect(open).toEqual(["ring:hidden-agent", "turn-end:a1"]);
});
