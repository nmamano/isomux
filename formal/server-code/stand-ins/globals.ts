// Names of the host that the models use, as small classes whose whole state the search can read. For plain addresses and answers only.
import { modelClock } from "./clock.ts";
export { webcrypto as crypto } from "./crypto.ts";

const pairsOf = (query: string): [string, string][] =>
  query
    .split("&")
    .filter((part) => part !== "")
    .map((part) => {
      const at = part.indexOf("=");
      return [
        at < 0 ? part : part.slice(0, at),
        at < 0 ? "" : part.slice(at + 1),
      ].map((text) => decodeURIComponent(text.replaceAll("+", " "))) as [
        string,
        string,
      ];
    });

export class URLSearchParams {
  pairs: [string, string][] = [];
  constructor(init?: Record<string, string> | string | URLSearchParams) {
    if (typeof init === "string") this.pairs = pairsOf(init.replace(/^\?/, ""));
    else if (init instanceof URLSearchParams) this.pairs = init.pairs;
    else if (init) this.pairs = Object.entries(init);
  }
  get(name: string) {
    return this.pairs.find(([key]) => key === name)?.[1] ?? null;
  }
  getAll(name: string) {
    return this.pairs.filter(([key]) => key === name).map(([, value]) => value);
  }
  has(name: string) {
    return this.pairs.some(([key]) => key === name);
  }
  set(name: string, value: string) {
    this.pairs = [...this.pairs.filter(([key]) => key !== name), [name, value]];
  }
  toString() {
    return this.pairs
      .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
      .join("&");
  }
}

export class URL {
  protocol = "";
  username = "";
  password = "";
  hostname = "";
  port = "";
  pathname = "/";
  hash = "";
  searchParams: URLSearchParams;
  constructor(text: unknown, base?: unknown) {
    const whole =
      String(text).startsWith("/") && base
        ? new URL(base).origin + String(text)
        : String(text);
    const parts =
      /^(https?|wss?):\/\/([^/:?#]+)(?::(\d+))?(\/[^?#]*)?(?:\?([^#]*))?$/.exec(
        whole,
      );
    if (!parts) throw new TypeError("Invalid URL");
    this.protocol = `${parts[1]}:`;
    this.hostname = parts[2].toLowerCase();
    this.port = parts[3] ?? "";
    this.pathname = parts[4] ?? "/";
    this.searchParams = new URLSearchParams(parts[5] ?? "");
  }
  static parse(text: unknown, base?: unknown) {
    try {
      return new URL(text, base);
    } catch {
      return null;
    }
  }
  get host() {
    return this.hostname + (this.port ? `:${this.port}` : "");
  }
  get origin() {
    return `${this.protocol}//${this.host}`;
  }
  get search() {
    const query = this.searchParams.toString();
    return query ? `?${query}` : "";
  }
  get href() {
    return this.origin + this.pathname + this.search;
  }
  toString() {
    return this.href;
  }
}

export class Headers {
  rows: [string, string][] = [];
  constructor(init?: any) {
    if (init instanceof Headers) this.rows = [...init.rows];
    else if (init)
      for (const name of Object.keys(init)) this.set(name, init[name]);
  }
  get(name: string): string | null {
    const found = this.rows
      .filter(([key]) => key === name.toLowerCase())
      .map(([, value]) => value);
    return found.length === 0 ? null : found.join(", ");
  }
  set(name: string, value: string) {
    this.rows = [
      ...this.rows.filter(([key]) => key !== name.toLowerCase()),
      [name.toLowerCase(), value],
    ];
  }
  append(name: string, value: string) {
    this.rows = [...this.rows, [name.toLowerCase(), value]];
  }
  delete(name: string) {
    this.rows = this.rows.filter(([key]) => key !== name.toLowerCase());
  }
  has(name: string) {
    return this.get(name) !== null;
  }
  getSetCookie() {
    return this.rows
      .filter(([key]) => key === "set-cookie")
      .map(([, value]) => value);
  }
  [Symbol.iterator]() {
    return this.rows[Symbol.iterator]();
  }
}

export class Response {
  body: any;
  status: number;
  headers: Headers;
  constructor(body?: any, init?: any) {
    this.body = body ?? null;
    this.status = init?.status ?? 200;
    this.headers =
      init?.headers instanceof Headers
        ? init.headers
        : new Headers(init?.headers);
  }
  get ok() {
    return this.status >= 200 && this.status < 300;
  }
  clone() {
    return this;
  }
  async text() {
    return String(this.body ?? "");
  }
  async json() {
    return JSON.parse(String(this.body));
  }
  static json(value: unknown, init?: any) {
    return new Response(JSON.stringify(value), init);
  }
}

export class AbortSignal {
  aborted = false;
  listeners: (() => void)[] = [];
  addEventListener(_kind: string, listener: () => void, _options?: unknown) {
    this.listeners.push(listener);
  }
  removeEventListener(_kind: string, listener: () => void) {
    this.listeners = this.listeners.filter((other) => other !== listener);
  }
  // A deadline never comes by itself.
  static timeout(_ms: number) {
    return new AbortSignal();
  }
  static any(signals: AbortSignal[]) {
    const first = new AbortController();
    for (const signal of signals)
      if (signal.aborted) first.abort();
      else signal.addEventListener("abort", () => first.abort());
    return first.signal;
  }
}

export class AbortController {
  signal = new AbortSignal();
  abort() {
    if (this.signal.aborted) return;
    this.signal.aborted = true;
    for (const listener of this.signal.listeners.splice(0)) listener();
  }
}

export class TextDecoder {
  decode(bytes?: Iterable<number> | string, _options?: unknown) {
    return typeof bytes === "string"
      ? bytes
      : [...(bytes ?? [])].map((byte) => String.fromCharCode(byte)).join("");
  }
}

export class TextEncoder {
  encode(text: string) {
    return new Uint8Array([...text].map((letter) => letter.charCodeAt(0)));
  }
}

export const process: any = {
  env: {},
  platform: "linux",
  arch: "x64",
  pid: 1,
  argv: [],
  execPath: "/bun",
  versions: {},
  on: () => {},
  cwd: () => "/",
  getuid: () => 1000,
  uptime: () => 1,
};

// Dates and numbers in a text only: no rule reads them. Every zone is UTC.
export const Intl: any = {
  PluralRules: class {
    select(n: number) {
      return n === 1 ? "one" : "other";
    }
  },
  NumberFormat: class {
    format(n: number) {
      return String(n);
    }
  },
  RelativeTimeFormat: class {
    format(n: number, unit: string) {
      return `${n} ${unit}`;
    }
  },
  DateTimeFormat: class {
    zone: string;
    constructor(_language: unknown, options?: any) {
      this.zone = options?.timeZone ?? "UTC";
    }
    resolvedOptions() {
      return { timeZone: this.zone };
    }
    format(date: unknown) {
      return String(Number(date));
    }
    // One fixed time: a clock here would make each step a new state.
    formatToParts() {
      return Object.entries({
        year: "2000",
        month: "01",
        day: "01",
        hour: "00",
        minute: "00",
        timeZoneName: "UTC",
      }).map(([type, value]) => ({ type, value }));
    }
  },
};

export const performance = { now: () => modelClock.now };
