// The id of this browser tab for live-avatars presence (task 38121b5a). It
// survives a reload of the same tab and nothing else, so the server can drop
// the ghost of the page that reloaded as soon as the new page sends its
// presence, without waiting for the old socket's close.
//
// The id lives in sessionStorage only while the page is hidden or gone
// (written on visibilitychange to hidden and on pagehide, removed when the
// page shows again). A tab that copies sessionStorage from a live page
// (duplicate tab, a new tab or window opened from it) finds no id and makes
// its own. When storage is off, the id holds for this page only: the old
// ghost then waits for the old socket's close, as before.

import { randomId } from "./random-id.ts";

const STORAGE_KEY = "isomux:presence-tab";

// Per window, not per module, so each page load has its own state.
const ids = new WeakMap<Window, string>();

function storageOf(win: Window): Storage | null {
  try {
    return win.sessionStorage;
  } catch {
    return null;
  }
}

function keep(win: Window, id: string): void {
  try {
    storageOf(win)?.setItem(STORAGE_KEY, id);
  } catch {
    // Storage full or off: the next page gets a new id.
  }
}

function release(win: Window): void {
  try {
    storageOf(win)?.removeItem(STORAGE_KEY);
  } catch {
    // Storage off: there is nothing to remove.
  }
}

export function presenceTabId(win: Window = window): string {
  const known = ids.get(win);
  if (known !== undefined) return known;
  let id: string | null = null;
  try {
    id = storageOf(win)?.getItem(STORAGE_KEY) ?? null;
  } catch {
    id = null;
  }
  if (!id) id = randomId(win.crypto ?? undefined);
  ids.set(win, id);
  release(win);
  const tabId = id;
  win.addEventListener("pagehide", () => keep(win, tabId));
  win.addEventListener("pageshow", () => release(win));
  win.document.addEventListener("visibilitychange", () => {
    if (win.document.visibilityState === "hidden") keep(win, tabId);
    else release(win);
  });
  return tabId;
}
