// "Report" in the phone apps (mobile/web/report.ts): a person writes to us
// about AI content. POST {message} mails the text to llc@isomux.com through
// Resend. Nothing is stored: the mail is the only copy. The app's page cannot
// run Cloudflare Turnstile, so the limits are the only guard.
import {
  clientIp,
  createRateLimiter,
  retryAfterSeconds,
  setRateLimitFields,
  type Quota,
} from "./_rate-limit.ts";

export const APP_REPORT_LIMITS = {
  /** 5,000 characters of 3 bytes each, and their JSON. */
  maxBodyBytes: 20_000,
  maxMessageChars: 5_000,
  /** The call to Resend. */
  upstreamTimeoutMs: 10_000,
  /**
   * For all callers together. Resend's daily limit is shared with the sign-in
   * mails of cloud.isomux.com.
   */
  mailsPerDay: 20,
};

const RESEND = "https://api.resend.com/emails";
const DAY_MS = 24 * 60 * 60 * 1000;

const perAddress = createRateLimiter([
  { name: "10min", quota: 3, windowMs: 10 * 60 * 1000 },
  { name: "day", quota: 10, windowMs: DAY_MS },
]);
const mails = createRateLimiter([
  { name: "all", quota: APP_REPORT_LIMITS.mailsPerDay, windowMs: DAY_MS },
]);

function answer(status: number, body: unknown): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function refuse(
  status: number,
  code: string,
  message: string,
  field?: string,
): Response {
  return answer(status, {
    error: { code, message, ...(field ? { field } : {}) },
  });
}

function overLimit(quotas: Quota[]): Response {
  const response = refuse(
    429,
    "rate_limit_exceeded",
    "Too many reports. Try again later.",
  );
  response.headers.set("Retry-After", String(retryAfterSeconds(quotas)));
  return response;
}

function tooLarge(): Response {
  return refuse(
    413,
    "request_too_large",
    `The request body is larger than ${APP_REPORT_LIMITS.maxBodyBytes} bytes.`,
  );
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== "POST")
    return refuse(
      405,
      "method_not_allowed",
      "This endpoint accepts POST requests only.",
    );
  const { allowed, quotas } = perAddress.check(clientIp(req));
  const response = allowed ? await report(req) : overLimit(quotas);
  setRateLimitFields(response.headers, quotas);
  return response;
}

async function report(req: Request): Promise<Response> {
  if (
    Number(req.headers.get("content-length")) > APP_REPORT_LIMITS.maxBodyBytes
  )
    return tooLarge();
  // A page of another site can post any other type without a question first.
  const type = req.headers.get("content-type")?.split(";")[0].trim();
  if (type?.toLowerCase() !== "application/json")
    return refuse(
      415,
      "unsupported_media_type",
      "The request body must be application/json.",
    );
  let body: unknown;
  try {
    const raw = await req.arrayBuffer();
    if (raw.byteLength > APP_REPORT_LIMITS.maxBodyBytes) return tooLarge();
    body = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return refuse(400, "invalid_json", "The request body is not valid JSON.");
  }
  if (body === null || typeof body !== "object" || Array.isArray(body))
    return refuse(400, "invalid_json", "The JSON body must be an object.");
  const { message } = body as { message?: unknown };
  const text = typeof message === "string" ? message.trim() : "";
  if (!text || text.length > APP_REPORT_LIMITS.maxMessageChars)
    return refuse(
      400,
      "invalid_request",
      `Enter a message, up to ${APP_REPORT_LIMITS.maxMessageChars} characters.`,
      "message",
    );
  const key = process.env.RESEND_API_KEY;
  if (!key)
    return refuse(
      503,
      "not_configured",
      "Reports are not set up on this server.",
    );
  // Counted before the mail goes out, so that reports at the same time cannot
  // pass the limit together.
  const day = mails.check("all");
  if (!day.allowed) return overLimit(day.quotas);
  try {
    const res = await globalThis.fetch(RESEND, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: "Isomux app <hello@isomux.com>",
        to: ["llc@isomux.com"],
        subject: "[App report]",
        text: `From "Report" in the Isomux phone app.\n\n${text}\n`,
      }),
      signal: AbortSignal.timeout(APP_REPORT_LIMITS.upstreamTimeoutMs),
    });
    if (!res.ok) return notSent(`Resend answered ${res.status}`);
  } catch (error) {
    return notSent(error instanceof Error ? error.name : "unknown error");
  }
  return answer(200, { ok: true });
}

/** `why` is a status or an error's name: never the text or the key. */
function notSent(why: string): Response {
  console.error(`app-report: send failed: ${why}`);
  return refuse(502, "send_failed", "The report could not be sent.");
}
