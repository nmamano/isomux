import type { RenewalRequest } from "./sign-in-link-renewal.ts";
import { recordAudit } from "./audit-store.ts";
// HTTP middleware + WS upgrade auth + /auth/* routes.
//
// The whole gating layer lives in this file so a future audit can read one
// file end-to-end and trace every request shape.

import {
  acceptEmailCode,
  acceptInvite,
  buildPublicOrigin,
  claimOwnership,
  confirmEmailInvite,
  clearCookieHeaders,
  logoutBySessionHash,
  peekInvite,
  expiredInviteRenewal,
  inviteCreatesMember,
  readSessionCookie,
  readSessionCookies,
  revalidateByHash,
  setCookieHeader,
  validateSession,
  type InvitePeek,
  type SessionLookup,
} from "./auth.ts";
import type { AcceptOk, ClaimErr } from "./auth.ts";
import {
  browserSessionDiagnostic,
  emitBrowserSessionDiagnostic,
  type BearerRefusal,
} from "./browser-session-log.ts";
import { readCappedBody } from "./app-thumbnails.ts";
import { OFFICE_MARKER_HEADER } from "./browser-office-gate.ts";
import {
  activeSetupKeyMatches,
  activeSetupKeySource,
  recordSetupKeyFailure,
  setupClaimBlocked,
  setupKeyFile,
} from "./setup-key.ts";
import { getUserById, getUserByName, hasOwner } from "./users.ts";
import { translatorForLanguage, translatorForRequest } from "./i18n.ts";
import type { Translator } from "../shared/i18n/translate.ts";
import { normalizeEmail } from "../shared/member-email.ts";
import {
  admitEmailLinkRequest,
  clientLimitApplies,
} from "./mail/email-sign-in-limits.ts";
import { emailSignInLive } from "./mail/email-sign-in-settings.ts";
import { enqueueEmailSignIn } from "./mail/email-sign-in-queue.ts";
import { runEmailSignInJob } from "./mail/email-sign-in.ts";
import { parseEmailCode } from "./mail/email-code.ts";
import { companySignInReady } from "../shared/company-sign-in.ts";
import {
  COMPANY_PAGES,
  handleCompanyCallback,
  handleCompanyStart,
  type CompanyPages,
} from "./company-sign-in/http.ts";
import { companyAllows } from "./company-sign-in/accounts.ts";
import {
  browserOnHold,
  companyRecordsDamaged,
  emailFieldShown,
} from "./company-sign-in/wall.ts";
import { companySignInLive } from "./company-sign-in/settings.ts";
import {
  clearPendingCookieHeader,
  newPendingValue,
  pendingCookieHeader,
  pendingHashOf,
  readPendingCookie,
} from "./email-code-cookie.ts";
import {
  MAX_PANEL_FRAGMENT_CHARS,
  PANEL_HASH_KEY,
  PANEL_SESSION_KEY,
} from "../shared/elevator-panel.ts";
import {
  SUPPORTED_LANGUAGES,
  type SupportedLanguageCode,
} from "../shared/languages.ts";
import { readBearerToken, type Identity } from "./identity/index.ts";
import { resolveToken, revokedTokenHolder } from "./identity/tokens.ts";
import { appIdentityFromToken } from "./app-tokens.ts";
import { resolveApiToken } from "./api-tokens.ts";
import { repliesOnlyLimits } from "../shared/api-token-limits.ts";
import { withMemberPack } from "./identity/member-pack.ts";
import { deriveAppHostDomain } from "./app-domain.ts";
import { ownerLoginCommand } from "./admin-cli.ts";
import { isInAppView } from "../shared/in-app-view.ts";
import { ADMIN_SOCKET_PATH } from "./config.ts";
import type { EnterpriseOutcome } from "./enterprise-seats.ts";
import { apiCapabilities } from "./policy/capabilities.ts";
import { identityFromSession } from "./identity/session.ts";
import type { RequestSource } from "./proxy-trust.ts";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// Fires after the office gets its first owner - either through the setup
// form (handleClaim → claimOwnership) or the legacy bootstrap-invite
// accept path (handleAccept where isBootstrap is true). Awaited best-effort
// after the session has persisted but before the redirect response is
// returned; the hook MUST NOT roll auth state back on its own failure, and
// the caller must log + swallow any throw. `null` resets for repeated test
// boots.
type OwnerCreatedCb = (opts: { username: string }) => Promise<void> | void;
let onOwnerCreated: OwnerCreatedCb | null = null;
export function setOnOwnerCreated(cb: OwnerCreatedCb | null): void {
  onOwnerCreated = cb;
}

// The Enterprise Contract seat gate (server/enterprise-seats.ts) for a legacy
// new-member invite, the one accept that adds a member. `null` resets for
// repeated test boots.
export interface InviteSeatGate {
  takeSeat<T>(add: () => Promise<T>): Promise<EnterpriseOutcome<T>>;
  release(): void;
}
let inviteSeatGate: (() => InviteSeatGate | null) | null = null;
export function setInviteSeatGate(gate: (() => InviteSeatGate | null) | null) {
  inviteSeatGate = gate;
}

// Opens the owner pages for a guest's renewal request (task 1492af52):
// server/sign-in-link-renewal.ts with the office's ask store. `null` resets
// for repeated test boots.
let inviteRenewalRequest: ((rawToken: string) => RenewalRequest) | null = null;
export function setInviteRenewalRequest(
  request: ((rawToken: string) => RenewalRequest) | null,
) {
  inviteRenewalRequest = request;
}

// Origin check. Reverse proxies are configured by the operator setting the
// office's public origin (office-config.json `publicOrigin`); we do not infer the origin from Host/X-Forwarded-Host
// because that's how WebSocket-hijacking bugs happen.
//
// Exact match, with no loopback exemption, stops a hostile page from driving a
// browser that holds a live session cookie. On a Caddy-fronted box, every public
// request arrives from 127.0.0.1, so a "loopback peer" exemption would disable
// it for all external traffic.
// On-box tooling must send the configured public origin verbatim.

export function checkOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  const { origin: expected } = buildPublicOrigin();
  return origin === expected;
}

