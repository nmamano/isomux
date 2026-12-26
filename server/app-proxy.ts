// The HTTP relay behind app hostnames.
//
// A request whose Host is a strict child of the office host is diverted before
// any office handler sees it, and a caller who cannot prove an office session
// never gets past the gate. This module is what finally sits at the end of it -
// an authenticated request is carried to the app's own loopback port and its
// bytes are carried back, streamed both ways.
//
// A relay is a place where two parties' assumptions meet, so nearly all of the
// code here is about NOT passing something along:
//
//   - the app never sees `__Host-isomux_app`, the cookie that admits to it.
//     That is the whole point of the handshake: a program an agent wrote in a
//     scratch directory must not be handed the credential that opens itself,
//     let alone one that opens the office. The two office session cookie names
//     go the same way, for the same money.
//   - the app never sees a client's `X-Forwarded-*` or `X-Isomux-*`. The relay
//     writes those, including the signed-in member's id and name, and a header
//     the relay owns is worthless if a client can pre-fill it.
//   - the browser never sees the app's hop-by-hop headers. The relay keeps
//     encoded bytes and their Content-Encoding and Content-Length together.
//   - nothing at all is sent to an app that is not RUNNING. A stopped app's
//     port is just a free port, and any local process can be sitting on it.
//
// WebSocket upgrades never reach here - the arm refuses them above this module
// (the WebSocket relay handles them).

import type { AppRecord } from "../shared/types.ts";
import { APP_PROXY_SECRET_HEADER } from "./app-proxy-secret.ts";
import {
  appRegistrationKey,
  listLiveApps,
  liveRegistration,
  watchAppAccess,
  watchAppRetirement,
  watchStrangers,
  type AppLister,
} from "./app-lifecycle.ts";
import {
  STRANGER_BODY_MAX_BYTES,
  limitedBody,
  logRelayFailure,
  takeStrangerPlace,
} from "./stranger-limits.ts";
import type { AppRegistry } from "./app-registry.ts";
import type { AppRuntime, AppSupervisor } from "./app-supervisor.ts";
import { createAppPortCheck } from "./app-port-owner.ts";
import { anyMemberOsUser } from "./member-os-users.ts";
import { APP_COOKIE_NAME } from "./app-auth.ts";
import { isSessionCookieName } from "./auth.ts";
import { isEmailCodeCookieName } from "./email-code-cookie.ts";
import { isCompanyPendingCookieName } from "./company-sign-in/pending-cookie.ts";
import { setAppFramingPolicy } from "./app-framing.ts";
import { directDocumentRequest, injectAppMark } from "./app-mark.ts";
import { framedDocumentRequest, injectAppView } from "./app-view-script.ts";
import {
  APP_BODY_TOO_LARGE_BODY,
  APP_BUSY_BODY,
  APP_STOPPED_BODY,
  APP_UNREACHABLE_BODY,
  APP_NOT_RELAYED_BODY,
  AUTH_REQUIRED_BODY,
  neutral,
} from "./app-host-responses.ts";

// How long the app has to produce RESPONSE HEADERS. Cleared the moment they
// arrive: a stream that then runs for a day is a feature (SSE), so this can
// never become a total-duration cap.
export const APP_RELAY_TTFB_MS = 30_000;

// How long a started response may move no bytes before the relay gives up on
// it. This is the case abort propagation cannot see: the client is still
// attached and the app is still connected, but nothing is coming. It is a
// dead-upstream reclamation bound, not a liveness policy - an app that means to
// hold a stream open across a quiet period (SSE, long-poll) has to send a
// heartbeat inside this window, which is what every SSE implementation does
// anyway. Deliberately generous, because the cost of it being wrong is a
// working stream cut off.
export const APP_RELAY_STALL_MS = 300_000;

