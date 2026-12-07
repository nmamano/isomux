// Who sees what (row 10 of internal-docs/policy-core-design.md, task
// 00d83732 slice 20): four actions, one per noun.
//
// - schedule.see, use "see" (cronjobVisibleTo) or "manage"
//   (cronjobManageFor): rules/schedule.cedar.
// - webhook.see (webhookVisibleTo): rules/webhook.cedar.
// - task.see (taskVisibleTo): rules/task.cedar.
// - app.see, use "see" (appVisibleTo) or "owner" (the owner's wire form
//   with canManage, for a viewer who sees the app): rules/app.cedar.
//
// The viewer builders (cronjobViewerForIdentity and the others) and the
// item facts (cronjobFactsFor, webhookFacts, appVisibilityFacts, the live
// room sets) stay TS: they are the lookups. The loaders here turn a viewer
// record and an item's facts into yes/no flags, never ids, so the Cedar
// cache sees a few distinct requests per pass. Every flag but the room
// answer is a comparison or one Set.has; the room answer (a room.access
// decision) is read once per item, only in a live room and only where the
// rule needs it. A fact not read is false.
//
// A failure of the policy core reads as not visible (the item drops out of
// the list, the delta or the seenBy; a get answers 404) and, for "manage"
// and "owner", as no management (canManage false, the viewer's form).
// decide() records the event. The TS rules these replace are frozen in
// server/test-support/visibility-frozen.ts.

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
import { decide, type PolicyRequest } from "./core.ts";

export type ScheduleSeeRequest = Extract<
  PolicyRequest,
  { action: "schedule.see" }
>;
export type WebhookSeeRequest = Extract<
  PolicyRequest,
  { action: "webhook.see" }
>;
export type TaskSeeRequest = Extract<PolicyRequest, { action: "task.see" }>;
export type AppSeeRequest = Extract<PolicyRequest, { action: "app.see" }>;

export type ScheduleUse = "see" | "manage";
export type AppUse = "see" | "owner";

// The answers of one pass (a list, one session's full_state, one change
// fanned out to every socket), by action, use and fact set: the answer is
// a function of the request, so a pass decides once per distinct request.
// A single item (a get, a run route) takes none.
export type VisibilityMemo = Map<string, boolean>;

// The memo key: the action's letter, then each flag as 0 or 1 in a fixed
// order (the use as a letter). Built per item, so it is a few string
// appends, never a sort or a JSON walk.
const bit = (x: boolean): string => (x ? "1" : "0");

function memoized(
  key: string,
  memo: VisibilityMemo | undefined,
  req: PolicyRequest,
): boolean {
  const known = memo?.get(key);
  if (known !== undefined) return known;
  const allowed = decide(req).allow;
  memo?.set(key, allowed);
  return allowed;
}

// ------------------------------------------------------------ schedule.see

// The facts of one job for one viewer, for both uses: "manage" reads a
// subset of what "see" reads. roomAccess is read last, once, in a live
// room only: for an own-only viewer only on its own agent's job when it is
// room-limited; else only for a reader that no earlier arm admits.
export function loadScheduleSeeFacts(
  facts: CronjobVisibilityFacts,
  viewer: CronjobViewer,
  use: ScheduleUse = "see",
): ScheduleSeeRequest {
  const hasUser = viewer.userId !== null;
  const ownOnly = !!viewer.ownAgentId;
  const ownNeedsRoom = viewer.ownNeedsRoom === true;
  const principal = {
    hasUser,
    officeOwner: viewer.isOfficeOwner,
    canRead: viewer.canRead,
    canManage: viewer.canManage,
    ownOnly,
    ownNeedsRoom,
  };
  const makerIsViewer =
    hasUser &&
    facts.makerUserId !== null &&
    facts.makerUserId === viewer.userId;
  const makerAgentIsOwn = ownOnly && facts.makerAgentId === viewer.ownAgentId;
  const liveRoom = facts.liveRoomId !== null;
  const reads =
    liveRoom &&
    (ownOnly
      ? makerAgentIsOwn && makerIsViewer && ownNeedsRoom
      : viewer.canRead &&
        !viewer.isOfficeOwner &&
        (!makerIsViewer || ownNeedsRoom));
  return {
    action: "schedule.see",
    principal,
    resource: {
      use,
      makerIsViewer,
      makerAgentIsOwn,
      liveRoom,
      roomAccess: reads && viewer.hasRoomAccess(facts.liveRoomId!),
    },
    context: {},
  };
}

// schedule.see's answer for one request (rules/schedule.cedar). A failure
// of the policy core reads as false; decide() records the event.
export function scheduleSeeAllowed(
  req: ScheduleSeeRequest,
  memo?: VisibilityMemo,
): boolean {
  if (!memo) return decide(req).allow;
  const { principal: p, resource: r } = req;
  const key =
    "s" +
    (r.use === "manage" ? "m" : r.use === "see" ? "s" : `(${r.use})`) +
    bit(p.hasUser) +
    bit(p.officeOwner) +
    bit(p.canRead) +
    bit(p.canManage) +
    bit(p.ownOnly) +
    bit(p.ownNeedsRoom) +
    bit(r.makerIsViewer) +
    bit(r.makerAgentIsOwn) +
    bit(r.liveRoom) +
    bit(r.roomAccess);
  return memoized(key, memo, req);
}

