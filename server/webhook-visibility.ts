// Who may see a webhook. One rule for the REST reads (list, get, deliveries,
// dry-run) and the WebSocket deltas, after server/cronjob-visibility.ts.
//
//   SEE    - the hook, its rules and its delivery log: the hook owner, a
//            viewer with office-wide reach, or a member of the hook's room
//            while that room is live. The hook's room is its target's room:
//            the target agent's room, or the target cronjob's room.
//
// Managing a hook (edit, delete, the secret) is not decided here: those routes
// keep the webhookOwnerOrOfficeOwner(id) guard (its permit in
// server/policy/rules/guard.cedar), and the secret routes also need userScope.
//
// The predicate is Cedar's (webhook.see, server/policy/visibility.ts); the
// facts and the viewer stay here.

import {
  actsForAgent,
  identityHasCapability,
  tokenRooms,
  type Identity,
} from "./identity/index.ts";
import {
  loadWebhookSeeFacts,
  webhookSeeAllowed,
  type VisibilityMemo,
} from "./policy/visibility.ts";

export interface WebhookVisibilityFacts {
  ownerUserId: string;
  // The target's room when it is a live ordinary room, else null. A hook whose
  // target is gone, has no room, or whose room was closed is owner + office
  // owners only.
  liveRoomId: string | null;
}

export interface WebhookViewer {
  userId: string | null;
  // Participates as a webhook reader: a USER, an API token, or an agent
  // holding webhook:read. An app or a cron run never does.
  participates: boolean;
  // An office owner, or an agent or API token whose user is one: the reach
  // webhookOwnerOrOfficeOwner grants.
  officeWide: boolean;
  hasRoomAccess(roomId: string): boolean;
  // A room-limited API token: its member's own hooks count only when the
  // target's room is one it reaches.
  ownNeedsRoom?: boolean;
}

// The rule itself is Cedar's (webhook.see, server/policy/visibility.ts,
// rules/webhook.cedar). memo: the answers of the pass this call is part of.
export function webhookVisibleTo(
  facts: WebhookVisibilityFacts,
  viewer: WebhookViewer,
  memo?: VisibilityMemo,
): boolean {
  return webhookSeeAllowed(loadWebhookSeeFacts(facts, viewer), memo);
}

// The viewer an authenticated identity resolves to. `isOfficeOwnerUserId`
// reads the live user record, so a demoted owner's agents lose the reach.
export function webhookViewerForIdentity(
  identity: Identity,
  isOfficeOwnerUserId: (userId: string) => boolean,
  hasRoomAccess: (roomId: string) => boolean,
): WebhookViewer {
  const participates =
    identity.scope === "user" ||
    identity.scope === "api" ||
    (actsForAgent(identity) && identityHasCapability(identity, "webhook:read"));
  return {
    userId: identity.userId,
    participates,
    officeWide:
      participates &&
      identity.userId !== null &&
      tokenRooms(identity) === null &&
      isOfficeOwnerUserId(identity.userId),
    hasRoomAccess,
    ...(tokenRooms(identity) !== null ? { ownNeedsRoom: true } : {}),
  };
}