// Concurrency, so one app - or one flood at one app - cannot occupy the
// office's whole event loop. Sanity bounds, not a quota anybody should notice.
export const APP_RELAY_MAX_CONCURRENT_PER_APP = 128;
export const APP_RELAY_MAX_CONCURRENT_TOTAL = 512;

// A member's request-body size is NOT capped here (a stranger's is:
// stranger-limits.ts). The listener's own maxRequestBodySize
// already applies - the app-host arm is the same Bun.serve as the office - so a
// second number here would be one more thing to keep consistent with the
// office's own story, buying no behavior it does not already have.

// RFC 7230 section 6.1: connection-specific, never forwarded by a proxy in
// either direction. `Connection` also NAMES further headers that are
// connection-specific for this message; those are collected per-message below.
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

// Headers the RELAY owns on the way in. A client-supplied value is dropped
// before ours is written, so an app can trust these exactly as far as it trusts
// isomux - and no further, which is the honest position.
const RELAY_OWNED_REQUEST_HEADERS = new Set([
  "host",
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-port",
  "x-forwarded-proto",
]);

// The whole X-Isomux- namespace is the relay's too, so a header added to it
// later cannot be pre-filled by a client while nobody remembers to strip it.
// An app therefore cannot use X-Isomux-* headers of its own.
const RELAY_OWNED_HEADER_PREFIX = "x-isomux-";

// Cookies that never leave the office, whoever sent them.
//
// `__Host-isomux_app` is the load-bearing one and the explicit handoff:
// it is the credential that opens THIS app, and an app holding it could open
// itself as its own visitor. The office session names (any office's, and the
// bare names an office on an older release writes) are stripped for the same
// reason one level up - an app handed a live office session could act as that
// user against the office API. No browser sends any of them to a child host (all
// are host-only), so a request carrying one was hand-built, and there is
// nothing to preserve for it. The pending cookie of an email sign-in
// (isomux_email_code_<office id>) goes too: with the code from the mail it
// signs a browser in.
//
// Names are matched EXACTLY (an office id is exactly 12 lowercase hex
// characters), and cookie names are case-sensitive (RFC 6265): an app's own
// `isomux_session_id` or `ISOMUX_SESSION` is its own business and passes
// through.
function isStrippedCookieName(name: string): boolean {
  return (
    name === APP_COOKIE_NAME ||
    isSessionCookieName(name) ||
    isEmailCodeCookieName(name) ||
    isCompanyPendingCookieName(name)
  );
}

// Statuses defined to carry no body. A `Response` built with one of these and a
// body is a framing error waiting to happen, and there is nothing to stream.
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

// The header names a message's own `Connection` header nominates as
// connection-specific. Comma-separated, case-insensitive tokens.
function connectionNominated(headers: Headers): Set<string> {
  const out = new Set<string>();
  const value = headers.get("connection");
  if (!value) return out;
  for (const token of value.split(",")) {
    const name = token.trim().toLowerCase();
    if (name.length > 0) out.add(name);
  }
  return out;
}

// The Cookie header with every isomux credential removed, or null when nothing
// is left worth sending. Splitting on `;` is the whole grammar: cookie VALUES
// cannot contain a semicolon or a comma unquoted, so there is no ambiguity to
// get wrong here.
function stripIsomuxCookies(header: string | null): string | null {
  if (header === null) return null;
  const kept: string[] = [];
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    if (trimmed.length === 0) continue;
    const eq = trimmed.indexOf("=");
    const name = eq === -1 ? trimmed : trimmed.slice(0, eq);
    if (isStrippedCookieName(name)) continue;
    kept.push(trimmed);
  }
  return kept.length > 0 ? kept.join("; ") : null;
}

// Keyed by the app's ISSUANCE - label plus generation - and never by its name.
// A name is reusable: an app can be deleted and re-registered while one of its
// responses is still unwinding, and a release from the dead app must not
// decrement the live one's bucket. A label is issued once, forever.
function permitKey(app: AppRecord): string {
  return appRegistrationKey(app);
}

