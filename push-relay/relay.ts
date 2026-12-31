// The relay's HTTP side. README.md has the routes, the rules for the inputs
// and the answers.
import { createHash } from "node:crypto";
import { clientKey } from "./client-ip.ts";
import type { Log } from "./log.ts";
import type { PushResult, PushService } from "./push-service.ts";
import { createRateLimit } from "./rate-limit.ts";
import type { Phone, Registration, Sealer } from "./seal.ts";
import { officeKey, verifySignature } from "./signature.ts";

/** An encrypted message: 2,700 bytes of text give 2,803. */
const MAX_MESSAGE_BYTES = 2816;
const MAX_REGISTER_BYTES = 4096;
/** Google's maximum. A longer TTL is cut to it. */
const MAX_TTL_SECONDS = 28 * 24 * 60 * 60;
/** On a 410, and only there: this address can never work again. */
const RELAY_HEADER = "X-Isomux-Relay";
const TOKEN_DEAD = "token-dead";

export type RelayOptions = {
  origin: string;
  /**
   * The header with the client's IP address. Its last value counts: a proxy
   * adds its own at the end, and the client can write the ones before it.
   * Missing from a request or no IP address: the socket's address counts.
   */
  clientIpHeader?: string;
  sealer: Sealer;
  services: Record<Phone, PushService>;
  now: () => number;
  log: Log;
};

export interface Relay {
  /** Never throws: a fault of its own answers 503. */
  fetch(request: Request, socketAddress: string): Promise<Response>;
}

// Each limit: so many at once, then so many a minute.
const REGISTER_LIMIT = { burst: 100, perMinute: 60 };
const ADDRESS_LIMIT = { burst: 60, perMinute: 20 };
// Else one sender could register phones that do not exist and make Apple and
// Google slow down or block our key.
const SENDER_LIMIT = { burst: 600, perMinute: 300 };
// About 40 MB for each limit when it is full.
const MAX_KEYS = 100_000;

const HEALTH_MS = 60_000;

const SEND = "/send/";

const TOKENS: Record<Phone, RegExp> = {
  ios: /^(?:[0-9a-f]{2}){32,100}$/,
  android: /^[\x21-\x7e]{1,1024}$/,
};

function answer(
  status: number,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", ...headers },
  });
}

const refuse = (status: number, error: string) => answer(status, { error });

const tooMany = (seconds: number) =>
  answer(429, { error: "too_many" }, { "Retry-After": String(seconds) });

function answerOf(result: PushResult): Response {
  switch (result) {
    case "taken":
      return answer(201, {});
    case "dead":
      return answer(
        410,
        { error: "token_dead" },
        { [RELAY_HEADER]: TOKEN_DEAD },
      );
    case "refused":
      return refuse(502, "push_service_refused");
    case "unavailable":
      return refuse(503, "push_service_unavailable");
  }
}

/** Null when the body has more than `max` bytes. */
async function readBody(
  request: Request,
  max: number,
): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.length;
    if (size > max) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

type Wanted = { phone: Phone; token: string; key: string; id: string };

/** The four inputs, each in its one spelling, or null when one is wrong. */
function parseRegister(body: Uint8Array): Wanted | null {
  let fields: Record<string, unknown> | null;
  try {
    fields = JSON.parse(Buffer.from(body).toString("utf8")) as typeof fields;
  } catch {
    return null;
  }
  const { phone, token, key, id } = fields ?? {};
  if (phone !== "ios" && phone !== "android") return null;
  if (typeof token !== "string" || typeof key !== "string") return null;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
  // One phone has one limit, however its token is written.
  const written = phone === "ios" ? token.toLowerCase() : token;
  const point = officeKey(key);
  if (!TOKENS[phone].test(written) || point === null) return null;
  return { phone, token: written, key: point, id };
}

/** One phone and office. A hash: no token stays in memory after the answer. */
function addressKey({ phone, token, key }: Registration): string {
  return createHash("sha256")
    .update(`${phone} ${token} ${key}`)
    .digest("base64");
}

type MessageHead = { ttl: number; topic?: string };

