// Host-based dispatch for registered apps.
//
// An office serves one hostname today. Once registered apps get stable
// origins, a second class of hostname arrives: the URL shape is FLAT, so an
// app called `hello` on an office at `office.example` answers at
// `hello.office.example`. The office and its apps are one namespace, parent
// and children, and the first thing the request handler must do is decide
// which it is looking at - because the two get entirely different treatment:
//
//   - the office's own host, or anything outside it
//                      -> return null, and the office dispatches exactly as it
//                         always has. Every existing route is downstream of
//                         this, so the fall-through is the load-bearing half.
//   - a strict child   -> this module answers, and NO office handler ever sees
//                         the request. That containment is the security
//                         property: app hostnames sit under a wildcard record,
//                         so anyone can point any name under it at this
//                         server, and none of those names may reach the
//                         office's own surface. A child that fails the
//                         hostname grammar is diverted too, to the 404.
//
// The arm also runs the sign-in handshake (server/app-auth.ts):
// a caller with a live app session reaches the app, everyone else is either
// sent through the office to get one or refused. The authenticated branch ends
// in the relay (server/app-proxy.ts), so this is the point at which an app's own
// bytes finally reach a browser.
//
// WHERE THE DOMAIN COMES FROM: publicOrigin, and nothing else. No config key,
// no override, no installer-written state - if the office has an HTTPS public
// origin at a real DNS name, its children are app hostnames. The consequence,
// accepted deliberately: an operator who has some other record pointed at this
// office under that name (`www.`, `staging.`) stops getting the office there
// and gets the app-host answer for an unknown label, because an unknown label
// cannot be allowed to fall through to the office. Loopback and plain-HTTP offices - every dev box - get
// no app-host domain at all and are byte-identical to before this existed.

import { appRegistry as productionRegistry } from "./app-registry.ts";
import type { AppRegistry } from "./app-registry.ts";
import type { AppSupervisor } from "./app-supervisor.ts";
import { relayToApp } from "./app-proxy.ts";
import { appRegistrationKey } from "./app-lifecycle.ts";
import { countStrangerRequest } from "./stranger-limits.ts";
import { withAppFraming } from "./app-framing.ts";
import {
  APP_AUTH_PATH,
  APP_PREVIEW_AUTH_PATH,
  appHostAuthGate,
  appHostWsAuthGate,
  appHttpRequestAllowed,
  handleAppAuthRedeem,
  handleAppPreviewRedeem,
  unknownLabelAnswer,
} from "./app-auth.ts";
import {
  relayWsToApp,
  type AppRelayWsData,
  type AppWsRelayContext,
} from "./app-ws-relay.ts";
import {
  APP_BAD_ORIGIN_BODY,
  APP_BUSY_BODY,
  APP_STOPPED_BODY,
  SIGN_IN_FAILED_BODY,
  handshake,
  neutral,
  neutralNotFound,
} from "./app-host-responses.ts";
// The hostname grammar and the office's own domain live in app-domain.ts, a
// leaf module: the supervisor needs the same domain to write an app's URL into
// its unit, and this module imports the supervisor.
import { appHostDomain, isHostname } from "./app-domain.ts";
import type { AppRecord } from "../shared/types.ts";
import type { PublicDoor } from "./app-public.ts";
import { APP_FAVICON_PATH, appFavicon } from "./app-favicon.ts";

// Every code point a hostname may carry before any structural check. Anything
// outside printable ASCII - C0 controls, DEL (0x7f), and all non-ASCII
// including IDN - is refused here rather than sneaking into a label test.
// Deliberately NOT doing IDNA conversion: a non-ASCII Host can never equal an
// ASCII office host, and A-labels (`xn--...`) are already ASCII and match
// literally.
function isPrintableAscii(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}

