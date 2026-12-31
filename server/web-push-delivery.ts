// Web Push delivery: sends pages to the devices where the target member
// turned on notifications. Same events as the Discord delivery
// (server/pager-delivery.ts): a new page, a repeat while it stays open on the
// member's repeat interval, and one "resolved" message. The two channels are
// independent: a member with no Discord webhook still gets pushes.
//
// No room filter for pages: a page has one target member and is rare, so it
// goes to that member's devices whatever their room notification settings,
// as the Discord delivery does (PM ruling on Nil's delegation, 2026-10-16).
//
// It reads page items (server/page-items.ts): every page, and every paged
// ask once per recipient.
//
// Repeat timers are in memory. On boot, each open page is due one interval
// after the boot: no catch-up burst. A restart between a resolve and its
// send loses that "Resolved" push (Discord's is saved as pending for a page,
// not for a paged ask).
//
// A rotated endpoint is not re-posted on its own: the device shows Off in
// the settings and the member turns it on again.
//
// Turn ends (onTurnEnd): a member also gets a push when an agent they can see
// ends a turn that member started, in a room on the member's pushRooms (read
// at each send; the Push view level in the room settings, which includes the
// sound's notifRooms). These are the turn ends that sound the browser's
// turn-end sound (shared/turn-end.ts). Not for the lobby: any
// member or guest talks to the receptionist, and a push reaches every
// phone. One tag per agent, so the next turn end of that agent replaces the
// last one.
//
// A permission wait is no turn end (server/turn-end-watch.ts).
//
// Rings (sendRing): an ask or a permission wait. server/ask-rings.ts decides
// which rings and when.
//
// 1:1 chat messages (onDirectMessage): every device of the recipient, with no
// room gate and no repeat, one tag per sender. The caller skips a recipient
// whose pack has no 1:1 chats.
//
// A browser's push service that answers 401, 403, 404 or 410 refuses or no
// longer knows the subscription, so the device is removed. Any other failure
// stays on the device record for the settings list. Log lines are fixed text:
// an error may quote the endpoint.
//
// Phones in our app are behind the relay (push-relay/; the contract is section
// 7 of internal-docs/mobile-apps.md). Only a 410 with the relay's mark ends
// such a device: a wrong route or a proxy can answer the rest. When the relay
// does not take a message now, the office tries again for RETRY_FOR_MS, so a
// restart of the relay loses nothing. These tries are in memory.
//
// LEAF: the stores, the settings, the translator, fetch, the clock and the
// timers are injected.

import type {
  PushDeviceFailure,
  PushTestRes,
} from "../shared/contract-shapes.ts";
import type { Translator } from "../shared/i18n/translate.ts";
import {
  sourceFooter,
  type PageItem,
  type PageItemSource,
} from "./page-items.ts";
import {
  isPushRelay,
  type PushDeviceRecord,
  type WebPushStore,
} from "./web-push-store.ts";
import {
  encryptPushPayload,
  pushTopic,
  vapidAuthorization,
} from "./web-push-crypto.ts";

const WEB_PUSH_SEND_TIMEOUT_MS = 10_000;
// How long a push service keeps a message for a device that is offline.
const TTL_SECONDS = 24 * 60 * 60;
// The payload must fit one 4096-byte record (server/web-push-crypto.ts).
const PAYLOAD_MAX_BYTES = 3000;
// Apple and Google stop at 4096 bytes after the relay's own encoding.
const RELAY_PAYLOAD_MAX_BYTES = 2700;
// On a 410 of the relay, whatever its value: the phone's address is dead.
const RELAY_MARK = "X-Isomux-Relay";
// From the first try of a message to a phone to the last one.
const RETRY_FOR_MS = 10 * 60_000;
// The pause between two tries doubles from the first to the longest.
const RETRY_FIRST_MS = 5_000;
const RETRY_LONGEST_MS = 60_000;
// setTimeout overflows above 2^31-1 ms; a longer wait re-arms in steps.
const TIMER_STEP_MAX_MS = 24 * 60 * 60_000;
// The VAPID contact when the office origin is not https, and always for the
// relay, which never learns the office's address.
const FALLBACK_SUBJECT = "https://github.com/nmamano/isomux";

type Handle = unknown;

