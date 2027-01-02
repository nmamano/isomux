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
// turn-end sound (shared/turn-end.ts). Not for the lobby: any member or guest
// talks to the receptionist, and a push reaches every phone. One tag per
// agent, so the next turn end of that agent replaces the last one. None while
// the member uses that chat or is in a call with the agent. With answerRings
// "once" an answer waits while they use any page of the office, and rings
// later when they do nothing there after it. After a ring none of any agent
// until they use the office (internal-docs/notifications-design.md).
//
// A permission wait is no turn end (server/turn-end-watch.ts).
//
// Rings (sendRing): an ask or a permission wait. server/ask-rings.ts decides
// which rings and when.
//
// 1:1 chat messages (onDirectMessage): every device of the recipient, with no
// room gate and no repeat, one tag per sender. With messageRings "once" a ring
// silences that sender's next ones until the recipient uses the chat. The
// caller skips a recipient whose pack has no 1:1 chats, and an iPhone's
// question asks the same rule again (mayGet).
//
// A push service that answers 401, 403, 404 or 410 refuses or no longer
// knows the subscription, so the device is removed. Not for a 404 or 410 in
// its first 10 minutes: Google can answer a new subscription so for some
// seconds (seen with Chrome and on Android, 2026-12-31). A test then tries
// again; other messages are lost. Any other failure stays on the device record for
// the settings list. Log lines are fixed text: an error may quote the
// endpoint.
//
// An iPhone with our app gets the same items another way: the phone asks for
// them (deps.phones, server/phone-notifications.ts).
//
// LEAF: the stores, the settings, the translator, fetch, the clock and the
// timers are injected.

import type {
  AnswerRingMode,
  MessageRingMode,
  PushDeviceFailure,
  PushTestRes,
} from "../shared/contract-shapes.ts";
import type { Translator } from "../shared/i18n/translate.ts";
import {
  sourceFooter,
  type PageItem,
  type PageItemSource,
} from "./page-items.ts";
import type {
  PhoneItem,
  PhoneNotificationsService,
} from "./phone-notifications.ts";
import type { ChatInView } from "./presence.ts";
import type { PushDeviceRecord, WebPushStore } from "./web-push-store.ts";
import { ASK_RING_QUIET_MS } from "./ask-rings.ts";
import { PAGE_PING_MS, SEEN_ACTIVE_MS } from "../shared/member-input.ts";
import { encryptPushPayload, vapidAuthorization } from "./web-push-crypto.ts";

const WEB_PUSH_SEND_TIMEOUT_MS = 10_000;
// How long a push service may not know a new device.
export const NEW_DEVICE_MS = 10 * 60_000;
// The waits of a test between its tries. With the sends they stay below the
// server's idle limit.
export const TEST_WAITS_MS = [5_000, 10_000, 20_000] as const;
// How long a push service keeps a message for a device that is offline.
const TTL_SECONDS = 24 * 60 * 60;
// From the member's last input to the ring of an answer that waits: they are no
// longer at the office, and a page that still shows had the time to tell of a
// newer input, with 5 seconds for a slow ping.
const ANSWER_WAIT_MS = SEEN_ACTIVE_MS + PAGE_PING_MS + 5_000;
// The payload must fit one 4096-byte record (server/web-push-crypto.ts).
const PAYLOAD_MAX_BYTES = 3000;
// setTimeout overflows above 2^31-1 ms; a longer wait re-arms in steps.
const TIMER_STEP_MAX_MS = 24 * 60 * 60_000;
// The VAPID contact when the office origin is not https.
const FALLBACK_SUBJECT = "https://github.com/nmamano/isomux";

type Handle = unknown;

export interface WebPushDeliveryDeps {
  store: WebPushStore;
  phones: Pick<PhoneNotificationsService, "add" | "test" | "flush" | "stop">;
  // Whether the item of a ring is still open and unseen.
  ringWaits: (userId: string, tag: string) => boolean;
  // Every page and every recipient of a paged ask (server/page-items.ts).
  pages: Pick<PageItemSource, "list" | "get">;
  // Minutes between repeats of an open page, or null for never. May throw.
  repeatMinutes: (userId: string) => number | null;
  // The rooms whose turn ends push to the member, or null when the member
  // is gone. May throw.
  pushRooms: (userId: string) => readonly string[] | null;
  // The member's ring settings (server/pager-settings.ts). May throw.
  pagesRing: (userId: string) => boolean;
  answerRings: (userId: string) => AnswerRingMode;
  messageRings: (userId: string) => MessageRingMode;
  // Where the member is (server/presence.ts).
  atOffice: (userId: string, now: number) => boolean;
  inChat: (userId: string, chat: ChatInView, now: number) => boolean;
  inCall: (userId: string, agentId: string, now: number) => boolean;
  lastUse: (userId: string) => number | null;
  lastChatUse: (userId: string, memberId: string) => number | null;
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
    // Whether the recipient may still get it. An iPhone asks up to a day later.
    mayGet: () => boolean;
  }): void;
  // A ring (server/ask-rings.ts). True when a device accepted it.
  sendRing(userId: string, payload: PushPayload): Promise<boolean>;
  start(): void;
  // The member changed their repeat interval: re-arm their open pages.
  rescheduleMember(userId: string): void;
  // Null when the member has no device with this id.
  sendTest(userId: string, deviceId: string): Promise<PushTestRes | null>;
  // Resolves when every send started so far has ended (tests).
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