// Standard response headers for every HTML surface (SPA shell, login,
// invite-accept, error pages). Two headers:
//
//   Referrer-Policy: no-referrer
//     The invite URL contains a bearer token. Without this header, a
//     future outbound link or subresource on the invite-accept page
//     could leak the token via the Referer header. Setting this also
//     covers back-button-to-bookmark navigations from a still-live
//     token. Suppressed for tokenless pages (claim form, etc) via the
//     `tokenInUrl: false` option - Chrome couples `Referrer-Policy:
//     no-referrer` to a privacy mode where top-level form POSTs send
//     `Origin: null` instead of the page origin, which breaks strict
//     same-origin checks on the form's POST handler. Tokenless URLs
//     have nothing to leak through Referer, so the trade-off is wrong
//     for them.
//
//   Strict-Transport-Security (HTTPS only)
//     HSTS protects later requests that start over HTTP (stale
//     bookmark, scheme-less hostname, HTTP redirect chain) by pinning
//     the origin to HTTPS for max-age. A direct HTTPS request is
//     protected by TLS validation independently - HSTS does not
//     improve that first HTTPS visit unless the domain is preloaded.
//     `includeSubDomains` is NOT set: an office origin on a shared
//     parent domain (e.g. `office.example.com` where the operator
//     doesn't own all of `*.example.com`) should not pin siblings to
//     HTTPS. Operators who want subdomain-wide HSTS can layer it at
//     their reverse proxy.
export function securityHeaders(opts?: {
  tokenInUrl?: boolean;
  // The app that the page frames (its short address).
  appOrigin?: string;
  // Who may frame the response: no one, or the office's own pages (a file in
  // chat, for the iPhone Home Screen file viewer).
  frameAncestors?: "none" | "self";
}): Record<string, string> {
  const frameAncestors = opts?.frameAncestors ?? "none";
  const tokenInUrl = opts?.tokenInUrl ?? true;
  const { origin, isHttps } = buildPublicOrigin();
  const appDomain = deriveAppHostDomain(origin, isHttps);
  const frameSources = ["'self'", "blob:", "data:"];
  // Images load only from the office itself: an outside image loads with no
  // click, so its URL could carry office data out (task 16f6b48c).
  const imageSources = ["'self'", "data:", "blob:"];
  let camera = "camera=()";
  // The page that frames an app shows the app's icon and lets it ask for the
  // camera. `self` is there because Chrome gives a frame only what the page
  // around it may use. Only a parsed https origin reaches the headers.
  if (opts?.appOrigin) {
    const url = URL.parse(opts.appOrigin);
    if (url?.protocol === "https:") {
      imageSources.push(url.origin);
      camera = `camera=(self "${url.origin}")`;
    }
  }
  if (appDomain) frameSources.push(`https://*.${appDomain}`);
  const csp = [
    "default-src 'self'",
    "base-uri 'self'",
    "connect-src 'self'",
    "font-src 'self'",
    "form-action 'self'",
    `frame-ancestors '${frameAncestors}'`,
    `frame-src ${frameSources.join(" ")}`,
    `img-src ${imageSources.join(" ")}`,
    "object-src 'none'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    ...(isHttps ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
  const h: Record<string, string> = {
    "Content-Security-Policy": csp,
    "Permissions-Policy": `${camera}, geolocation=(), microphone=(self), payment=(), usb=()`,
    "Referrer-Policy": tokenInUrl
      ? "no-referrer"
      : "strict-origin-when-cross-origin",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": frameAncestors === "self" ? "SAMEORIGIN" : "DENY",
    // Browser control finds office pages by this header.
    [OFFICE_MARKER_HEADER]: "1",
  };
  if (isHttps) {
    h["Strict-Transport-Security"] = "max-age=31536000";
  }
  return h;
}

// Headers for a file an agent or member put in chat. The office serves it from
// its own origin, so without these an opened HTML or SVG file would run as
// office content with the viewer's session. `sandbox` without
// allow-same-origin gives the page an opaque origin: its scripts still run,
// but the browser sends no session cookie for it and the socket upgrade
// rejects its Origin. withSecurityHeaders keeps a header that is already set,
// so this policy replaces the office one on these responses.
//
// The office's own pages may frame the file (frame-ancestors 'self',
// X-Frame-Options SAMEORIGIN): the iPhone Home Screen office shows a file in
// a frame, because a file opened as a page there leaves no way back
// (ui/log-view/file-viewer.tsx). Other origins, app hosts too, may not.
//
// The cache is private because access is checked per viewer: a shared cache
// must not serve the file to someone else. It is not immutable: storage
// pruning deletes unreferenced attachments, and a later save of the same name
// with other bytes then reuses the URL.
export function untrustedFileHeaders(): Record<string, string> {
  const office = securityHeaders({ frameAncestors: "self" });
  return {
    "Content-Security-Policy": `${office["Content-Security-Policy"]}; sandbox allow-scripts`,
    "X-Frame-Options": office["X-Frame-Options"],
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-cache",
  };
}

export function withSecurityHeaders(response: Response): Response {
  const headers = securityHeaders({ tokenInUrl: false });
  for (const [name, value] of Object.entries(headers)) {
    if (!response.headers.has(name)) response.headers.set(name, value);
  }
  return response;
}

export interface AuthOk {
  kind: "ok";
  // Present for the cookie path; absent for a bearer-only caller (agent/run
  // token, which has no cookie session). No consumer reads this beyond the
  // `kind` check today; it stays for the cookie callers that already relied
  // on it.
  session?: SessionLookup;
  // The resolved caller identity. Always set on an "ok" result:
  // a bearer token resolves to an agent/run identity, a cookie to a user
  // identity.
  identity: Identity;
}
export interface AuthRejected {
  kind: "rejected";
  // Set on a 401 when the request sent no usable bearer (none, empty or
  // malformed) and no session cookie, so the /api envelope can say so.
  missingCredentials?: true;
  // Set on a 401 when the bearer is a good API token of a paused member.
  memberPaused?: true;
  response: Response;
}

export type AuthResult = AuthOk | AuthRejected;

function wantsJson(req: Request): boolean {
  const accept = req.headers.get("accept") ?? "";
  return accept.includes("application/json") || !accept.includes("text/html");
}

function nextOf(req: Request): string {
  const { pathname, search } = new URL(req.url);
  return pathname + search;
}

function unauthorized(
  req: Request,
  officeName: string | null,
  onBox: boolean,
): Response {
  if (wantsJson(req)) {
    return new Response(JSON.stringify({ error: "unauthenticated" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }
  return new Response(
    renderLoginPage(
      translatorForVisitor(req, onBox),
      officeName,
      onBox,
      readPendingCookie(req) !== null,
      nextOf(req),
      browserOnHold(req),
    ),
    {
      status: 401,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        // Login page has no bearer token in its URL; skip Referrer-Policy:
        // no-referrer so any future form on this page wouldn't trip Chrome's
        // Origin: null behavior.
        ...securityHeaders({ tokenInUrl: false }),
      },
    },
  );
}

// The language a pre-sign-in page is written in (S9). The gating layer's own
// helpers answer who is asking - a bearer, a cookie session, or nobody - and
// server/i18n.ts turns that into a translator: a reader we already know reads
// their stored preference, a stranger reads what their browser asked for.
function translatorForVisitor(req: Request, onBox: boolean): Translator {
  const cookies = readSessionCookies(req);
  const identity = resolveIdentityForRequest(
    req,
    validateSession(cookies.selected || null),
    onBox,
  );
  return translatorForRequest(identity, req.headers.get("accept-language"));
}

// Browser-tab title for /auth/* and /i/<token> pages. Mirrors the format
// used by the SPA shell (see serveIndexHtml in server/office-front-door.ts) so the tab
// title stays consistent across authenticated and pre-auth surfaces. The suffix
// arrives translated; the frame around it is punctuation and a proper noun.
function authPageTitle(officeName: string | null, suffix: string): string {
  return officeName
    ? `${officeName} | Isomux - ${suffix}`
    : `Isomux - ${suffix}`;
}

// Gating function. Called at the top of every fetch handler.
//
// Every caller needs an identity: a bearer token (agent / cron-run / app /
// personal API) or a session cookie. `source` is the request's one
// classification in office-front-door.ts (server/proxy-trust.ts): agent, cron-run
// and app tokens count only on-box. There is no loopback bypass - the last three
// loopback-trusted prefixes (/tasks, the /cronjobs reads, /backup/status) were
// retired in favour of their bearer-gated /api equivalents, so a same-box agent
// presents its ISOMUX_AGENT_TOKEN and a same-box browser claims a cookie via
// /i/<token> instead of getting a half-functional landing page where HTTP works
// but WS doesn't.

export function authenticate(
  req: Request,
  source: Pick<RequestSource, "onBox" | "callerClosed">,
  opts?: { officeName?: string | null },
): AuthResult {
  // Origin check runs regardless of the cookie path. A user's browser
  // running on the same machine as the server can otherwise be tricked by
  // a malicious origin into mutating state via the agent-API endpoints
  // (CSRF). We allow missing-Origin (typical for agent curl, which never
  // sends one) but reject mismatched-Origin always.
  if (!SAFE_METHODS.has(req.method)) {
    const originHeader = req.headers.get("origin");
    if (originHeader && !checkOrigin(req)) {
      return {
        kind: "rejected",
        response: new Response(JSON.stringify({ error: "bad origin" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        }),
      };
    }
  }
  // Bearer is resolved BEFORE the cookie so `Authorization: Bearer ...` is
  // deterministic and a valid bearer wins; an invalid/garbage bearer is IGNORED
  // (treated like no Authorization) rather than becoming its own rejection, so a
  // valid cookie alongside it can still pass and an invalid bearer alone gets
  // the plain 401.
  //
  // A valid agent/run bearer clears this wall anywhere authenticate() gates.
  // What the caller may then DO is decided per route on the /api surface (the
  // capability + resource guards); this function only answers "is there an
  // identity".
  //
  // Off-box, an agent, cron-run or app token is ignored like an invalid one,
  // and the refusal is logged.
  const bearer = resolveBearerIdentity(req, source.onBox, (identity) =>
    logRefusedToken(identity, source.callerClosed),
  );
  if ("identity" in bearer) {
    return { kind: "ok", identity: bearer.identity };
  }
  const refusal: BearerRefusal =
    bearer.refusal.state === "off_box" && source.callerClosed
      ? { state: "caller_closed" }
      : bearer.refusal;
  const cookies = readSessionCookies(req);
  const session = validateSession(cookies.selected || null);
  const diagnostic = browserSessionDiagnostic(cookies, session, "http");
  // The line names why the bearer path gave no identity, so a refused agent
  // call explains itself in the log.
  emitBrowserSessionDiagnostic(
    diagnostic && diagnostic.outcome !== "session_matched"
      ? { ...diagnostic, bearer: refusal }
      : diagnostic,
    req,
  );
  if (!session) {
    const missing =
      diagnostic?.outcome === "cookie_absent" &&
      SENT_NO_BEARER.has(refusal.state);
    return {
      kind: "rejected",
      response: unauthorized(req, opts?.officeName ?? null, source.onBox),
      ...(missing ? { missingCredentials: true as const } : {}),
      ...(refusal.state === "paused" ? { memberPaused: true as const } : {}),
    };
  }
  return {
    kind: "ok",
    session,
    identity: withMemberPack(identityFromSession(session), getUserById),
  };
}

// The bearer-then-cookie identity precedence, factored out as a pure helper so
// the "a valid bearer wins over a valid cookie" contract is unit-testable
// without constructing a Server. authenticate() applies the same order. A
// valid bearer wins; an invalid bearer, or an agent, cron-run or app bearer
// off-box, is ignored; otherwise a cookie session (if any) yields a USER
// identity.
export function resolveIdentityForRequest(
  req: Request,
  cookieLookup: SessionLookup | null,
  onBox: boolean,
): Identity | null {
  const bearer = resolveBearerIdentity(req, onBox);
  if ("identity" in bearer) return bearer.identity;
  if (cookieLookup)
    return withMemberPack(identityFromSession(cookieLookup), getUserById);
  return null;
}

// The identity of the credential that authenticate() admitted, read again
// now: the session cookie by its hash, else the bearer, never the other one.
// A request reads its body after the first read, and a revoke, an expiry or a
// pack change in between must apply (task 6998dc65).
export function authenticateAgain(
  req: Request,
  onBox: boolean,
  session?: SessionLookup,
): Identity | null {
  if (session) {
    const now = revalidateByHash(session.sessionIdHash);
    return now ? withMemberPack(identityFromSession(now), getUserById) : null;
  }
  const bearer = resolveBearerIdentity(req, onBox);
  return "identity" in bearer ? bearer.identity : null;
}

// The identity, or the reason the bearer gave none. One pass gives both: a
// second read could disagree with the first (a mint in between).
type BearerResult = { identity: Identity } | { refusal: BearerRefusal };

// The refusals where the request sent no usable bearer at all.
const SENT_NO_BEARER = new Set<BearerRefusal["state"]>([
  "none",
  "empty",
  "malformed",
]);

// Single source of bearer-identity resolution, shared by authenticate() and
// resolveIdentityForRequest() so the bearer precedence has exactly ONE
// implementation - no drift between the live gate and the unit-tested helper.
function resolveBearerIdentity(
  req: Request,
  onBox: boolean,
  onRefused?: (identity: Identity) => void,
): BearerResult {
  const result = resolveBearerIdentityUncapped(req, onBox, onRefused);
  // Every identity of a member with a permission pack is capped to it.
  return "identity" in result
    ? { identity: withMemberPack(result.identity, getUserById) }
    : result;
}

function resolveBearerIdentityUncapped(
  req: Request,
  onBox: boolean,
  onRefused?: (identity: Identity) => void,
): BearerResult {
  const header = req.headers.get("authorization");
  if (!header) return { refusal: { state: "none" } };
  const bearer = readBearerToken(req);
  // "Bearer" with no token is what curl sends for an unset variable.
  if (!bearer)
    return {
      refusal: {
        state: /^bearer$/i.test(header.trim()) ? "empty" : "malformed",
      },
    };
  // In-memory tokens (agent, cron-run) first, then the persisted app-token
  // store. The two spaces cannot collide - 256 bits of entropy each - so the
  // order is about cost, not precedence: an agent token resolves from a map,
  // an app token reads a file.
  const transientOrApp = resolveToken(bearer) ?? appIdentityFromToken(bearer);
  if (transientOrApp) {
    if (onBox) return { identity: transientOrApp };
    onRefused?.(transientOrApp);
    return { refusal: { state: "off_box" } };
  }
  const apiToken = resolveApiToken(bearer);
  if (!apiToken) {
    const holder = revokedTokenHolder(bearer);
    return {
      refusal: holder ? { state: "revoked", holder } : { state: "unknown" },
    };
  }
  // Role and existence are live, never stamped into a durable credential. A
  // deletion or demotion therefore changes authorization on the next request.
  const user = getUserById(apiToken.userId);
  if (!user) return { refusal: { state: "unknown" } };
  if (!companyAllows(user.id, "api-token"))
    return { refusal: { state: "paused" } };
  const identity: Identity = {
    scope: "api",
    userId: user.id,
    role: user.role,
    capabilities: apiCapabilities(),
    apiTokenId: apiToken.id,
    apiTokenName: apiToken.name,
    // A replies-only token loses its full-access writes here, at use: the
    // stored limits stay as minted.
    ...(apiToken.limits
      ? { apiTokenLimits: repliesOnlyLimits(apiToken.limits) }
      : {}),
  };
  return { identity };
}

// One line per refused request, naming the holder and never the token.
function logRefusedToken(identity: Identity, callerClosed: boolean): void {
  const holder =
    identity.agentId ?? identity.runId ?? identity.appName ?? "unknown";
  console.warn(
    callerClosed
      ? `[auth] refused the ${identity.scope} token (${holder}): the caller closed its connection before the office could check its address`
      : `[auth] refused an off-box ${identity.scope} token (${holder}); agent, cron-run and app tokens work only from this machine`,
  );
}

// /auth/* route handlers. These run BEFORE the gating function - they're how
// unauthenticated visitors transition to authenticated.

// GET /i/<token> - peek (do NOT consume). Renders an HTML page with a
// submit button (and a name field for bootstrap invites). The actual
// consumption happens on POST /auth/accept. The two-step shape protects
// against link previewers / chat unfurlers / scanners burning the one-time
// invite before the human opens it.
export function handleInvitePeek(
  req: Request,
  token: string,
  officeName: string | null,
  onBox: boolean,
): Response {
  const i18n = translatorForVisitor(req, onBox);
  const peek = peekInvite(token);
  if ("error" in peek) {
    if (peek.error === "consumed") {
      const signedIn = redirectConsumedVisitorIfSignedIn(req);
      if (signedIn) return signedIn;
    }
    return renderInviteError(i18n, peek.error, officeName, token, peek, req);
  }
  if (peek.confirm)
    return renderConfirmEmailPage(i18n, req, token, peek, officeName);
  const conflict = inviteIdentityConflict(req, peek, null, onBox);
  if (conflict) return renderInviteIdentityConflict(i18n, conflict, officeName);
  return new Response(
    renderAcceptPage(
      peek.language ? translatorForLanguage(peek.language) : i18n,
      req.headers.get("user-agent"),
      token,
      peek.needsName,
      null,
      officeName,
      peek,
    ),
    {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        // Another app's browser gets the in-app form (isInAppView).
        Vary: "User-Agent",
        "Cache-Control": "no-store",
        ...securityHeaders(),
      },
    },
  );
}

// POST /auth/invite-renewal (task 1492af52) - the button on the expired-link
// page. Asks the owner who made the link (else every owner) to re-enable it.
// Origin-checked like /auth/accept; never signs anyone in.
export async function handleInviteRenewal(
  req: Request,
  officeName: string | null,
  onBox: boolean,
): Promise<Response> {
  if (!originValidForAuthPost(req)) {
    return new Response("bad origin", { status: 403 });
  }
  const read = await readAuthForm(req);
  if (!read.ok) return authFormRefusal(read.status);
  const i18n = translatorForVisitor(req, onBox);
  const token = read.form.get("token") ?? "";
  const asked = (token && inviteRenewalRequest?.(token)) || "not_renewable";
  if (asked === "not_renewable")
    return renderInviteError(i18n, "not_found", officeName);
  const { t } = i18n;
  return new Response(
    baseHtml(
      i18n.language,
      authPageTitle(officeName, t("common.titleInvite")),
      asked === "no_owner"
        ? `<h1>${t("preAuth.inviteRenewal.noOwnerHeading")}</h1><p>${escapeHtml(t("preAuth.inviteRenewal.noOwner"))}</p>`
        : `<h1>${t("preAuth.inviteRenewal.heading")}</h1><p>${escapeHtml(t("preAuth.inviteRenewal.sent"))}</p>`,
    ),
    {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        ...securityHeaders(),
      },
    },
  );
}

// POST /auth/accept - actually consume the invite, create the session,
// set the cookie. `name` is only required for null-username invites
// (bootstrap, etc.). Origin must match the office's public origin.
export async function handleAccept(
  req: Request,
  officeName: string | null,
  onBox: boolean,
): Promise<Response> {
  if (!originValidForAuthPost(req)) {
    return new Response("bad origin", { status: 403 });
  }
  // Anyone can post here, so read the form under the cap before the token.
  const read = await readAuthForm(req);
  if (!read.ok) return authFormRefusal(read.status);
  const { form } = read;
  let i18n = translatorForVisitor(req, onBox);
  const token = form.get("token") ?? "";
  const name = form.get("name") ?? "";
  if (!token) return renderInviteError(i18n, "not_found", officeName);
  const peek = peekInvite(token);
  const language = form.get("language") ?? undefined;
  if (!("error" in peek)) {
    const selected =
      SUPPORTED_LANGUAGES.find((l) => l.code === language)?.code ??
      peek.language;
    if (selected) i18n = translatorForLanguage(selected);
  }
  // A confirm link (task 3be8a01f) in a signed-in browser only confirms the
  // address (another member's browser gets the conflict page). A signed-out
  // browser takes the accept below: it confirms and signs in (task ad870d94).
  const confirmPeek = !("error" in peek) && peek.confirm ? peek : null;
  if (confirmPeek && sessionUserOf(req))
    return handleConfirmEmailAccept(req, i18n, token, confirmPeek, officeName);
  if (confirmPeek && !confirmPeek.confirm?.signsIn)
    return renderConfirmEmailPage(i18n, req, token, confirmPeek, officeName);
  // This is an allow-list: a live browser session may accept only for the
  // same stable user. A missing target record therefore refuses rather than
  // making two unresolved values look equal. Peek errors stay on the existing
  // acceptInvite path below, which preserves the consumed-invite redirect.
  if (!("error" in peek)) {
    const conflict = inviteIdentityConflict(req, peek, name, onBox);
    if (conflict)
      return renderInviteIdentityConflict(i18n, conflict, officeName);
  }
  const ua = req.headers.get("user-agent");
  const accept = () =>
    acceptInvite(token, {
      userAgent: ua,
      chosenName: name,
      language,
    });
  const gate = inviteCreatesMember(token) ? inviteSeatGate?.() : null;
  let result: Awaited<ReturnType<typeof acceptInvite>>;
  if (gate) {
    const seat = await gate.takeSeat(accept);
    if (!seat.ok)
      return renderInviteError(
        i18n,
        seat.reason === "seats_full" ? "seats_full" : "seat_refused",
        officeName,
      );
    result = seat.value;
    // The seat call counted a member the accept did not add.
    if (!result.ok) gate.release();
  } else {
    result = await accept();
  }
  if (!result.ok && confirmPeek) {
    return renderConfirmLinkError(
      i18n,
      result.error === "expired" || result.error === "consumed"
        ? result.error
        : "not_found",
      officeName,
    );
  }
  if (!result.ok) {
    if (
      result.error === "needs_name" ||
      result.error === "invalid_name" ||
      result.error === "name_taken" ||
      result.error === "invalid_language"
    ) {
      return new Response(
        renderAcceptPage(
          i18n,
          req.headers.get("user-agent"),
          token,
          "error" in peek ? true : peek.needsName,
          i18n.t(
            result.error === "name_taken"
              ? "preAuth.invite.nameTaken"
              : result.error === "invalid_language"
                ? "preAuth.invite.errorLanguage"
                : "preAuth.invite.errorName",
          ),
          officeName,
          "error" in peek ? undefined : peek,
          name,
        ),
        {
          status: 400,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            Vary: "User-Agent",
            ...securityHeaders(),
          },
        },
      );
    }
    if (result.error === "consumed") {
      const signedIn = redirectConsumedVisitorIfSignedIn(req);
      if (signedIn) return signedIn;
    }
    return renderInviteError(
      i18n,
      result.error,
      officeName,
      token,
      "error" in peek ? peek : undefined,
      req,
    );
  }
  return finishSignIn(result, { confirmed: !!confirmPeek });
}

// The end of a good accept, for a link (handleAccept) and for a code
// (handleEmailCodeSubmit): the audit lines, the first-owner hook, and the
// session cookie with a redirect to the office. `confirmed`: a confirm link
// accepted (the confirm audit when the accept confirmed the address).
// `extraCookies`: more Set-Cookie lines (the pending cookie clear).
// `landing`: a path of this office to go on to (company sign-in).
export async function finishSignIn(
  result: AcceptOk,
  opts: { confirmed: boolean; extraCookies?: string[]; landing?: string },
): Promise<Response> {
  const acceptedUser = getUserByName(result.username);
  if (acceptedUser)
    recordAudit({
      actor: { kind: "setup", id: acceptedUser.id, name: acceptedUser.name },
      operation: "auth.accept",
      targets: [acceptedUser.id],
      fields: [],
    });
  if (acceptedUser && opts.confirmed && result.confirmedAddress)
    recordAudit({
      actor: { kind: "setup", id: acceptedUser.id, name: acceptedUser.name },
      operation: "auth.confirmEmail",
      targets: [acceptedUser.id],
      fields: [],
    });
  if (result.isBootstrap && onOwnerCreated) {
    // Best-effort: never roll back the accept on hook failure.
    try {
      await onOwnerCreated({ username: result.username });
    } catch (err) {
      console.error("[auth] onOwnerCreated threw:", err);
    }
  }
  const headers = new Headers({
    Location: opts.landing ?? "/",
    ...securityHeaders(),
  });
  headers.append(
    "Set-Cookie",
    setCookieHeader(result.rawSessionId, result.absoluteExpiresAt),
  );
  for (const line of opts.extraCookies ?? [])
    headers.append("Set-Cookie", line);
  return new Response(null, { status: opts.landing ? 303 : 302, headers });
}

// The browser's live session user, or null when signed out.
function sessionUserOf(
  req: Request,
): { userId: string; username: string } | null {
  const session = validateSession(readSessionCookie(req));
  return session
    ? { userId: session.userId, username: session.username }
    : null;
}

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      ...securityHeaders(),
    },
  });
}