export interface WebPushDeliveryDeps {
  store: WebPushStore;
  // Every page and every recipient of a paged ask (server/page-items.ts).
  pages: Pick<PageItemSource, "list" | "get">;
  // Minutes between repeats of an open page, or null for never. May throw.
  repeatMinutes: (userId: string) => number | null;
  // The rooms whose turn ends push to the member, or null when the member
  // is gone. May throw.
  pushRooms: (userId: string) => readonly string[] | null;
  // Company sign-in paused this member: they count as one with no devices.
  // Omitted: nobody is.
  paused?: (userId: string) => boolean;
  // The members who can see a room (its access rule), for turn ends.
  roomAudience: (roomId: string) => readonly string[];
  // The receptionist's lobby: its turn ends push nobody (Lead ruling).
  isLobby: (roomId: string) => boolean;
  // The member's notification rooms, or null when the member is gone.
  notifRooms: (userId: string) => readonly string[] | null;
  translator: (userId: string) => Translator["t"];
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  now: () => number;
  scheduler: {
    setTimeout(fn: () => void, ms: number): Handle;
    clearTimeout(handle: Handle): void;
  };
  // The VAPID contact, when it is https.
  officeOrigin: () => string;
  roomName: (roomId: string) => string | null;
}

export interface WebPushDeliveryService {
  onRaised(entry: PageItem, kind: "created" | "reraised"): void;
  onTransitioned(entry: PageItem, to: "acked" | "resolved"): void;
  // An agent ended a turn that the members in memberIds started.
  onTurnEnd(agent: {
    id: string;
    name: string;
    roomId: string | null;
    memberIds: readonly string[];
  }): void;
  // A new 1:1 chat message for the recipient (task 019e4d7c): every device of
  // theirs, no room gate. title is the name the message shows; preview is a
  // short excerpt. One tag per sender, so the next message replaces it.
  onDirectMessage(message: {
    recipientId: string;
    senderId: string;
    title: string;
    preview: string;
  }): void;
  // A ring (server/ask-rings.ts). True as soon as a device accepted it, false
  // when the last try of the last device failed.
  sendRing(userId: string, payload: PushPayload): Promise<boolean>;
  start(): void;
  // The member changed their repeat interval: re-arm their open pages.
  rescheduleMember(userId: string): void;
  // Null when the member has no device with this id.
  sendTest(userId: string, deviceId: string): Promise<PushTestRes | null>;
  // Resolves when no request runs. Pauses between tries do not count (tests).
  flush(): Promise<void>;
  stop(): void;
}

// What the service worker (ui/sw.js) shows.
export interface PushPayload {
  title: string;
  body: string;
  // Notifications with one tag replace each other.
  tag?: string;
  // A path: the service worker opens it on its own origin, which may differ
  // from the configured public origin (a tailnet name, a LAN address).
  url: string;
  // Alert again when replacing a notification with the same tag.
  renotify: boolean;
  // A ring only (server/ask-rings.ts): the tags of the rings that are still
  // open. The service worker closes the other rings. Left out when the
  // payload would be too large.
  open?: string[];
}

type MessageKind = "page" | "repeat" | "resolved";

// About half the text, by code points so no surrogate pair splits, with an
// ellipsis. Always shorter, and "" from one code point.
function halve(text: string): string {
  const points = Array.from(text);
  if (points.length <= 1) return "";
  return `${points.slice(0, Math.ceil(points.length / 2) - 1).join("")}…`;
}

const encoder = new TextEncoder();

// Leave out the list of open rings (a cut list would close open ones), then
// shorten the body, then the title, until the JSON fits. Every step makes a
// field shorter, so the loop ends; with both empty and still too large, only
// the office root remains.
export function encodePayload(
  p: PushPayload,
  maxBytes = PAYLOAD_MAX_BYTES,
): Uint8Array<ArrayBuffer> {
  let next = p;
  for (;;) {
    const bytes = encoder.encode(JSON.stringify(next));
    if (bytes.length <= maxBytes) return bytes;
    if (next.open) {
      const { open: _open, ...rest } = next;
      next = rest;
    } else if (next.body !== "") next = { ...next, body: halve(next.body) };
    else if (next.title !== "") next = { ...next, title: halve(next.title) };
    else {
      return encoder.encode(
        JSON.stringify({
          title: "",
          body: "",
          url: "/",
          renotify: next.renotify,
        }),
      );
    }
  }
}

