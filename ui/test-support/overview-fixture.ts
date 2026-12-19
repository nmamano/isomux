// The office overview's DOM tests (task 6edb6b07), through the real App,
// store and socket shim of chat-sidebar-fixture.tsx. Import it with
// `await import(...)` after setUpDomTestFile() and setUpChatSidebarTests().
//
// The overview's hooks, agreed with the worker at the stub (2026-12-18):
//   button[data-overview-tab]             the building tab, left of the Lobby
//   [data-office-overview]                the overview, present while open
//   [data-overview-room="<roomId>"]       a room's (or the Lobby's) hit
//                                         target: role=button, aria-label the
//                                         room name, Enter and Space open
//   [data-overview-plaque="<roomId>"]     a room's name plaque, holding
//   [data-overview-working="<n>"]           the front-desk agents at work,
//                                         absent at 0
//   [data-overview-attention]               the attention count, absent at 0
//   [data-overview-flight]                an envelope between two rooms
//   [data-mini-scene="<roomId>"]          a small room's scene box
//   [data-ghost-tag]                      a member ghost's name tag

import { act, fireEvent } from "@testing-library/react";
import { LOBBY_ROOM_ID } from "../../shared/types.ts";
import { boot, bootPhone, type View } from "./chat-sidebar-fixture.tsx";
import { saveView } from "../view-persistence.ts";

/** The office loaded on the front of `roomId` (the saved spot), at `path`. */
export async function bootIn(
  roomId: string,
  { path = "/", phone = false } = {},
): Promise<View> {
  saveView("member", { roomId, agentId: null, panel: null, lobby: false });
  return phone ? bootPhone(undefined, path) : boot(undefined, path);
}

export const overview = (view: View) =>
  view.container.querySelector<HTMLElement>("[data-office-overview]");

export const overviewTab = (view: View) =>
  view.container.querySelector<HTMLElement>("[data-overview-tab]");

export async function clickTab(view: View): Promise<void> {
  const tab = overviewTab(view);
  if (!tab) throw new Error("no building tab");
  await act(async () => {
    fireEvent.click(tab);
  });
}

export const target = (view: View, roomId: string) =>
  view.container.querySelector<HTMLElement>(
    `[data-office-overview] [data-overview-room="${roomId}"]`,
  );

export const targetIds = (view: View) =>
  [
    ...view.container.querySelectorAll(
      "[data-office-overview] [data-overview-room]",
    ),
  ]
    .map((el) => el.getAttribute("data-overview-room") ?? "")
    .sort();

export async function clickRoom(view: View, roomId: string): Promise<void> {
  const el = target(view, roomId);
  if (!el) throw new Error(`no overview target for ${roomId}`);
  await act(async () => {
    fireEvent.click(el);
  });
}

/** The count of front agents at work on a room's plaque; null when the
 *  plaque shows none. */
export const working = (view: View, roomId: string) =>
  view.container
    .querySelector(`[data-overview-plaque="${roomId}"] [data-overview-working]`)
    ?.getAttribute("data-overview-working") ?? null;

export const attention = (view: View, roomId: string) =>
  view.container
    .querySelector(
      `[data-overview-plaque="${roomId}"] [data-overview-attention]`,
    )
    ?.textContent?.trim() ?? null;

export const flights = (view: View) =>
  view.container.querySelectorAll(
    "[data-office-overview] [data-overview-flight]",
  ).length;

export const miniScene = (view: View, roomId: string) =>
  view.container.querySelector<HTMLElement>(`[data-mini-scene="${roomId}"]`);

/** The room view shows the Lobby's scene (not a small room's): its
 *  controls (the receptionist, the jukebox, the elevator). The standing
 *  spots draw only while the member's own ghost is in the Lobby, which the
 *  socket shim never sends. */
export const lobbyShowing = (view: View) =>
  view.container.querySelector("[data-floor-scene] [data-lobby-control]") !==
  null;

export { LOBBY_ROOM_ID };

export async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

/** Runs `body` with prefers-reduced-motion on. */
export async function withReducedMotion(body: () => Promise<void>) {
  const saved = window.matchMedia;
  window.matchMedia = ((query: string) => {
    const list = saved.call(window, query);
    Object.defineProperty(list, "matches", {
      value: query.includes("prefers-reduced-motion: reduce"),
    });
    return list;
  }) as typeof window.matchMedia;
  try {
    await body();
  } finally {
    window.matchMedia = saved;
  }
}

/** The agents a small room draws at its desks (DeskUnit is the draggable
 *  turn anchor; an empty desk's anchor is not draggable). */
export const miniDesks = (view: View, roomId: string) =>
  miniScene(view, roomId)?.querySelectorAll("[data-turn-anchor][draggable]")
    .length ?? null;

/** The small rooms drawn, by room id, sorted. */
export const miniIds = (view: View) =>
  [...view.container.querySelectorAll("[data-mini-scene]")]
    .map((el) => el.getAttribute("data-mini-scene") ?? "")
    .sort();