function parseHead(headers: Headers): MessageHead | null {
  const ttl = headers.get("TTL") ?? "";
  const topic = headers.get("Topic") ?? undefined;
  if (headers.get("Content-Encoding")?.toLowerCase() !== "aes128gcm")
    return null;
  if (!/^[0-9]+$/.test(ttl)) return null;
  if (topic !== undefined && !/^[A-Za-z0-9_-]{1,32}$/.test(topic)) return null;
  return {
    ttl: Math.min(Number(ttl), MAX_TTL_SECONDS),
    ...(topic === undefined ? {} : { topic }),
  };
}

export function createRelay(options: RelayOptions): Relay {
  const { clientIpHeader, log, now, origin, sealer, services } = options;
  const registers = createRateLimit({
    ...REGISTER_LIMIT,
    maxKeys: MAX_KEYS,
    now,
  });
  const senders = createRateLimit({ ...SENDER_LIMIT, maxKeys: MAX_KEYS, now });
  const addresses = createRateLimit({
    ...ADDRESS_LIMIT,
    maxKeys: MAX_KEYS,
    now,
  });
  let health: { at: number; result: Promise<Record<string, boolean>> } | null =
    null;

  function clientOf(request: Request, socketAddress: string): string {
    if (clientIpHeader) {
      const values = request.headers.get(clientIpHeader)?.split(",") ?? [];
      const client = clientKey(values.at(-1)?.trim() ?? "");
      if (client) return client;
      log("no client address in the header: all clients share one limit");
    }
    return clientKey(socketAddress) ?? "unknown";
  }

  async function register(request: Request, client: string): Promise<Response> {
    const wait = registers.take(client);
    if (wait > 0) return tooMany(wait);
    const body = await readBody(request, MAX_REGISTER_BYTES);
    const wanted = body && parseRegister(body);
    if (!wanted) return refuse(400, "bad_request");
    const issuedAt = Math.floor(now() / 1000);
    return answer(201, {
      endpoint: `${origin}${SEND}${sealer.seal({ ...wanted, issuedAt })}`,
    });
  }

  async function send(
    request: Request,
    sealed: string,
    client: string,
  ): Promise<Response> {
    const opened = sealer.open(sealed);
    if (!opened.ok) {
      if (opened.reason === "unknown_key")
        log("an address was sealed with a key that this relay does not have");
      return refuse(400, "bad_address");
    }
    const { phone, token, key, id } = opened.registration;
    const signed = verifySignature(request.headers.get("Authorization"), {
      key,
      audience: origin,
      now: now(),
    });
    if (!signed) return refuse(400, "bad_signature");
    const head = parseHead(request.headers);
    if (!head) return refuse(400, "bad_request");
    const body = await readBody(request, MAX_MESSAGE_BYTES);
    if (!body) return refuse(413, "too_large");
    if (body.length === 0) return refuse(400, "bad_request");
    // After the signature: a leaked address cannot use up the office's limit.
    const wait =
      senders.take(client) || addresses.take(addressKey(opened.registration));
    if (wait > 0) return tooMany(wait);
    return answerOf(await services[phone].send({ token, id, body, ...head }));
  }

  async function checkHealth(): Promise<Response> {
    const at = now();
    if (!health || at < health.at || at - health.at >= HEALTH_MS) {
      const result = Promise.all([
        services.ios.check(),
        services.android.check(),
      ]).then(([apple, google]) => ({ apple, google }));
      health = { at, result };
    }
    const works = await health.result;
    return answer(works.apple && works.google ? 200 : 503, works);
  }

  async function route(
    request: Request,
    socketAddress: string,
  ): Promise<Response> {
    const { pathname } = new URL(request.url);
    const allow = (method: string) =>
      request.method === method
        ? null
        : answer(405, { error: "wrong_method" }, { Allow: method });
    if (pathname === "/register")
      return (
        allow("POST") ?? register(request, clientOf(request, socketAddress))
      );
    if (pathname.startsWith(SEND))
      return (
        allow("POST") ??
        send(
          request,
          pathname.slice(SEND.length),
          clientOf(request, socketAddress),
        )
      );
    if (pathname === "/health") return allow("GET") ?? checkHealth();
    return refuse(404, "not_found");
  }

  return {
    async fetch(request, socketAddress) {
      try {
        return await route(request, socketAddress);
      } catch {
        // The error's text can hold the address.
        log("a request failed");
        return refuse(503, "relay_failed");
      }
    },
  };
}
