// The one connection to Apple's push service, and what its answers mean.
// https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns
// https://developer.apple.com/documentation/usernotifications/handling-notification-responses-from-apns
import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import http2, { type ClientHttp2Session } from "node:http2";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Apple takes a new sign-in every 20 minutes at most, and none older than an hour. */
const SIGN_IN_TIME = 45 * MINUTE;
const PUSH_TIME = 15 * SECOND;
const LONGEST_WAIT = 5 * MINUTE;
/** After a connection that worked. Shorter than PUSH_TIME, so that the pushes wait for the
 * next one: else who makes Apple close it often enough stops everyone. */
const LONGEST_SHORT_WAIT = 10 * SECOND;
/** Requests that wait or are on their way. */
const MOST = 1000;
const MOST_STREAMS = 500;

// The same for everyone. The title is a key in the app's texts. The app stays on old
// versions for years, so do not change it.
export const PUSH = JSON.stringify({
  aps: {
    alert: { "title-loc-key": "New message in Isomux" },
    "mutable-content": 1,
    sound: "default",
  },
});

export type Answer =
  { is: "taken" | "dead" | "bad" } | { is: "later"; seconds: number };

export interface AppleState {
  is: "starting" | "ok" | "key refused" | "failing" | "not reachable";
  /** Apple's word for it. */
  reason?: string;
  at: number;
}

export interface AppleSettings {
  origin: string;
  topic: string;
  keyId: string;
  teamId: string;
  /** The .p8 file. */
  key: string;
  now?: () => number;
  /** How long a push, and the start of a connection, may take. */
  pushTime?: number;
  /** An error, by its name only. */
  onError?: (reason: string) => void;
}

interface Line {
  session: ClientHttp2Session;
  since: number;
  /** Apple's settings are here. */
  isReady: boolean;
  /** Apple answered a push on it. */
  hasAnswered: boolean;
  /** And took our sign-in. */
  isProven: boolean;
  /** Pushes on their way. */
  live: number;
  /** Since when Apple owes an answer (performance.now()): the last answer, or the first
   * push after it. A push that ends without one does not change it. */
  owes: number | null;
}
interface Push {
  phone: string;
  end: (answer: Answer) => void;
  isOver: boolean;
  cancel?: () => void;
}

export class Apple {
  readonly #its: AppleSettings;
  readonly #now: () => number;
  readonly #pushTime: number;
  readonly #key: KeyObject;
  #signIn: { text: string; at: number } | null = null;
  #line: Line | null = null;
  #queue: Push[] = [];
  #count = 0;
  #failures = 0;
  #nextTry = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #isClosed = false;
  state: AppleState;