// GET /i/<token> on a confirm row: what it confirms, and its button. In a
// browser signed in as the member the button confirms; in a signed-out one it
// confirms and signs in. Another member's browser gets the conflict page.
// Nothing is spent here.
function renderConfirmEmailPage(
  i18n: Translator,
  req: Request,
  token: string,
  peek: InvitePeek,
  officeName: string | null,
  error?: string,
): Response {
  const { t } = i18n;
  const member = peek.username ?? "";
  const address = peek.confirm?.address ?? "";
  const viewer = sessionUserOf(req);
  if (viewer && viewer.username !== member)
    return renderConfirmLinkConflict(
      i18n,
      { current: viewer.username, invitee: member },
      officeName,
    );
  if (!viewer && !peek.confirm?.signsIn && companyRecordsDamaged())
    return recordsDamagedPage(i18n, officeName);
  // A member with a company account: the link signs nobody in, and confirms
  // once they are signed in.
  if (!viewer && !peek.confirm?.signsIn)
    return htmlResponse(
      baseHtml(
        i18n.language,
        authPageTitle(officeName, t("preAuth.confirmEmail.title")),
        signInCardHtml(`<h1>${escapeHtml(t("preAuth.confirmEmail.signInFirstHeading"))}</h1>
      <p>${escapeHtml(t("preAuth.confirmEmail.signInFirstBody", { address }))}</p>
      <p><a href="/">${escapeHtml(t("preAuth.emailLink.back"))}</a></p>`),
        undefined,
        PREAUTH_EXTRA_CSS,
      ),
      403,
    );
  const button = viewer
    ? t("preAuth.confirmEmail.button")
    : t("preAuth.confirmEmail.signInButton");
  const action = `<form method="POST" action="/auth/accept">
        <input type="hidden" name="token" value="${escapeAttr(token)}" />
        <button type="submit" class="primary" autofocus>${escapeHtml(button)}</button>
      </form>`;
  return htmlResponse(
    baseHtml(
      i18n.language,
      authPageTitle(officeName, t("preAuth.confirmEmail.title")),
      `
      <div class="login-bg" aria-hidden="true"></div>
      <main class="card">
        <h1>${escapeHtml(t("preAuth.confirmEmail.heading"))}</h1>
        <p>${escapeHtml(t("preAuth.confirmEmail.body", { address, member }))}</p>
        ${error ? `<p class="error">${escapeHtml(error)}</p>` : ""}
        ${action}
      </main>
      `,
      undefined,
      PREAUTH_EXTRA_CSS,
    ),
    error ? 409 : 200,
  );
}

