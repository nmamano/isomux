// Apple's push service (APNs) over one HTTP/2 connection.
//
// On node:http2 and not on fetch: after a timeout, fetch goes on with the same
// dead connection until the system gives it up, which takes minutes.
import { createPrivateKey } from "node:crypto";
import http2 from "node:http2";
import { base64UrlEncode } from "../shared/web-push.ts";
import { signJwt } from "./jwt.ts";
import { errorCode, type Log } from "./log.ts";
import type { PushResult, PushService } from "./push-service.ts";

export type AppleOptions = {
  /** The .p8 key file's text. */
  keyPem: string;
  keyId: string;
  teamId: string;
  /** The app's bundle id. */
  topic: string;
  /** For a whole send: connection, queue and answer. */
  timeoutMs: number;
  now: () => number;
  log: Log;
  /** Tests: a stand-in for Apple and its certificate. */
  origin?: string;
  ca?: string;
};

const APPLE = "https://api.push.apple.com";
// Apple refuses a token older than an hour, and a new one within 20 minutes.
const TOKEN_MS = 40 * 60_000;
// No phone has it: Apple answers BadDeviceToken when it accepts our key.
const NO_PHONE = "0".repeat(64);
// Far above any answer of Apple.
const MAX_ANSWER_CHARS = 4096;

/**
 * - connecting: waits for Apple's first settings. A request before them is
 *   refused when it is not the only one: Apple allows one at a time until it
 *   accepts our key.
 * - open: takes requests.
 * - retiring: takes no new request; the running ones go on. After Apple's
 *   GOAWAY, or after a timeout, which can mean a dead connection.
 * - closed
 */
type State = "connecting" | "open" | "retiring" | "closed";

type Session = {
  state: State;
  http2: http2.ClientHttp2Session;
  /** Requests that wait for this session or run on it. */
  running: number;
  /** True once it takes requests, false when it closed before that. */
  ready: Promise<boolean>;
  ended: Promise<void>;
};

type Answer = { status: number; reason: unknown };

function reasonOf(body: string): unknown {
  try {
    return (JSON.parse(body) as { reason?: unknown } | null)?.reason;
  } catch {
    return undefined;
  }
}

export function createApple(options: AppleOptions): PushService {
  const { log, now } = options;
  const key = createPrivateKey(options.keyPem);
  const sessions = new Set<Session>();
  // The session for the next request. Never a retiring or closed one.
  let current: Session | null = null;
  let token: { value: string; madeAt: number } | null = null;

  function authorization(): string {
    const at = now();
    if (!token || at < token.madeAt || at - token.madeAt >= TOKEN_MS) {
      const claims = { iss: options.teamId, iat: Math.floor(at / 1000) };
      token = {
        value: signJwt("ES256", options.keyId, claims, key),
        madeAt: at,
      };
    }
    return `bearer ${token.value}`;
  }

  function connect(): Session {
    const client = http2.connect(
      options.origin ?? APPLE,
      options.ca ? { ca: options.ca } : {},
    );
    const ready = Promise.withResolvers<boolean>();
    const ended = Promise.withResolvers<void>();
    const session: Session = {
      state: "connecting",
      http2: client,
      running: 0,
      ready: ready.promise,
      ended: ended.promise,
    };
    client.once("remoteSettings", () => {
      if (session.state === "connecting") session.state = "open";
      ready.resolve(true);
    });
    client.on("goaway", () => retire(session));
    // "close" follows. Without a listener an error would end the process.
    client.on("error", () => client.destroy());
    client.once("close", () => {
      session.state = "closed";
      if (current === session) current = null;
      sessions.delete(session);
      ready.resolve(false);
      ended.resolve();
    });
    sessions.add(session);
    return session;
  }

  function retire(session: Session): void {
    if (session.state === "closed") return;
    session.state = "retiring";
    if (current === session) current = null;
    if (session.running === 0) session.http2.destroy();
  }

  /** Null: no answer in time. */
  function ask(
    phone: string,
    headers: http2.OutgoingHttpHeaders,
    payload: string,
  ): Promise<Answer | null> {
    const session = (current ??= connect());
    session.running += 1;
    const answer = Promise.withResolvers<Answer | null>();
    let stream: http2.ClientHttp2Stream | undefined;
    let waiting = true;
    const timer = setTimeout(() => {
      retire(session);
      finish(null);
      stream?.close(http2.constants.NGHTTP2_CANCEL);
    }, options.timeoutMs);

    function finish(result: Answer | null): void {
      if (!waiting) return;
      waiting = false;
      clearTimeout(timer);
      session.running -= 1;
      if (session.state === "retiring" && session.running === 0)
        session.http2.destroy();
      answer.resolve(result);
    }

    function start(): void {
      stream = session.http2.request({
        ":method": "POST",
        ":path": `/3/device/${phone}`,
        authorization: authorization(),
        "apns-topic": options.topic,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "content-type": "application/json",
        ...headers,
      });
      let status = 0;
      let body = "";
      stream.setEncoding("utf8");
      stream.on("response", (fields) => {
        status = Number(fields[":status"]);
      });
      stream.on("data", (chunk: string) => {
        if (body.length < MAX_ANSWER_CHARS) body += chunk;
      });
      stream.on("end", () =>
        finish(status > 0 ? { status, reason: reasonOf(body) } : null),
      );
      stream.on("error", () => finish(null));
      stream.on("close", () => finish(null));
      stream.end(payload);
    }

    void session.ready.then((open) => {
      if (!waiting) return;
      try {
        if (open) start();
        else finish(null);
      } catch {
        // Apple closed the connection in between.
        finish(null);
      }
    });
    return answer.promise;
  }

  function resultOf(answer: Answer | null): PushResult {
    if (!answer) {
      log("apple: no answer");
      return "unavailable";
    }
    if (answer.status === 200) return "taken";
    if (answer.status === 410) return "dead";
    const code = errorCode(answer.reason);
    if (answer.status >= 500 || code === "TooManyRequests") {
      log(`apple: unavailable: ${code}`);
      return "unavailable";
    }
    log(`apple: refused: ${code}`);
    return "refused";
  }

  return {
    async send(message) {
      const until =
        message.ttl === 0 ? 0 : Math.floor(now() / 1000) + message.ttl;
      const answer = await ask(
        message.token,
        {
          "apns-expiration": String(until),
          ...(message.topic ? { "apns-collapse-id": message.topic } : {}),
        },
        JSON.stringify({
          aps: {
            // The app's own text for a message that it cannot open.
            alert: { "loc-key": "relay.message" },
            "mutable-content": 1,
            sound: "default",
          },
          o: message.id,
          m: base64UrlEncode(message.body),
        }),
      );
      return resultOf(answer);
    },

    async check() {
      const answer = await ask(
        NO_PHONE,
        { "apns-expiration": "0" },
        JSON.stringify({ aps: {} }),
      );
      if (answer?.status === 400 && answer.reason === "BadDeviceToken")
        return true;
      const result = resultOf(answer);
      return result === "taken" || result === "dead";
    },

    async close() {
      const all = [...sessions];
      for (const session of all) retire(session);
      await Promise.all(all.map((session) => session.ended));
    },
  };
}