const perApp = new Map<string, number>();
let totalInFlight = 0;

interface Permit {
  release(): void;
}

// Both counters move in ONE synchronous turn, and neither moves until BOTH
// limits have said yes - so there is no half-taken permit to roll back, and no
// leaked count when the two disagree.
function acquirePermit(
  key: string,
  limits: { perApp: number; total: number },
): Permit | null {
  const forApp = perApp.get(key) ?? 0;
  if (forApp >= limits.perApp) return null;
  if (totalInFlight >= limits.total) return null;
  perApp.set(key, forApp + 1);
  totalInFlight++;
  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      totalInFlight--;
      const left = (perApp.get(key) ?? 1) - 1;
      // Buckets are deleted at zero: a map that only ever grows is a leak with
      // a slow fuse, and app labels are issued forever.
      if (left <= 0) perApp.delete(key);
      else perApp.set(key, left);
    },
  };
}

export function _testRelayInFlight(): { total: number; perApp: number } {
  let max = 0;
  for (const count of perApp.values()) max = Math.max(max, count);
  return { total: totalInFlight, perApp: max };
}

export function _testResetRelay(): void {
  perApp.clear();
  totalInFlight = 0;
}

// The peer address as an `X-Forwarded-For` node.
//
// Bun reports a loopback peer on a dual-stack socket as `::ffff:127.0.0.1` -
// the IPv4-mapped IPv6 form, which auth-middleware.ts already has to know about.
// It is the same address written a way most XFF parsers have never seen, so the
// mapping is unwrapped here. A genuine IPv6 peer is written bare, which is what
// every terminator that writes this header does; the bracketed form belongs to
// the `Forwarded` header's grammar, not this one.
function forwardedForValue(peer: string | null): string | null {
  if (peer === null || peer.length === 0) return null;
  const mapped = /^::ffff:((?:[0-9]{1,3}\.){3}[0-9]{1,3})$/i.exec(peer);
  return mapped ? mapped[1] : peer;
}

// The signed-in member behind a relayed request. Null when there is none: a
// screenshot capture, or a request the office makes itself.
export interface AppMember {
  id: string;
  name: string;
}

// The headers the app sees. `peerAddress` is the TCP peer of the office's own
// listener - which, on every deployment that has app hostnames, is the local
// terminator rather than the browser. That is deliberate and it is the honest
// answer: the office socket is directly reachable, so an inbound
// `X-Forwarded-For` is client-settable and cannot be promoted to
// truth by relaying it. An app therefore learns who connected to the office,
// not who the user is. Absent peer -> no header at all, rather than a literal
// "unknown" sitting where an address belongs.
//
// `member` is who the app gets to know about instead: the member the gate
// admitted, as X-Isomux-Member-Id and X-Isomux-Member-Name. The name is
// percent-encoded because a display name may be non-ASCII and a header value
// may not.
//
// `proxySecret` is the app's own proxy secret (app-proxy-secret.ts), set on
// every relayed request as X-Isomux-Proxy-Secret, with a member or without.
export function buildUpstreamHeaders(
  req: Request,
  appHost: string,
  peerAddress: string | null | undefined,
  member: AppMember | null,
  proxySecret: string,
): Headers {
  const drop = connectionNominated(req.headers);
  const out = new Headers();
  for (const [name, value] of req.headers) {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower) || drop.has(lower)) continue;
    if (RELAY_OWNED_REQUEST_HEADERS.has(lower)) continue;
    if (lower.startsWith(RELAY_OWNED_HEADER_PREFIX)) continue;
    if (lower === "cookie") continue; // handled below
    out.set(name, value);
  }
  const cookie = stripIsomuxCookies(req.headers.get("cookie"));
  if (cookie !== null) out.set("Cookie", cookie);
  // The VERIFIED host - the normalized name the arm matched against the
  // registry - never the raw `Host` line the client wrote.
  out.set("Host", appHost);
  out.set("X-Forwarded-Host", appHost);
  // The app-host arm only exists on an https office, so this is a constant
  // rather than a reading of anything.
  out.set("X-Forwarded-Proto", "https");
  const forwardedFor = forwardedForValue(peerAddress ?? null);
  if (forwardedFor !== null) out.set("X-Forwarded-For", forwardedFor);
  out.set(APP_PROXY_SECRET_HEADER, proxySecret);
  if (member !== null) {
    out.set("X-Isomux-Member-Id", member.id);
    out.set("X-Isomux-Member-Name", encodeURIComponent(member.name));
  }
  return out;
}