// POST /auth/accept on a confirm row in a signed-in browser: confirms only
// for the member's own browser; never sets a cookie.
async function handleConfirmEmailAccept(
  req: Request,
  i18n: Translator,
  token: string,
  peek: InvitePeek,
  officeName: string | null,
): Promise<Response> {
  const viewer = sessionUserOf(req);
  const result = await confirmEmailInvite(token, viewer?.userId ?? null);
  if (result.ok) {
    recordAudit({
      actor: { kind: "setup", id: result.userId, name: viewer!.username },
      operation: "auth.confirmEmail",
      targets: [result.userId],
      fields: [],
    });
    const { t } = i18n;
    return htmlResponse(
      baseHtml(
        i18n.language,
        authPageTitle(officeName, t("preAuth.confirmEmail.title")),
        `
        <div class="login-bg" aria-hidden="true"></div>
        <main class="card">
          <h1>${escapeHtml(t("preAuth.confirmEmail.doneHeading"))}</h1>
          <p>${escapeHtml(t("preAuth.confirmEmail.done", { address: peek.confirm?.address ?? "", member: peek.username ?? "" }))}</p>
          <p><a href="/">${t("common.returnToOffice")}</a></p>
        </main>
        `,
        undefined,
        PREAUTH_EXTRA_CSS,
      ),
    );
  }
  if (result.error === "not_signed_in" || result.error === "wrong_member")
    return renderConfirmEmailPage(i18n, req, token, peek, officeName);
  return renderConfirmLinkError(
    i18n,
    result.error === "expired" || result.error === "consumed"
      ? result.error
      : "not_found",
    officeName,
  );
}

// A confirm link opened in a browser signed in as another member: the
// sign-in page's look, never the invite's wording.
function renderConfirmLinkConflict(
  i18n: Translator,
  conflict: { current: string; invitee: string },
  officeName: string | null,
): Response {
  const { t } = i18n;
  return htmlResponse(
    baseHtml(
      i18n.language,
      authPageTitle(officeName, t("preAuth.confirmEmail.title")),
      signInCardHtml(`<h1>${escapeHtml(t("preAuth.confirmEmail.conflictHeading"))}</h1>
      <p>${t("preAuth.confirmEmail.conflictBody", {
        current: escapeHtml(conflict.current),
        invitee: escapeHtml(conflict.invitee),
      })}</p>
      <p><a href="/">${escapeHtml(t("common.returnToOffice"))}</a></p>`),
      undefined,
      PREAUTH_EXTRA_CSS,
    ),
    409,
  );
}

// A confirm link that can no longer confirm: the sign-in page's look, the
// reason, and the way back to the office. Never renewable.
function renderConfirmLinkError(
  i18n: Translator,
  kind: "expired" | "consumed" | "not_found",
  officeName: string | null,
): Response {
  const { t } = i18n;
  const heading =
    kind === "expired"
      ? t("preAuth.confirmLinkError.expired")
      : kind === "consumed"
        ? t("preAuth.confirmLinkError.consumed")
        : t("preAuth.confirmLinkError.notFound");
  return htmlResponse(
    baseHtml(
      i18n.language,
      authPageTitle(officeName, t("preAuth.confirmEmail.title")),
      signInCardHtml(`<h1>${escapeHtml(heading)}</h1>
      <p><a href="/">${escapeHtml(t("common.returnToOffice"))}</a></p>`),
      undefined,
      PREAUTH_EXTRA_CSS,
    ),
    410,
  );
}

function inviteIdentityConflict(
  req: Request,
  invite: InvitePeek,
  chosenName: string | null,
  onBox: boolean,
): { current: string; invitee: string } | null {
  const session = validateSession(readSessionCookie(req));
  if (!session) return null;
  if (invite.newUser)
    return {
      current: session.username,
      invitee:
        invite.label ||
        invite.username ||
        translatorForVisitor(req, onBox).t("preAuth.invite.newMember"),
    };

  let invitee: string;
  if (invite.username !== null) {
    invitee = invite.username;
  } else {
    invitee = (chosenName ?? "").trim();
    // Match acceptInvite's bootstrap-name validation. Invalid input continues
    // to that existing error path instead of becoming an identity refusal.
    if (
      !invitee ||
      invitee.length > 64 ||
      !/^[\p{L}\p{N} ._'-]+$/u.test(invitee)
    ) {
      return null;
    }
  }

  const invitedUser = getUserByName(invitee);
  if (invitedUser?.id === session.userId) return null;
  console.log(
    `[auth] invite acceptance refused: live browser session ${session.sessionPrefix}… differs from invite target`,
  );
  return { current: session.username, invitee };
}

function renderInviteIdentityConflict(
  i18n: Translator,
  conflict: { current: string; invitee: string },
  officeName: string | null,
): Response {
  const { t } = i18n;
  return new Response(
    baseHtml(
      i18n.language,
      authPageTitle(officeName, t("common.titleInvite")),
      `<h1>${t("preAuth.conflict.heading")}</h1>
      <p>${t("preAuth.conflict.body", {
        current: escapeHtml(conflict.current),
        invitee: escapeHtml(conflict.invitee),
      })}</p>
      <p><a href="/">${t("common.returnToOffice")}</a></p>`,
    ),
    {
      status: 409,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        ...securityHeaders(),
      },
    },
  );
}

// POST /auth/logout - clear the cookie and revoke the session server-side.
// Origin must match: a malicious site can otherwise sign the user out via
// a credentialed form POST (annoying, not a data breach, but still CSRF).
// Refuses, without clearing cookies, when this is the office's last active
// owner session (checked inside the auth mutex by logoutBySessionHash).
export async function handleLogout(
  req: Request,
  officeName: string | null,
  onBox: boolean,
): Promise<Response> {
  if (!originValidForAuthPost(req)) {
    return new Response("bad origin", { status: 403 });
  }
  const cookies = readSessionCookies(req);
  const lookup = validateSession(cookies.selected || null);
  const result = lookup
    ? await logoutBySessionHash(lookup.sessionIdHash)
    : null;
  if (result === "would_strand_office") {
    const i18n = translatorForVisitor(req, onBox);
    return new Response(
      renderLockoutBlocked(
        i18n,
        i18n.t("preAuth.signOutBlocked.lastOwnerSession"),
        officeName,
      ),
      {
        status: 409,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          // Lockout-blocked page is tokenless - same rationale as the
          // login page above.
          ...securityHeaders({ tokenInUrl: false }),
        },
      },
    );
  }
  if (lookup && result === "ok")
    recordAudit({
      actor: {
        kind: "member",
        id: lookup.userId,
        name: getUserById(lookup.userId)?.name ?? lookup.userId,
      },
      operation: "auth.logout",
      targets: [lookup.userId],
      fields: [],
    });
  // Independent Set-Cookie lines (an object literal can only carry one).
  // Clearing a name that did NOT authenticate this request is client-side
  // cleanup only - the session revoked above is the one the request actually
  // selected.
  const headers = new Headers({ Location: "/", ...securityHeaders() });
  for (const line of clearCookieHeaders()) headers.append("Set-Cookie", line);
  return new Response(null, { status: 302, headers });
}

function renderLockoutBlocked(
  i18n: Translator,
  message: string,
  officeName: string | null,
): string {
  const { t } = i18n;
  return baseHtml(
    i18n.language,
    authPageTitle(officeName, t("preAuth.signOutBlocked.title")),
    `<h1>${t("preAuth.signOutBlocked.heading")}</h1>
    <p>${escapeHtml(message)}</p>
    <p><a href="/">${t("common.returnToOffice")}</a></p>`,
  );
}

// /auth/* POSTs are exclusively browser-driven. Unlike the agent-API
// endpoints (which accept missing Origin from local curl), these require
// an explicit Origin match - except for the absent/`null` Origin case,
// where we fall back to the Fetch Metadata `Sec-Fetch-Site: same-origin`
// signal (browser-attested, not forgeable by page JS). The literal-`null`
// case happens on Chrome for top-level form POSTs from a page that sets
// `Referrer-Policy: no-referrer` (the audit §6 hardening); absent Origin
// is the broader legacy/privacy case. Empty-string Origin fails closed.
function hasSameOriginFetchMetadata(req: Request): boolean {
  return req.headers.get("sec-fetch-site") === "same-origin";
}
function originValidForAuthPost(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (origin === null || origin === "null") {
    return hasSameOriginFetchMetadata(req);
  }
  if (origin === "") return false;
  return checkOrigin(req);
}

// POST /auth/email-link (task 3be8a01f part 3): origin check, then for every
// input the same 303 (it never echoes the address); the rate-limit
// bookkeeping runs before the answer, the lookup, mint and send after it.
export async function handleEmailLinkRequest(
  req: Request,
  officeName: string | null,
  where: { onBox: boolean; client: string },
): Promise<Response> {
  if (!originValidForAuthPost(req)) {
    return new Response("bad origin", { status: 403 });
  }
  const read = await readAuthForm(req);
  if (!read.ok) return authFormRefusal(read.status);
  // Before the address is read: the same page for everybody.
  if (companyRecordsDamaged())
    return companyPages(req, officeName).page("records");
  const raw = read.form.get("email");
  const email = raw ? normalizeEmail(raw) : null;
  const admitted = admitEmailLinkRequest({
    client: where.client,
    countClient: clientLimitApplies(where),
    email,
  });
  // Every answer binds this browser to the request with a new pending
  // cookie (task f483767d), so a match does not show in the answer. The row
  // the job mints keeps the cookie's hash: the code works only here.
  const pending = newPendingValue();
  const pendingHash = pendingHashOf(pending);
  if (admitted && email && emailSignInLive())
    enqueueEmailSignIn((stillCurrent) =>
      runEmailSignInJob(email, officeName, pendingHash, stillCurrent),
    );
  // PRG: the code page is a GET, so a reload there never mails again.
  return new Response(null, {
    status: 303,
    headers: {
      Location: "/auth/email-code",
      "Set-Cookie": pendingCookieHeader(pending),
      "Cache-Control": "no-store",
      ...securityHeaders({ tokenInUrl: false }),
    },
  });
}

