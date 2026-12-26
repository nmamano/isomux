// The log lines that say why a browser is not signed in, or which session it
// uses. Never a cookie value or a token.

import { createHash } from "crypto";
import {
  othersOverridden,
  type SessionCookieSlot,
  type SessionCookies,
  type SessionLookup,
} from "./auth.ts";

// Why the bearer path of the HTTP gate gave no identity. `empty` is
// "Authorization: Bearer" with no token, which curl sends when the variable
// it names is unset. `caller_closed` is a machine token whose caller closed
// its connection, so the office could not check its address.
// `revoked` names the agent or run that held the token, never the token.
export type BearerRefusal =
  | {
      state:
        | "none"
        | "empty"
        | "malformed"
        | "unknown"
        // A good API token of a member whom company sign-in paused.
        | "paused"
        | "off_box"
        | "caller_closed";
    }
  | { state: "revoked"; holder: string };

export type BrowserSessionDiagnostic =
  | { outcome: "cookie_absent"; gate: "http" | "ws"; bearer?: BearerRefusal }
  | {
      outcome: "cookie_rejected";
      gate: "http" | "ws";
      selected: SessionCookieSlot;
      othersPresent: boolean;
      marker?: string;
      bearer?: BearerRefusal;
    }
  | {
      outcome: "session_matched";
      gate: "ws";
      selected: SessionCookieSlot;
      sessionPrefix: string;
    };

// Browser-lockout diagnostics deliberately cover only the two auth gates:
// authenticate() and the /ws upgrade. handleLogout and
// redirectConsumedVisitorIfSignedIn also read cookies, but a rejection there
// is not evidence that a browser was unexpectedly locked out.
//
// The ordinary HTTP hot path (a valid cookie under one of this office's names)
// returns before allocating a diagnostic object. A matched prefix is emitted
// only for a WS connection, rather than once for every HTTP request.
export function browserSessionDiagnostic(
  cookies: SessionCookies,
  lookup: SessionLookup | null,
  gate: "http" | "ws",
): BrowserSessionDiagnostic | null {
  const selected = cookies.selectedName;
  if (selected === null) return { outcome: "cookie_absent", gate };
  if (!lookup) {
    return {
      outcome: "cookie_rejected",
      gate,
      selected,
      // Only the office's fallback name, and only when the write name
      // hid it: a bare cookie is selected only when its session is live, so
      // it never overrides anything, and on HTTPS no other own name is read.
      othersPresent: othersOverridden(cookies, selected),
      // Non-reversible: distinguishes a recurring stale cookie from changing
      // ones; never the cookie value itself.
      marker: cookies.selected
        ? createHash("sha256")
            .update(cookies.selected)
            .digest("hex")
            .slice(0, 6)
        : undefined,
    };
  }
  if (gate === "http") return null;
  return {
    outcome: "session_matched",
    gate,
    selected,
    sessionPrefix: lookup.sessionPrefix,
  };
}

const SLOT_LABELS: Record<SessionCookieSlot, string> = {
  host: "__Host",
  plain: "plain",
  bareHost: "bare__Host",
  barePlain: "bare_plain",
};

const BROWSER_DIAGNOSTIC_WINDOW_MS = 60_000;
const BROWSER_DIAGNOSTIC_KEY_LIMIT = 256;
let browserDiagnosticWindowStartedAt = 0;
const browserDiagnosticKeys = new Set<string>();
let browserDiagnosticCapReported = false;

function browserFamily(userAgent: string | null): string {
  if (!userAgent) return "Unknown/Unknown";
  const browser = /Edg\//.test(userAgent)
    ? "Edge"
    : /OPR\//.test(userAgent)
      ? "Opera"
      : /Chrome\//.test(userAgent)
        ? "Chrome"
        : /Firefox\//.test(userAgent)
          ? "Firefox"
          : /Safari\//.test(userAgent)
            ? "Safari"
            : "Other";
  const os = /Windows/.test(userAgent)
    ? "Windows"
    : /(?:iPhone|iPad|iPod)/.test(userAgent)
      ? "iOS"
      : /Android/.test(userAgent)
        ? "Android"
        : /Macintosh|Mac OS X/.test(userAgent)
          ? "macOS"
          : /Linux/.test(userAgent)
            ? "Linux"
            : "Other";
  return `${browser}/${os}`;
}

export function formatBrowserSessionDiagnostic(
  diagnostic: BrowserSessionDiagnostic,
  req: Request,
): string {
  const rawPath = new URL(req.url).pathname;
  // /i/<token> carries a live invite credential. Non-GET requests can reach
  // the auth wall, so collapse every such path before it enters a log or a
  // dedupe key. No other office route carries an opaque secret in its path.
  const path = (rawPath.startsWith("/i/") ? "/i/<redacted>" : rawPath).slice(
    0,
    120,
  );
  const bearer =
    "bearer" in diagnostic && diagnostic.bearer
      ? `bearer=${diagnostic.bearer.state}${diagnostic.bearer.state === "revoked" ? ` holder=${diagnostic.bearer.holder}` : ""} `
      : "";
  const context = `${bearer}gate=${diagnostic.gate} path=${path} client=${browserFamily(req.headers.get("user-agent"))}`;
  switch (diagnostic.outcome) {
    case "cookie_absent":
      return `[auth] browser session cookie absent ${context}`;
    case "cookie_rejected": {
      const selection = `selected=${SLOT_LABELS[diagnostic.selected]}${diagnostic.othersPresent ? " others_overridden=yes" : ""}`;
      const detail = diagnostic.marker
        ? `${selection} marker=${diagnostic.marker}`
        : selection;
      return `[auth] browser session cookie rejected as invalid or stale ${detail} ${context}`;
    }
    case "session_matched":
      return `[auth] browser session matched ${diagnostic.sessionPrefix}… selected=${SLOT_LABELS[diagnostic.selected]} ${context}`;
  }
}

export function emitBrowserSessionDiagnostic(
  diagnostic: BrowserSessionDiagnostic | null,
  req: Request,
  now = Date.now(),
): void {
  if (!diagnostic) return;
  const line = formatBrowserSessionDiagnostic(diagnostic, req);
  if (now - browserDiagnosticWindowStartedAt >= BROWSER_DIAGNOSTIC_WINDOW_MS) {
    browserDiagnosticWindowStartedAt = now;
    browserDiagnosticKeys.clear();
    browserDiagnosticCapReported = false;
  }
  if (browserDiagnosticKeys.has(line)) return;
  if (browserDiagnosticKeys.size >= BROWSER_DIAGNOSTIC_KEY_LIMIT) {
    if (!browserDiagnosticCapReported) {
      browserDiagnosticCapReported = true;
      console.log("[auth] browser session diagnostics capped for this window");
    }
    return;
  }
  browserDiagnosticKeys.add(line);
  console.log(line);
}

export function _testResetBrowserSessionDiagnostics(): void {
  browserDiagnosticWindowStartedAt = 0;
  browserDiagnosticKeys.clear();
  browserDiagnosticCapReported = false;
}
