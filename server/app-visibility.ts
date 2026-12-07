import { actsForAgent, type Identity } from "./identity/index.ts";
import {
  appSeeAllowed,
  loadAppSeeFacts,
  type VisibilityMemo,
} from "./policy/visibility.ts";

export interface AppVisibilityFacts {
  ownerUserId: string | null;
  createdByAgentId?: string;
  creatorLive: boolean;
  creatorRoomId?: string;
}

export interface AppViewerFacts {
  userId: string | null;
  isOfficeOwner: boolean;
  // A room-limited API token: its own apps count only when their maker
  // agent's room is one it reaches.
  ownNeedsRoom?: boolean;
  hasCreatorRoomAccess: boolean;
}

export function viewerUserId(identity: Identity): string | null {
  return identity.scope === "user" ||
    actsForAgent(identity) ||
    identity.scope === "api"
    ? identity.userId
    : null;
}

// The rule itself is Cedar's (app.see, server/policy/visibility.ts,
// rules/app.cedar). memo: the answers of the pass this call is part of.
export function appVisibleTo(
  app: AppVisibilityFacts,
  viewer: AppViewerFacts,
  memo?: VisibilityMemo,
): boolean {
  return appSeeAllowed(loadAppSeeFacts(app, viewer, "see"), memo);
}
