// The session cookies: their names, headers and the read of a request's.
import { buildPublicOrigin } from "../public-origin.ts";
import { officeIdFile, readOrCreateOfficeId } from "../office-id.ts";
import { isLiveSession, type SessionLookup } from "./sessions.ts";
import { hashOf } from "./state.ts";

// The base of each office's session cookie names. Every office on a host wrote
// these names bare before task c9f250af; browsers scope cookies by host, not
// by port, so two offices on one host read and cleared each other's cookie.
//
// An office never writes or clears a bare name, but reads it as a fallback
// (readSessionCookies), so an office that updates from a release before
// v2026.10.23 keeps its browsers signed in (task 6e4a9789). Remove the fallback
// only when no office can still hold a live session older than its office-id
// file, never after a fixed number of releases: a session lives at most 365
// days, but an office still on an older release makes that file only at its
// update.
export const SHARED_COOKIE_NAME = "isomux_session";
export const SHARED_HOST_COOKIE_NAME = "__Host-isomux_session";

// Each office writes its own names: the bare names plus `_<office id>`
// (server/office-id.ts).
//
// The `__Host-` name: the prefix is browser-enforced. A cookie carrying it is
// only accepted with `Secure`, `Path=/`, and NO `Domain` attribute - so a page
// on a sibling subdomain (an app origin under the office host) cannot write a
// cookie the office will read. That is the whole point: it forecloses cookie
// shadowing before app hostnames exist.
//
// Because the prefix requires `Secure`, the name is only WRITABLE on an HTTPS
// deployment. On HTTPS only the `__Host-` name is read: a page on a subdomain
// can write the plain name. On plain HTTP both names are read
// (readSessionCookies), so an office that moves from HTTPS to loopback signs
// nobody out.
let officeId: string | undefined;

// Called once at boot (bootPrelude), so a failure to read or write the id file
// stops the boot. Code that runs without a boot (a test that imports auth.ts
// alone) loads it on first use.
export function loadOfficeId(): void {
  const read = readOrCreateOfficeId();
  if (read.replaced) {
    console.error(
      `[auth] ${officeIdFile()} was ${read.replaced.problem}; moved it to ${read.replaced.asidePath} and made a new office id. Browsers that already signed in with the previous id must sign in again.`,
    );
  }
  officeId = read.id;
}

// For _testResetState only: the id is read again from the state root on next
// use, as a restart does.
export function resetOfficeId(): void {
  officeId = undefined;
}

export function officeSessionCookieNames(): { host: string; plain: string } {
  if (officeId === undefined) loadOfficeId();
  return {
    host: `${SHARED_HOST_COOKIE_NAME}_${officeId}`,
    plain: `${SHARED_COOKIE_NAME}_${officeId}`,
  };
}

// Every name an office writes or wrote, for any office id. The app proxy
// strips all of them, so no app receives an office session.
const SESSION_COOKIE_NAME_PATTERN =
  /^(?:__Host-)?isomux_session(?:_[0-9a-f]{12})?$/;
export function isSessionCookieName(name: string): boolean {
  return SESSION_COOKIE_NAME_PATTERN.test(name);
}

// Which of this office's names a freshly written cookie carries. `__Host-`
// only on HTTPS - the same `isHttps` that adds `Secure` picks the name, so the
// server is structurally incapable of writing the prefixed name without the
// attributes the prefix demands (a browser would silently drop such a cookie,
// which on the login path means a session that never starts).
function writeSlot(isHttps: boolean): "host" | "plain" {
  return isHttps ? "host" : "plain";
}

// The office's other name, read when the write name is absent. Only on plain
// HTTP: a `__Host-` cookie left from an HTTPS past. On HTTPS the plain name is
// never read, because a page on a subdomain can write it.
function fallbackSlot(isHttps: boolean): "host" | null {
  return isHttps ? null : "host";
}

// The name this boot writes. Tests use it to present a session the way a
// browser that signed in here would.
export function sessionCookieName(): string {
  return officeSessionCookieNames()[writeSlot(buildPublicOrigin().isHttps)];
}

// Attribute order is load-bearing only in that the plain-HTTP arm must stay
// byte-for-byte what it was before the `__Host-` work; keep it as-is.
function cookieLine(
  name: string,
  value: string,
  maxAgeSec: number,
  isHttps: boolean,
): string {
  const attrs = [
    `${name}=${value}`,
    `Path=/`,
    `HttpOnly`,
    `SameSite=Lax`,
    `Max-Age=${maxAgeSec}`,
  ];
  if (isHttps) attrs.push("Secure");
  return attrs.join("; ");
}

