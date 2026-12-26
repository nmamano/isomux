// The pending sign-in, sealed in the browser's own cookie (AES-256-GCM, a key
// in memory): the server stores nothing, so there is no list to fill. A
// restart ends every pending sign-in. The attributes are the email code
// cookie's (server/email-code-cookie.ts), and the app proxy strips the name.

import { createCipheriv, createDecipheriv, randomBytes } from "crypto";
import { buildPublicOrigin, officeCookieName } from "../auth.ts";
import type { PendingFacts } from "./rules.ts";

export const PENDING_TTL_MS = 10 * 60 * 1000;
export const MAX_RETURN_PATH_LENGTH = 2048;

// `session` in the purpose is the hash of the session that started it.
export interface PendingSignIn extends PendingFacts {
  nonce: string;
  codeVerifier: string;
  returnPath: string;
  // The provider was asked for its consent page already.
  consent: boolean;
}

const STEM = "isomux_company_sign_in";
const NAME_PATTERN = /^(?:__Host-)?isomux_company_sign_in_[0-9a-f]{12}$/;
export function isCompanyPendingCookieName(name: string): boolean {
  return NAME_PATTERN.test(name);
}

let key = randomBytes(32);

export function sealPending(pending: PendingSignIn): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const sealed = [cipher.update(JSON.stringify(pending)), cipher.final()];
  return Buffer.concat([iv, cipher.getAuthTag(), ...sealed]).toString(
    "base64url",
  );
}

// Null when absent, changed or sealed by another boot. rules.ts asks for the
// end time.
export function readPending(req: Request): PendingSignIn | null {
  const name = officeCookieName(STEM);
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at <= 0 || part.slice(0, at).trim() !== name) continue;
    try {
      const raw = Buffer.from(part.slice(at + 1).trim(), "base64url");
      const open = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12), {
        authTagLength: 16,
      });
      open.setAuthTag(raw.subarray(12, 28));
      const text = open.update(raw.subarray(28), undefined, "utf8");
      return JSON.parse(text + open.final("utf8")) as PendingSignIn;
    } catch {
      return null;
    }
  }
  return null;
}

function line(value: string, maxAgeSec: number): string {
  const attrs = [
    `${officeCookieName(STEM)}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSec}`,
  ];
  if (buildPublicOrigin().isHttps) attrs.push("Secure");
  return attrs.join("; ");
}
export function pendingSetCookie(sealed: string): string {
  return line(sealed, PENDING_TTL_MS / 1000);
}
export function pendingClearCookie(): string {
  return line("", 0);
}

// A path of this office, or "/". Under /auth/ only the app hand-off goes on:
// another one would start a sign-in again, or end one.
export function safeReturnPath(raw: string | null): string {
  // eslint-disable-next-line no-control-regex
  if (!raw?.startsWith("/") || /[\\\x00-\x1f\x7f]/.test(raw)) return "/";
  const { origin } = buildPublicOrigin();
  if (!URL.canParse(raw, origin)) return "/";
  const url = new URL(raw, origin);
  const path = url.pathname + url.search;
  if (
    url.origin !== origin ||
    path.startsWith("//") ||
    path.length > MAX_RETURN_PATH_LENGTH ||
    (path.startsWith("/auth/") && url.pathname !== "/auth/app")
  )
    return "/";
  return path;
}

export function _testResetPendingKey(): void {
  key = randomBytes(32);
}
