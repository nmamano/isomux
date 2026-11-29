// Back from an agent's chat (task ea6df0ce; Nil: "the arrow needs to be
// consistent"): the chat's Back button, Escape and the browser Back all go up
// to the room view the open agent sits in - its room's front, its room's back
// screen, or the Lobby - however the chat was opened and whatever view showed
// before it, and the Back button's label names that view. Shared by
// ui/App.agent-chat-back*.dom.test.tsx, two files because the 5 s cap is per
// file, on top of ui/test-support/chat-sidebar-fixture.tsx (its office: Scout
// at desk 0 of r1, Faraway at desk 0 of r2, Backbencher in r2's back room,
// the receptionist in the Lobby). Import it with `await import(...)` after
// setUpDomTestFile(), like every DOM module.

import { afterEach, expect, spyOn } from "bun:test";
import { act } from "@testing-library/react";
import { en } from "../../shared/i18n/en.ts";
import { loadSavedView, saveView } from "../view-persistence.ts";
import {
  activeRoom,
  backScreen,
  boot,
  chatOpen,
  click,
  press,
  setUpChatSidebarTests,
  type View,
} from "./chat-sidebar-fixture.tsx";

export type Landing = "front" | "back" | "lobby";
export type Exit = "button" | "escape" | "history";

let backSpy: ReturnType<typeof spyOn> | null = null;

export function setUpAgentChatBackTests(): void {
  setUpChatSidebarTests();
  afterEach(() => {
    backSpy?.mockRestore();
    backSpy = null;
  });
}

/** happy-dom fires popstate inside history.back(); a browser fires it later.
 *  Defer it as a browser does, so the view the Back button or Escape sets
 *  must survive the popstate that lands after it. */
function deferBack(): void {
  backSpy?.mockRestore();
  const realBack = window.history.back.bind(window.history);
  backSpy = spyOn(window.history, "back").mockImplementation(() => {
    setTimeout(realBack, 0);
  });
}

/** Hide the desktop sidebar, so the chat shows its own Back button. */
export function hideSidebar(): void {
  window.localStorage.setItem("isomux-chat-sidebar", "closed");
}

const backButton = (view: View) =>
  view.container.querySelector<HTMLButtonElement>("button[data-log-back]");
const lobbyShowing = () => loadSavedView("member")?.lobby ?? null;

/** The open chat is `agentId`'s, and its Back button is labelled for
 *  `landing`. */
export function expectChat(view: View, agentId: string, landing: Landing) {
  expect(chatOpen(view)).toBe(true);
  expect(document.title).toContain(`Agent ${agentId}`);
  const button = backButton(view);
  expect(button).not.toBeNull();
  expect(button!.title).toBe(
    landing === "back"
      ? en["logView.backToBackRoomTitle"]
      : en["logView.backToOfficeTitle"],
  );
}

/** The chat closed onto `landing` of `room` (null for the Lobby). */
export function expectLanded(
  view: View,
  room: string | null,
  landing: Landing,
) {
  expect(chatOpen(view)).toBe(false);
  if (landing === "lobby") {
    expect(lobbyShowing()).toBe(true);
    return;
  }
  expect(lobbyShowing()).toBe(false);
  expect(activeRoom(view)).toBe(room);
  expect(backScreen(view)).toBe(landing === "back");
}

export async function leave(view: View, exit: Exit): Promise<void> {
  if (exit === "history") {
    await act(async () => {
      window.history.back();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return;
  }
  deferBack();
  if (exit === "button") await click(backButton(view));
  else await press("Escape");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Load the office at `path` on the saved spot `roomId` with `agentId`'s
 *  chat open (null: no chat), the sidebar hidden. */
export async function bootOn(
  roomId: string,
  agentId: string | null,
  path = "/",
): Promise<View> {
  hideSidebar();
  saveView("member", { roomId, agentId, panel: null, lobby: false });
  return boot(undefined, path);
}