// The `Host` request header, reduced to something comparable with the office
// host. Returns null when the header is absent or cannot be a hostname we
// route on - which for the dispatcher means "not ours", i.e. today's office
// behavior, never a refusal.
export function normalizeRequestHost(
  raw: string | null | undefined,
): string | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  if (!isPrintableAscii(raw)) return null;
  // Host is case-insensitive and the office host is stored lowercase, so the
  // fold happens here, once, before anything compares strings.
  let host = raw.toLowerCase();
  // An IPv6 literal arrives bracketed (`[::1]:4000`). It can never be an app
  // host, and its colons would confuse the port split below.
  if (host.startsWith("[")) return null;
  const colon = host.indexOf(":");
  if (colon !== -1) {
    const port = host.slice(colon + 1);
    host = host.slice(0, colon);
    // Syntax only - the port's VALUE is irrelevant, we route on the name. An
    // empty port, a non-numeric one, or a second colon is a malformed Host.
    if (!/^[0-9]+$/.test(port)) return null;
  }
  // Exactly one trailing dot (the FQDN form). `name..` keeps an empty label
  // and is rejected by isHostname.
  if (host.endsWith(".")) host = host.slice(0, -1);
  return isHostname(host) ? host : null;
}

// The loose question for a Host that normalizeRequestHost refused: is its name
// part still a strict child of the domain? No grammar and no port syntax - a
// malformed name below the domain is diverted, never handed to the office.
function isBelowAppDomain(
  raw: string | null | undefined,
  domain: string,
): boolean {
  if (typeof raw !== "string") return false;
  let name = raw.toLowerCase();
  if (name.startsWith("[")) return false;
  const colon = name.indexOf(":");
  if (colon !== -1) name = name.slice(0, colon);
  // One backward walk and one slice: a regex strip of the trailing dots is
  // quadratic on a long run of dots, and this runs before any auth.
  let end = name.length;
  while (end > 0 && name.charCodeAt(end - 1) === 0x2e) end--;
  return name.slice(0, end).endsWith(`.${domain}`);
}

export type AppHostMatch =
  // Exactly one label below the office host: a candidate app.
  | { kind: "label"; label: string }
  // More than one label below it. Diverted like any other app host - it is
  // inside the wildcard - but it can never name an app.
  | { kind: "under" };

// `host` must already be through normalizeRequestHost: everything compared
// here is a canonical lowercase name with no port and no trailing dot.
export function matchAppHost(
  host: string,
  domain: string,
): AppHostMatch | null {
  // ONLY strict children divert. That single test is also what keeps the
  // office reachable: the office host IS the domain, and a string never ends
  // with a longer string, so the office can never match here. There is no
  // separate exemption for it because there is nothing to exempt - which is
  // worth knowing before anyone adds one back and assumes it is load-bearing.
  if (!host.endsWith(`.${domain}`)) return null;
  const label = host.slice(0, host.length - domain.length - 1);
  if (label.length === 0 || label.includes(".")) return { kind: "under" };
  // No exception list here, deliberately. A name that cannot be REGISTERED as
  // an app (the registry's reserved list) does not therefore route to the
  // office: registry refusal and HTTP routing are separate invariants, and an
  // unknown label reaching the office is the hole this arm exists to close.
  return { kind: "label", label };
}

// Reserved on every app host from day one: the auth handshake mounts here and
// the relay must never be able to serve or shadow it. Structural, so the check
// cannot be forgotten later - the relay, when it exists, plugs in BELOW this
// branch.
export const APP_RESERVED_PATH = "/__isomux";

// Every body this arm can produce lives in app-host-responses.ts, shared with
// the handshake, so "externally indistinguishable" is one set of bytes rather
// than two literals that could drift.

// A WebSocket handshake is a GET (RFC 6455 section 4.1). Any other method
// carrying an `Upgrade` header is not one, and is left to the HTTP relay - which
// drops `Upgrade` as hop-by-hop, so the app sees an ordinary request rather than
// a half-understood upgrade attempt.
function isWebSocketUpgrade(req: Request): boolean {
  return (
    req.method === "GET" &&
    req.headers.get("upgrade")?.toLowerCase() === "websocket"
  );
}

