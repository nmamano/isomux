// Notifications for the iPhone app. The office keeps each item, asks our
// server to wake the phone, and the phone then asks this office what is new
// (server/phone-news.ts). Our server gets a sealed address of the phone and
// nothing of the item (wake-server/README.md).
//
// The items are in memory: a restart loses them as notifications, and they stay
// in the office. An item waits until the phone says that it has it. Each one
// carries a question: does it still wait, and may this member see it. It is
// asked again at each question of the phone, up to 30 days later.
//
// LEAF: the store, fetch, the clock and the timers are injected.

import { randomBytes } from "node:crypto";
import type {
  PhoneNewsItem,
  PhoneNewsRes,
  PushTestRes,
} from "../shared/contract-shapes.ts";
import type { PushPayload } from "./web-push-delivery.ts";
import type { PhoneRecord, WebPushStore } from "./web-push-store.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const WAKE_URL = "https://push.isomux.com/v1/wake";
// Every office sends the same, so our server cannot tell them apart by it.
const USER_AGENT = "isomux";
// That server takes up to 25 seconds: a place in its line, then Apple.
const WAKE_TIMEOUT_MS = 40_000;
// The most often that an office wakes one phone.
const WAKE_PAUSE_MS = MINUTE;
// From one wake-up to the next while an item waits, then the last again.
const AGAIN_MS = [MINUTE, 10 * MINUTE, HOUR, 6 * HOUR] as const;
// How long an item keeps its text, and then its id.
const TEXT_MS = 24 * HOUR;
const COUNT_MS = 30 * 24 * HOUR;
const TEXTS_MAX = 20;
const COUNTED_MAX = 500;
const SHOWN_MAX = 50;
const GIVEN_MAX = 100;
const TITLE_MAX = 200;
const BODY_MAX = 1000;

type Handle = unknown;

export interface PhoneNotificationsDeps {
  store: Pick<
    WebPushStore,
    "phones" | "phone" | "dropPhones" | "dropPhoneAddress" | "setPhoneFailure"
  >;
  // Whether the session of this phone ended for good.
  isOver: (phone: PhoneRecord) => boolean;
  // Whether it gets nothing just now: company sign-in paused the member.
  isHeld: (phone: PhoneRecord) => boolean;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  now: () => number;
  scheduler: {
    setTimeout(fn: () => void, ms: number): Handle;
    clearTimeout(handle: Handle): void;
  };
}

export interface PhoneItem {
  payload: PushPayload;
  // Whether it still waits for the member, who may still see it. When it
  // throws, the item stays for the next question.
  waits: () => boolean;
  // A page or a ring: it keeps its text longest.
  isUrgent?: boolean;
  // It only says that the item with its tag is over.
  isEnd?: boolean;
}

export interface PhoneNotificationsService {
  // Keeps the item for each phone of the member and wakes them. False when
  // the member has no phone.
  add(userId: string, item: PhoneItem): boolean;
  // The phone asks. have: the ids that it showed or counted. last: it only
  // says what it has.
  news(phoneId: string, have: readonly string[], last: boolean): PhoneNewsRes;
  // Null when the member has no phone with this id.
  test(
    userId: string,
    phoneId: string,
    payload: PushPayload,
  ): Promise<PushTestRes | null>;
  // Resolves when every wake-up started so far has ended (tests).
  flush(): Promise<void>;
  stop(): void;
}

interface Kept {
  id: string;
  // A newer item has a higher one.
  n: number;
  tag: string;
  at: number;
  // Null: the phone only counts it.
  text: Pick<PhoneNewsItem, "title" | "body" | "url" | "sound"> | null;
  waits: () => boolean;
  isUrgent: boolean;
}

type Line = Pick<Kept, "n" | "tag" | "waits">;

interface Box {
  // The phone's row can go to another member. The box does not.
  userId: string;
  // By age, the oldest first.
  kept: Kept[];
  // What the phone got with its text, by id. When it says that it has one, the
  // item can have changed already.
  given: Map<string, Line>;
  // The lines that the phone showed, by tag.
  shown: Map<string, Line>;
  // Null when none runs.
  timer: Handle;
  // When the timer ends.
  due: number;
  lastWakeAt: number;
  // Our server said "later".
  notBefore: number;
  again: number;
}

type WakeAnswer =
  { is: "taken" | "dead" | "refused" } | { is: "later"; ms: number };

const clip = (text: string, max: number) => {
  const points = Array.from(text);
  return points.length <= max ? text : `${points.slice(0, max - 1).join("")}…`;
};

// Null: not known just now.
const still = ({ waits }: Line): boolean | null => {
  try {
    return waits();
  } catch {
    return null;
  }
};

const hasText = (box: Box) => box.kept.some((k) => k.text);