function buildDownstreamHeaders(upstream: Response): Headers {
  const drop = connectionNominated(upstream.headers);
  const out = new Headers();
  for (const [name, value] of upstream.headers) {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower) || drop.has(lower)) continue;
    // Set-Cookie is handled below: iterating a Headers object folds repeated
    // field lines into one comma-joined value, and an `Expires` date contains a
    // comma - so re-appending that string would hand the browser one malformed
    // cookie instead of two good ones.
    if (lower === "set-cookie") continue;
    out.set(name, value);
  }
  // getSetCookie() is the multi-value read; append is the multi-value write.
  for (const line of upstream.headers.getSetCookie()) {
    out.append("Set-Cookie", line);
  }
  return out;
}

// A page's framed answer can differ from its direct one (the app-view script,
// or the mark of a public app), so a cache must keep them apart. Every GET HTML
// answer says so, framed or not: the direct copy must not be reused for a frame
// either.
function varyOnFrame(req: Request, headers: Headers): void {
  if (req.method !== "GET") return;
  const type = headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  if (type !== "text/html") return;
  const vary = headers.get("Vary");
  if (vary?.trim() === "*") return;
  headers.set("Vary", vary ? `${vary}, Sec-Fetch-Dest` : "Sec-Fetch-Dest");
}

export interface RelayContext {
  app: AppRecord;
  host: string;
  // The SAME registry snapshot the arm matched the label against. Passed in
  // rather than re-read: a second read is a second answer, and it is also what
  // makes the supervisor's state cache hit (it keys on the exact set of names
  // asked for, and clears itself on a miss).
  apps: readonly AppRecord[];
  supervisor: AppSupervisor;
  // Read once per relayed request, inside a guard: `requestIP` is a socket
  // question, and a socket that has already gone away is not an error case
  // worth failing a response over.
  peer?: () => string | null | undefined;
  // The member the gate admitted. Absent or null: no member headers.
  member?: AppMember | null;
  // A person who is not signed in, let in by the door of a public app
  // (app-public.ts). Never inferred from a missing member: the office's own
  // requests and a screenshot capture have none either.
  stranger?: boolean;
  // Whether the caller whom the gate admitted may still use the app, asked for
  // as long as the request lives. Absent for a stranger (watchStrangers ends
  // theirs) and for the office's own requests.
  access?: { allowed: (app: AppRecord) => boolean; registry: AppRegistry };
  // The app's proxy secret (app-proxy-secret.ts). Throws when it cannot be
  // computed; the relay then answers 502 rather than relay without it.
  proxySecret: () => string;
  // Test seams, so a stall can be provoked in milliseconds instead of five
  // minutes, a cap in two requests instead of five hundred, and the upstream
  // answer at exactly the moment a test says.
  stallMs?: number;
  ttfbMs?: number;
  maxPerApp?: number;
  maxTotal?: number;
  maxStrangerBody?: number;
  fetch?: typeof fetch;
  // Tests: the text of /proc/net/tcp and /proc/net/tcp6.
  readSocketTable?: (path: string) => string;
}

function peerAddress(ctx: RelayContext): string | null {
  try {
    return ctx.peer?.() ?? null;
  } catch {
    return null;
  }
}

