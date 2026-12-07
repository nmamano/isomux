// Who sees a board task. A task is visible when it is office-global (no
// roomId), when its room is in the caller's accessible set, or when its room
// is closed and the caller's room access is an office owner's. Closing a room
// leaves its tasks untouched; office owners can then re-file, close or delete
// them, as they can for a closed room's cronjobs, webhooks and pages. A member
// sees a closed room's tasks only while their set still names that room (a
// stale grant).
//
// The REST gate, the board projection and the per-task delta share one rule,
// Cedar's task.see (server/policy/visibility.ts).

import {
  loadTaskSeeFacts,
  taskSeeAllowed,
  type VisibilityMemo,
} from "./policy/visibility.ts";

export interface TaskViewer {
  // The rooms the caller can ACCESS (access, not view: a hidden room counts).
  accessibleRoomIds: ReadonlySet<string>;
  // Every live room, lobby included. A roomId outside this set names a closed
  // room.
  liveRoomIds: ReadonlySet<string>;
  // True when the caller's room access is an office owner's.
  seesClosedRooms: boolean;
}

// The rule itself is Cedar's (task.see, server/policy/visibility.ts,
// rules/task.cedar). memo: the answers of the pass this call is part of.
export function taskVisibleTo(
  roomId: string | undefined,
  viewer: TaskViewer,
  memo?: VisibilityMemo,
): boolean {
  return taskSeeAllowed(loadTaskSeeFacts(roomId, viewer), memo);
}
