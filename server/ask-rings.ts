// Which asks ring a member's devices, and when (task e1479b89). A paged ask
// is not here: it rings at once and repeats (server/web-push-delivery.ts).
//
// An item is an open ask the member sees as their own, or a permission wait
// of a turn they started. It is due ASK_RING_DELAY_MS after it opened, and it
// waits while it is open with no seen mark (UserRecord.inboxSeen). An item is
// fresh when it came due after the member's last ring, and held when it was
// due by then.
//
//   "every": a fresh item rings.
//   "once":  a fresh item rings when no held item waits, when the last ring
//            is ASK_RING_QUIET_MS old, or when it is a P0 ask.
//   "urgent": only P0 asks and permission waits are items, and a fresh one
//            rings.
//   "off":   nothing is an item.
//
// So with "once" a ring silences, an ask does not. One check gives at most
// one ring, which names the newest fresh item and counts the others.
//
// LEAF: the asks, the marks, the settings, the store, the send, the clock
// and the timers are injected.

import type { AskRingMode } from "../shared/contract-shapes.ts";
import type { Translator } from "../shared/i18n/translate.ts";
import type { PushPayload } from "./web-push-delivery.ts";
import type { WebPushStore } from "./web-push-store.ts";

// From an ask's opening to its ring.
export const ASK_RING_DELAY_MS = 2 * 60_000;
// With "once", the longest silence after a ring.
export const ASK_RING_QUIET_MS = 4 * 60 * 60_000;
// The next try when no device accepted a ring.
export const ASK_RING_RETRY_MS = 15 * 60_000;
// The tag of a ring's notification is this and the item's key. A page's tag
// (PageItem.id) starts with "ask:".
export const RING_TAG_PREFIX = "ring:";

type Handle = unknown;

// An open ask of one member.
export interface RingAsk {
  id: string;
  openedAt: number;
  // A P0 ask.
  urgent: boolean;
}

export interface RingText {
  title: string;
  // The room and who asks.
  footer: string;
}

// An agent that waits for a permission answer.
export interface PermissionWait {
  agentName: string;
  roomId: string | null;
  // Null when the engine reads the answer in chat: it has no seen mark.
  interactionId: string | null;
  // The members who started the turn.
  memberIds: readonly string[];
}

export interface AskRingsDeps {
  // The members with a device that may get pushes now.
  members: () => readonly string[];
  store: Pick<WebPushStore, "ring" | "saveRing" | "startRings">;
  // The member's open asks that may ring: their own, no paged ask, and none
  // that waits for its agent.
  asks: (userId: string) => readonly RingAsk[];
  // Null when the ask is gone.
  askText: (userId: string, askId: string) => RingText | null;
  // The Inbox seen marks: ask ids and "permission:<interaction id>".
  seen: (userId: string) => readonly string[];
  // May throw.
  mode: (userId: string) => AskRingMode;
  // Whether a permission wait in this room may ring the member.
  waitReaches: (userId: string, roomId: string) => boolean;
  roomName: (roomId: string) => string | null;
  translator: (userId: string) => Translator["t"];
  // True when a device accepted the push.
  send: (userId: string, payload: PushPayload) => Promise<boolean>;
  now: () => number;
  scheduler: {
    setTimeout(fn: () => void, ms: number): Handle;
    clearTimeout(handle: Handle): void;
  };
  // Tests shorten it. Omitted: ASK_RING_DELAY_MS.
  delayMs?: number;
}

export interface AskRingsService {
  // The boot check of every member.
  start(): void;
  // These members' asks or settings changed: arm their timers again.
  refresh(userIds: readonly string[]): void;
  // What the agent waits for now, or null when it waits for no permission.
  setPermissionWait(agentId: string, wait: PermissionWait | null): void;
  // Whether the item with this ring tag is still open and unseen, and the
  // member wants rings for it.
  waits(userId: string, tag: string): boolean;
  // Resolves when every check started so far has ended (tests).
  flush(): Promise<void>;
  stop(): void;
}

