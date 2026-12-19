// The office overview with reduced motion, and its envelopes (task 6edb6b07,
// agreed with the worker at the design): with reduced motion a room opens at
// once and no envelope flies; otherwise an envelope flies only between two
// rooms, never one sent before the overview opened. The setup is in
// ui/test-support/chat-sidebar-fixture.tsx and overview-fixture.ts.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "../../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
const { shimEmit } = await import("../../ws.ts");
const { activeRoom, builder, faraway, scout, setUpChatSidebarTests } =
  await import("../../test-support/chat-sidebar-fixture.tsx");
const {
  LOBBY_ROOM_ID,
  bootIn,
  clickRoom,
  clickTab,
  flights,
  lobbyShowing,
  overview,
  target,
  wait,
  withReducedMotion,
} = await import("../../test-support/overview-fixture.ts");

setUpChatSidebarTests();

// The camera's pull back on open and its flight into a room take about
// 520 ms; this is past both.
const CAMERA_DONE_MS = 700;

const emit = (frame: unknown) =>
  act(async () => {
    shimEmit(frame as never);
  });

it("with reduced motion a room opens at once, by click, Enter or Space, and no envelope flies", async () => {
  await withReducedMotion(async () => {
    const view = await bootIn("r2");
    await clickTab(view);
    await emit({
      type: "agent_message_flight",
      fromAgentId: scout.id,
      toAgentId: faraway.id,
    });
    expect(flights(view)).toBe(0);
    await clickRoom(view, "r1");
    expect(overview(view)).toBeNull();
    expect(activeRoom(view)).toBe("r1");

    await clickTab(view);
    await act(async () => {
      fireEvent.keyDown(target(view, "r2")!, { key: "Enter" });
    });
    expect(overview(view)).toBeNull();
    expect(activeRoom(view)).toBe("r2");

    await clickTab(view);
    await act(async () => {
      fireEvent.keyDown(target(view, LOBBY_ROOM_ID)!, { key: " " });
    });
    expect(overview(view)).toBeNull();
    expect(lobbyShowing(view)).toBe(true);
    view.unmount();
  });
});

it("an envelope flies only between two rooms, a back seat's from its room, and none from before the overview opened", async () => {
  const view = await bootIn("r2");
  // In the store before the overview opens: not replayed.
  await emit({
    type: "agent_message_flight",
    fromAgentId: scout.id,
    toAgentId: faraway.id,
  });
  await clickTab(view);
  await wait(CAMERA_DONE_MS);
  expect(flights(view)).toBe(0);
  // Scout to Ranger: both in r1.
  await emit({
    type: "agent_message_flight",
    fromAgentId: scout.id,
    toAgentId: "a2",
  });
  expect(flights(view)).toBe(0);
  await emit({
    type: "agent_message_flight",
    fromAgentId: scout.id,
    toAgentId: faraway.id,
  });
  expect(flights(view)).toBe(1);
  // Builder sits on r1's back seat.
  await emit({
    type: "agent_message_flight",
    fromAgentId: builder.id,
    toAgentId: faraway.id,
  });
  expect(flights(view)).toBe(2);
  // The small rooms draw no in-room envelopes.
  expect(
    view.container.querySelectorAll("[data-mini-scene] [data-message-flight]")
      .length,
  ).toBe(0);
  view.unmount();
});
