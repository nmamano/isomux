// The one rule for whether an app may run: its owner is a member who may run
// apps, and its folder is not inside the office state. Every start asks it
// (AppSupervisorRouterDeps.startRefusal), and the stop sweep does
// (stopAppsThatMayNotRun in office-apps.ts).
import { isFolderFailure, stateFolderRefusal } from "./agent-folder-rules.ts";
import { AppSupervisorError } from "./app-supervisor.ts";
import { STATE_ROOT } from "./config.ts";
import { resolveCwd } from "./cwd-utils.ts";
import {
  FolderRulesFailedError,
  type FolderFailure,
} from "./policy/folders.ts";
import { getUserById, usersFileReadable } from "./users.ts";

// Whether the apps of member `userId` may run: a live owner, a member with
// no pack or a pack with apps write (an app runs code as the office's user),
// or no owner. An owner id with no record (a member removed before their apps
// passed to the heir, task cfcb76f8) may not, unless users.json did not read:
// then every id looks gone.
export function appsMayRunFor(userId: string | null | undefined): boolean {
  if (appOwnerGone(userId)) return false;
  const user = userId ? getUserById(userId) : undefined;
  return (
    user?.role !== "member" || !user.pack || user.pack.areas.apps === "write"
  );
}

export function appOwnerGone(userId: string | null | undefined): boolean {
  return !!userId && !getUserById(userId) && usersFileReadable();
}

// Whether app `app` may run: its owner's pack allows apps, and its folder is
// not inside the office state (agent-folder-rules.ts). A FolderFailure: the
// pack allows it and the folder rules made no choice (a policy core
// failure): nothing starts it, and the stop sweep stops it.
export function appMayRun(app: {
  userId?: string | null;
  cwd: string;
}): boolean | FolderFailure {
  if (!appsMayRunFor(app.userId)) return false;
  const inState = stateFolderRefusal(resolveCwd(app.cwd), STATE_ROOT);
  if (isFolderFailure(inState)) return inState;
  return inState === null;
}

// Why the app may not run, as the error a start throws, or null.
export function appRunRefusal(app: {
  userId?: string | null;
  cwd: string;
}): Error | null {
  if (appOwnerGone(app.userId))
    return new AppSupervisorError(
      "owner_gone",
      "This app's owner is no longer a member, so the app cannot run.",
    );
  if (!appsMayRunFor(app.userId))
    return new AppSupervisorError(
      "owner_pack_no_apps",
      "This app's owner has no apps write in their permission pack, so the app cannot run.",
    );
  const inState = stateFolderRefusal(resolveCwd(app.cwd), STATE_ROOT);
  // The apps routes answer it with a 500 and the failure code.
  if (isFolderFailure(inState))
    return new FolderRulesFailedError(inState.failure);
  return inState ? new AppSupervisorError("folder_not_allowed", inState) : null;
}