// PROOF THE APP IS UP, before anything opens a socket. Not "proof it is down":
// a missing entry, `activating`, `failed` and `unknown` all refuse, because a
// port whose app is not running is a port anything on this box can be listening
// on. An externally-started app may briefly 503 while systemd reports
// `activating`, which is the right side to be wrong on.
//
// The WHOLE step lives here - the supervisor read, its failure mode, the
// decision, and the bytes of the refusal - rather than as a fragment each relay
// re-assembles. Two relays (HTTP here, WebSocket in app-ws-relay.ts) have to
// answer this question identically and in the same position in their sequence:
// before a permit, before a socket. A shared boolean would have let the refusal
// wording or the ordering drift apart; a shared decision cannot.
export function proveAppRunning(ctx: {
  app: AppRecord;
  stranger?: unknown;
  apps: readonly AppRecord[];
  supervisor: AppSupervisor;
}): { ok: true } | { ok: false; response: Response } {
  // A stranger is here because the door proved that this app runs, in its
  // sandbox (app-public.ts). The question below asks the runner of every member
  // with an app, on the office's thread, and a member's runner can hang.
  if (ctx.stranger) return { ok: true };
  let runtime: AppRuntime | undefined;
  try {
    runtime = ctx.supervisor
      .states(ctx.apps.map((app) => app.name))
      .get(ctx.app.name);
  } catch (err) {
    logRelayFailure(
      { key: permitKey(ctx.app), stranger: false },
      "[app-proxy] supervisor unreadable; refusing app:",
      err,
    );
    return { ok: false, response: neutral(503, APP_STOPPED_BODY) };
  }
  if (runtime?.state !== "running") {
    return { ok: false, response: neutral(503, APP_STOPPED_BODY) };
  }
  return { ok: true };
}

// The app's proxy secret, or the 502 that refuses the request without it. The
// two relays ask in the same position: after proving the app runs, before a
// permit or a socket.
export function readProxySecret(ctx: {
  app: AppRecord;
  stranger?: unknown;
  proxySecret: () => string;
}): { ok: true; secret: string } | { ok: false; response: Response } {
  try {
    return { ok: true, secret: ctx.proxySecret() };
  } catch {
    logRelayFailure(
      { key: permitKey(ctx.app), stranger: !!ctx.stranger },
      `[apps] "${ctx.app.name}": the proxy secret could not be computed; the request was not relayed`,
    );
    return { ok: false, response: neutral(502, APP_NOT_RELAYED_BODY) };
  }
}

// THE PORT BELONGS TO THE APP'S OS USER, before a socket opens and the proxy
// secret leaves (app-port-owner.ts). Asked at every request and every
// upgrade, with no cache, in the same synchronous turn as the connect.
export function proveAppPortOwner(ctx: {
  app: AppRecord;
  stranger?: unknown;
  supervisor: AppSupervisor;
  readSocketTable?: (path: string) => string;
}): { ok: true } | { ok: false; response: Response } {
  const appUid = ctx.supervisor.appUid?.bind(ctx.supervisor);
  if (!appUid) return { ok: true };
  const verdict = createAppPortCheck({
    appUid,
    platform: process.platform,
    anyIsolated: anyMemberOsUser,
    read: ctx.readSocketTable,
    log: (line) =>
      logRelayFailure(
        { key: permitKey(ctx.app), stranger: !!ctx.stranger },
        line,
      ),
  })(ctx.app);
  if (verdict.ok) return { ok: true };
  // Nothing listens: the answer of a connect that fails.
  const body =
    verdict.uids.length === 0 ? APP_UNREACHABLE_BODY : APP_NOT_RELAYED_BODY;
  return { ok: false, response: neutral(502, body) };
}

