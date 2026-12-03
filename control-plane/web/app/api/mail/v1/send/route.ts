import { createHash } from "node:crypto";
import {
  clientKey,
  mailRelayIpLimiter,
  mailRelayKeyLimiter,
  type Limiter,
} from "../../../../../lib/rate-limit.server";
import { relayMailFor } from "../../../../../lib/services.server";

export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

const STATUS = {
  bad_key: 401,
  bad_request: 400,
  daily_cap: 429,
  not_configured: 503,
  send_failed: 502,
} as const;

function refusal(
  error: string,
  status: number,
  headers: Record<string, string> = {},
): Response {
  return Response.json(
    { error },
    { status, headers: { ...NO_STORE, ...headers } },
  );
}

/** 429 {error:"rate_limited"} when `key` is past the limiter's quota. */
function limited(limiter: Limiter, key: string): Response | null {
  const decision = limiter.take(key);
  return decision.allowed
    ? null
    : refusal("rate_limited", 429, {
        "retry-after": String(decision.retryAfterSeconds),
      });
}

/**
 * Hosted Isomux's mail relay (task 3be8a01f part 6): a Hosted office sends
 * one sign-in mail's fields with its relay key as its only credential
 * (control-plane/mail-relay.ts relayMail). Server to server: no session and
 * no origin check.
 *
 * Order: the per-address limiter, the Bearer, the per-key limiter (keyed on
 * a hash of the whole bearer), then relayMailFor (key, body, cap, send).
 * 401 bad_key, 400 bad_request, 429 rate_limited (retry-after) or daily_cap,
 * 503 not_configured, 502 send_failed; 200 {ok:true}.
 */
export async function POST(request: Request): Promise<Response> {
  const byAddress = limited(mailRelayIpLimiter, clientKey(request.headers));
  if (byAddress) return byAddress;
  const match = /^Bearer (\S+)$/.exec(
    request.headers.get("authorization") ?? "",
  );
  if (!match) return refusal("bad_key", STATUS.bad_key);
  const key = match[1];
  const byKey = limited(
    mailRelayKeyLimiter,
    createHash("sha256").update(key).digest("hex"),
  );
  if (byKey) return byKey;
  // undefined when the body does not parse: the key is checked first, so a
  // caller without one learns nothing about the body.
  const body: unknown = await request.json().catch(() => undefined);
  const result = await relayMailFor(key, body);
  if (result.ok) return Response.json({ ok: true }, { headers: NO_STORE });
  return refusal(result.reason, STATUS[result.reason]);
}