function buildPagePayload(
  entry: PageItem,
  kind: MessageKind,
  ctx: { t: Translator["t"]; roomName: string | null },
): PushPayload {
  const title =
    kind === "page"
      ? entry.title
      : kind === "repeat"
        ? ctx.t("pager.discord.stillOpen", { title: entry.title })
        : ctx.t("pager.discord.resolved", { title: entry.title });
  // An app page with no room shows only the source.
  const footer = sourceFooter(ctx.roomName ?? entry.roomId, entry.sourceName);
  const body =
    kind !== "resolved" && entry.body ? `${entry.body}\n${footer}` : footer;
  return {
    title,
    body,
    tag: entry.id,
    url: entry.path,
    renotify: kind !== "resolved",
  };
}

interface TryResult {
  failure: PushDeviceFailure | null;
  // Set when a later try can work: the shortest pause that the answer wants.
  againAfterMs?: number;
}

// What one message to one phone waits for.
interface Sending {
  userId: string;
  deviceId: string;
  tag?: string;
  // No more tries. The answer of a running one changes nothing, except that a
  // dead address is dead.
  over: boolean;
  end(): void;
}

function browserResult(res: Response): TryResult {
  if (res.ok) return { failure: null };
  if ([401, 403, 404, 410].includes(res.status)) return { failure: "gone" };
  return { failure: res.status >= 500 ? "unreachable" : "rejected" };
}

function relayResult(res: Response): TryResult {
  const { status } = res;
  if (res.ok) return { failure: null };
  if (status === 410 && res.headers.has(RELAY_MARK)) return { failure: "gone" };
  // The relay gives no 401, 403 or 404 for a phone's address, and no 410
  // without its mark. Those are from something in front of it.
  const busy = status === 429;
  if (!busy && status < 500 && ![401, 403, 404, 410].includes(status))
    return { failure: "rejected" };
  const seconds = res.headers.get("Retry-After") ?? "";
  return {
    failure: busy ? "rejected" : "unreachable",
    againAfterMs: /^[0-9]+$/.test(seconds) ? Number(seconds) * 1000 : 0,
  };
}

async function discard(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // Nothing to do: the body is never read.
  }
}