interface Item {
  // The ask's id, or "permission:<id>".
  key: string;
  openedAt: number;
  urgent: boolean;
  isWait: boolean;
  seen: boolean;
  path: string;
  // Null when it is gone.
  text: () => RingText | null;
}

interface OpenWait {
  key: string;
  openedAt: number;
  wait: PermissionWait;
}

export function createAskRings(deps: AskRingsDeps): AskRingsService {
  const delay = deps.delayMs ?? ASK_RING_DELAY_MS;
  // One timer per member.
  const timers = new Map<string, Handle>();
  // The members whose check runs now: one at a time each.
  const checking = new Set<string>();
  // After a ring that no device took: no earlier try for the same items.
  const retryAt = new Map<string, number>();
  // By agent id. In memory: a restart ends the turn.
  const waits = new Map<string, OpenWait>();
  const inflight = new Set<Promise<void>>();
  let stopped = false;

  const log = (what: string) => console.error(`[ask-rings] ${what}`);

  const modeOf = (userId: string): AskRingMode => {
    try {
      return deps.mode(userId);
    } catch {
      log("cannot read how asks ring");
      return "once";
    }
  };

  // Every open item of the member, seen or not.
  const openItems = (userId: string): Item[] => {
    const seen = new Set(deps.seen(userId));
    const items: Item[] = deps.asks(userId).map((ask) => ({
      key: ask.id,
      openedAt: ask.openedAt,
      urgent: ask.urgent,
      isWait: false,
      seen: seen.has(ask.id),
      path: `/inbox/asks/${encodeURIComponent(ask.id)}`,
      text: () => deps.askText(userId, ask.id),
    }));
    for (const { key, openedAt, wait } of waits.values()) {
      const { roomId } = wait;
      if (roomId === null || !wait.memberIds.includes(userId)) continue;
      if (!deps.waitReaches(userId, roomId)) continue;
      items.push({
        key,
        openedAt,
        urgent: false,
        isWait: true,
        // With no interaction the Inbox marks the agent, and that mark stays
        // for its later waits.
        seen: wait.interactionId !== null && seen.has(key),
        path: "/inbox/asks",
        text: () => ({
          title: deps.translator(userId)("push.permission.title", {
            agent: wait.agentName,
          }),
          footer: deps.roomName(roomId) ?? "",
        }),
      });
    }
    return items;
  };

  const counts = (item: Item, mode: AskRingMode) =>
    mode === "urgent" ? item.urgent || item.isWait : mode !== "off";

  const waitingOf = (
    items: readonly Item[],
    since: number,
    mode: AskRingMode,
  ) => items.filter((i) => !i.seen && i.openedAt >= since && counts(i, mode));

  const dueOf = (item: Item) => item.openedAt + delay;

  const clearTimer = (userId: string) => {
    if (!timers.has(userId)) return;
    deps.scheduler.clearTimeout(timers.get(userId));
    timers.delete(userId);
  };

  // Set the member's timer for the next moment a check can ring. An item
  // held back waits for the end of the quiet time, or for a check that
  // another item brings: an answer or a look rings nothing.
  const arm = (userId: string) => {
    if (stopped || checking.has(userId)) return;
    clearTimer(userId);
    const state = deps.members().includes(userId)
      ? deps.store.ring(userId)
      : null;
    if (!state) {
      retryAt.delete(userId);
      return;
    }
    const now = deps.now();
    const last = state.lastRingAt;
    const mode = modeOf(userId);
    let next = Infinity;
    for (const item of waitingOf(openItems(userId), state.since, mode)) {
      const due = dueOf(item);
      if (due > now) next = Math.min(next, due);
      else if (last === undefined || due > last) {
        const free = mode !== "once" || item.urgent || last === undefined;
        const at = free ? now : last + ASK_RING_QUIET_MS;
        next = Math.min(next, Math.max(at, retryAt.get(userId) ?? 0));
      }
    }
    if (next === Infinity) return;
    const handle = deps.scheduler.setTimeout(
      () => {
        timers.delete(userId);
        check(userId);
      },
      Math.max(0, next - now),
    );
    (handle as { unref?: () => void } | null)?.unref?.();
    timers.set(userId, handle);
  };

  // One ring at most, for what is due at `at`.
  const ring = async (userId: string, at: number): Promise<void> => {
    if (!deps.members().includes(userId)) return;
    const state = deps.store.ring(userId);
    if (!state) return;
    const last = state.lastRingAt;
    const mode = modeOf(userId);
    const items = openItems(userId);
    const due = waitingOf(items, state.since, mode).filter(
      (i) => dueOf(i) <= at,
    );
    const fresh = due.filter((i) => last === undefined || dueOf(i) > last);
    const rings =
      last === undefined ||
      fresh.length === due.length ||
      at - last >= ASK_RING_QUIET_MS ||
      fresh.some((i) => i.urgent) ||
      mode !== "once";
    if (fresh.length === 0 || !rings) return;
    // A P0 ask first, then the newest.
    fresh.sort(
      (a, b) => Number(b.urgent) - Number(a.urgent) || b.openedAt - a.openedAt,
    );
    let named: Item | undefined;
    let text: RingText | null = null;
    for (const item of fresh) {
      text = item.text();
      if (text) {
        named = item;
        break;
      }
    }
    if (!named || !text) return;
    const open = new Set(items.map((i) => i.key));
    const key = named.key;
    const rang = [
      ...(state.rang ?? []).filter((k) => k !== key && open.has(k)),
      key,
    ];
    const more = due.length - 1;
    const accepted = await deps.send(userId, {
      title: text.title,
      body:
        more > 0
          ? `${deps.translator(userId)("push.ask.more", { count: more })}\n${text.footer}`
          : text.footer,
      tag: RING_TAG_PREFIX + key,
      url: named.path,
      renotify: true,
      open: rang.map((k) => RING_TAG_PREFIX + k),
    });
    if (!accepted) {
      retryAt.set(userId, deps.now() + ASK_RING_RETRY_MS);
      return;
    }
    // The time of the check, not of the answer: what came due during the
    // send is still fresh.
    deps.store.saveRing(userId, at, rang);
    retryAt.delete(userId);
  };

  const runChecks = async (userId: string) => {
    for (let at = deps.now(); !stopped;) {
      await ring(userId, at);
      // An item that came due during the send gets its own check.
      const now = deps.now();
      const from = at;
      if (!openItems(userId).some((i) => dueOf(i) > from && dueOf(i) <= now))
        return;
      at = now;
    }
  };

  const check = (userId: string) => {
    if (stopped || checking.has(userId)) return;
    clearTimer(userId);
    checking.add(userId);
    const run: Promise<void> = runChecks(userId)
      .catch(() => {
        // A ring that went out but was not saved must not repeat at once.
        retryAt.set(userId, deps.now() + ASK_RING_RETRY_MS);
        log("a check failed");
      })
      .finally(() => {
        checking.delete(userId);
        inflight.delete(run);
        guard(() => arm(userId));
      });
    inflight.add(run);
  };

  const guard = (fn: () => void) => {
    try {
      fn();
    } catch {
      log("cannot plan a ring");
    }
  };

  const refresh = (userIds: readonly string[]) => {
    for (const userId of userIds) guard(() => arm(userId));
  };

  return {
    start() {
      guard(() => {
        deps.store.startRings();
        for (const userId of deps.members()) check(userId);
      });
    },

    refresh,

    setPermissionWait(agentId, wait) {
      const before = waits.get(agentId);
      if (wait === null) {
        waits.delete(agentId);
        return;
      }
      const key = `permission:${wait.interactionId ?? agentId}`;
      waits.set(agentId, {
        key,
        openedAt: before?.key === key ? before.openedAt : deps.now(),
        wait,
      });
      refresh(wait.memberIds);
    },

    waits(userId, tag) {
      const mode = modeOf(userId);
      return openItems(userId).some(
        (i) => !i.seen && RING_TAG_PREFIX + i.key === tag && counts(i, mode),
      );
    },

    async flush() {
      while (inflight.size > 0) await Promise.all([...inflight]);
    },

    stop() {
      stopped = true;
      for (const userId of [...timers.keys()]) clearTimer(userId);
      waits.clear();
    },
  };
}
