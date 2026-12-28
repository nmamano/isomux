// A watch on the chat loads that a surface shows (task e390a963). An open_log
// sent into a socket that is dead but still reads as open gets no answer. One
// watch per tab, whatever number of surfaces show a load: after
// LOAD_CHECK_MS with no answer it checks the link (verifyLink), and after
// LOAD_RENEW_MS it opens a new socket, whose full_state makes the chats ask
// again. Each new socket after a load with no answer doubles both waits, up to
// LOAD_WAIT_CAP_MS, so a slow link gets no reconnect loop; a watched load that
// ends resets them. An answer is any frame of any load (loadAnswers in ws.ts):
// a load that waits behind another one is not silent.

import { useEffect, useRef } from "react";
import { useAppState } from "./store.tsx";
import {
  loadAnswers,
  renewLink,
  socketGeneration,
  socketHydrated,
  verifyLink,
} from "./ws.ts";

export const LOAD_CHECK_MS = 5_000;
export const LOAD_RENEW_MS = 20_000;
export const LOAD_WAIT_CAP_MS = 5 * 60_000;

// The loads on screen, by request id: when the first surface began to show
// each one, and how many show it.
const watched = new Map<string, { since: number; surfaces: number }>();
// The first open_log of a socket that no answer followed: `answers` is the
// count of answers when it went out.
let asked: { gen: number; answers: number; at: number } | null = null;
// The last check: one per socket and silence.
let checked: { gen: number; answers: number } | null = null;
// How many sockets in a row were replaced after a check with no answer.
let failures = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

const wait = (ms: number) => Math.min(ms * 2 ** failures, LOAD_WAIT_CAP_MS);

// A socket that was replaced with its check still unanswered is a failure.
function countReplacedSocket(): void {
  if (!checked || checked.gen === socketGeneration()) return;
  if (checked.answers === loadAnswers().count) failures += 1;
  checked = null;
}

/** An open_log went out. The check counts from the first one on this socket
 *  that no answer followed, also when that load was cancelled. */
export function noteLoadAsked(): void {
  // Before its full_state a socket serves no load: each chat asks again then.
  if (!socketHydrated()) return;
  countReplacedSocket();
  const gen = socketGeneration();
  const { count } = loadAnswers();
  if (asked?.gen === gen && asked.answers === count) return;
  asked = { gen, answers: count, at: Date.now() };
}

// Sleep until the next step. An answer only moves a step later, so nothing
// has to wake the watch for it.
function arm(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  if (watched.size === 0) return;
  countReplacedSocket();
  const gen = socketGeneration();
  const answers = loadAnswers();
  const since = Math.min(...[...watched.values()].map((load) => load.since));
  const silentFrom =
    asked?.gen === gen && asked.answers === answers.count
      ? asked.at
      : (answers.at ?? since);
  const isChecked = checked?.answers === answers.count;
  const due = isChecked
    ? Math.max(since, answers.at ?? 0) + wait(LOAD_RENEW_MS)
    : silentFrom + wait(LOAD_CHECK_MS);
  const left = due - Date.now();
  if (left > 0) {
    timer = setTimeout(arm, left);
    return;
  }
  // A new socket ends every watch here (the store disconnects), so nothing
  // is armed after it.
  if (isChecked) {
    renewLink();
    return;
  }
  checked = { gen, answers: answers.count };
  verifyLink({ keepConnecting: true });
  if (socketGeneration() === gen) arm();
}

/** Watch a load while the caller shows it. `state` is the load's own state:
 *  only "loading" is watched, and a watched load that leaves it has ended. */
export function useLoadWatch(
  requestId: string | undefined,
  state: string | undefined,
): void {
  const { connected } = useAppState();
  const loading = connected && state === "loading" ? requestId : undefined;
  const last = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (state === "loading") last.current = requestId;
    else if (state !== undefined && last.current === requestId) failures = 0;
  }, [requestId, state]);
  useEffect(() => {
    if (loading === undefined) return;
    const load = watched.get(loading) ?? { since: Date.now(), surfaces: 0 };
    load.surfaces += 1;
    watched.set(loading, load);
    arm();
    return () => {
      load.surfaces -= 1;
      if (load.surfaces === 0) watched.delete(loading);
      arm();
    };
  }, [loading]);
}

export function resetLoadWatchForTests(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  watched.clear();
  asked = null;
  checked = null;
  failures = 0;
}
