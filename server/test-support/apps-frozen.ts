// The TS app host rules as they decided before the switch (task 00d83732,
// slice 15), copied verbatim from main 0b86a71f apart from names:
// appVisibleTo (server/app-visibility.ts), canUserAccessApp and
// agentMayOpenApp with appViewerFacts and identityUserIsOfficeOwner
// (server/office-access-policy.ts), and mayInitiateHandshake, originAllowed
// and appHttpRequestAllowed (server/app-auth.ts). The office lookups (the
// user record, the agent, the app's visibility facts, tokenRooms,
// viewerUserId and row 9's room answer) are passed in as functions, since
// they need a live office. TEST ONLY: no production file imports it, and it
// imports types only. It is the oracle of the app grid. A later change to an
// app host rule edits rules/app.cedar and this copy in the same commit.
//
// agentMayOpenApp here is the rule as it was, with no pack term: the
// switch adds one (Isomux PM, 2026-12-06), so the grid expects the new
// answer on exactly the cells where the agent's manager has a pack with no
// apps area.

import type { AppViewerFacts, AppVisibilityFacts } from "../app-visibility.ts";
import type { Identity } from "../identity/index.ts";
import type { AppRecord, UserRecord } from "../../shared/types.ts";

export function frozenAppVisibleTo(
  app: AppVisibilityFacts,
  viewer: AppViewerFacts,
): boolean {
  if (viewer.isOfficeOwner) return true;
  if (
    viewer.userId !== null &&
    app.ownerUserId === viewer.userId &&
    (!viewer.ownNeedsRoom || viewer.hasCreatorRoomAccess)
  )
    return true;
  return (
    viewer.userId !== null &&
    app.createdByAgentId !== undefined &&
    app.creatorLive &&
    app.creatorRoomId !== undefined &&
    viewer.hasCreatorRoomAccess
  );
}

export interface FrozenAppDeps {
  getUserById: (id: string) => UserRecord | undefined;
  // The agent is alive (agentManager.getAgent).
  agentAlive: (agentId: string) => boolean;
  appVisibilityFacts: (app: AppRecord) => AppVisibilityFacts;
  tokenRooms: (identity: Identity) => ReadonlySet<string> | null;
  viewerUserId: (identity: Identity) => string | null;
  hasRoomAccess: (identity: Identity, roomId: string) => boolean;
}

function frozenIdentityUserIsOfficeOwner(
  deps: FrozenAppDeps,
  identity: Identity,
  user: UserRecord | null | undefined,
): boolean {
  return user?.role === "owner" && deps.tokenRooms(identity) === null;
}

function frozenAppViewerFacts(
  deps: FrozenAppDeps,
  identity: Identity,
  visibility: AppVisibilityFacts,
): AppViewerFacts {
  const userId = deps.viewerUserId(identity);
  const viewerUser = userId ? deps.getUserById(userId) : null;
  const scopedIdentity = userId === null ? identity : { ...identity, userId };
  return {
    userId,
    isOfficeOwner: frozenIdentityUserIsOfficeOwner(deps, identity, viewerUser),
    ...(deps.tokenRooms(identity) !== null ? { ownNeedsRoom: true } : {}),
    hasCreatorRoomAccess:
      userId !== null && visibility.creatorRoomId !== undefined
        ? deps.hasRoomAccess(scopedIdentity, visibility.creatorRoomId)
        : false,
  };
}

export function frozenAgentMayOpenApp(
  deps: FrozenAppDeps,
  identity: Identity,
  agentId: string,
  app: AppRecord,
): boolean {
  if (!deps.agentAlive(agentId)) return false;
  const visibility = deps.appVisibilityFacts(app);
  return frozenAppVisibleTo(
    visibility,
    frozenAppViewerFacts(deps, identity, visibility),
  );
}

export function frozenCanUserAccessApp(
  deps: FrozenAppDeps,
  app: AppRecord,
  userId: string,
  identity?: Identity,
): boolean {
  const user = deps.getUserById(userId);
  if (!user) return false;
  // A member whose permission pack has no apps area opens no app.
  if (user.pack && user.role === "member" && !user.pack.areas.apps)
    return false;
  const visibility = deps.appVisibilityFacts(app);
  if (identity && deps.tokenRooms(identity) !== null)
    return frozenAppVisibleTo(
      visibility,
      frozenAppViewerFacts(deps, identity, visibility),
    );
  return frozenAppVisibleTo(visibility, {
    userId,
    isOfficeOwner: user.role === "owner",
    hasCreatorRoomAccess:
      visibility.creatorRoomId !== undefined &&
      deps.hasRoomAccess(
        {
          scope: "user",
          userId,
          role: user.role,
          capabilities: [],
        },
        visibility.creatorRoomId,
      ),
  });
}

export function frozenMayInitiateHandshake(req: Request): boolean {
  if (req.method !== "GET") return false;
  const mode = req.headers.get("sec-fetch-mode");
  const dest = req.headers.get("sec-fetch-dest");
  const site = req.headers.get("sec-fetch-site");
  const user = req.headers.get("sec-fetch-user");
  if (mode === null && dest === null && site === null && user === null) {
    return true;
  }
  return mode === "navigate" && dest === "document";
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function frozenOriginAllowed(
  originHeader: string | null,
  appHost: string,
): boolean {
  if (originHeader === null) return true;
  return originHeader === `https://${appHost}`;
}

export function frozenAppHttpRequestAllowed(
  req: Request,
  appHost: string,
): boolean {
  if (SAFE_METHODS.has(req.method)) return true;
  const site = req.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") return false;
  const origin = req.headers.get("origin");
  if (origin === "null") return site === "same-origin";
  return frozenOriginAllowed(origin, appHost);
}
