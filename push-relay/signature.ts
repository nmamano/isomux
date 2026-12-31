// The office's signature on a message (VAPID, RFC 8292).
import { createPublicKey, verify, type KeyObject } from "node:crypto";
import { base64UrlDecode, base64UrlEncode } from "../shared/web-push.ts";

const MAX_AHEAD_MS = 24 * 60 * 60_000;

function publicKey(bytes: Uint8Array): KeyObject | null {
  if (bytes.length !== 65 || bytes[0] !== 4) return null;
  try {
    return createPublicKey({
      format: "jwk",
      key: {
        kty: "EC",
        crv: "P-256",
        x: base64UrlEncode(bytes.subarray(1, 33)),
        y: base64UrlEncode(bytes.subarray(33)),
      },
    });
  } catch {
    return null;
  }
}

function json(part: string): Record<string, unknown> | null {
  const bytes = base64UrlDecode(part);
  if (!bytes) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(bytes).toString("utf8"));
    return typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * The office's public push key in its one spelling (base64url, no padding),
 * or null when the text is not a point on the P-256 curve.
 */
export function officeKey(text: string): string | null {
  const bytes = base64UrlDecode(text);
  return bytes && publicKey(bytes) ? base64UrlEncode(bytes) : null;
}

/**
 * True when `header` (Authorization) is a signature by `key` for `audience`:
 * k is the same key, aud is the audience, and exp is not past and at most 24
 * hours ahead.
 */
export function verifySignature(
  header: string | null,
  expected: { key: string; audience: string; now: number },
): boolean {
  if (!header || !/^vapid /i.test(header)) return false;
  const fields = new Map(
    header
      .slice("vapid ".length)
      .split(",")
      .map((field) => {
        const at = field.indexOf("=");
        return [field.slice(0, at).trim(), field.slice(at + 1).trim()];
      }),
  );
  const k = base64UrlDecode(fields.get("k") ?? "");
  const parts = (fields.get("t") ?? "").split(".");
  if (!k || base64UrlEncode(k) !== expected.key || parts.length !== 3)
    return false;
  const key = publicKey(k);
  const signature = base64UrlDecode(parts[2]);
  if (!key || signature?.length !== 64 || json(parts[0])?.alg !== "ES256")
    return false;
  const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
  if (!verify("sha256", signed, { key, dsaEncoding: "ieee-p1363" }, signature))
    return false;
  const claims = json(parts[1]);
  if (claims?.aud !== expected.audience || typeof claims.exp !== "number")
    return false;
  const left = claims.exp * 1000 - expected.now;
  return left > 0 && left <= MAX_AHEAD_MS;
}