// An answer that came while the member was at the office.
interface WaitingAnswer {
  agent: { id: string; name: string };
  roomId: string;
  at: number;
}

type MessageKind = "page" | "repeat" | "resolved";

// "not known yet": the push service does not know a new device. The record
// and the answer of a test say "unreachable".
type SendFailure = PushDeviceFailure | "not known yet";

// One member's subscription. Another member can sign in on the same browser.
const same = (a: PushDeviceRecord, b: PushDeviceRecord) =>
  a.id === b.id &&
  a.userId === b.userId &&
  a.p256dh === b.p256dh &&
  a.auth === b.auth;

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
export function encodePayload(p: PushPayload): Uint8Array<ArrayBuffer> {
  let next = p;
  for (;;) {
    const bytes = encoder.encode(JSON.stringify(next));
    if (bytes.length <= PAYLOAD_MAX_BYTES) return bytes;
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
  const inflight = new Set<Promise<unknown>>();
  // The waits of the tests: each timer with the end of its wait.
  const waits = new Map<Handle, () => void>();
  // By member, with "once": the answers that wait, the oldest first. In memory:
  // a restart loses them.
  const waiting = new Map<
    string,
    { timer: Handle; answers: WaitingAnswer[] }
  >();
  let stopped = false;

  const log = (what: string) => console.error(`[web-push] ${what}`);

  const guard = (fn: () => void) => {
    try {
      fn();
    } catch {
      log("a delivery hand-off failed");
    }
  };

  // A setting that cannot be read counts as the default.
  const settingOr = <T>(
    read: (userId: string) => T,
    userId: string,
    fallback: T,
  ): T => {
    try {
      return read(userId);
    } catch {
      log("cannot read what rings");
      return fallback;
    }
  };
  const pagesOn = (userId: string) => settingOr(deps.pagesRing, userId, true);
  const messagesOf = (userId: string) =>
    settingOr(deps.messageRings, userId, "every");

  // Each ring of "once" that still silences the next ones, by member, or by
  // member and sender.
  const firstRings = new Map<string, number>();

  // Whether the first ring of `key` still holds the next one back: until the
  // member uses what it was about, for ASK_RING_QUIET_MS at most.
  const held = (key: string, usedAt: number | null, now: number): boolean => {
    const rangAt = firstRings.get(key);
    return (
      rangAt !== undefined &&
      (usedAt === null || usedAt <= rangAt) &&
      now - rangAt < ASK_RING_QUIET_MS
    );
  };

  // Noted before the send, so of many at the same moment one rings.
  const sendFirst = async (
    key: string,
    now: number,
    send: () => Promise<boolean>,
  ) => {
    firstRings.set(key, now);
    let accepted = false;
    try {
      accepted = await send();
    } finally {
      if (!accepted && firstRings.get(key) === now) firstRings.delete(key);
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
  ): Promise<SendFailure | null> => {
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
          Authorization: await vapidAuthorization(
            device.endpoint,
            keys,
            subject(),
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
      return "unreachable";
    }
    await discard(res);
    if (res.ok) return null;
    if ([404, 410].includes(res.status)) {
      const isNew = deps.now() - device.createdAt < NEW_DEVICE_MS;
      return isNew ? "not known yet" : "gone";
    }
    if ([401, 403].includes(res.status)) return "gone";
    return res.status >= 500 ? "unreachable" : "rejected";
  };

  // Send to one device and keep its record current, unless it changed during
  // the send.
  const deliver = async (
    device: PushDeviceRecord,
    payload: Uint8Array<ArrayBuffer>,
  ): Promise<SendFailure | null> => {
    const failure = await sendTo(device, payload);
    try {
      const now = deps.store.get(device.id);
      if (now && same(now, device)) {
        if (failure === "gone") deps.store.drop(device.id);
        else
          deps.store.setFailure(
            device.id,
            failure === "not known yet" ? "unreachable" : failure,
          );
      }
    } catch {
      log("cannot record a push result");
    }
    if (failure) log(`device ${device.id}: send failed: ${failure}`);
    return failure;
  };

  // To every device and phone of the member. True when one took it.
  const sendToAll = async (
    userId: string,
    make: () => PushPayload,
    item: Omit<PhoneItem, "payload">,
  ): Promise<boolean> => {
    if (deps.paused?.(userId)) return false;
    const devices = deps.store.list(userId);
    if (devices.length === 0 && deps.store.phones(userId).length === 0)
      return false;
    const payload = make();
    let kept = false;
    try {
      kept = deps.phones.add(userId, { payload, ...item });
    } catch {
      log("cannot keep an item for the phones");
    }
    const bytes = encodePayload(payload);
    const results = await Promise.all(devices.map((d) => deliver(d, bytes)));
    return kept || results.includes(null);
  };

  const sendPage = async (entry: PageItem, kind: MessageKind) => {
    const userId = entry.targetUserId;
    // A gone member has no settings; a page ignores the room filter.
    if (deps.notifRooms(userId) === null || !pagesOn(userId)) return;
    await sendToAll(
      userId,
      () =>
        buildPagePayload(entry, kind, {
          t: deps.translator(userId),
          roomName: entry.roomId === null ? null : deps.roomName(entry.roomId),
        }),
      kind === "resolved"
        ? // Built for a recipient who saw the ask at its end.
          { waits: () => pagesOn(userId), isEnd: true }
        : {
            waits: () =>
              pagesOn(userId) && deps.pages.get(entry.id)?.state === "open",
            isUrgent: true,
          },
    );
  };

  const track = (work: Promise<unknown>) => {
    const run: Promise<unknown> = work
      .catch(() => log("a send failed unexpectedly"))
      .finally(() => inflight.delete(run));
    inflight.add(run);
  };

  const send = (entry: PageItem, kind: MessageKind) => {
    track(sendPage(entry, kind));
  };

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
    sendToAll(
      userId,
      () => ({
        title: deps.translator(userId)("push.turnEnd.title", {
          agent: agent.name,
        }),
        body: deps.roomName(roomId) ?? "",
        tag: `turn-end:${agent.id}`,
        url: "/",
        renotify: true,
      }),
      {
        waits: () =>
          deps.roomAudience(roomId).includes(userId) &&
          turnEndOn(userId, roomId),
      },
    );

  const clearTimer = (pageId: string) => {
    if (!timers.has(pageId)) return;
    deps.scheduler.clearTimeout(timers.get(pageId));
    timers.delete(pageId);
  };

  const schedule = (fn: () => void, ms: number): Handle => {
    const handle = deps.scheduler.setTimeout(
      fn,
      Math.min(Math.max(0, ms), TIMER_STEP_MAX_MS),
    );
    (handle as { unref?: () => void } | null)?.unref?.();
    return handle;
  };

  // Ends early at stop().
  const wait = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const handle = schedule(() => {
        waits.delete(handle);
        resolve();
      }, ms);
      waits.set(handle, resolve);
    });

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
    // The switch back to on arms it again.
    if (!pagesOn(entry.targetUserId)) return;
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
        send(current, "repeat");
        arm(current, deps.now());
      });
    };
    timers.set(entry.id, schedule(fire, due - deps.now()));
  };

  const ringAnswer = (
    userId: string,
    { agent, roomId }: Pick<WaitingAnswer, "agent" | "roomId">,
    now: number,
  ) => track(sendFirst(userId, now, () => sendTurnEnd(userId, agent, roomId)));

  // When the member's answers may ring, if no newer input comes.
  const waitEnd = (userId: string, answers: readonly WaitingAnswer[]) =>
    (deps.lastUse(userId) ?? answers[answers.length - 1].at) + ANSWER_WAIT_MS;

  const waitWith = (userId: string, answers: WaitingAnswer[]) => {
    const timer = schedule(
      () => {
        waiting.delete(userId);
        guard(() => endWait(userId, answers));
      },
      waitEnd(userId, answers) - deps.now(),
    );
    waiting.set(userId, { timer, answers });
  };

  // answerRings is not read again: with each of its values an answer rings,
  // and Off is the room's push level.
  const endWait = (userId: string, all: readonly WaitingAnswer[]) => {
    const now = deps.now();
    const usedAt = deps.lastUse(userId);
    // An input after an answer: the member was back.
    const answers = all.filter(({ at }) => usedAt === null || usedAt <= at);
    if (answers.length === 0) return;
    // An input from before the answer, told after it.
    if (now < waitEnd(userId, answers)) {
      waitWith(userId, answers);
      return;
    }
    // Another answer rang meanwhile.
    if (held(userId, usedAt, now)) return;
    const newest = answers.findLast(
      ({ roomId }) =>
        deps.roomAudience(roomId).includes(userId) && turnEndOn(userId, roomId),
    );
    if (newest) ringAnswer(userId, newest, now);
  };

  return {
    onRaised(entry, kind) {
      guard(() => {
        if (stopped || kind !== "created") return;
        send(entry, "page");
        arm(entry, deps.now());
      });
    },

    onDirectMessage(message) {
      guard(() => {
        if (stopped) return;
        const { recipientId, senderId } = message;
        const mode = messagesOf(recipientId);
        if (mode === "off") return;
        const send = () =>
          sendToAll(
            recipientId,
            () => ({
              title: message.title,
              body: message.preview,
              tag: `dm:${senderId}`,
              url: `/chats/${encodeURIComponent(senderId)}`,
              renotify: true,
            }),
            {
              waits: () =>
                message.mayGet() && messagesOf(recipientId) !== "off",
            },
          );
        if (mode === "every") {
          track(send());
          return;
        }
        const now = deps.now();
        const key = `${recipientId}\0${senderId}`;
        if (
          deps.inChat(recipientId, { memberId: senderId }, now) ||
          held(key, deps.lastChatUse(recipientId, senderId), now)
        )
          return;
        track(sendFirst(key, now, send));
      });
    },

    async sendRing(userId, payload) {
      if (stopped) return false;
      const { tag = "" } = payload;
      return sendToAll(userId, () => payload, {
        waits: () => deps.ringWaits(userId, tag),
        isUrgent: true,
      });
    },

    onTurnEnd(agent) {
      guard(() => {
        const roomId = agent.roomId;
        if (stopped || roomId === null) return;
        if (deps.isLobby(roomId)) return;
        const audience = deps.roomAudience(roomId);
        const now = deps.now();
        for (const userId of agent.memberIds) {
          if (!audience.includes(userId) || !turnEndOn(userId, roomId))
            continue;
          if (settingOr(deps.answerRings, userId, "every") === "every") {
            if (!deps.inChat(userId, { agentId: agent.id }, now))
              track(sendTurnEnd(userId, agent, roomId));
            continue;
          }
          // In a call the member hears the answer.
          if (
            deps.inCall(userId, agent.id, now) ||
            held(userId, deps.lastUse(userId), now)
          )
            continue;
          if (!deps.atOffice(userId, now)) {
            ringAnswer(userId, { agent, roomId }, now);
            continue;
          }
          const answer = { agent, roomId, at: now };
          const open = waiting.get(userId);
          if (open) open.answers.push(answer);
          else waitWith(userId, [answer]);
        }
      });
    },

    onTransitioned(entry, to) {
      guard(() => {
        clearTimer(entry.id);
        lastPushAt.delete(entry.id);
        if (!stopped && to === "resolved") send(entry, "resolved");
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
      if (deps.paused?.(userId)) return null;
      const test: PushPayload = {
        title: deps.translator(userId)("push.test"),
        body: "",
        url: "/",
        renotify: true,
      };
      const device = deps.store.get(deviceId);
      if (!device) return deps.phones.test(userId, deviceId, test);
      if (device.userId !== userId) return null;
      if (stopped) return { delivered: false, failure: "unreachable" };
      const payload = encodePayload(test);
      for (let tries = 0; ; tries++) {
        const failure = await deliver(device, payload);
        if (!failure) return { delivered: true };
        if (failure !== "not known yet") return { delivered: false, failure };
        if (stopped || tries === TEST_WAITS_MS.length) break;
        await wait(TEST_WAITS_MS[tries]);
        if (stopped) break;
        if (!devicesOf(userId).some((d) => same(d, device))) return null;
      }
      return { delivered: false, failure: "unreachable" };
    },

    async flush() {
      while (inflight.size > 0) await Promise.all([...inflight]);
      await deps.phones.flush();
    },

    stop() {
      stopped = true;
      deps.phones.stop();
      for (const id of [...timers.keys()]) clearTimer(id);
      for (const [handle, end] of waits) {
        deps.scheduler.clearTimeout(handle);
        end();
      }
      waits.clear();
      for (const { timer } of waiting.values())
        deps.scheduler.clearTimeout(timer);
      waiting.clear();
      lastPushAt.clear();
    },
  };
}
