// The app host rules (row 15 of internal-docs/policy-core-design.md, task
// 00d83732 slice 15):
//
// - app.open: who opens an app on its host (canUserAccessApp and
//   agentMayOpenApp in office-access-policy.ts).
// - app.request: the app host's request rules (appHttpRequestAllowed,
//   originAllowed and mayInitiateHandshake in app-auth.ts).
//
// office-access-policy.ts makes the lookups (the user record, the agent,
// the app's maker and its room, row 9's room answer) and passes them here;
// the headers are classified here with exact compares, so Cedar never reads
// a header or an id. Cedar decides the composition (rules/app.cedar); the
// TS rules it replaced are frozen in server/test-support/apps-frozen.ts.
//
// The sign-in itself (codes, cookies, generations, expiry, rate limits, the
// return path) is authentication, not authority, and stays in app-auth.ts,
// as does the iframe answer of noAppSessionAnswer (the shape of a refusal).

import type { AppVisibilityFacts } from "../app-visibility.ts";
import {
  decide,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  type AppHostRequestFacts,
  type DecisionAnswer,
  type PolicyRequest,
} from "./core.ts";

export type AppOpenRequest = Extract<PolicyRequest, { action: "app.open" }>;
export type AppHostRequest = Extract<PolicyRequest, { action: "app.request" }>;

// The viewer as office-access-policy.ts looked it up. kind "member": a
// member's user id (canUserAccessApp); "token": a room-limited API token
// (canUserAccessApp with tokenRooms set); "agent": an agent's identity
// (agentMayOpenApp), by its manager. known: the member's record exists, or
// the agent is alive. packNoApps: the member, or the agent's manager, is a
// member whose pack has no apps area. userId: the viewer's user id
// (viewerUserId), null when it has none.
export interface AppOpenViewer {
  kind: "member" | "token" | "agent";
  known: boolean;
  packNoApps: boolean;
  isOfficeOwner: boolean;
  userId: string | null;
}

const NO_APP_PLACE = {
  ownApp: false,
  hasCreator: false,
  creatorLive: false,
  creatorRoomAccess: false,
};

// The facts of app.open. Lookup economy, as before: an unknown member or a
// dead agent reads nothing more (and an unknown member has no owner or pack
// answer); a pack with no apps area reads no app facts; the room answer is
// asked only for a viewer with a user and an app whose maker is in a live
// room. Those cells are false here and the permit decides them.
export function loadAppOpenFacts(
  viewer: AppOpenViewer,
  app: AppVisibilityFacts,
  creatorRoomAccess: () => boolean,
): AppOpenRequest {
  const known = viewer.known;
  const principal = {
    kind: viewer.kind,
    known,
    packNoApps: known && viewer.packNoApps,
    isOfficeOwner: known && viewer.isOfficeOwner,
    hasUser: viewer.userId !== null,
  };
  if (!known || principal.packNoApps)
    return {
      action: "app.open",
      principal,
      resource: NO_APP_PLACE,
      context: {},
    };
  const userId = viewer.userId;
  return {
    action: "app.open",
    principal,
    resource: {
      ownApp: userId !== null && app.ownerUserId === userId,
      hasCreator: app.createdByAgentId !== undefined,
      creatorLive: app.creatorLive,
      creatorRoomAccess:
        userId !== null &&
        app.creatorRoomId !== undefined &&
        creatorRoomAccess(),
    },
    context: {},
  };
}

// A failure of the policy core (policy_facts_invalid, policy_engine_error)
// is not true: every caller refuses on it, as on a deny.

// The answer of rules/app.cedar.
function allowed(req: AppOpenRequest | AppHostRequest): DecisionAnswer {
  const decision = decide(req);
  if (decision.allow) return true;
  if (
    decision.code === POLICY_FACTS_INVALID ||
    decision.code === POLICY_ENGINE_ERROR
  )
    return decision.code;
  return false;
}

export function appOpenAllowed(req: AppOpenRequest): DecisionAnswer {
  return allowed(req);
}

// A header source: a Request's headers, or a test's.
export interface HeaderSource {
  get(name: string): string | null;
}

export function methodClass(method: string): string {
  if (method === "GET") return "get";
  if (method === "HEAD" || method === "OPTIONS") return "safe";
  return "other";
}

export function siteClass(site: string | null): string {
  if (site === null) return "absent";
  if (site === "same-origin" || site === "none") return site;
  return "other";
}

// `appHost` is the app's host name from the registry and the frozen domain;
// an app host is https by construction.
export function originClass(origin: string | null, appHost: string): string {
  if (origin === null) return "absent";
  if (origin === "null") return "null";
  if (origin === `https://${appHost}`) return "own";
  return "other";
}

const NO_REQUEST: Omit<AppHostRequestFacts, "use"> = {
  method: "get",
  site: "absent",
  origin: "absent",
  fetchMeta: false,
  navigateDocument: false,
};

// app.request, use "http": the HTTP relay's rule for a request that may
// change state (appHttpRequestAllowed).
export function loadHttpRequestFacts(
  method: string,
  headers: HeaderSource,
  appHost: string,
): AppHostRequest {
  return {
    action: "app.request",
    principal: {},
    resource: {
      ...NO_REQUEST,
      use: "http",
      method: methodClass(method),
      site: siteClass(headers.get("sec-fetch-site")),
      origin: originClass(headers.get("origin"), appHost),
    },
    context: {},
  };
}

// app.request, use "upgrade": a WebSocket upgrade's Origin (originAllowed).
export function loadUpgradeFacts(
  origin: string | null,
  appHost: string,
): AppHostRequest {
  return {
    action: "app.request",
    principal: {},
    resource: {
      ...NO_REQUEST,
      use: "upgrade",
      origin: originClass(origin, appHost),
    },
    context: {},
  };
}

// app.request, use "handshake": whether a request with no app session may
// be bounced into the sign-in (mayInitiateHandshake).
export function loadHandshakeFacts(
  method: string,
  headers: HeaderSource,
): AppHostRequest {
  const mode = headers.get("sec-fetch-mode");
  const dest = headers.get("sec-fetch-dest");
  return {
    action: "app.request",
    principal: {},
    resource: {
      ...NO_REQUEST,
      use: "handshake",
      method: methodClass(method),
      fetchMeta:
        mode !== null ||
        dest !== null ||
        headers.get("sec-fetch-site") !== null ||
        headers.get("sec-fetch-user") !== null,
      navigateDocument: mode === "navigate" && dest === "document",
    },
    context: {},
  };
}

export function appRequestAllowed(req: AppHostRequest): DecisionAnswer {
  return allowed(req);
}
