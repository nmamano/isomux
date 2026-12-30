// Closes the ring notifications (server/ask-rings.ts) of asks and permission
// waits that are no longer open, on this device. A ring that comes later does
// the same in the service worker (ui/sw.js).

import { useEffect, useRef } from "react";
import { useAppState } from "./store.tsx";
import { resetBetweenTestFiles } from "./test-file-resets.ts";

// RING_TAG_PREFIX in server/ask-rings.ts.
const RING_TAG_PREFIX = "ring:";
// WebKit refuses close() in a notification's first 30 s, so a run that tried
// to close one runs once more after this time.
export const RING_CLOSE_AGAIN_MS = 35_000;

let newest: { openKeys: readonly string[]; asOf: number } | null = null;
let again: ReturnType<typeof setTimeout> | null = null;

// True when it tried to close one.
async function closeOnce(): Promise<boolean> {
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    const shown = (await reg?.getNotifications()) ?? [];
    if (!newest) return false;
    const { openKeys, asOf } = newest;
    const open = new Set(openKeys.map((key) => RING_TAG_PREFIX + key));
    let tried = false;
    for (const note of shown) {
      if (!note.tag.startsWith(RING_TAG_PREFIX) || open.has(note.tag)) continue;
      // Set by ui/sw.js; none on a notification of an older worker.
      const at = (note.data as { at?: unknown } | null | undefined)?.at;
      if (typeof at === "number" && at > asOf) continue;
      tried = true;
      note.close();
    }
    return tried;
  } catch {
    // No service worker or no notifications here.
    return false;
  }
}

/**
 * Closes each notification with the tag `ring:<key>` whose key is not in
 * `openKeys`. `asOf` is when the caller's list was last current (Date.now()):
 * a notification shown after it stays, because a page that slept does not
 * know its ask yet. A run that tried to close one plans one more run, with
 * the newest arguments, RING_CLOSE_AGAIN_MS later; that run plans none.
 */
export async function closeStaleRings(
  openKeys: readonly string[],
  asOf: number,
): Promise<void> {
  newest = { openKeys, asOf };
  if (!(await closeOnce())) return;
  if (again !== null) clearTimeout(again);
  again = setTimeout(() => {
    again = null;
    void closeOnce();
  }, RING_CLOSE_AGAIN_MS);
}

/**
 * Runs closeStaleRings on each change of the member's open asks and
 * permission waits, and when the page becomes visible. Mounted once, by App.
 * Nothing runs until the asks of this connection are in: after a reconnect,
 * the store holds the asks from before it.
 */
export function useRingNotificationsSync(): void {
  const { asks, interactions, agents, hydrationEpoch, asksLoadedEpoch } =
    useAppState();
  const current = hydrationEpoch > 0 && asksLoadedEpoch === hydrationEpoch;
  // An engine that reads the answer in chat has no interaction: its ring has
  // the agent's id.
  const waitingAgents = agents
    .filter((a) => a.pendingPrompt === "permission")
    .map((a) => a.id)
    .join(" ");
  const list = useRef<{ openKeys: string[]; asOf: number } | null>(null);
  useEffect(() => {
    if (!current) {
      list.current = null;
      return;
    }
    const waits = [
      ...interactions.filter((i) => i.kind === "permission").map((i) => i.id),
      ...waitingAgents.split(" "),
    ];
    // Every open ask, also one whose agent this page does not have.
    const openKeys = [
      ...asks.map((e) => e.id),
      ...waits.map((id) => `permission:${id}`),
    ];
    list.current = { openKeys, asOf: Date.now() };
    if (document.visibilityState !== "hidden")
      void closeStaleRings(openKeys, list.current.asOf);
  }, [current, hydrationEpoch, asks, interactions, waitingAgents]);
  useEffect(() => {
    const onChange = () => {
      if (document.visibilityState === "hidden" || !list.current) return;
      void closeStaleRings(list.current.openKeys, list.current.asOf);
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
}

export function resetAskNotificationsForTests(): void {
  newest = null;
  if (again !== null) clearTimeout(again);
  again = null;
}

resetBetweenTestFiles(resetAskNotificationsForTests);
