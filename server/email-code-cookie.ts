// The pending cookie of an email sign-in (task f483767d). POST
// /auth/email-link sets a new one in the browser that asked; the mail's code
// works only with it (server/auth.ts acceptEmailCode). The attributes are the
// session cookie's: HttpOnly, Path=/, SameSite=Lax (the mail app's top-level
// GET to /i/ carries it, so the browser that asked is recognised), Secure and
// the `__Host-` prefix on HTTPS. It lives 15 minutes, as the link does.

import { createHash, randomBytes } from "crypto";
import { buildPublicOrigin, emailCodeCookieName } from "./auth.ts";

const MAX_AGE_SEC = 15 * 60;

// Every name of a pending cookie, for any office: the app proxy strips them.
const NAME_PATTERN = /^(?:__Host-)?isomux_email_code_[0-9a-f]{12}$/;
export function isEmailCodeCookieName(name: string): boolean {
  return NAME_PATTERN.test(name);
}

// A new pending value: 32 random bytes, base64url.
export function newPendingValue(): string {
  return randomBytes(32).toString("base64url");
}
export function pendingHashOf(rawPending: string): string {
  return createHash("sha256").update(rawPending).digest("hex");
}

function line(value: string, maxAgeSec: number): string {
  const attrs = [
    `${emailCodeCookieName()}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSec}`,
  ];
  if (buildPublicOrigin().isHttps) attrs.push("Secure");
  return attrs.join("; ");
}
export function pendingCookieHeader(rawPending: string): string {
  return line(rawPending, MAX_AGE_SEC);
}
export function clearPendingCookieHeader(): string {
  return line("", 0);
}

// The request's pending cookie, or null when absent or empty.
export function readPendingCookie(req: Request): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  const name = emailCodeCookieName();
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0 || part.slice(0, idx).trim() !== name) continue;
    return part.slice(idx + 1).trim() || null;
  }
  return null;
}
