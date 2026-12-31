// The one route: an office asks to wake one phone. README.md has the whole contract.
import { openAddress, type AddressKey } from "./address.ts";
import type { Answer } from "./apple.ts";
import { Bucket, makeNamer, networkOf, Places, Strikes } from "./limits.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;

export const PATH = "/v1/wake";
/** An office believes an answer only with this header: a page in between has none. */
export const HEADER = "isomux-wake";
export const MOST_BYTES = 1024;
/** The app says 35. One more, for a clock that is ahead. */
export const MOST_DAYS = 36;

const TOTALS = { taken: 0, limited: 0, dead: 0, bad: 0, errors: 0 };
export type Totals = typeof TOTALS;

export interface WakeSettings {
  keys: ReadonlyMap<string, AddressKey>;
  push: (phone: string) => Promise<Answer>;
  now?: () => number;
  /** How long a request may wait for its place. */
  placeTime?: number;
  onError?: (reason: string) => void;
}

export class Wake {
  readonly #its: WakeSettings;
  readonly #now: () => number;
  readonly #name = makeNamer();
  readonly #addresses = new Bucket(3, 2 * MINUTE);
  readonly #networks = new Bucket(60, SECOND);
  readonly #strikes = new Strikes(5, 10 * MINUTE);
  // A strike counts only after Apple's answer. So a network never has more pushes on
  // their way than it may still have strikes.
  readonly #places: Places;
  readonly totals: Totals = { ...TOTALS };

  constructor(settings: WakeSettings) {
    this.#its = settings;
    this.#now = settings.now ?? Date.now;
    this.#places = new Places(
      (asker) => Math.max(1, this.#strikes.left(asker, this.#now())),
      settings.placeTime ?? 10 * SECOND,
    );
  }

  /** How many counters there are. */
  get counters() {
    return this.#addresses.size + this.#networks.size + this.#strikes.size;
  }

  /** Forgets each counter whose time is over. Once a minute. */
  sweep() {
    const now = this.#now();
    for (const all of [this.#addresses, this.#networks, this.#strikes])
      all.sweep(now);
  }

  async fetch(req: Request): Promise<Response> {
    if (req.method !== "POST" || new URL(req.url).pathname !== PATH)
      return new Response(null, { status: 404 });
    // The proxy writes who asks at the end.
    const network = networkOf(
      req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() ?? "",
    );
    if (!network) {
      this.totals.errors++;
      this.#its.onError?.("NoClientAddress");
      return later(503, MINUTE);
    }
    const asker = this.#name(network);
    const wait =
      this.#networks.take(asker, this.#now()) ||
      this.#strikes.wait(asker, this.#now());
    if (wait) return this.#limited(wait);

    const text = await req.text();
    const address =
      text.length <= MOST_BYTES ? openAddress(text, this.#its.keys) : null;
    const daysLeft = address && address.lastDay - Math.floor(this.#now() / DAY);
    if (daysLeft === null || daysLeft < 0 || daysLeft > MOST_DAYS)
      return this.#bad();
    const full = this.#addresses.take(this.#name(text), this.#now());
    if (full) return this.#limited(full);

    if (!(await this.#places.enter(asker))) return this.#limited(MINUTE);
    let answer: Answer;
    try {
      const closed = this.#strikes.wait(asker, this.#now());
      if (closed) return this.#limited(closed);
      answer = await this.#its.push(address!.phone);
      if (answer.is === "bad") this.#strikes.mark(asker, this.#now());
    } finally {
      this.#places.leave(asker);
    }
    switch (answer.is) {
      case "taken":
        this.totals.taken++;
        return new Response(null, {
          status: 202,
          headers: { [HEADER]: "taken" },
        });
      case "dead":
        this.totals.dead++;
        return new Response(null, {
          status: 410,
          headers: { [HEADER]: "dead" },
        });
      case "bad":
        return this.#bad();
      case "later":
        this.totals.errors++;
        return later(503, answer.seconds * SECOND);
    }
  }

  #bad() {
    this.totals.bad++;
    return new Response(null, { status: 400, headers: { [HEADER]: "bad" } });
  }

  #limited(wait: number) {
    this.totals.limited++;
    return later(429, wait);
  }
}

export const later = (status: 429 | 503, wait: number) =>
  new Response(null, {
    status,
    headers: {
      [HEADER]: "later",
      "retry-after": String(Math.ceil(wait / SECOND)),
    },
  });