function maxAgeUntil(absoluteExpiresAt: number): number {
  return Math.max(0, Math.floor((absoluteExpiresAt - Date.now()) / 1000));
}

// Build the Set-Cookie header value. Caller picks Max-Age (we anchor to the
// absolute cap so the cookie naturally expires when the session can't be
// rolled any further).
export function setCookieHeader(
  rawSessionId: string,
  absoluteExpiresAt: number,
): string {
  const { isHttps } = buildPublicOrigin();
  return cookieLine(
    officeSessionCookieNames()[writeSlot(isHttps)],
    rawSessionId,
    maxAgeUntil(absoluteExpiresAt),
    isHttps,
  );
}

// The session cookies a request can carry for this office: its own two
// names, and the two bare names of the fallback.
type OwnCookieSlot = "host" | "plain";
export type SessionCookieSlot = OwnCookieSlot | "bareHost" | "barePlain";
const OWN_SLOTS: readonly OwnCookieSlot[] = ["host", "plain"];

function slotName(slot: OwnCookieSlot): string {
  return officeSessionCookieNames()[slot];
}

// A clear for one of this office's names; a bare name is never cleared. A
// `__Host-` clear carries `Secure` because the prefix rules apply to a
// deletion too, so on a loopback office it is best-effort: Chrome accepts it
// from http://localhost, Safari has not.
function clearLine(slot: OwnCookieSlot, isHttps: boolean): string {
  return cookieLine(slotName(slot), "", 0, slot === "host" || isHttps);
}

// Sign-out clears both of this office's names, on every deployment. Not just
// the one this office would write today: an office that has been on HTTPS and
// then went back to loopback leaves browsers holding a `__Host-` cookie, which
// is still read - so a sign-out that skipped it would revoke the session
// server-side and leave the cookie sitting in the browser.
export function clearCookieHeaders(): string[] {
  const { isHttps } = buildPublicOrigin();
  return [clearLine("plain", isHttps), clearLine("host", isHttps)];
}

// The session cookies as they arrived, plus which one the request is claiming.
// `null` means ABSENT; a present cookie with an empty value is `""`. The
// distinction matters: a present `__Host-` cookie with an empty value still
// wins the selection, and the request fails closed rather than being rescued
// by another cookie alongside it.
export interface SessionCookies {
  values: Record<SessionCookieSlot, string | null>;
  // Name precedence is decided by PRESENCE, never by validity: this office's
  // write name, then (on plain HTTP only) its other name. On HTTPS only the
  // `__Host-` name is read, so a plain cookie, injected from a subdomain or
  // stale, cannot authenticate or be promoted. On plain HTTP the plain name
  // goes first: there the office cannot reliably clear a `__Host-` cookie
  // (Safari refuses Secure cookies from http://localhost), and a stale one
  // left from an HTTPS past would otherwise hide every new sign-in.
  //
  // Only when no name of this office that it reads is present, the bare names are
  // read in the same order, and one is selected only when its value is a live
  // session of this office. Another office on the same host wrote the same
  // names, and a bare cookie left after a sign-out stays in the browser, so a
  // bare value that is not live here is not this office's cookie: it selects
  // nothing. On HTTPS only the bare `__Host-` name is read: a page on a
  // subdomain can plant the bare plain name, and no HTTPS office wrote it.
  selected: string | null;
  selectedName: SessionCookieSlot | null;
}

