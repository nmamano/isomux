// The counters against floods. In memory only, and each one goes when it is full again,
// so after 10 minutes at most.
import { createHmac, randomBytes } from "node:crypto";
import { isIPv4, isIPv6 } from "node:net";

/** More than this at once: the one used longest ago goes, so a flood stops nobody else. */
const MOST = 50_000;

/** The names of the counters: no address of a phone or a server stands in memory. */
export function makeNamer(): (value: string) => string {
  const random = randomBytes(32);
  return (value) =>
    createHmac("sha256", random).update(value).digest("base64").slice(0, 22);
}

/** Who asks: an IPv4 address, or the /64 of an IPv6 address. Null: no address. */
export function networkOf(ip: string): string | null {
  const mapped = /^::ffff:([0-9.]+)$/i.exec(ip)?.[1] ?? ip;
  if (isIPv4(mapped)) return mapped;
  if (!isIPv6(ip) || ip.includes("%")) return null;
  // The URL parser writes each address in one way.
  const [head, tail] = new URL(`http://[${ip}]`).hostname
    .slice(1, -1)
    .split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const zeros = Array<string>(Math.max(0, 8 - front.length - back.length)).fill(
    "0",
  );
  return [...front, ...zeros, ...back].slice(0, 4).join(":");
}

class Counters<T> {
  // By last use, the oldest first.
  readonly #all = new Map<string, T>();
  constructor(readonly isOver: (one: T, now: number) => boolean) {}
  get size() {
    return this.#all.size;
  }
  get(name: string, now: number): T | undefined {
    const one = this.#all.get(name);
    return one === undefined || this.isOver(one, now) ? undefined : one;
  }
  set(name: string, one: T) {
    this.#all.delete(name);
    if (this.#all.size >= MOST)
      this.#all.delete(this.#all.keys().next().value!);
    this.#all.set(name, one);
  }
  sweep(now: number) {
    for (const [name, one] of this.#all)
      if (this.isOver(one, now)) this.#all.delete(name);
  }
}

/** `burst` at once, then one more every `every` ms. */
export class Bucket {
  /** When each bucket is full again. */
  readonly #full = new Counters<number>((full, now) => full <= now);
  constructor(
    readonly burst: number,
    readonly every: number,
  ) {}
  get size() {
    return this.#full.size;
  }
  /** 0: take it. Else the ms to wait. */
  take(name: string, now: number): number {
    const full = this.#full.get(name, now) ?? now;
    const wait = full - now - (this.burst - 1) * this.every;
    if (wait > 0) return wait;
    this.#full.set(name, full + this.every);
    return 0;
  }
  sweep(now: number) {
    this.#full.sweep(now);
  }
}

/** After `most` marks in `time` ms: closed until that time is over. */
export class Strikes {
  readonly #all;
  constructor(
    readonly most: number,
    readonly time: number,
  ) {
    this.#all = new Counters<{ count: number; until: number }>(
      ({ until }, now) => until <= now,
    );
  }
  get size() {
    return this.#all.size;
  }
  /** How many more it takes until it closes. */
  left(name: string, now: number): number {
    return Math.max(0, this.most - (this.#all.get(name, now)?.count ?? 0));
  }
  /** 0: open. Else the ms to wait. */
  wait(name: string, now: number): number {
    const one = this.#all.get(name, now);
    return one && one.count >= this.most ? one.until - now : 0;
  }
  mark(name: string, now: number) {
    const one = this.#all.get(name, now);
    this.#all.set(name, {
      count: (one?.count ?? 0) + 1,
      until: one?.until ?? now + this.time,
    });
  }
  sweep(now: number) {
    this.#all.sweep(now);
  }
}

/** Only some at the same time for each name. The others wait for a place. */
export class Places {
  readonly #all = new Map<string, { taken: number; line: (() => void)[] }>();
  constructor(
    /** How many places there are now, at least one. */
    readonly room: (name: string) => number,
    readonly time: number,
  ) {}
  get size() {
    return this.#all.size;
  }
  /** False: no place in that time. After true comes leave(). */
  async enter(name: string): Promise<boolean> {
    const one = this.#all.get(name) ?? { taken: 0, line: [] };
    this.#all.set(name, one);
    if (one.taken < this.room(name)) {
      one.taken++;
      return true;
    }
    return new Promise((done) => {
      const come = () => {
        clearTimeout(timer);
        one.taken++;
        done(true);
      };
      const timer = setTimeout(() => {
        one.line = one.line.filter((next) => next !== come);
        done(false);
      }, this.time);
      one.line.push(come);
    });
  }
  leave(name: string) {
    const one = this.#all.get(name)!;
    one.taken--;
    while (one.line.length > 0 && one.taken < this.room(name))
      one.line.shift()!();
    if (one.taken === 0) this.#all.delete(name);
  }
}