export async function relayToApp(
  req: Request,
  ctx: RelayContext,
): Promise<Response> {
  const ac = new AbortController();
  let terminateStartedResponse = (_reason: string): void => {};
  const cutOff = (reason: string): void => {
    ac.abort();
    terminateStartedResponse(reason);
  };
  const stopWatchingRetirement = watchAppRetirement(ctx.app, () =>
    cutOff("app registration retired"),
  );
  let madePrivate = false;
  const stopWatchingStrangers = ctx.stranger
    ? watchStrangers(ctx.app, () => {
        madePrivate = true;
        cutOff("app is private");
      })
    : null;
  const stopWatching = (): void => {
    stopWatchingRetirement();
    stopWatchingStrangers?.();
  };
  const running = proveAppRunning(ctx);
  if (!running.ok) {
    stopWatching();
    return running.response;
  }
  const proxySecret = readProxySecret(ctx);
  if (!proxySecret.ok) {
    stopWatching();
    return proxySecret.response;
  }
  const portOwner = proveAppPortOwner(ctx);
  if (!portOwner.ok) {
    stopWatching();
    return portOwner.response;
  }

  const hasRequestBody = req.method !== "GET" && req.method !== "HEAD";
  let requestBody = hasRequestBody ? req.body : undefined;
  let bodyTooLarge = false;
  if (ctx.stranger && hasRequestBody) {
    const limited = limitedBody(
      req,
      ctx.maxStrangerBody ?? STRANGER_BODY_MAX_BYTES,
      () => {
        bodyTooLarge = true;
        cutOff("request body too large");
      },
    );
    if (limited.refused) {
      stopWatching();
      return neutral(413, APP_BODY_TOO_LARGE_BODY);
    }
    requestBody = limited.body;
  }

  const place = ctx.stranger
    ? takeStrangerPlace("http", permitKey(ctx.app))
    : null;
  const permit =
    ctx.stranger && place === null
      ? null
      : acquirePermit(permitKey(ctx.app), {
          perApp: ctx.maxPerApp ?? APP_RELAY_MAX_CONCURRENT_PER_APP,
          total: ctx.maxTotal ?? APP_RELAY_MAX_CONCURRENT_TOTAL,
        });
  if (permit === null) {
    place?.release();
    stopWatching();
    return neutral(429, APP_BUSY_BODY);
  }

  // The caller may lose access at any moment until the last byte: while the app
  // still thinks, or in the middle of an event stream that never ends.
  const { access } = ctx;
  let accessLost = false;
  const recheckAccess = (list: AppLister = listLiveApps): void => {
    if (!access || ac.signal.aborted) return;
    const live = liveRegistration(list(access.registry), ctx.app);
    if (live !== null && access.allowed(live)) return;
    accessLost = true;
    cutOff("access lost");
  };
  const stopWatchingAccess = access ? watchAppAccess(recheckAccess) : null;

  // Everything below releases EXACTLY ONCE, on every path out: a rejected
  // fetch, a bodyless response, the end of the stream, an error in it, the
  // client hanging up, a stall, or a throw nobody expected.
  const onClientGone = (): void => ac.abort();
  // Registered FIRST, then the past checked - `addEventListener` does not
  // replay an abort that already happened, and there is real time between the
  // office receiving this request and here (a state lookup and a permit). A
  // client can be gone by now, and starting an upstream request on its behalf
  // would be work nobody is waiting for. Checking before registering would
  // leave the opposite gap.
  req.signal.addEventListener("abort", onClientGone);
  if (req.signal.aborted) ac.abort();
  let ttfbTimer: ReturnType<typeof setTimeout> | null = null;
  // Set by the body guard, which owns the timer's lifetime; kept here so a
  // release from any other path still cannot leave one armed.
  let disarmStall: (() => void) | null = null;
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    if (ttfbTimer !== null) clearTimeout(ttfbTimer);
    ttfbTimer = null;
    disarmStall?.();
    disarmStall = null;
    req.signal.removeEventListener("abort", onClientGone);
    stopWatching();
    stopWatchingAccess?.();
    permit.release();
    place?.release();
  };
  // No line for an end that the caller, their lost access or the switch caused.
  const logFailure = (text: string, error: unknown): void => {
    if (accessLost) return;
    if (ctx.stranger && (req.signal.aborted || bodyTooLarge || madePrivate))
      return;
    logRelayFailure(
      { key: permitKey(ctx.app), stranger: !!ctx.stranger },
      `[app-proxy] ${ctx.app.hostLabel}: ${text}`,
      error,
    );
  };
  const failed = (): Response => {
    if (accessLost) return neutral(401, AUTH_REQUIRED_BODY);
    return bodyTooLarge
      ? neutral(413, APP_BODY_TOO_LARGE_BODY)
      : neutral(502, APP_UNREACHABLE_BODY);
  };

  try {
    const url = new URL(req.url);
    const marked = ctx.app.public === true && directDocumentRequest(req);
    // Loopback and the registry's own port, always. Nothing from the request
    // decides where this connects.
    const target = `http://127.0.0.1:${ctx.app.port}${url.pathname}${url.search}`;

    ttfbTimer = setTimeout(() => ac.abort(), ctx.ttfbMs ?? APP_RELAY_TTFB_MS);
    let upstream: Response;
    try {
      const upstreamHeaders = buildUpstreamHeaders(
        req,
        ctx.host,
        peerAddress(ctx),
        ctx.member ?? null,
        proxySecret.secret,
      );
      // Isomux adds to such a page, which needs plain bytes.
      if (marked || framedDocumentRequest(req))
        upstreamHeaders.set("Accept-Encoding", "identity");
      // The browser may hold a copy without the mark, from before the app was
      // public: a 304 would show it.
      if (marked && req.method === "GET") {
        upstreamHeaders.delete("If-None-Match");
        upstreamHeaders.delete("If-Modified-Since");
      }
      upstream = await (ctx.fetch ?? fetch)(target, {
        method: req.method,
        headers: upstreamHeaders,
        // Streamed, never buffered: an upload of any size and an SSE response
        // both have to work, and neither can if a body is read into memory
        // first. A `Content-Length` the client sent is preserved above, so the
        // app sees the same framing its caller used; `Transfer-Encoding` is
        // hop-by-hop and was dropped, so there is no ambiguity between them.
        body: requestBody,
        // A 3xx belongs to the browser: following it here would mean the relay
        // deciding where the user goes, and would silently turn one app's
        // redirect into a request the user never made.
        redirect: "manual",
        // Carry the app bytes unchanged with their encoding and length. Bun
        // versions decode different codings by default (measured 2026-10-10
        // on 1.3.11 and 1.4.2); the browser owns content decoding.
        decompress: false,
        signal: ac.signal,
      });
    } catch (err) {
      // Nothing has been written downstream yet, so the relay can still report
      // this failure honestly as a status.
      logFailure("upstream request failed:", err);
      release();
      return failed();
    } finally {
      // Headers are in (or will never come). Whatever happens to the body from
      // here is the stall guard's business, not this timer's.
      if (ttfbTimer !== null) clearTimeout(ttfbTimer);
      ttfbTimer = null;
    }

    // A session that only expired during the wait told nobody. The live record
    // is read only on a "no": the registry is a file, and this runs for every
    // request.
    if (access && !access.allowed(ctx.app)) recheckAccess();

    // The headers can arrive before the deadline and this line can run after
    // it: the timer, a hang-up, a retirement or a lost access then aborted a
    // fetch that had already resolved, and its body is dead. Answer as for an
    // abort a moment earlier, not with a 200 that carries nothing.
    if (ac.signal.aborted) {
      logFailure("upstream request aborted after headers:", ac.signal.reason);
      upstream.body?.cancel().catch(() => {});
      release();
      return failed();
    }

    const bodyless =
      req.method === "HEAD" ||
      NULL_BODY_STATUSES.has(upstream.status) ||
      upstream.body === null;
    const headers = buildDownstreamHeaders(upstream);
    varyOnFrame(req, headers);

    if (bodyless) {
      // Cancel rather than leave a body half-read holding the connection.
      upstream.body?.cancel().catch(() => {});
      release();
      setAppFramingPolicy(headers);
      return new Response(null, { status: upstream.status, headers });
    }

    const guarded = guardBody(upstream.body!, {
      stallMs: ctx.stallMs ?? APP_RELAY_STALL_MS,
      onStall: () => ac.abort(),
      onDone: release,
    });
    terminateStartedResponse = guarded.terminate;
    disarmStall = guarded.disarm;
    // Both read the app's own CSP, so they run before the framing policy adds
    // one.
    const page = new Response(guarded.body, {
      status: upstream.status,
      headers,
    });
    const response = marked
      ? injectAppMark(page)
      : injectAppView(page, req, ctx.app.name);
    setAppFramingPolicy(response.headers);
    return response;
  } catch (err) {
    // Nothing here is expected to throw - header rewriting, taking the reader,
    // building the Response. But if one of them does, the upstream request may
    // already be live, and releasing the permit while leaving it running would
    // be accounting that has lost track of a real connection. Abort first.
    logFailure("relay failed:", err);
    ac.abort();
    release();
    return neutral(502, APP_UNREACHABLE_BODY);
  }
}