// Takes the oldest entries out.
const trim = (map: Map<string, Line>, max: number) => {
  for (const key of map.keys()) {
    if (map.size <= max) return;
    map.delete(key);
  }
};

export function createPhoneNotifications(
  deps: PhoneNotificationsDeps,
): PhoneNotificationsService {
  const boxes = new Map<string, Box>();
  const inflight = new Set<Promise<unknown>>();
  // An id of before a restart is unknown here, and does nothing.
  const start = randomBytes(6).toString("base64url");
  let count = 0;
  let stopped = false;

  const log = (what: string) => console.error(`[phone-notifications] ${what}`);

  const clear = (box: Box) => {
    if (box.timer !== null) deps.scheduler.clearTimeout(box.timer);
    box.timer = null;
  };

  const boxOf = ({ id, userId }: PhoneRecord): Box => {
    const old = boxes.get(id);
    if (old?.userId === userId) return old;
    if (old) clear(old);
    const box: Box = {
      userId,
      kept: [],
      given: new Map(),
      shown: new Map(),
      timer: null,
      due: 0,
      lastWakeAt: -Infinity,
      notBefore: 0,
      again: 0,
    };
    boxes.set(id, box);
    return box;
  };

  // Phones that the member or a sign-out took away.
  const forgetGone = () => {
    try {
      deps.store.dropPhones(deps.isOver);
    } catch {
      log("cannot forget the phones whose session is over");
    }
    for (const [id, box] of boxes) {
      if (deps.store.phone(id)) continue;
      clear(box);
      boxes.delete(id);
    }
  };

  // Takes the text from the old and from what is too much.
  const tidy = (box: Box) => {
    const now = deps.now();
    box.kept = box.kept.filter((k) => now - k.at < COUNT_MS);
    for (const k of box.kept) if (now - k.at >= TEXT_MS) k.text = null;
    let texts = box.kept.filter((k) => k.text);
    while (texts.length > TEXTS_MAX) {
      const least = texts.find((k) => !k.isUrgent) ?? texts[0];
      least.text = null;
      texts = texts.filter((k) => k !== least);
    }
    let over = box.kept.filter((k) => !k.text).length - COUNTED_MAX;
    if (over > 0) box.kept = box.kept.filter((k) => k.text || over-- <= 0);
  };

  const schedule = (phoneId: string, box: Box, at: number) => {
    clear(box);
    box.due = at;
    box.timer = deps.scheduler.setTimeout(
      () => {
        box.timer = null;
        if (!stopped) track(wake(phoneId));
      },
      Math.max(0, at - deps.now()),
    );
    (box.timer as { unref?: () => void } | null)?.unref?.();
  };

  const askOurServer = async (address: string): Promise<WakeAnswer> => {
    let res: Response;
    try {
      res = await deps.fetch(WAKE_URL, {
        method: "POST",
        headers: { "content-type": "text/plain", "user-agent": USER_AGENT },
        body: address,
        redirect: "error",
        signal: AbortSignal.timeout(WAKE_TIMEOUT_MS),
      });
      await res.body?.cancel();
    } catch {
      return { is: "later", ms: 0 };
    }
    // Without the header, something in between answers.
    const word = res.headers.get("isomux-wake");
    if (res.status === 202 && word === "taken") return { is: "taken" };
    if (res.status === 410 && word === "dead") return { is: "dead" };
    if (res.status === 400 && word === "bad") return { is: "refused" };
    const seconds = word ? Number(res.headers.get("retry-after")) : 0;
    return {
      is: "later",
      ms: seconds > 0 ? Math.min(seconds * 1000, 6 * HOUR) : 0,
    };
  };

  // Asks our server to wake this phone, and notes the answer.
  const wakeNow = async (phone: PhoneRecord, box: Box): Promise<WakeAnswer> => {
    const address = phone.address!;
    box.lastWakeAt = deps.now();
    const answer = await askOurServer(address);
    if (answer.is === "taken") {
      box.notBefore = 0;
    } else {
      if (answer.is === "later") box.notBefore = deps.now() + answer.ms;
      log(`phone ${phone.id}: wake-up not taken: ${answer.is}`);
    }
    try {
      // Only when the app gave no other address meanwhile.
      if (deps.store.phone(phone.id)?.address === address) {
        if (answer.is === "dead") deps.store.dropPhoneAddress(phone.id);
        deps.store.setPhoneFailure(
          phone.id,
          answer.is === "taken"
            ? null
            : answer.is === "refused"
              ? "rejected"
              : "unreachable",
        );
      }
    } catch {
      log("cannot record the answer to a wake-up");
    }
    return answer;
  };

  // The next wake-up while an item waits.
  const wakeAgain = (phoneId: string, box: Box) => {
    // The phone or a new item can have come while our server answered.
    if (stopped || boxes.get(phoneId) !== box || box.timer !== null) return;
    if (!hasText(box)) return;
    const next = AGAIN_MS[Math.min(box.again++, AGAIN_MS.length - 1)];
    schedule(phoneId, box, Math.max(deps.now() + next, box.notBefore));
  };

  const wake = async (phoneId: string) => {
    const box = boxes.get(phoneId);
    const phone = deps.store.phone(phoneId);
    if (!box || !phone?.address || phone.userId !== box.userId) return;
    if (deps.isOver(phone)) return forgetGone();
    tidy(box);
    const waiting = box.kept.filter((k) => k.text).map(still);
    if (waiting.every((waits) => waits === false)) return;
    if (waiting.includes(true) && !deps.isHeld(phone))
      await wakeNow(phone, box);
    wakeAgain(phoneId, box);
  };

  const track = (work: Promise<unknown>) => {
    const run = work
      .catch(() => log("a wake-up failed unexpectedly"))
      .finally(() => inflight.delete(run));
    inflight.add(run);
  };

  const keep = (phone: PhoneRecord, item: PhoneItem): Box => {
    const box = boxOf(phone);
    const { payload } = item;
    const n = ++count;
    const id = `${start}.${n}`;
    const tag = payload.tag ?? id;
    box.kept = box.kept.filter((k) => k.tag !== tag);
    // The end of what the phone never got.
    const lines = [...box.shown.values(), ...box.given.values()];
    if (item.isEnd && !lines.some((line) => line.tag === tag)) return box;
    box.kept.push({
      id,
      n,
      tag,
      at: deps.now(),
      text: {
        title: clip(payload.title, TITLE_MAX),
        body: clip(payload.body, BODY_MAX),
        url: payload.url,
        sound: payload.renotify,
      },
      waits: item.waits,
      isUrgent: item.isUrgent ?? false,
    });
    tidy(box);
    return box;
  };

  return {
    add(userId, item) {
      if (stopped) return false;
      forgetGone();
      const phones = deps.store.phones(userId).filter((p) => !deps.isOver(p));
      for (const phone of phones) {
        const box = keep(phone, item);
        if (!phone.address || !hasText(box)) continue;
        // Nothing says whether the last wake-up reached the phone, so a new item
        // does not wait for the next repeat.
        const at = Math.max(
          deps.now(),
          box.lastWakeAt + WAKE_PAUSE_MS,
          box.notBefore,
        );
        box.again = 0;
        if (box.timer === null || at < box.due) schedule(phone.id, box, at);
      }
      return phones.length > 0;
    },

    news(phoneId, have, last) {
      const answer: PhoneNewsRes = { items: [], more: [], gone: [] };
      const phone = deps.store.phone(phoneId);
      if (!phone) return answer;
      const box = boxOf(phone);
      for (const id of have) {
        const line = box.given.get(id);
        if (!line) continue;
        box.given.delete(id);
        if ((box.shown.get(line.tag)?.n ?? 0) > line.n) continue;
        // The newest at the end.
        box.shown.delete(line.tag);
        box.shown.set(line.tag, line);
      }
      trim(box.shown, SHOWN_MAX);
      const has = new Set(have);
      box.kept = box.kept.filter((k) => !has.has(k.id));
      if (!last) {
        const waits = new Map(box.kept.map((k) => [k, still(k)]));
        box.kept = box.kept.filter((k) => waits.get(k) !== false);
        tidy(box);
        for (const k of box.kept) {
          if (!waits.get(k)) continue;
          const { id, tag, text } = k;
          if (!text) {
            answer.more.push(id);
            continue;
          }
          answer.items.push({ id, tag, ...text });
          box.given.delete(id);
          box.given.set(id, { n: k.n, tag, waits: k.waits });
        }
        trim(box.given, GIVEN_MAX);
        const waiting = new Set(box.kept.map((k) => k.tag));
        for (const line of box.shown.values())
          if (!waiting.has(line.tag) && still(line) === false)
            answer.gone.push(line.tag);
      }
      if (!hasText(box)) {
        clear(box);
        box.again = 0;
      }
      return answer;
    },

    async test(userId, phoneId, payload) {
      forgetGone();
      const phone = deps.store.phone(phoneId);
      if (!phone || phone.userId !== userId) return null;
      if (stopped || !phone.address)
        return { delivered: false, failure: "unreachable" };
      const box = keep(phone, { payload, waits: () => true });
      clear(box);
      box.again = 0;
      const answer = await wakeNow(phone, box);
      wakeAgain(phoneId, box);
      if (answer.is === "taken") return { delivered: true };
      return {
        delivered: false,
        failure: answer.is === "refused" ? "rejected" : "unreachable",
      };
    },

    async flush() {
      while (inflight.size > 0) await Promise.all([...inflight]);
    },

    stop() {
      stopped = true;
      for (const box of boxes.values()) clear(box);
    },
  };
}
