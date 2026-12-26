// The office's own address (origin), and the boot state that decides whether
// anybody outside this machine can reach it.

import { hasOwner } from "./users.ts";

// Precedence: office-config.json's `publicOrigin` (registered via
// setPublicOriginFallback at boot) > localhost fallback. The config value is
// operator-authored; we never infer the origin from request headers.
let cachedFallbackOrigin: string | null = null;

export function setPublicOriginFallback(origin: string | null): void {
  cachedFallbackOrigin = origin;
}

// The actual bound loopback port. Production sets this to server.port (== PORT,
// so the localhost fallback stays byte-for-byte unchanged); the in-process test
// harness boots on an ephemeral port and sets it to that port, so origin checks
// (WS upgrade + HTTP form posts) and minted localhost URLs match the real
// listener instead of a hardcoded 4000. Null until startServer sets it, in
// which case the legacy process.env.PORT || "4000" fallback applies.
let boundLoopbackPort: number | null = null;
export function setLoopbackOriginPort(port: number | null): void {
  boundLoopbackPort = port;
}
// The effective loopback port: the actual bound port when startServer set it
// (tests use an ephemeral port), else process.env.PORT, else 4000.
export function loopbackPort(): string {
  return String(boundLoopbackPort ?? process.env.PORT ?? "4000");
}
function loopbackOrigin(): string {
  return `http://localhost:${loopbackPort()}`;
}

// Captured once at boot via freezeBootState(). Three predicates derive from
// the captured values:
//   isProcessPreClaim()     - true if this process started before any owner
//                             existed. Drives the setup banner and the
//                             setup key.
//   isOutsideReachabilityBlocked() - true before claim or while external
//                             access is disabled. Drives public-origin,
//                             cookie, invite-URL, and Access-pane policy.
//   isProcessBoundLoopback() - true when outside reachability is blocked or
//                             networkBind explicitly selects loopback. Drives
//                             only the OS listener.
// Both decisions are locked at boot. A restart applies access or bind changes,
// and a successful claim cannot change either policy mid-process.
let bootHadOwner: boolean | null = null;
let bootExternalAccess: boolean | null = null;
let bootNetworkBind: "auto" | "loopback" | "all" | null = null;

export function freezeBootState(opts: {
  externalAccess: boolean;
  networkBind: "auto" | "loopback" | "all";
}): void {
  bootHadOwner = hasOwner();
  bootExternalAccess = opts.externalAccess;
  bootNetworkBind = opts.networkBind;
}

// Auto-init safety net: if freezeBootState() wasn't called (e.g. tests
// importing auth.ts standalone), default to the strictest interpretation
// - pre-claim, loopback-only - so callers can't accidentally mint a
// Secure-flagged cookie over an HTTP connection.
function ensureBootCaptured(): void {
  if (bootHadOwner === null) bootHadOwner = hasOwner();
  if (bootExternalAccess === null) bootExternalAccess = false;
  if (bootNetworkBind === null) bootNetworkBind = "loopback";
}

export function isProcessPreClaim(): boolean {
  ensureBootCaptured();
  return bootHadOwner === false;
}

export function isProcessBoundLoopback(): boolean {
  return isOutsideReachabilityBlocked() || bootNetworkBind === "loopback";
}

export function isOutsideReachabilityBlocked(): boolean {
  ensureBootCaptured();
  return bootHadOwner === false || bootExternalAccess !== true;
}

export function buildPublicOrigin(): {
  origin: string;
  isHttps: boolean;
  source: "config" | "localhost";
} {
  // Outside reachability blocked (pre-claim, or external access off): the
  // configured public origin can't be reached anyway. Using it here would
  // mismatch the connection: the cookie's Secure flag would be set
  // (configured origin is HTTPS) and the browser would reject the cookie on
  // the actual HTTP loopback connection. Force the localhost fallback so
  // cookie attributes, allowed-origin checks, and minted URLs all match the
  // connection. The JSON value re-engages on the next process boot when
  // external access can be turned on. The listener bind is separate policy.
  if (isOutsideReachabilityBlocked()) {
    const fallback = loopbackOrigin();
    return { origin: fallback, isHttps: false, source: "localhost" };
  }
  if (cachedFallbackOrigin) {
    return {
      origin: cachedFallbackOrigin,
      isHttps: cachedFallbackOrigin.startsWith("https://"),
      source: "config",
    };
  }
  const fallback = loopbackOrigin();
  return { origin: fallback, isHttps: false, source: "localhost" };
}

// Return the boot captures and the origin/port to the state of a process
// that never booted; the next read falls back to the strict pre-boot default.
// Tests only: the harness calls it on stop(), so a later test file in the same
// process does not inherit the last boot's public origin.
export function _testResetBootState(): void {
  bootHadOwner = null;
  bootExternalAccess = null;
  bootNetworkBind = null;
  cachedFallbackOrigin = null;
  boundLoopbackPort = null;
}