// The code page: where POST /auth/email-link lands, and the answer to every
// refused code. It never shows the address, and it is the same with or
// without the pending cookie. From the browser's languages only: the page
// must not depend on who is signed in.
function renderEmailCodePage(
  req: Request,
  officeName: string | null,
  refused: boolean,
): Response {
  if (companyRecordsDamaged())
    return companyPages(req, officeName).page("records");
  const i18n = translatorForRequest(null, req.headers.get("accept-language"));
  const { t } = i18n;
  const office = escapeHtml(officeName || "Isomux");
  const err = refused
    ? `<p class="err">${escapeHtml(t("preAuth.emailCode.refused"))}</p>`
    : "";
  return new Response(
    baseHtml(
      i18n.language,
      authPageTitle(officeName, t("preAuth.emailLink.title")),
      signInCardHtml(`<h1>${t("preAuth.emailLink.heading")}</h1>
      <p>${t("preAuth.emailLink.body", { office })}</p>
      <form method="POST" action="/auth/email-code" class="email-code">
        <label>${t("preAuth.emailCode.label")}
          <input type="text" name="code" autocomplete="one-time-code" inputmode="numeric" maxlength="200" autofocus required />
        </label>
        ${err}
        <button type="submit" class="primary">${t("preAuth.emailCode.submit")}</button>
      </form>
      <p><a href="/">${t("preAuth.emailLink.back")}</a></p>`),
      undefined,
      PREAUTH_EXTRA_CSS,
    ),
    {
      status: refused ? 400 : 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        ...securityHeaders({ tokenInUrl: false }),
      },
    },
  );
}

// The wall's email field, while email sign-in is live.
function emailLinkFormHtml(t: Translator["t"]): string {
  return `
      <form method="POST" action="/auth/email-link" class="email-link">
        <label>${t("preAuth.login.emailLabel")}
          <input type="email" name="email" autocomplete="email" maxlength="254" required />
        </label>
        <button type="submit" class="primary">${t("preAuth.login.emailButton")}</button>
      </form>`;
}

// GET /auth/email-code (task f483767d): the page after POST
// /auth/email-link, where the person types the code from the mail.
export function handleEmailCodePage(
  req: Request,
  officeName: string | null,
): Response {
  return renderEmailCodePage(req, officeName, false);
}

// POST /auth/email-code: the code from the mail, in the browser that asked.
// Every refusal is the code page again with one line, the same bytes: input
// with no code and a request with no pending cookie never reach the store.
// A browser signed in as another member gets the conflict page, but only
// once the code matched (acceptEmailCode).
export async function handleEmailCodeSubmit(
  req: Request,
  officeName: string | null,
  _onBox: boolean,
): Promise<Response> {
  if (!originValidForAuthPost(req)) {
    return new Response("bad origin", { status: 403 });
  }
  const read = await readAuthForm(req);
  if (!read.ok) return authFormRefusal(read.status);
  const code = parseEmailCode(read.form.get("code") ?? "");
  const pending = readPendingCookie(req);
  if (!code || !pending) return renderEmailCodePage(req, officeName, true);
  const session = validateSession(readSessionCookie(req));
  const result = await acceptEmailCode(pending, code, {
    userAgent: req.headers.get("user-agent"),
    sessionUserId: session?.userId ?? null,
  });
  if (!result.ok) {
    if (result.error === "conflict" && session)
      return renderInviteIdentityConflict(
        translatorForRequest(null, req.headers.get("accept-language")),
        { current: session.username, invitee: result.invitee },
        officeName,
      );
    return renderEmailCodePage(req, officeName, true);
  }
  return finishSignIn(result, {
    confirmed: false,
    extraCookies: [clearPendingCookieHeader()],
  });
}

// The pages of company sign-in (company-sign-in/http.ts). In the visitor's
// browser language: the page must not tell who is signed in.
function companyPages(req: Request, officeName: string | null): CompanyPages {
  return companyPagesIn(
    translatorForRequest(null, req.headers.get("accept-language")),
    officeName,
  );
}
const recordsDamagedPage = (i18n: Translator, officeName: string | null) =>
  companyPagesIn(i18n, officeName).page("records");
function companyPagesIn(
  i18n: Translator,
  officeName: string | null,
): CompanyPages {
  const { t } = i18n;
  const card = (heading: string, body: string, status: number) =>
    htmlResponse(
      baseHtml(
        i18n.language,
        authPageTitle(officeName, t("preAuth.login.title")),
        signInCardHtml(`<h1>${escapeHtml(heading)}</h1>
      <p>${escapeHtml(body)}</p>
      <p><a href="/">${escapeHtml(t("preAuth.emailLink.back"))}</a></p>`),
        undefined,
        PREAUTH_EXTRA_CSS,
      ),
      status,
    );
  return {
    page: (kind) =>
      card(
        t("preAuth.company.heading"),
        t(`preAuth.company.${kind}`),
        COMPANY_PAGES[kind],
      ),
    conflict: (current, other) =>
      card(
        t("preAuth.company.conflictHeading", { current }),
        t("preAuth.company.conflictBody", { other }),
        409,
      ),
    signedIn: (result, landing) =>
      finishSignIn(result, { confirmed: false, landing }),
  };
}

// The wall's company button: a link, not a form, because a form post that
// redirects to another host is what a strict form-action policy blocks. `next`
// is the page the wall stands on.
function companyLinkHtml(t: Translator["t"], next: string): string {
  return companySignInLive()
    ? `<p class="company"><a class="primary" href="/auth/company?next=${escapeAttr(encodeURIComponent(next))}">${escapeHtml(t("preAuth.company.button"))}</a></p>`
    : "";
}

// In place of every way in, while the office cannot read the records of company
// sign-in: none works then but a link of the admin socket.
const recordsDamagedHtml = (t: Translator["t"]): string =>
  `<p data-company-unreadable="">${escapeHtml(t("preAuth.company.records"))}</p>`;

// Top-level router used by isomux-office.ts: returns null when the path isn't an
// /auth/* path, so the caller falls through to its normal dispatch.
export async function tryHandleAuthRoute(
  req: Request,
  url: URL,
  officeName: string | null,
  where: { onBox: boolean; client: string },
): Promise<Response | null> {
  const { onBox } = where;
  // Pre-claim setup flow: the form at GET / and at the printed setup link
  // (GET /setup#key=...), and the claim, which needs the setup key.
  if (
    req.method === "GET" &&
    (url.pathname === "/" || url.pathname === "/setup") &&
    !hasOwner()
  ) {
    return renderSetupPage(translatorForVisitor(req, onBox), {
      officeName,
      keyHelp: officeSetupKeyHelp(),
    });
  }
  // A setup link opened after the claim lands on the office.
  if (req.method === "GET" && url.pathname === "/setup") {
    return new Response(null, { status: 302, headers: { Location: "/" } });
  }
  if (req.method === "POST" && url.pathname === "/auth/claim") {
    return handleClaim(req, where, officeName);
  }
  // GET /i/<token> - peek + render accept page (NEVER consumes).
  if (req.method === "GET" && url.pathname.startsWith("/i/")) {
    const token = url.pathname.slice(3);
    if (!token)
      return renderInviteError(
        translatorForVisitor(req, onBox),
        "not_found",
        officeName,
      );
    return handleInvitePeek(req, token, officeName, onBox);
  }
  // POST /auth/accept - actually consumes the invite. Origin-checked.
  if (url.pathname === "/auth/accept" && req.method === "POST") {
    return handleAccept(req, officeName, onBox);
  }
  // POST /auth/email-link - the wall's email field. Outside every session
  // check: the same answer for every input and every caller.
  if (url.pathname === "/auth/email-link" && req.method === "POST") {
    return handleEmailLinkRequest(req, officeName, where);
  }
  // The code page and the code from the mail (task f483767d).
  if (url.pathname === "/auth/email-code" && req.method === "GET") {
    return handleEmailCodePage(req, officeName);
  }
  if (url.pathname === "/auth/email-code" && req.method === "POST") {
    return handleEmailCodeSubmit(req, officeName, onBox);
  }
  // Company sign-in (task ab6183d8): the wall's link, and the way back from
  // the provider. While the feature is hidden, both fall through to the wall.
  if (companySignInReady() && req.method === "GET") {
    if (url.pathname === "/auth/company")
      return handleCompanyStart(req, url, companyPages(req, officeName));
    if (url.pathname === "/auth/company/callback")
      return handleCompanyCallback(
        req,
        url,
        where,
        companyPages(req, officeName),
      );
  }
  // POST /auth/invite-renewal - ask the owner to re-enable an expired link.
  if (url.pathname === "/auth/invite-renewal" && req.method === "POST") {
    return handleInviteRenewal(req, officeName, onBox);
  }
  if (url.pathname === "/auth/logout" && req.method === "POST") {
    return handleLogout(req, officeName, onBox);
  }
  // GET /auth/login-bg.png - pre-auth static asset (the login page's
  // backdrop screenshot). Same image as the marketing site so an unauth
  // visitor sees nothing about this specific deployment. Long-cached
  // because the asset is build-time-baked and treated as immutable.
  if (url.pathname === "/auth/login-bg.png" && req.method === "GET") {
    return handleLoginBackdrop();
  }
  return null;
}

// Where the setup page tells the visitor to find the setup key.
//   file: the key this office made (server/setup-key.ts);
//   configured: ISOMUX_SETUP_KEY from the deployment's settings;
//   render, container: the container setup page (deploy/container/bootstrap.ts).
export type SetupKeyHelp = "file" | "configured" | "render" | "container";

function officeSetupKeyHelp(): SetupKeyHelp {
  return activeSetupKeySource() === "configured" ? "configured" : "file";
}

// The setup form: name and setup key. Served at GET / and GET /setup before
// the claim, here and on the container setup page. The page has no token in
// its URL (`tokenInUrl: false`): the key rides in the URL fragment, which no
// request line or referrer carries.
export function renderSetupPage(
  i18n: Translator,
  opts: { officeName: string | null; keyHelp: SetupKeyHelp },
  error: { status: number; message: string } | null = null,
): Response {
  return new Response(
    renderClaimPage(
      i18n,
      error?.message ?? null,
      opts.officeName,
      opts.keyHelp,
    ),
    {
      status: error?.status ?? 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        ...securityHeaders({ tokenInUrl: false }),
      },
    },
  );
}

// The sign-in forms (claim, invite accept) carry a few short fields.
const MAX_AUTH_FORM_BYTES = 4096;

// Read a pre-sign-in form: urlencoded only, at most MAX_AUTH_FORM_BYTES. The
// office listener accepts large uploads, so stop reading at the cap.
async function readAuthForm(
  req: Request,
): Promise<
  { ok: true; form: URLSearchParams } | { ok: false; status: 413 | 415 }
> {
  const type = req.headers.get("content-type")?.toLowerCase();
  if (!type?.startsWith("application/x-www-form-urlencoded"))
    return { ok: false, status: 415 };
  const body = await readCappedBody(req, MAX_AUTH_FORM_BYTES);
  if (!body.ok) return { ok: false, status: 413 };
  return {
    ok: true,
    form: new URLSearchParams(new TextDecoder().decode(body.bytes)),
  };
}

function authFormRefusal(status: 413 | 415): Response {
  return status === 413
    ? new Response("Form too large", { status })
    : new Response("Unsupported form", { status });
}