// Parse the `Cookie` request header. Multi-cookie strings ("a=1; b=2") parsed
// without bringing in a dependency. It reads the session store for the bare
// names, but never changes it.
export function readSessionCookies(req: Request): SessionCookies {
  const names = officeSessionCookieNames();
  const values: Record<SessionCookieSlot, string | null> = {
    host: null,
    plain: null,
    bareHost: null,
    barePlain: null,
  };
  const header = req.headers.get("cookie");
  if (header) {
    for (const part of header.split(";")) {
      const idx = part.indexOf("=");
      if (idx <= 0) continue;
      const name = part.slice(0, idx).trim();
      const slot: SessionCookieSlot | null =
        name === names.host
          ? "host"
          : name === names.plain
            ? "plain"
            : name === SHARED_HOST_COOKIE_NAME
              ? "bareHost"
              : name === SHARED_COOKIE_NAME
                ? "barePlain"
                : null;
      // First occurrence wins per name: RFC 6265 has the browser send the
      // more specific match first, and a later duplicate under the same name
      // must never overwrite it.
      if (slot !== null && values[slot] === null) {
        values[slot] = part.slice(idx + 1).trim();
      }
    }
  }
  const pick = (slot: SessionCookieSlot | null): SessionCookies => ({
    values,
    selected: slot === null ? null : values[slot],
    selectedName: slot,
  });
  const { isHttps } = buildPublicOrigin();
  const write = writeSlot(isHttps);
  if (values[write] !== null) return pick(write);
  const fallback = fallbackSlot(isHttps);
  if (fallback !== null && values[fallback] !== null) return pick(fallback);
  const bare: SessionCookieSlot[] = isHttps
    ? ["bareHost"]
    : ["barePlain", "bareHost"];
  for (const slot of bare) {
    const value = values[slot];
    if (value && isLiveSession(value)) return pick(slot);
  }
  return pick(null);
}

// The raw session id to validate, or null when there is nothing to validate.
// An empty selected value is "nothing to validate" - and because selection
// already happened, an empty `__Host-` cookie lands here as null instead of
// falling back to another cookie on the same request.
export function readSessionCookie(req: Request): string | null {
  return readSessionCookies(req).selected || null;
}

// The write name was selected while the fallback name, which the office would
// otherwise have read, was present too.
export function othersOverridden(
  cookies: SessionCookies,
  selected: SessionCookieSlot,
): boolean {
  const { isHttps } = buildPublicOrigin();
  const fallback = fallbackSlot(isHttps);
  return (
    selected === writeSlot(isHttps) &&
    fallback !== null &&
    cookies.values[fallback] !== null
  );
}

// The two-step migration onto this office's write name, as Set-Cookie lines.
// The two steps never share a response.
//
// PURE: it re-reads no request and re-validates nothing. Callers pass the
// cookies they parsed plus the SessionLookup that authenticated the request,
// and a selected value that does not hash to that session migrates nothing, so
// this can never act for a different identity than the one the caller
// authorized.
//
//   1. UPGRADE - the request authenticated through a name other than the
//      write name: this office's other name (on loopback, after a move from
//      HTTPS) or a bare name. Write precedence puts the write name first,
//      so it is absent. Re-issue the SAME raw session id under the write name
//      and clear nothing.
//   2. RETIRE - the write name came back from the browser (so it accepted the
//      upgrade) and authenticated this request. Clear this office's other
//      name if it carries the SAME value: that is the copy step 1 made from.
//      A bare name is never cleared: it reads as absent once its session
//      ends.
//
// Splitting the steps is what makes the migration incapable of signing anyone
// out: nothing is ever cleared until its replacement has been OBSERVED. A
// browser that refuses the new cookie (an office declaring HTTPS while its
// terminator actually serves plain HTTP) just keeps the old one forever.
export function sessionCookieMigrationHeaders(
  cookies: SessionCookies,
  lookup: SessionLookup,
): string[] {
  const { selected, selectedName } = cookies;
  if (selectedName === null || !selected) return [];
  if (hashOf(selected) !== lookup.sessionIdHash) return [];
  const { isHttps } = buildPublicOrigin();
  const write = writeSlot(isHttps);
  if (selectedName !== write) {
    return [
      cookieLine(
        slotName(write),
        selected,
        maxAgeUntil(lookup.absoluteExpiresAt),
        isHttps,
      ),
    ];
  }
  const lines: string[] = [];
  for (const slot of OWN_SLOTS) {
    if (slot !== write && cookies.values[slot] === selected) {
      lines.push(clearLine(slot, isHttps));
    }
  }
  return lines;
}

// The pending cookie's name this boot writes and reads (email-code-cookie.ts).
export function emailCodeCookieName(): string {
  return officeCookieName("isomux_email_code");
}
// A cookie of this office: with its id, and __Host- on HTTPS.
export function officeCookieName(stem: string): string {
  if (officeId === undefined) loadOfficeId();
  const prefix = buildPublicOrigin().isHttps ? "__Host-" : "";
  return `${prefix}${stem}_${officeId}`;
}
