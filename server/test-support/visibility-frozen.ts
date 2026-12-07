// The TS visibility rules as they decided before the switch (task 00d83732,
// slice 20, row 10), copied verbatim from main 4f67995d apart from names:
// cronjobVisibleTo and cronjobManageFor of server/cronjob-visibility.ts,
// webhookVisibleTo of server/webhook-visibility.ts, taskVisibleTo of
// server/task-visibility.ts, appVisibleTo of server/app-visibility.ts, and
// the owner's form of an app (projectForList in server/isomux-office.ts and
// projectedApp in server/events/app-delta.ts). TEST ONLY: no production
// file imports it, and it imports types only. It is the oracle of the
// visibility grids. A later change to one of these rules edits its Cedar
// rule and this copy in the same commit.
//
// The task rule's old header said "Members never see a closed room's
// tasks". That is wrong on one cell: a member whose set still names a
// closed room (a stale grant) sees its tasks. The copy keeps the code.

import type { AppViewerFacts, AppVisibilityFacts } from "../app-visibility.ts";
import type {
  CronjobViewer,
  CronjobVisibilityFacts,
} from "../cronjob-visibility.ts";
import type { TaskViewer } from "../task-visibility.ts";
import type {
  WebhookViewer,
  WebhookVisibilityFacts,
} from "../webhook-visibility.ts";

// ------------------------------------------------------------ schedules

function ownArmInRoom(
  facts: CronjobVisibilityFacts,
  viewer: CronjobViewer,
): boolean {
  return (
    !viewer.ownNeedsRoom ||
    (facts.liveRoomId !== null && viewer.hasRoomAccess(facts.liveRoomId))
  );
}

function makerOrOfficeOwner(
  facts: CronjobVisibilityFacts,
  viewer: CronjobViewer,
): boolean {
  if (viewer.isOfficeOwner) return true;
  return (
    viewer.userId !== null &&
    facts.makerUserId !== null &&
    facts.makerUserId === viewer.userId &&
    ownArmInRoom(facts, viewer)
  );
}

function madeByOwnAgent(
  facts: CronjobVisibilityFacts,
  viewer: CronjobViewer,
): boolean {
  return (
    !!viewer.ownAgentId &&
    facts.makerAgentId === viewer.ownAgentId &&
    viewer.userId !== null &&
    facts.makerUserId === viewer.userId &&
    ownArmInRoom(facts, viewer)
  );
}

export function frozenCronjobVisibleTo(
  facts: CronjobVisibilityFacts,
  viewer: CronjobViewer,
): boolean {
  if (viewer.ownAgentId) return madeByOwnAgent(facts, viewer);
  if (!viewer.canRead) return false;
  if (makerOrOfficeOwner(facts, viewer)) return true;
  return facts.liveRoomId !== null && viewer.hasRoomAccess(facts.liveRoomId);
}

export function frozenCronjobManageFor(
  facts: CronjobVisibilityFacts,
  viewer: CronjobViewer,
): boolean {
  if (viewer.ownAgentId) return madeByOwnAgent(facts, viewer);
  return (
    viewer.canRead && viewer.canManage && makerOrOfficeOwner(facts, viewer)
  );
}

// ------------------------------------------------------------- webhooks

export function frozenWebhookVisibleTo(
  facts: WebhookVisibilityFacts,
  viewer: WebhookViewer,
): boolean {
  if (!viewer.participates) return false;
  if (viewer.officeWide) return true;
  if (
    viewer.userId !== null &&
    viewer.userId === facts.ownerUserId &&
    (!viewer.ownNeedsRoom ||
      (facts.liveRoomId !== null && viewer.hasRoomAccess(facts.liveRoomId)))
  ) {
    return true;
  }
  return facts.liveRoomId !== null && viewer.hasRoomAccess(facts.liveRoomId);
}

// ---------------------------------------------------------------- tasks

export function frozenTaskVisibleTo(
  roomId: string | undefined,
  viewer: TaskViewer,
): boolean {
  if (!roomId || viewer.accessibleRoomIds.has(roomId)) return true;
  return viewer.seesClosedRooms && !viewer.liveRoomIds.has(roomId);
}

// ----------------------------------------------------------------- apps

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

// The owner's form with canManage, for a viewer who sees the app
// (projectForList: viewer.userId === record.userId; projectedApp:
// change.ownerApp.userId === viewer.userId; both are the app's owner).
export function frozenAppOwnerForm(
  ownerUserId: string | null,
  viewer: { userId: string | null; isOfficeOwner: boolean },
): boolean {
  return (
    viewer.isOfficeOwner ||
    (viewer.userId !== null && ownerUserId === viewer.userId)
  );
}