// The one setup-key claim. The office's POST /auth/claim and the container
// setup page both run it. Returns the claim result, or the response to send.
// Wrong keys and oversized forms count against the client's attempts
// (server/setup-key.ts).
//
// There is no Origin or locality check. The key is the authorization: 256
// bits from the server, or at least 32 characters configured, compared in
// constant time. A cross-site page cannot forge a claim without the key, so an
// Origin check adds no protection, and a loopback check would only block the
// printed link through a tunnel or a proxy.
export async function claimWithSetupKey<T extends { ok: true }>(
  req: Request,
  opts: {
    client: string;
    i18n: Translator;
    officeName: string | null;
    keyHelp: SetupKeyHelp;
    keyMatches: (key: string) => boolean;
    claim: (name: string, userAgent: string | null) => Promise<T | ClaimErr>;
  },
): Promise<T | Response> {
  const { t } = opts.i18n;
  const page = (status: number, message: string) =>
    renderSetupPage(opts.i18n, opts, { status, message });
  const now = Date.now();
  if (setupClaimBlocked(opts.client, now))
    return page(429, t("preAuth.claim.errorTooManyTries"));
  const read = await readAuthForm(req);
  if (!read.ok) {
    if (read.status === 413) recordSetupKeyFailure(opts.client, now);
    return authFormRefusal(read.status);
  }
  const { form } = read;
  if (!opts.keyMatches(form.get("key") ?? "")) {
    recordSetupKeyFailure(opts.client, now);
    return page(403, t("preAuth.claim.errorKey"));
  }
  const result = await opts.claim(
    form.get("name") ?? "",
    req.headers.get("user-agent"),
  );
  if (!result.ok)
    return page(
      400,
      result.error === "owner_exists"
        ? t("preAuth.claim.errorOwnerExists")
        : t("preAuth.claim.errorName"),
    );
  return result;
}

// POST /auth/claim - create the owner record and set the cookie. The setup
// key is the gate (claimWithSetupKey), so the printed link also works through
// a tunnel or a proxy.
async function handleClaim(
  req: Request,
  where: { onBox: boolean; client: string },
  officeName: string | null,
): Promise<Response> {
  const i18n = translatorForVisitor(req, where.onBox);
  const keyHelp = officeSetupKeyHelp();
  if (hasOwner())
    return renderSetupPage(
      i18n,
      { officeName, keyHelp },
      { status: 400, message: i18n.t("preAuth.claim.errorOwnerExists") },
    );
  const result = await claimWithSetupKey(req, {
    client: where.client,
    i18n,
    officeName,
    keyHelp,
    keyMatches: activeSetupKeyMatches,
    claim: (name, userAgent) => claimOwnership(name, { userAgent }),
  });
  if (result instanceof Response) return result;
  const claimedUser = getUserByName(result.username);
  if (claimedUser)
    recordAudit({
      actor: { kind: "setup", id: claimedUser.id, name: claimedUser.name },
      operation: "auth.claim",
      targets: [claimedUser.id],
      fields: [],
    });
  if (onOwnerCreated) {
    // Best-effort, same contract as the bootstrap-invite path: hook
    // failure must not roll the claim back. Runs after the session has
    // persisted (claimOwnership returned ok) and before the redirect
    // response is returned to the browser.
    try {
      await onOwnerCreated({ username: result.username });
    } catch (err) {
      console.error("[auth] onOwnerCreated threw:", err);
    }
  }
  return new Response(null, {
    status: 302,
    headers: {
      Location: "/",
      "Set-Cookie": setCookieHeader(
        result.rawSessionId,
        result.absoluteExpiresAt,
      ),
      ...securityHeaders({ tokenInUrl: false }),
    },
  });
}