// The job's two answers for one viewer: one fact load, "see" first, and
// "manage" only when "see" allowed.
export function scheduleAnswers(
  facts: CronjobVisibilityFacts,
  viewer: CronjobViewer,
  memo?: VisibilityMemo,
): { see: boolean; manage: boolean } {
  const req = loadScheduleSeeFacts(facts, viewer, "see");
  if (!scheduleSeeAllowed(req, memo)) return { see: false, manage: false };
  const manage = scheduleSeeAllowed(
    { ...req, resource: { ...req.resource, use: "manage" } },
    memo,
  );
  return { see: true, manage };
}

// ------------------------------------------------------------- webhook.see

// roomAccess is read last, once, in a live room only, for a participant
// without office-wide reach that the owner arm does not already admit.
export function loadWebhookSeeFacts(
  facts: WebhookVisibilityFacts,
  viewer: WebhookViewer,
): WebhookSeeRequest {
  const hasUser = viewer.userId !== null;
  const ownNeedsRoom = viewer.ownNeedsRoom === true;
  const ownerIsViewer = hasUser && viewer.userId === facts.ownerUserId;
  const liveRoom = facts.liveRoomId !== null;
  const reads =
    viewer.participates &&
    !viewer.officeWide &&
    liveRoom &&
    (!ownerIsViewer || ownNeedsRoom);
  return {
    action: "webhook.see",
    principal: {
      hasUser,
      participates: viewer.participates,
      officeWide: viewer.officeWide,
      ownNeedsRoom,
    },
    resource: {
      ownerIsViewer,
      liveRoom,
      roomAccess: reads && viewer.hasRoomAccess(facts.liveRoomId!),
    },
    context: {},
  };
}

export function webhookSeeAllowed(
  req: WebhookSeeRequest,
  memo?: VisibilityMemo,
): boolean {
  if (!memo) return decide(req).allow;
  const { principal: p, resource: r } = req;
  const key =
    "w" +
    bit(p.hasUser) +
    bit(p.participates) +
    bit(p.officeWide) +
    bit(p.ownNeedsRoom) +
    bit(r.ownerIsViewer) +
    bit(r.liveRoom) +
    bit(r.roomAccess);
  return memoized(key, memo, req);
}

// ---------------------------------------------------------------- task.see

// global: the task has no room. accessible: the viewer's set names the
// room. live: the room is live (the lobby included). A global task reads
// neither set.
export function loadTaskSeeFacts(
  roomId: string | undefined,
  viewer: TaskViewer,
): TaskSeeRequest {
  const global = !roomId;
  return {
    action: "task.see",
    principal: { seesClosedRooms: viewer.seesClosedRooms },
    resource: {
      global,
      accessible: !global && viewer.accessibleRoomIds.has(roomId),
      live: !global && viewer.liveRoomIds.has(roomId),
    },
    context: {},
  };
}

export function taskSeeAllowed(
  req: TaskSeeRequest,
  memo?: VisibilityMemo,
): boolean {
  if (!memo) return decide(req).allow;
  const { principal: p, resource: r } = req;
  const key =
    "t" +
    bit(p.seesClosedRooms) +
    bit(r.global) +
    bit(r.accessible) +
    bit(r.live);
  return memoized(key, memo, req);
}

// ----------------------------------------------------------------- app.see

// creatorRoomAccess is the viewer record's hasCreatorRoomAccess, kept only
// where the rule reads it: with the creator's room, for a viewer with a
// user that is not an office owner and that the owner arm does not
// already admit. The builders look it up as before (appViewerFacts,
// app-delta's factsFor).
export function loadAppSeeFacts(
  app: AppVisibilityFacts,
  viewer: AppViewerFacts,
  use: AppUse = "see",
): AppSeeRequest {
  const hasUser = viewer.userId !== null;
  const ownNeedsRoom = viewer.ownNeedsRoom === true;
  const ownerIsViewer = hasUser && app.ownerUserId === viewer.userId;
  const creatorRoomSet = app.creatorRoomId !== undefined;
  const reads =
    creatorRoomSet &&
    hasUser &&
    !viewer.isOfficeOwner &&
    (!ownerIsViewer || ownNeedsRoom);
  return {
    action: "app.see",
    principal: { hasUser, officeOwner: viewer.isOfficeOwner, ownNeedsRoom },
    resource: {
      use,
      ownerIsViewer,
      hasCreator: app.createdByAgentId !== undefined,
      creatorLive: app.creatorLive,
      creatorRoomSet,
      creatorRoomAccess: reads && viewer.hasCreatorRoomAccess,
    },
    context: {},
  };
}

export function appSeeAllowed(
  req: AppSeeRequest,
  memo?: VisibilityMemo,
): boolean {
  if (!memo) return decide(req).allow;
  const { principal: p, resource: r } = req;
  const key =
    "a" +
    (r.use === "owner" ? "o" : r.use === "see" ? "s" : `(${r.use})`) +
    bit(p.hasUser) +
    bit(p.officeOwner) +
    bit(p.ownNeedsRoom) +
    bit(r.ownerIsViewer) +
    bit(r.hasCreator) +
    bit(r.creatorLive) +
    bit(r.creatorRoomSet) +
    bit(r.creatorRoomAccess);
  return memoized(key, memo, req);
}

// The form a viewer gets: null (not visible), "owner" (the owner's form
// with canManage) or "viewer". One fact load; "owner" only when "see"
// allowed.
export function appListForm(
  app: AppVisibilityFacts,
  viewer: AppViewerFacts,
  memo?: VisibilityMemo,
): "owner" | "viewer" | null {
  const req = loadAppSeeFacts(app, viewer, "see");
  if (!appSeeAllowed(req, memo)) return null;
  return appSeeAllowed(
    { ...req, resource: { ...req.resource, use: "owner" } },
    memo,
  )
    ? "owner"
    : "viewer";
}