export function createWebPushDelivery(
  deps: WebPushDeliveryDeps,
): WebPushDeliveryService {
  const timers = new Map<string, Handle>();
  // When each open page last went out (or, after a boot, the boot).
  const lastPushAt = new Map<string, number>();
  const inflight = new Set<Promise<void>>();
  // The messages that phones have not taken yet.
  const sendings = new Set<Sending>();
  let stopped = false;

  const log = (what: string) => console.error(`[web-push] ${what}`);

  const guard = (fn: () => void) => {
    try {
      fn();
    } catch {
      log("a delivery hand-off failed");
    }
  };

  const devicesOf = (userId: string) =>
    deps.paused?.(userId) ? [] : deps.store.list(userId);

  const subject = () => {
    const origin = deps.officeOrigin();
    return origin.startsWith("https://") ? origin : FALLBACK_SUBJECT;
  };

  const sendTo = async (
    device: PushDeviceRecord,
    payload: Uint8Array<ArrayBuffer>,
    tag: string | undefined,
  ): Promise<TryResult> => {
    const relay = isPushRelay(device.endpoint);
    let res: Response;
    try {
      const keys = await deps.store.vapid();
      const body = await encryptPushPayload(payload, device);
      res = await deps.fetch(device.endpoint, {
        method: "POST",
        headers: {
          TTL: String(TTL_SECONDS),
          Urgency: "high",
          "Content-Encoding": "aes128gcm",
          "Content-Type": "application/octet-stream",
          ...(relay && tag !== undefined
            ? { Topic: await pushTopic(device.auth, tag) }
            : {}),
          Authorization: await vapidAuthorization(
            device.endpoint,
            keys,
            relay ? FALLBACK_SUBJECT : subject(),
            deps.now(),
          ),
        },
        body,
        // An endpoint never redirects; following one would send to a host
        // nobody checked.
        redirect: "error",
        signal: AbortSignal.timeout(WEB_PUSH_SEND_TIMEOUT_MS),
      });
    } catch {
      return {
        failure: "unreachable",
        ...(relay ? { againAfterMs: 0 } : {}),
      };
    }
    await discard(res);
    return relay ? relayResult(res) : browserResult(res);
  };

  const track = (work: Promise<void>) => {
    const run: Promise<void> = work
      .catch(() => log("a send failed unexpectedly"))
      .finally(() => inflight.delete(run));
    inflight.add(run);
  };

  const schedule = (fn: () => void, ms: number): Handle => {
    const handle = deps.scheduler.setTimeout(
      fn,
      Math.min(Math.max(0, ms), TIMER_STEP_MAX_MS),
    );
    (handle as { unref?: () => void } | null)?.unref?.();
    return handle;
  };

  // Send to one device and keep its record current: one try for a browser,
  // and for a phone more tries, unless `once`. Resolves when the device took
  // the message or the tries ended; never rejects.
  const deliver = (
    first: PushDeviceRecord,
    message: PushPayload,
    once = false,
  ): Promise<PushDeviceFailure | null> => {
    const { id, userId } = first;
    const relay = isPushRelay(first.endpoint);
    const payload = encodePayload(
      message,
      relay ? RELAY_PAYLOAD_MAX_BYTES : PAYLOAD_MAX_BYTES,
    );
    const { tag } = message;
    const lastTryAt = deps.now() + RETRY_FOR_MS;
    let pause = RETRY_FIRST_MS;
    let timer: Handle = null;
    let failure: PushDeviceFailure | null = "unreachable";
    return new Promise((resolve) => {
      const sending: Sending = {
        userId,
        deviceId: id,
        tag,
        over: false,
        end() {
          sending.over = true;
          sendings.delete(sending);
          if (timer !== null) deps.scheduler.clearTimeout(timer);
          timer = null;
          resolve(failure);
        },
      };

      const attempt = async (device: PushDeviceRecord) => {
        const result = await sendTo(device, payload, tag);
        try {
          if (result.failure !== "gone") {
            if (!sending.over) deps.store.setFailure(id, result.failure);
          } else if (relay) deps.store.end(id);
          else deps.store.drop(id);
        } catch {
          log("cannot record a push result");
        }
        if (result.failure) log(`device ${id}: send failed: ${result.failure}`);
        if (sending.over) return;
        failure = result.failure;
        const wait = Math.max(pause, result.againAfterMs ?? Infinity);
        if (once || deps.now() + wait > lastTryAt) {
          sending.end();
          return;
        }
        pause = Math.min(pause * 2, RETRY_LONGEST_MS);
        timer = schedule(again, wait);
      };

      const run = (device: PushDeviceRecord) =>
        track(
          attempt(device).catch((err) => {
            sending.end();
            throw err;
          }),
        );

      const again = () => {
        timer = null;
        let device: PushDeviceRecord | null = null;
        try {
          device = deps.paused?.(userId) ? null : deps.store.get(id);
        } catch {
          log("cannot read the device of a waiting push");
        }
        // Removed, ended, or another member's by now.
        if (device?.userId === userId) run(device);
        else sending.end();
      };

      if (relay && !once) {
        for (const older of sendings) {
          if (tag !== undefined && older.deviceId === id && older.tag === tag)
            older.end();
        }
        sendings.add(sending);
      }
      run(first);
    });
  };

  const sendPage = (entry: PageItem, kind: MessageKind) =>
    guard(() => {
      const userId = entry.targetUserId;
      // A gone member has no settings; a page ignores the room filter.
      if (deps.notifRooms(userId) === null) return;
      const devices = devicesOf(userId);
      if (devices.length === 0) return;
      const payload = buildPagePayload(entry, kind, {
        t: deps.translator(userId),
        roomName: entry.roomId === null ? null : deps.roomName(entry.roomId),
      });
      for (const d of devices) void deliver(d, payload);
    });

  const turnEndOn = (userId: string, roomId: string): boolean => {
    try {
      return deps.pushRooms(userId)?.includes(roomId) === true;
    } catch {
      log("cannot read the turn-end setting");
      return false;
    }
  };

  const sendTurnEnd = (
    userId: string,
    agent: { id: string; name: string },
    roomId: string,
  ) =>
    guard(() => {
      const devices = devicesOf(userId);
      if (devices.length === 0) return;
      const payload = {
        title: deps.translator(userId)("push.turnEnd.title", {
          agent: agent.name,
        }),
        body: deps.roomName(roomId) ?? "",
        tag: `turn-end:${agent.id}`,
        url: "/",
        renotify: true,
      };
      for (const d of devices) void deliver(d, payload);
    });

  const clearTimer = (pageId: string) => {
    if (!timers.has(pageId)) return;
    deps.scheduler.clearTimeout(timers.get(pageId));
    timers.delete(pageId);
  };

  const repeatMinutes = (userId: string): number | null => {
    try {
      return deps.repeatMinutes(userId);
    } catch {
      log("cannot read the repeat interval");
      return null;
    }
  };

  // Arm the next repeat of an open page, one interval after `from`.
  const arm = (entry: PageItem, from: number) => {
    clearTimer(entry.id);
    lastPushAt.set(entry.id, from);
    if (stopped || entry.state !== "open") return;
    const minutes = repeatMinutes(entry.targetUserId);
    if (minutes === null) return;
    const due = from + minutes * 60_000;
    const fire = () => {
      timers.delete(entry.id);
      if (deps.now() < due) {
        timers.set(entry.id, schedule(fire, due - deps.now()));
        return;
      }
      guard(() => {
        const current = deps.pages.get(entry.id);
        if (!current || current.state !== "open") {
          lastPushAt.delete(entry.id);
          return;
        }
        sendPage(current, "repeat");
        arm(current, deps.now());
      });
    };
    timers.set(entry.id, schedule(fire, due - deps.now()));
  };

  return {
    onRaised(entry, kind) {
      guard(() => {
        if (stopped || kind !== "created") return;
        sendPage(entry, "page");
        arm(entry, deps.now());
      });
    },

    onDirectMessage(message) {
      guard(() => {
        if (stopped) return;
        const payload = {
          title: message.title,
          body: message.preview,
          tag: `dm:${message.senderId}`,
          url: `/chats/${encodeURIComponent(message.senderId)}`,
          renotify: true,
        };
        for (const d of devicesOf(message.recipientId))
          void deliver(d, payload);
      });
    },

    async sendRing(userId, payload) {
      if (stopped) return false;
      const devices = devicesOf(userId);
      if (devices.length === 0) return false;
      // Not one failed try but the end of them all: a ring that failed goes out
      // again later (server/ask-rings.ts), and the first one could still come.
      return new Promise((resolve, reject) => {
        const sends = devices.map(async (d) => {
          if ((await deliver(d, payload)) === null) resolve(true);
        });
        Promise.all(sends).then(() => resolve(false), reject);
      });
    },

    onTurnEnd(agent) {
      guard(() => {
        const roomId = agent.roomId;
        if (stopped || roomId === null) return;
        if (deps.isLobby(roomId)) return;
        const audience = deps.roomAudience(roomId);
        for (const userId of agent.memberIds) {
          if (!audience.includes(userId) || !turnEndOn(userId, roomId))
            continue;
          sendTurnEnd(userId, agent, roomId);
        }
      });
    },

    onTransitioned(entry, to) {
      guard(() => {
        clearTimer(entry.id);
        lastPushAt.delete(entry.id);
        for (const s of sendings) {
          if (s.userId === entry.targetUserId && s.tag === entry.id) s.end();
        }
        if (!stopped && to === "resolved") sendPage(entry, "resolved");
      });
    },

    start() {
      guard(() => {
        const at = deps.now();
        for (const entry of deps.pages.list()) {
          if (entry.state === "open") arm(entry, at);
        }
      });
    },

    rescheduleMember(userId) {
      guard(() => {
        for (const entry of deps.pages.list()) {
          if (entry.state !== "open" || entry.targetUserId !== userId) continue;
          arm(entry, lastPushAt.get(entry.id) ?? deps.now());
        }
      });
    },

    async sendTest(userId, deviceId) {
      const device = deps.store.get(deviceId);
      if (!device || device.userId !== userId || deps.paused?.(userId))
        return null;
      if (stopped) return { delivered: false, failure: "unreachable" };
      const payload = {
        title: deps.translator(userId)("push.test"),
        body: "",
        url: "/",
        renotify: true,
      };
      // The member waits for the answer.
      const failure = await deliver(device, payload, true);
      return failure ? { delivered: false, failure } : { delivered: true };
    },

    async flush() {
      while (inflight.size > 0) await Promise.all([...inflight]);
    },

    stop() {
      stopped = true;
      for (const id of [...timers.keys()]) clearTimer(id);
      for (const s of sendings) s.end();
      lastPushAt.clear();
    },
  };
}