async function handleLoginBackdrop(): Promise<Response> {
  // Read from ui/dist (build.sh copies the screenshot there). If the file
  // is missing - e.g. a dev install that didn't run build:ui - fall back
  // to a transparent 1x1 so the login page still renders.
  const path = new URL("../ui/dist/login-bg.png", import.meta.url).pathname;
  const file = Bun.file(path);
  if (!(await file.exists())) {
    return new Response(EMPTY_PNG, {
      status: 200,
      headers: { "Content-Type": "image/png" },
    });
  }
  return new Response(file, {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}

// 1x1 transparent PNG used as a graceful fallback when the build hasn't
// staged the real backdrop. Decoded once at module load.
const EMPTY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABh6FO1AAAAABJRU5ErkJggg==",
  "base64",
);

// HTML helpers. Kept inline to avoid a separate templating layer; the auth
// pages are static enough that string concatenation is clearer than spinning
// up a renderer.

// A ride from another office's elevator carries the member's panel in the
// address fragment (shared/elevator-panel.ts). The member signs in through
// another page in this tab, so the panel waits in sessionStorage until the
// office reads it after sign-in. Copied raw: the office sanitises it.
const PANEL_KEEP_SCRIPT = `try{var p=location.hash.replace(/^#/,"").split("&").find(function(x){return x.indexOf(${JSON.stringify(`${PANEL_HASH_KEY}=`)})===0});if(p&&p.length<=${MAX_PANEL_FRAGMENT_CHARS})sessionStorage.setItem(${JSON.stringify(PANEL_SESSION_KEY)},p)}catch(e){}`;

function renderLoginPage(
  i18n: Translator,
  officeName: string | null,
  onBox: boolean,
  // The browser asked for a sign-in mail in the last 15 minutes.
  pendingCookie: boolean,
  // The path and query the wall stands on.
  next: string,
  // The browser's session is on hold (company sign-in).
  onHold: boolean,
): string {
  const { t } = i18n;
  // The backdrop is a baked screenshot of the office UI served from
  // /auth/login-bg.png (the same asset isomux.com uses on its marketing page),
  // so it reveals nothing about this deployment. The heading names the office
  // when it has a name, so a member sees which office they sign in to; the
  // tab title already shows that name.
  const hasOfficeOwner = hasOwner();
  const heading = officeName ? escapeHtml(officeName) : "Isomux";
  const emailLive = emailFieldShown();
  // "I have a code" while this browser asked for a mail in the last 15
  // minutes (the pending cookie is there; no store lookup).
  const codeLink =
    emailLive && pendingCookie
      ? `<p><a href="/auth/email-code">${t("preAuth.login.haveCode")}</a></p>`
      : "";
  // In a Home Screen app on iOS (CSS, .app-only), links open in Safari, so
  // the invite line hides. With no email or company sign-in, the app cannot sign in on
  // its own: sign in in Safari, then add the icon again from there.
  const companyLink = companyLinkHtml(t, next);
  const standalone =
    emailLive || companyLink || onHold
      ? ""
      : `<p class="app-only" data-standalone-hint="">${t("preAuth.login.homeScreenApp")}</p>`;
  // With no button there is nothing to sign in with: only an owner can help.
  const holdLine = onHold
    ? `<p data-company-hold="">${escapeHtml(t(companyLink ? "preAuth.company.hold" : "preAuth.company.setUp"))}</p>`
    : "";
  // No invite link signs in a member on hold. The mail form stays: another
  // member can use this browser.
  const inviteLines = onHold
    ? ""
    : `<p class="browser-only">${t("preAuth.login.openInvite")}</p>
      <p class="browser-only">${t("preAuth.login.alreadySignedIn")}</p>
      <p class="muted">${t("preAuth.login.askOwner")}</p>`;
  const waysIn = companyRecordsDamaged()
    ? recordsDamagedHtml(t)
    : `${holdLine}${companyLink}${emailLive ? emailLinkFormHtml(t) : ""}${codeLink}${standalone}${inviteLines}`;
  const body = `
    <div class="login-bg" aria-hidden="true"></div>
    <main class="card">
      <h1>${heading}</h1>
      ${
        hasOfficeOwner
          ? `${waysIn}${onBox ? ownerCommandHtml(t) : ""}`
          : `<p>${t("preAuth.login.noOwner")}</p>
      <p>${t("preAuth.login.claimHere", {
        link: `<a href="/">${t("preAuth.login.claimHereLink")}</a>`,
      })}</p>
      <p class="muted">${t("preAuth.login.sshHint", {
        command: "<code>ssh -L</code>",
      })}</p>`
      }
    </main>
    <script>${PANEL_KEEP_SCRIPT}</script>
  `;
  return baseHtml(
    i18n.language,
    authPageTitle(officeName, t("preAuth.login.title")),
    body,
    undefined,
    PREAUTH_EXTRA_CSS,
  );
}

// Copies the owner command for the button next to it. The labels come from
// the button's attributes, so no translated text goes into script source. When
// neither copy path works, the command stays selected for the visitor's Ctrl+C.
const OWNER_COPY_SCRIPT = `(function(){var b=document.querySelector(".owner-copy"),c=document.querySelector(".owner-cmd code");if(!b||!c)return;var t;function done(){b.textContent=b.getAttribute("data-copied");clearTimeout(t);t=setTimeout(function(){b.textContent=b.getAttribute("data-copy")},1500)}function fallback(){var s=window.getSelection(),r=document.createRange();r.selectNodeContents(c);s.removeAllRanges();s.addRange(r);var ok=false;try{ok=document.execCommand("copy")}catch(e){}if(ok)done()}b.addEventListener("click",function(){var text=c.textContent;if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(text).then(done,fallback);else fallback()})})()`;

// The owner-recovery step, for a visitor on the office's own machine only. It
// shows the root command and never signs anyone in: every agent on the box
// reaches loopback too, and the admin socket answers only root.
function ownerCommandHtml(t: Translator["t"]): string {
  const command = ownerLoginCommand("<your-display-name>", ADMIN_SOCKET_PATH);
  return `
      <details class="owner-help">
        <summary class="muted">${t("preAuth.login.ownerLockedOut")}</summary>
        <p class="muted">${t("preAuth.login.ownerCommand")}</p>
        <div class="owner-cmd">
          <code>${escapeHtml(command)}</code>
          <button type="button" class="owner-copy" data-copy="${escapeAttr(t("common.copy"))}" data-copied="${escapeAttr(t("common.copied"))}">${t("common.copy")}</button>
        </div>
      </details>
      <script>${OWNER_COPY_SCRIPT}</script>`;
}

// First-time-setup form. Shape mirrors renderAcceptPage's bootstrap branch
// (same display-name constraints, same "form must be submitted to take
// effect" anti-preview property), plus the setup key, which a script fills
// from the URL fragment of the printed setup link and then drops from the
// address bar.
const SETUP_KEY_SCRIPT = `const m=/^#key=(.+)$/.exec(location.hash);if(m){document.querySelector('input[name="key"]').value=decodeURIComponent(m[1]);history.replaceState(null,"",location.pathname)}`;

function setupKeyHelpHtml(t: Translator["t"], help: SetupKeyHelp): string {
  const name = "<code>ISOMUX_SETUP_KEY</code>";
  switch (help) {
    case "file":
      return t("preAuth.claim.keyFromFile", {
        path: `<code>${escapeHtml(setupKeyFile())}</code>`,
      });
    case "configured":
      return t("preAuth.claim.keyFromEnv", { name });
    case "render":
      return t("preAuth.claim.keyFromRender", { name });
    case "container":
      return t("preAuth.claim.keyFromContainer", {
        name,
        file: "<code>office.env</code>",
      });
  }
}

function renderClaimPage(
  i18n: Translator,
  errorMsg: string | null,
  officeName: string | null,
  keyHelp: SetupKeyHelp,
): string {
  const { t } = i18n;
  const err = errorMsg ? `<p class="err">${escapeHtml(errorMsg)}</p>` : "";
  // Match the open-graph treatment from renderAcceptPage; no image, generic
  // copy that reveals nothing about the deployment.
  const og = {
    title: t("common.ogTitleFirstTimeSetup"),
    description: t("preAuth.claim.ogDescription"),
  };
  return baseHtml(
    i18n.language,
    authPageTitle(officeName, t("common.titleFirstTimeSetup")),
    `
    <div class="login-bg" aria-hidden="true"></div>
    <main class="card">
      <h1>${t("common.welcomeNewOffice")}</h1>
      <p>${t("preAuth.claim.intro")}</p>
      <form method="POST" action="/auth/claim">
        <label>${t("common.displayName")} <input name="name" type="text" autofocus maxlength="64" required pattern="[\\p{L}\\p{N} ._'\\-]+" /></label>
        <label>${t("preAuth.claim.keyLabel")} <input name="key" type="password" required autocomplete="off" /></label>
        <p class="muted">${setupKeyHelpHtml(t, keyHelp)}</p>
        ${err}
        <button type="submit" class="primary">${t("common.continue")}</button>
      </form>
    </main>
    <script>${SETUP_KEY_SCRIPT}</script>
    `,
    og,
    PREAUTH_EXTRA_CSS,
  );
}

// The sign-in page's frame: the backdrop and the card that holds `inner`.
// Use with PREAUTH_EXTRA_CSS.
function signInCardHtml(inner: string): string {
  return `
    <div class="login-bg" aria-hidden="true"></div>
    <main class="card">
      ${inner}
    </main>`;
}

// Shared CSS for pre-auth pages (login + invite accept). Overrides the
// base layout so the iso backdrop fills the viewport and the card floats
// over it.
const PREAUTH_EXTRA_CSS = `
  /* A Home Screen app on iOS (task f483767d): its own cookies, and links
     open in Safari. Keyed on an iOS-only CSS feature and the display mode,
     never on the user agent. Android installs share the browser's cookies. */
  .app-only { display: none; }
  @supports (-webkit-touch-callout: none) {
    @media (display-mode: standalone) {
      .app-only { display: block; }
      .browser-only { display: none; }
    }
  }
  body {
    max-width: none;
    margin: 0;
    box-sizing: border-box;
    /* The visible area where the browser knows it: in a phone's in-app
       sheet, 100vh is taller than the window and the card sat too low. */
    min-height: 100vh;
    min-height: 100dvh;
    background:
      radial-gradient(120% 80% at 50% 0%, #fbeed6 0%, #f3dfb8 55%, #e5c98f 100%);
    color: #2a2418;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    position: relative;
    overflow: hidden;
  }
  @media (prefers-color-scheme: dark) {
    body {
      background:
        radial-gradient(120% 80% at 50% 0%, #2f2a22 0%, #221e18 55%, #15120e 100%);
      color: #e7dcc4;
    }
  }
  /* Backdrop is a baked screenshot of the office UI (the same one
     isomux.com uses on its marketing page). We center+cover it and lift
     opacity a touch so the login card stays readable in front. */
  .login-bg {
    position: absolute;
    inset: 0;
    pointer-events: none;
    background-image: url('/auth/login-bg.png');
    background-size: cover;
    background-position: center;
    background-repeat: no-repeat;
    opacity: 0.55;
  }
  @media (prefers-color-scheme: dark) {
    .login-bg { opacity: 0.35; }
  }
  /* The login card itself floats above the painted floor. */
  .card {
    position: relative;
    z-index: 1;
    background: rgba(255, 250, 240, 0.92);
    border: 1px solid rgba(110, 80, 36, 0.2);
    border-radius: 14px;
    padding: 32px 28px;
    max-width: 440px;
    width: 100%;
    box-shadow: 0 16px 48px rgba(0,0,0,0.12);
    backdrop-filter: blur(8px);
  }
  @media (prefers-color-scheme: dark) {
    .card {
      background: rgba(34, 28, 20, 0.92);
      border-color: rgba(220, 190, 130, 0.18);
      box-shadow: 0 16px 48px rgba(0,0,0,0.45);
    }
  }
  .card h1 {
    margin: 0 0 12px;
    font-size: 1.75rem;
  }
  /* Links in the card's text colour, not the browser's blue. */
  .card a {
    color: inherit;
    font-weight: 600;
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .muted {
    color: #6a5530;
    font-size: 0.9em;
  }
  @media (prefers-color-scheme: dark) {
    .muted { color: #a88f60; }
  }
  .email-link { margin: 0 0 20px; }
  /* Field labels in the office's look (ui/components/dialog-styles.ts
     dialogLabel): small, semibold, dim. The field inside keeps its size. */
  .card label {
    gap: 5px;
    font-size: 12px;
    font-weight: 600;
    color: #6a5530;
  }
  @media (prefers-color-scheme: dark) {
    .card label { color: #a88f60; }
  }
  .owner-help { margin: 0.5em 0; }
  .owner-help summary { cursor: pointer; }
  .owner-cmd {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    margin-top: 6px;
  }
  .owner-cmd code {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
    font-size: 0.8em;
    padding: 6px 8px;
    border-radius: 6px;
    background: rgba(110, 80, 36, 0.1);
  }
  @media (prefers-color-scheme: dark) {
    .owner-cmd code { background: rgba(220, 190, 130, 0.12); }
  }
  .owner-cmd button { padding: 4px 10px; font-size: 0.85em; }
  /* The invite page in another app's browser (inAppNoticeHtml). */
  .in-app {
    margin: 12px 0 0;
    padding: 10px 12px;
    border-radius: 10px;
    background: rgba(217, 164, 65, 0.18);
    border: 1px solid rgba(217, 164, 65, 0.6);
  }
  .in-app p { margin: 0.25em 0; }
  /* The filled button of the office's dialogs, in this page's colours, and
     the quiet one beside it. */
  .primary, .in-app-copy, .quiet {
    border: none;
    border-radius: 8px;
    padding: 10px 16px;
    font-weight: 600;
  }
  .primary, .in-app-copy {
    background: #2a2418;
    color: #fbeed6;
  }
  @media (prefers-color-scheme: dark) {
    .primary, .in-app-copy { background: #e7dcc4; color: #221e18; }
  }
  /* The link of company sign-in, as a button across the card. */
  .card .company a {
    display: block;
    text-align: center;
    text-decoration: none;
    color: #fbeed6;
  }
  @media (prefers-color-scheme: dark) {
    .card .company a { color: #221e18; }
  }
  .in-app-copy { width: 100%; margin-top: 16px; }
  .in-app-link { margin-top: 8px; width: 100%; box-sizing: border-box; }
  .in-app-anyway {
    align-self: center;
    border: none;
    border-radius: 6px;
    padding: 4px 12px;
    font-size: 0.9em;
  }
  .in-app-anyway, .quiet {
    background: rgba(110, 80, 36, 0.12);
    color: inherit;
  }
  /* Room before the filled way that follows it. */
  .quiet { margin-bottom: 12px; }
  @media (prefers-color-scheme: dark) {
    .in-app-anyway, .quiet { background: rgba(220, 190, 130, 0.14); }
  }
`;

// Copies the invite link for the button in the in-app notice. The link is
// the page's own /i/ path from the server (a POST error re-render is served
// from /auth/accept), with no app query. The labels come from the button's
// attributes. When neither copy path works, the link shows selected in the
// field for the visitor to copy by hand.
const IN_APP_COPY_SCRIPT = `(function(){var b=document.querySelector(".in-app-copy"),f=document.querySelector(".in-app-link");if(!b||!f)return;var link=location.origin+b.getAttribute("data-link");f.value=link;var t;function done(){b.textContent=b.getAttribute("data-copied");clearTimeout(t);t=setTimeout(function(){b.textContent=b.getAttribute("data-copy")},1500)}function fallback(){f.hidden=false;f.focus();f.select();var ok=false;try{ok=document.execCommand("copy")}catch(e){}if(ok)done()}b.addEventListener("click",function(){if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(link).then(done,fallback);else fallback()})})()`;

// The in-app notice: why to leave, how to leave, and Copy link. The form
// that follows keeps "Sign in here anyway".
function inAppNoticeHtml(t: Translator["t"], token: string): string {
  const copy = t("preAuth.inApp.copy");
  return `
      <div class="in-app" data-in-app-notice="">
        <p><strong>${t("preAuth.inApp.title")}</strong> ${t("preAuth.inApp.once")}</p>
        <p>${t("preAuth.inApp.steps")}</p>
      </div>
      <button type="button" class="in-app-copy" data-link="/i/${escapeAttr(token)}" data-copy="${escapeAttr(copy)}" data-copied="${escapeAttr(t("common.copied"))}">${copy}</button>
      <input class="in-app-link" type="text" readonly hidden aria-label="${escapeAttr(copy)}" />
      <script>${IN_APP_COPY_SCRIPT}</script>`;
}

function renderAcceptPage(
  i18n: Translator,
  // The visitor's user agent: another app's browser gets the in-app notice.
  userAgent: string | null,
  token: string,
  needsName: boolean,
  errorMsg: string | null,
  officeName: string | null,
  invite?: InvitePeek,
  chosenName?: string,
): string {
  const { t } = i18n;
  const bootstrap = invite?.bootstrap ?? needsName;
  const safeToken = escapeAttr(token);
  const err = errorMsg ? `<p class="err">${escapeHtml(errorMsg)}</p>` : "";
  // Another app's browser: accepting there signs in only that app and uses
  // up the link. The notice and Copy link come first; the form's submit
  // becomes a small "Sign in here anyway" (Nil, 2026-11-23).
  const inApp = isInAppView(userAgent);
  const notice = inApp ? inAppNoticeHtml(t, token) : "";
  // In-app, a focused field would open the keyboard over the notice.
  const focus = inApp ? "" : " autofocus";
  const anyway = `<button type="submit" class="in-app-anyway">${t("preAuth.inApp.anyway")}</button>`;
  // Open-graph metadata so chat-app link unfurlers show a readable preview
  // instead of just the opaque token URL. No image (intentional: any image
  // route would still be fetched by third-party preview services who see
  // the bearer URL anyway; keep the cost matched to the gain). The office
  // name is intentionally NOT plumbed into OG fields - those are scraped
  // by external preview services we shouldn't leak the office name to.
  const og = {
    title: bootstrap
      ? t("common.ogTitleFirstTimeSetup")
      : t("preAuth.invite.ogTitleAccept"),
    description: bootstrap
      ? t("preAuth.invite.ogDescriptionSetup")
      : t("preAuth.invite.ogDescriptionAccept"),
  };
  if (bootstrap) {
    // Bootstrap (or any null-username invite): invitee picks their display
    // name. The form double-purposes as the "accept" gesture, so a link
    // previewer can't burn it just by fetching the URL.
    return baseHtml(
      i18n.language,
      authPageTitle(officeName, t("common.titleFirstTimeSetup")),
      `
      <div class="login-bg" aria-hidden="true"></div>
      <main class="card">
        <h1>${t("common.welcomeNewOffice")}</h1>
        <p>${t("preAuth.claim.intro")}</p>
        ${notice}
        <form method="POST" action="/auth/accept">
          <input type="hidden" name="token" value="${safeToken}" />
          <label>${t("common.displayName")} <input name="name" type="text"${focus} maxlength="64" required pattern="[\\p{L}\\p{N} ._'\\-]+" /></label>
          ${err}
          ${inApp ? anyway : `<button type="submit" class="primary">${t("common.continue")}</button>`}
        </form>
      </main>
      `,
      og,
      PREAUTH_EXTRA_CSS,
    );
  }
  // Pre-named invite: a single-click accept gesture. Same anti-preview
  // property - the GET only renders the form; consumption is on POST. When
  // the office has a display name we surface it in the heading so the
  // invitee can confirm they're joining the right office before clicking.
  const heading = officeName
    ? t("preAuth.invite.headingNamed", { office: escapeHtml(officeName) })
    : t("preAuth.invite.heading");
  // A legacy new-member invite and an owner-created member's first sign-in
  // ask for a language.
  const asksLanguage = !!(invite?.newUser || invite?.firstSignIn);
  return baseHtml(
    i18n.language,
    authPageTitle(officeName, t("preAuth.invite.titleAccept")),
    `
    <div class="login-bg" aria-hidden="true"></div>
    <main class="card">
      <h1>${heading}</h1>
      ${inApp ? notice : `<p>${t("preAuth.invite.clickHint")}</p>`}
      <form method="POST" action="/auth/accept">
        <input type="hidden" name="token" value="${safeToken}" />
        ${needsName ? `<label>${t("common.displayName")} <input name="name" type="text"${focus} maxlength="64" required value="${escapeAttr(chosenName ?? invite?.label ?? "")}" /></label>` : ""}
      ${asksLanguage ? `<label>${t("settings.sidebar.language")} <select name="language">${SUPPORTED_LANGUAGES.map((l) => `<option value="${l.code}"${l.code === i18n.language ? " selected" : ""}>${l.label}</option>`).join("")}</select></label>` : ""}
      ${asksLanguage ? `<p class="muted">${t("preAuth.invite.changeLater")}</p>` : ""}
      ${err}
        ${inApp ? anyway : `<button type="submit" class="primary"${needsName ? "" : " autofocus"}>${t("preAuth.invite.accept")}</button>`}
      </form>
    </main>
    `,
    og,
    PREAUTH_EXTRA_CSS,
  );
}

// A consumed-invite visitor who already holds a valid session is almost
// always the invitee who just accepted and then re-opened the one-time
// link (second click from chat, browser history, another tab's stale
// accept form re-POSTing). Dead-ending them on the 410 reads as "signup
// failed" even though they're signed in - send them into the office
// instead. Only the `consumed` error takes this path: an expired or
// unknown invite says nothing about the visitor's own session, and an
// unauthenticated visitor on a consumed link still gets the honest 410.
function redirectConsumedVisitorIfSignedIn(req: Request): Response | null {
  const lookup = validateSession(readSessionCookie(req));
  if (!lookup) return null;
  return new Response(null, {
    status: 302,
    headers: {
      Location: "/",
      // The /i/<token> URL carries the bearer token, so keep the
      // no-referrer policy on the redirect just like the peek page.
      ...securityHeaders(),
    },
  });
}

// The peek and accept paths hand this function whatever error the invite
// store reported, so the lookup is by own property (an inherited name like
// "constructor" must not resolve to a key) and anything unknown reads as the
// generic sentence, exactly as the chain it replaces did.
// Spent and expired links have their own page (renderSpentLinkPage).
const INVITE_ERROR_KEYS = {
  role_mismatch: "preAuth.inviteError.roleMismatch",
  owner_exists: "preAuth.inviteError.ownerExists",
  seats_full: "preAuth.inviteError.seatsFull",
  seat_refused: "preAuth.inviteError.seatRefused",
} as const;

// An expired or spent sign-in link in a browser with no session (task
// f483767d): the sign-in card, the reason, and the next step. On an iPhone
// browser with email sign-in live, the Home Screen line leads: the app there
// has its own cookies and signs in with the email code. Then the wall's email
// form while email sign-in is live, else ask an owner. A renewable expired
// owner link keeps its renewal button, quiet beside a way to sign in. iPadOS
// Safari sends a Mac user agent, so an iPad gets no Home Screen line.
function renderSpentLinkPage(
  i18n: Translator,
  kind: "expired" | "consumed",
  officeName: string | null,
  opts: {
    userAgent: string | null;
    renewToken: string | null;
  },
): Response {
  const { t } = i18n;
  const damaged = companyRecordsDamaged();
  const emailLive = emailFieldShown() && !damaged;
  const iPhone = /(?:iPhone|iPad|iPod)/.test(opts.userAgent ?? "");
  const heading = t("preAuth.inviteError.heading");
  const reason = `<p>${escapeHtml(t(kind === "expired" ? "preAuth.inviteError.expired" : "preAuth.inviteError.consumed"))}</p>`;
  const once =
    kind === "consumed"
      ? `<p>${escapeHtml(t("preAuth.spentLink.once"))}</p>`
      : "";
  const homeScreen =
    iPhone && emailLive
      ? `<p data-home-screen-hint="">${escapeHtml(t("preAuth.spentLink.homeScreen"))}</p>`
      : "";
  const company = damaged ? recordsDamagedHtml(t) : companyLinkHtml(t, "/");
  // One way leads: signing in here works at once, an owner's answer does not.
  const renewClass = emailLive || company ? "quiet" : "primary";
  const renew =
    opts.renewToken && !damaged
      ? `<form method="POST" action="/auth/invite-renewal">
      <input type="hidden" name="token" value="${escapeAttr(opts.renewToken)}" />
      <button type="submit" class="${renewClass}">${escapeHtml(t("preAuth.inviteError.askOwner"))}</button>
    </form>`
      : "";
  const next = emailLive
    ? company + emailLinkFormHtml(t)
    : company
      ? company
      : opts.renewToken
        ? ""
        : `<p>${escapeHtml(t("preAuth.spentLink.askOwner"))}</p>`;
  const body = baseHtml(
    i18n.language,
    authPageTitle(officeName, t("common.titleInvite")),
    signInCardHtml(`<h1>${escapeHtml(heading)}</h1>
      ${homeScreen}${reason}${once}${renew}${next}`),
    undefined,
    PREAUTH_EXTRA_CSS,
  );
  return new Response(body, {
    status: 410,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      Vary: "User-Agent",
      ...securityHeaders(),
    },
  });
}