// What the arm needs from the process around it. The SUPERVISOR is the reason
// this is an object rather than a bare registry argument: systemd is
// machine-global, so the arm has to use the instance the server was started
// with (a fake, under `bun test`) and never the production singleton.
export interface AppHostDeps {
  registry?: AppRegistry;
  // Required: the office's router, which gives the relays the uid of each
  // app's listener (app-port-owner.ts). A default would skip that check.
  supervisor: AppSupervisor;
  // The TCP peer of the office's listener, for X-Forwarded-For, read only if a
  // request is actually relayed. See the relay for why that is the only address
  // it can honestly claim.
  peer?: () => string | null | undefined;
  // The client address the sign-in redeem limit keys on (server/proxy-trust.ts).
  // Read only for a redeem.
  client: () => string;
  // Hands a request to the runtime as a WebSocket. Supplied by the office, which
  // is the only place that holds the Bun server; absent means this office cannot
  // upgrade anything, and an upgrade on an app host is refused rather than
  // half-performed.
  upgrade?: (req: Request, data: AppRelayWsData, headers?: Headers) => boolean;
  canAccess: (app: AppRecord, userId: string) => boolean;
  // The member's display name, or null when the user record is gone.
  memberName: (userId: string) => string | null;
  // The app's proxy secret (app-proxy-secret.ts). Throws when it cannot be
  // computed.
  proxySecretFor: (app: AppRecord) => string;
  // Whether a person who is not signed in may open the app
  // (app-public.ts). Absent: every app is private.
  door?: (app: AppRecord) => PublicDoor;
  // Asked before `door` (AppPublic.prove).
  prove?: (app: AppRecord) => Promise<void> | null;
}

// The office's request entry point calls this FIRST, before the URL is parsed
// and before any route runs.
//
//   null      -> not an app host. Fall through to the office, unchanged.
//   Response  -> diverted. The office handler must not run.
//
// The order of the checks below is load-bearing:
//
//   1. multi-label host               -> 404
//   2. no live app with that label    -> the answer a live label gives a caller
//      with no app session, at each step below: the reserved 404, the failed
//      sign-in, the 401 or the bounce to the office. An anonymous caller cannot
//      tell a live label from one that was never issued or was retired; the
//      office mint endpoint refuses the label behind the office sign-in.
//   3. /favicon.ico                   -> the app's Isomux-family tab icon. It
//      sits behind the gate in step 6, so it does not show that a label is
//      live.
//   4. the handshake's own paths      -> redeem a sign-in code (a member's,
//      or a screenshot grant's). Everything
//      else under the reserved prefix, including any other method or protocol
//      on this path, is the 404: an app never sees a reserved path, and both
//      relays plug in below this branch.
//   5. a WebSocket upgrade            -> its own auth answer (an upgrade cannot
//      follow a redirect) and then the WebSocket relay. It is
//      handled HERE rather than by falling through, because falling through
//      would hand a diverted host to the office's own /ws handler, which is the
//      one thing that must be impossible.
//   6. no live app session            -> a request that could complete the
//      handshake is sent through the office to get one; anything else is
//      refused (mayInitiateHandshake). Runs AFTER the label
//      and reserved checks so an anonymous caller cannot learn anything about
//      a label from the shape of the auth response.
//      A public app (app-public.ts) lets this caller in instead, as a
//      stranger: no member headers, and a smaller share of the relay. The gate
//      runs first, so a member stays a member.
//   7. an unsafe method from another page -> 403 (appHttpRequestAllowed).
//      Runs AFTER the gate, as the WebSocket relay checks Origin after its
//      auth: before it, a live label would answer 403 where a dead one answers
//      401, and that would show which labels are live.
//   8. authenticated                  -> the relay: the app's own
//      bytes, or one of its three refusals.
//
// DELIBERATELY NOT `async`. Only the diverted path returns a promise; the
// office's own path - every request of every install without app hostnames -
// stays synchronous, and the caller awaits what it gets back. The WebSocket
// branch is the one that can resolve to `undefined`: a request that became a
// socket has no response, which is exactly what the runtime expects back.
export function handleAppHostRequest(
  req: Request,
  deps: AppHostDeps,
): Response | Promise<Response | undefined> | null {
  const result = dispatchAppHostRequest(req, deps);
  if (result === null) return null;
  if (result instanceof Response) return withAppFraming(result);
  return result.then((response) =>
    response ? withAppFraming(response) : response,
  );
}

// The divert decision, before the registry: null leaves the request to the
// office; anything else is diverted. "not-found" is a name below the domain
// that can never name an app.
type AppHostDivert =
  | { kind: "not-found" }
  | { kind: "label"; host: string; match: { kind: "label"; label: string } };

function appHostDivert(req: Request): AppHostDivert | null {
  const domain = appHostDomain();
  if (domain === null) return null;

  const rawHost = req.headers.get("host");
  const host = normalizeRequestHost(rawHost);
  if (host === null) {
    // A name below the domain that fails the grammar can never be an app, but
    // it is still inside the wildcard, so it gets the 404 and not the office.
    return isBelowAppDomain(rawHost, domain) ? { kind: "not-found" } : null;
  }

  const match = matchAppHost(host, domain);
  if (match === null) return null;

  if (match.kind === "under") return { kind: "not-found" };
  return { kind: "label", host, match };
}