  constructor(settings: AppleSettings) {
    this.#its = settings;
    this.#now = settings.now ?? Date.now;
    this.#pushTime = settings.pushTime ?? PUSH_TIME;
    this.#key = createPrivateKey(settings.key);
    this.state = { is: "starting", at: this.#now() };
  }

  push(phone: string): Promise<Answer> {
    if (
      this.#isClosed ||
      this.#count >= MOST ||
      this.#nextTry - this.#now() > this.#pushTime
    )
      return Promise.resolve({ is: "later", seconds: 60 });
    this.#count++;
    return new Promise((done) => {
      const push: Push = {
        phone,
        isOver: false,
        end: (answer) => {
          if (push.isOver) return;
          push.isOver = true;
          clearTimeout(timer);
          this.#count--;
          done(answer);
        },
      };
      const timer = setTimeout(() => {
        this.#queue = this.#queue.filter((one) => one !== push);
        push.end({ is: "later", seconds: 60 });
        push.cancel?.();
      }, this.#pushTime);
      this.#queue.push(push);
      this.#go();
    });
  }

  /** Lets what is on its way end. */
  async close() {
    this.#isClosed = true;
    for (const push of this.#queue.splice(0))
      push.end({ is: "later", seconds: 60 });
    while (this.#count > 0) await new Promise((done) => setTimeout(done, 50));
    if (this.#timer) clearTimeout(this.#timer);
    this.#line?.session.destroy();
  }

  #go() {
    if (this.#queue.length === 0) return;
    if (!this.#line) {
      const wait = this.#nextTry - this.#now();
      if (wait > 0) {
        this.#timer ??= setTimeout(() => {
          this.#timer = null;
          this.#go();
        }, wait);
        return;
      }
      this.#line = this.#open();
    }
    const line = this.#line;
    // Until a good sign-in, Apple takes one push at a time on a new connection.
    const room = () =>
      line.isProven
        ? Math.min(
            MOST_STREAMS,
            line.session.remoteSettings?.maxConcurrentStreams ?? 1,
          )
        : 1;
    while (
      this.#line === line &&
      line.isReady &&
      this.#queue.length > 0 &&
      line.live < room()
    )
      this.#send(line, this.#queue.shift()!);
  }

  #open(): Line {
    const line: Line = {
      session: http2.connect(this.#its.origin),
      since: this.#now(),
      isReady: false,
      hasAnswered: false,
      isProven: false,
      live: 0,
      owes: null,
    };
    line.session.on("remoteSettings", () => {
      line.isReady = true;
      if (this.#line === line) this.#go();
    });
    line.session.on("error", () => this.#leave(line));
    line.session.on("goaway", () => this.#leave(line));
    line.session.on("close", () => this.#leave(line));
    // A connection that never answers has no push that could give it up.
    const timer = setTimeout(() => {
      if (!line.isReady) this.#leave(line);
    }, this.#pushTime);
    line.session.on("close", () => clearTimeout(timer));
    return line;
  }

  /** No new push goes on it. Those on their way get their time. */
  #leave(line: Line, reason?: string) {
    if (this.#line !== line) return;
    this.#line = null;
    const isGood = line.isProven && this.#now() - line.since > MINUTE;
    this.#failures = isGood ? 0 : this.#failures + 1;
    this.#nextTry = isGood
      ? 0
      : this.#now() +
        Math.min(
          line.isProven ? LONGEST_SHORT_WAIT : LONGEST_WAIT,
          SECOND * 2 ** (this.#failures - 1),
        );
    if (reason || !line.hasAnswered)
      this.#fail("not reachable", reason ?? "NoConnection");
    if (!line.session.destroyed) {
      line.session.close();
      setTimeout(() => line.session.destroy(), this.#pushTime).unref();
    }
    this.#go();
  }

  #send(line: Line, push: Push) {
    line.live++;
    line.owes ??= performance.now();
    let status = 0;
    let text = "";
    let isOver = false;
    const over = () => {
      if (isOver) return;
      isOver = true;
      line.live--;
      if (status) {
        line.owes = line.live > 0 ? performance.now() : null;
        line.hasAnswered = true;
        // Until it takes our sign-in, it takes one push at a time.
        line.isProven ||= status !== 403;
        push.end(this.#read(status, text));
      } else {
        push.end({ is: "later", seconds: 60 });
      }
      this.#go();
    };
    try {
      const stream = line.session.request({
        ":method": "POST",
        ":path": `/3/device/${push.phone}`,
        authorization: `bearer ${this.#authorization()}`,
        "apns-topic": this.#its.topic,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "apns-expiration": String(
          Math.floor(this.#now() / 1000) + 24 * 60 * 60,
        ),
        "content-type": "application/json",
      });
      push.cancel = () => {
        // The connection can be dead without a word. A push that waited in the queue had
        // little time on it, so not its own time counts but that of the connection.
        if (performance.now() - (line.owes ?? Infinity) >= this.#pushTime / 2)
          this.#leave(line, "NoAnswer");
        stream.close(http2.constants.NGHTTP2_CANCEL);
        over();
      };
      stream.setEncoding("utf8");
      stream.on("response", (head) => (status = Number(head[":status"])));
      stream.on("data", (part: string) => {
        if (text.length < 1000) text += part;
      });
      stream.on("error", () => {});
      stream.on("close", over);
      stream.end(PUSH);
    } catch {
      this.#leave(line);
      over();
    }
  }

  #read(status: number, text: string): Answer {
    let reason = `Status${status}`;
    try {
      const { reason: word } = JSON.parse(text) as { reason?: unknown };
      if (typeof word === "string" && /^[A-Za-z]{1,40}$/.test(word))
        reason = word;
    } catch {
      // A 200 has no body.
    }
    const ok = (is: "taken" | "dead" | "bad"): Answer => {
      this.state = { is: "ok", at: this.#now() };
      return { is };
    };
    if (status === 200) return ok("taken");
    if (status === 410 && /^(Unregistered|ExpiredToken)$/.test(reason))
      return ok("dead");
    if (status === 400 && reason === "BadDeviceToken") return ok("bad");
    // All else is our fault or Apple's, never the phone's. These two are about one address
    // (another app's, or one asked too often), and say nothing of how Apple does.
    if (/^(DeviceTokenNotForTopic|TooManyRequests)$/.test(reason))
      this.#its.onError?.(reason);
    else this.#fail(status === 403 ? "key refused" : "failing", reason);
    const minutes = reason === "TooManyProviderTokenUpdates" ? 20 : 15;
    return { is: "later", seconds: minutes * 60 };
  }

  #fail(is: AppleState["is"], reason: string) {
    this.state = { is, reason, at: this.#now() };
    this.#its.onError?.(reason);
  }

  #authorization(): string {
    const now = this.#now();
    // Also when the clock went back.
    if (!this.#signIn || Math.abs(now - this.#signIn.at) >= SIGN_IN_TIME) {
      const part = (value: object) =>
        Buffer.from(JSON.stringify(value)).toString("base64url");
      const text = `${part({ alg: "ES256", kid: this.#its.keyId })}.${part({
        iss: this.#its.teamId,
        iat: Math.floor(now / 1000),
      })}`;
      const signature = sign("sha256", Buffer.from(text), {
        key: this.#key,
        dsaEncoding: "ieee-p1363",
      });
      this.#signIn = {
        text: `${text}.${signature.toString("base64url")}`,
        at: now,
      };
    }
    return this.#signIn.text;
  }
}