// `token`: the link the visitor holds. An expired link an owner can still
// extend gets the renewal button (task 1492af52), on every page that reports
// it expired. `req`: the visitor, for the spent and expired pages.
function renderInviteError(
  i18n: Translator,
  kind: string,
  officeName: string | null,
  token?: string,
  // The peek's flag. A confirm link: its own page, never the invite's.
  link?: { confirmLink?: true },
  req?: Request,
): Response {
  // A link that works again when the records can be read is "not found" too.
  if (kind === "not_found" && companyRecordsDamaged())
    return recordsDamagedPage(i18n, officeName);
  if (link?.confirmLink)
    return renderConfirmLinkError(
      i18n,
      kind === "expired" || kind === "consumed" ? kind : "not_found",
      officeName,
    );
  if (kind === "expired" || kind === "consumed")
    return renderSpentLinkPage(i18n, kind, officeName, {
      userAgent: req?.headers.get("user-agent") ?? null,
      renewToken:
        kind === "expired" && !!token && expiredInviteRenewal(token) !== null
          ? token
          : null,
    });
  const { t } = i18n;
  const key = Object.prototype.hasOwnProperty.call(INVITE_ERROR_KEYS, kind)
    ? INVITE_ERROR_KEYS[kind as keyof typeof INVITE_ERROR_KEYS]
    : "preAuth.inviteError.generic";
  const body = baseHtml(
    i18n.language,
    authPageTitle(officeName, t("common.titleInvite")),
    `<h1>${t("preAuth.inviteError.heading")}</h1><p>${escapeHtml(t(key))}</p>`,
  );
  return new Response(body, {
    status: 410, // Gone - invite was once valid (or never)
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      ...securityHeaders(),
    },
  });
}

// An app address on the office host that opens no app for this member (task
// 38f33af3). A hidden app and an unknown name get the same bytes, so the page
// never names the address.
export function appNotFoundResponse(
  req: Request,
  i18n: Translator,
  officeName: string | null,
): Response {
  const { t } = i18n;
  const body = baseHtml(
    i18n.language,
    authPageTitle(officeName, t("apps.notFound.title")),
    `<h1>${t("apps.notFound.heading")}</h1><p>${escapeHtml(t("apps.notFound.body"))}</p>
    <p><a href="/">${t("common.returnToOffice")}</a></p>`,
  );
  return new Response(req.method === "HEAD" ? null : body, {
    status: 404,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      ...securityHeaders(),
    },
  });
}

// Tells our phone app around the page that the person is not signed in
// (internal-docs/mobile-apps.md, section 7): the app keeps what they shared to
// the office until they are. The first script, because the app counts the time.
const APP_HELLO_SCRIPT = `if(window.isomuxApp)window.isomuxApp.postMessage(${JSON.stringify(JSON.stringify({ type: "hello", signedIn: false, takes: [] }))})`;

function baseHtml(
  lang: SupportedLanguageCode,
  title: string,
  body: string,
  og?: { title: string; description: string },
  extraCss: string = "",
): string {
  const ogMeta = og
    ? `
<meta property="og:title" content="${escapeAttr(og.title)}" />
<meta property="og:description" content="${escapeAttr(og.description)}" />
<meta property="og:type" content="website" />
<meta name="twitter:card" content="summary" />
<meta name="twitter:title" content="${escapeAttr(og.title)}" />
<meta name="twitter:description" content="${escapeAttr(og.description)}" />`
    : "";
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1" />${ogMeta}
<script>${APP_HELLO_SCRIPT}</script>
<style>
  :root { color-scheme: light dark; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; max-width: 480px; margin: 64px auto; padding: 0 16px; line-height: 1.5; }
  h1 { font-size: 1.5rem; margin-bottom: 0.5em; }
  p { margin: 0.5em 0; }
  form { display: flex; flex-direction: column; gap: 12px; margin-top: 16px; }
  label { display: flex; flex-direction: column; gap: 6px; }
  input[type=text], input[type=password], input[type=email], select { padding: 8px; font-size: 1rem; border: 1px solid #888; border-radius: 4px; }
  button { padding: 8px 16px; font-size: 1rem; border-radius: 4px; cursor: pointer; }
  .err { color: #c33; }
${extraCss}
</style>
</head>
<body>
${body}
</body>
</html>`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
function escapeAttr(s: string): string {
  // Tokens are base64url so they only contain [A-Za-z0-9_-]; escapeHtml is
  // still applied as defense-in-depth in case of an unexpected token shape.
  return escapeHtml(s);
}