// Whether handleAppHostRequest diverts this request: the same decision, read
// without the registry. The stall log labels such a request "app-host"
// (server/event-loop-stall.ts).
export function isAppHostRequest(req: Request): boolean {
  return appHostDivert(req) !== null;
}

// What a caller whom the gate refused gets: null, the app as a stranger; else
// an answer. `refused` is the gate's answer, which a private app always gives.
function strangerAnswer(
  req: Request,
  deps: AppHostDeps,
  app: AppRecord,
  refused: Response,
  upgrade: boolean,
  // The request took its place in the rate before it waited (admitStranger).
  counted: boolean,
): Response | null {
  const door = deps.door?.(app) ?? "closed";
  if (door === "closed") return refused;
  if (!upgrade && isOfficeFrame(req)) return refused;
  if (door === "down") return neutral(503, APP_STOPPED_BODY);
  return counted || countStrangerRequest(appRegistrationKey(app), Date.now())
    ? null
    : neutral(429, APP_BUSY_BODY);
}

// The office's frame signs the member in again when it gets the gate's answer.
// The app instead would leave them a stranger, and they would not know. A frame
// of the app's own page is not the office's.
const isOfficeFrame = (req: Request): boolean =>
  req.method === "GET" &&
  req.headers.get("Sec-Fetch-Dest") === "iframe" &&
  req.headers.get("Sec-Fetch-Site") !== "same-origin";

// strangerAnswer, after the proof of the app's sandbox when the door needs one
// (AppPublic.prove). `enter` runs in the same turn as the door's yes.
//
// The wait can take a second, and the app can be another one after it. So the
// registry is read again, and `enter` gets the app and the list of that read.
function admitStranger(
  req: Request,
  deps: AppHostDeps,
  found: { app: AppRecord; apps: readonly AppRecord[] },
  refused: Response,
  upgrade: boolean,
  enter: (
    app: AppRecord,
    apps: readonly AppRecord[],
  ) => Response | Promise<Response | undefined>,
): Response | Promise<Response | undefined> {
  const { app, apps } = found;
  const proof = deps.prove?.(app) ?? null;
  if (proof === null)
    return (
      strangerAnswer(req, deps, app, refused, upgrade, false) ??
      enter(app, apps)
    );
  if (!upgrade && isOfficeFrame(req)) return refused;
  // Before the wait: a flood must not hold a request each until the proof ends.
  const key = appRegistrationKey(app);
  if (!countStrangerRequest(key, Date.now()))
    return neutral(429, APP_BUSY_BODY);
  return proof.then(() => {
    let now: readonly AppRecord[];
    try {
      now = (deps.registry ?? productionRegistry).list();
    } catch (err) {
      console.error("[app-hosts] app registry unreadable; refusing host:", err);
      return neutralNotFound();
    }
    const same = now.find(
      (one) =>
        one.hostLabel === app.hostLabel && appRegistrationKey(one) === key,
    );
    if (!same) return neutralNotFound();
    return (
      strangerAnswer(req, deps, same, refused, upgrade, true) ??
      enter(same, now)
    );
  });
}

