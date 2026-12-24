// Per-recipient app projection. Visibility can change without an app record
// mutation when its live creator moves, is killed or revived, or when room/user
// state changes. Dependency changes therefore carry both old and new facts.

import type { AppListWire } from "../../shared/types.ts";
import {
  appVisibleTo,
  type AppViewerFacts,
  type AppVisibilityFacts,
} from "../app-visibility.ts";
import { forOfficeOwner } from "../app-public.ts";
import { appListForm, type VisibilityMemo } from "../policy/visibility.ts";

export type AppDelta =
  | { type: "app_upserted"; app: AppListWire }
  | { type: "app_deleted"; name: string };

export type AppChange =
  | {
      kind: "upserted";
      ownerApp: AppListWire;
      viewerApp: AppListWire | null;
      visibility: AppVisibilityFacts;
    }
  | { kind: "deleted"; name: string; visibility: AppVisibilityFacts }
  | {
      kind: "audience_changed";
      name: string;
      ownerApp: AppListWire;
      viewerApp: AppListWire | null;
      before: AppVisibilityFacts;
      after: AppVisibilityFacts;
    };

export interface AppViewer {
  userId: string | null;
  isOfficeOwner: boolean;
  hasRoomAccess(roomId: string): boolean;
}

function factsFor(
  visibility: AppVisibilityFacts,
  viewer: AppViewer,
): AppViewerFacts {
  return {
    userId: viewer.userId,
    isOfficeOwner: viewer.isOfficeOwner,
    hasCreatorRoomAccess:
      visibility.creatorRoomId !== undefined &&
      viewer.hasRoomAccess(visibility.creatorRoomId),
  };
}

// The wire this viewer gets for an app it sees: app.see "owner" (the
// owner's form with canManage) or the viewer's form (null: nothing to
// send). One fact load for both uses (server/policy/visibility.ts).
function formFor(
  visibility: AppVisibilityFacts,
  viewer: AppViewer,
  memo: VisibilityMemo | undefined,
): "owner" | "viewer" | null {
  return appListForm(visibility, factsFor(visibility, viewer), memo);
}

function wireOf(
  change: Extract<AppChange, { ownerApp: AppListWire }>,
  form: "owner" | "viewer",
  viewer: AppViewer,
): AppListWire | null {
  if (form === "viewer") return change.viewerApp;
  return viewer.isOfficeOwner
    ? forOfficeOwner(change.ownerApp)
    : change.ownerApp;
}

// memo: the answers of one fanout (server/policy/visibility.ts).
export function appDeltaFor(
  change: AppChange,
  viewer: AppViewer,
  memo?: VisibilityMemo,
): AppDelta | null {
  if (change.kind === "deleted") {
    return appVisibleTo(
      change.visibility,
      factsFor(change.visibility, viewer),
      memo,
    )
      ? { type: "app_deleted", name: change.name }
      : null;
  }
  if (change.kind === "upserted") {
    const form = formFor(change.visibility, viewer, memo);
    if (form === null) return null;
    const app = wireOf(change, form, viewer);
    return app === null ? null : { type: "app_upserted", app };
  }
  const wasVisible = appVisibleTo(
    change.before,
    factsFor(change.before, viewer),
    memo,
  );
  const form = formFor(change.after, viewer, memo);
  if (wasVisible && form === null) {
    return { type: "app_deleted", name: change.name };
  }
  if (!wasVisible && form !== null) {
    const app = wireOf(change, form, viewer);
    return app === null ? null : { type: "app_upserted", app };
  }
  return null;
}