// The response body, with a timer that resets on every chunk.
//
// Once these bytes are on the wire the status is spent: a connection reset
// halfway through a 200 cannot be retroactively turned into a 502, and pretending
// otherwise would mean buffering the whole response to find out. So a failure
// here terminates the stream and the client sees a truncated response, which is
// exactly what it is - the same thing it would see from the app directly.
function guardBody(
  upstream: ReadableStream<Uint8Array>,
  opts: { stallMs: number; onStall: () => void; onDone: () => void },
): {
  body: ReadableStream<Uint8Array>;
  disarm: () => void;
  terminate: (reason: string) => void;
} {
  const reader = upstream.getReader();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
  let finished = false;
  const disarm = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  // Always through disarm first: an armed timer that is merely forgotten still
  // fires, and would abort a stream that is running perfectly well.
  const arm = (): void => {
    disarm();
    timer = setTimeout(opts.onStall, opts.stallMs);
  };
  const finish = (): void => {
    if (finished) return;
    finished = true;
    disarm();
    opts.onDone();
  };
  const terminate = (reason: string): void => {
    if (finished) return;
    // Retirement aborts fetch first, so this reader can already be errored.
    reader.cancel(reason).catch(() => {});
    finish();
    controllerRef?.error(new DOMException(reason, "AbortError"));
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
    },
    // ARMED ONLY ACROSS A PENDING READ, which is the whole distinction this
    // guard has to draw. "The app has produced nothing" and "the client has not
    // consumed what the app produced" look identical from a timer that runs
    // continuously, and they are opposites: the second one is BACKPRESSURE, the
    // thing streaming exists to do. A chunk sitting in the downstream queue
    // waiting for a slow reader must not kill a healthy app.
    //
    // It also keeps the abort path honest. An abort can only be noticed by a
    // read that rejects, so arming while no read is outstanding could fire a
    // timer that nothing catches - aborting the upstream and leaving this
    // stream, and its permit, waiting for a client that is still perfectly
    // happy.
    async pull(controller) {
      if (finished) return;
      arm();
      try {
        const { done, value } = await reader.read();
        disarm();
        if (done) {
          finish();
          controller.close();
          return;
        }
        controller.enqueue(value);
      } catch (err) {
        if (finished) return;
        finish();
        controller.error(err);
      }
    },
    // The client hung up, or the office tore the response down. Cancel the
    // upstream reader and abort the fetch. On Bun 1.4.2 (2026-10-22) the
    // reader cancel alone already closes the app connection; the abort keeps
    // that from depending on the runtime.
    cancel(reason) {
      opts.onStall();
      finish();
      reader.cancel(reason).catch(() => {});
    },
  });
  return { body, disarm, terminate };
}