function dispatchAppHostRequest(
  req: Request,
  deps: AppHostDeps,
): Response | Promise<Response | undefined> | null {
  const divert = appHostDivert(req);
  if (divert === null) return null;
  if (divert.kind === "not-found") return neutralNotFound();
  const { host, match } = divert;

  // Everything below here is DIVERTED. No office handler sees this request.

  // ONE snapshot, used for both questions asked of the registry: which app owns
  // this label, and (in the relay) which names to ask the supervisor about. A
  // second read would be a second answer.
  const registry = deps.registry ?? productionRegistry;
  let apps: readonly AppRecord[];
  try {
    apps = registry.list();
  } catch (err) {
    // A registry that cannot be read cannot vouch for a label. Fail closed:
    // the neutral 404, never an app.
    console.error("[app-hosts] app registry unreadable; refusing host:", err);
    return neutralNotFound();
  }
  // The app record, not just a boolean: the handshake binds a session to the
  // app's issuance TUPLE (label + generation), which is what the registry
  // treats as an app's identity.
  const app = apps.find((a) => a.hostLabel === match.label) ?? null;

  const { pathname } = new URL(req.url);
  const upgrade = isWebSocketUpgrade(req);

  if (
    pathname === APP_RESERVED_PATH ||
    pathname.startsWith(`${APP_RESERVED_PATH}/`)
  ) {
    // The reserved check now runs AHEAD of the WebSocket branch, which it did
    // not have to when that branch was a blanket refusal. An upgrade is a GET,
    // and the handshake's own path answers GETs - so with the order the other
    // way round an upgrade addressed at `/__isomux/auth` would redeem a sign-in
    // code and then be relayed. The reserved namespace is not the app's, by any
    // method and by any protocol.
    if (!upgrade && pathname === APP_AUTH_PATH && req.method === "GET") {
      // A live label answers this for every code that fails.
      if (app === null) return handshake(400, SIGN_IN_FAILED_BODY);
      return handleAppAuthRedeem(req, {
        host,
        app,
        canAccess: deps.canAccess,
        client: deps.client(),
      });
    }
    // The screenshot browser's own handshake (see app-auth.ts, SCREENSHOT
    // GRANTS). Same answer as above for a label with no live app.
    if (
      !upgrade &&
      pathname === APP_PREVIEW_AUTH_PATH &&
      req.method === "GET"
    ) {
      if (app === null) return handshake(400, SIGN_IN_FAILED_BODY);
      return handleAppPreviewRedeem(req, { host, app, client: deps.client() });
    }
    return neutralNotFound();
  }

  if (app === null) return unknownLabelAnswer(req, match.label, upgrade);

  if (upgrade) {
    // Auth first, in the same position as the HTTP path's gate - but with its
    // own answer, because an upgrade cannot follow the redirect the gate would
    // hand it. Then the relay, which owns everything from the Origin check to
    // the 101 (server/app-ws-relay.ts).
    const wsGate = appHostWsAuthGate(req, {
      host,
      app,
      canAccess: deps.canAccess,
    });
    const relay = (
      to: AppRecord,
      snapshot: readonly AppRecord[],
      stranger?: AppWsRelayContext["stranger"],
    ) =>
      relayWsToApp(req, {
        stranger,
        app: to,
        host,
        apps: snapshot,
        supervisor: deps.supervisor,
        peer: deps.peer,
        proxySecret: () => deps.proxySecretFor(to),
        registry,
        canAccess: deps.canAccess,
        memberName: deps.memberName,
        upgrade: (request, data, headers) => {
          // No upgrade seam, no upgrade: an office that did not supply one cannot
          // hand a socket to anything, and pretending otherwise would 101 a
          // browser into a connection nobody is holding.
          if (deps.upgrade === undefined) return false;
          return deps.upgrade(request, data, headers);
        },
      });
    if (wsGate === null) return relay(app, apps);
    return admitStranger(
      req,
      deps,
      { app, apps },
      wsGate,
      true,
      (to, snapshot) =>
        relay(to, snapshot, {
          door: (now) => deps.door?.(now) ?? "closed",
          prove: (now) => deps.prove?.(now) ?? null,
        }),
    );
  }

  const gate = appHostAuthGate(req, {
    host,
    app,
    canAccess: deps.canAccess,
    memberName: deps.memberName,
  });
  const enter = (to: AppRecord, snapshot: readonly AppRecord[]) => {
    if (!appHttpRequestAllowed(req, host)) {
      return neutral(403, APP_BAD_ORIGIN_BODY);
    }

    // The icon is app-host content too. Keep it behind the same per-request
    // authorization as the relay so a live label is not an existence oracle.
    if (
      pathname === APP_FAVICON_PATH &&
      (req.method === "GET" || req.method === "HEAD")
    ) {
      return appFavicon(to);
    }

    return relayToApp(req, {
      app: to,
      host,
      apps: snapshot,
      supervisor: deps.supervisor,
      peer: deps.peer,
      member: gate.ok ? gate.member : null,
      stranger: !gate.ok,
      access: gate.ok ? { allowed: gate.allowed, registry } : undefined,
      proxySecret: () => deps.proxySecretFor(to),
    });
  };
  return gate.ok
    ? enter(app, apps)
    : admitStranger(req, deps, { app, apps }, gate.response, false, enter);
}
