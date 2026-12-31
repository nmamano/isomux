// The first boot of this version on the state of a release from before the
// office database (v2026.10.11) copies the files at the top of the state root,
// before it writes anything. Such a release cannot use what this version
// writes (it does not know the Lobby's OpenCode agent, and its task board is
// tasks.json), so the updater's rollback puts the copy back (scripts/update.sh
// restore_small_state). Logs and the other folders stay readable for it.
//
// The version that changes the state makes the copy, so there is one whatever
// starts it: the update, or a reboot in the middle of one. The updater removes
// it once an update landed or rolled back.

import {
  closeSync,
  copyFileSync,
  constants,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { UpdateConfRead } from "./update-conf.ts";

// Beside the state root; scripts/update.sh load_config names the same paths.
export const stateCopyPath = (stateRoot: string) =>
  `${stateRoot}-before-update`;
export const stateCopyMarkPath = (stateRoot: string) =>
  `${stateRoot}-before-update.restoring`;

export interface StateBeforeUpdateDeps {
  stateRoot: string;
  conf: UpdateConfRead;
}

function syncPath(path: string): void {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

// Any one of the files: an office has members and a task board before its first
// agent.
const isOldState = (stateRoot: string) =>
  !existsSync(join(stateRoot, "office.sqlite")) &&
  ["agents.json", "users.json", "tasks.json"].some((name) =>
    existsSync(join(stateRoot, name)),
  );

// Throws when the copy fails: the caller stops the boot, and the updater then
// starts the old release on untouched state.
export function keepStateBeforeUpdate(deps: StateBeforeUpdateDeps): void {
  const { stateRoot, conf } = deps;
  // Only where the updater restores and removes it: not in a container, a
  // source checkout or an office beside the managed one.
  if (
    conf.state !== "parsed" ||
    conf.values.DEPLOYMENT_KIND === "container" ||
    conf.values.STATE_ROOT !== stateRoot
  )
    return;
  const copy = stateCopyPath(stateRoot);
  // The updater is putting the copy back.
  if (existsSync(stateCopyMarkPath(stateRoot))) return;
  // A copy that is there is from an earlier boot of this kind: the state may
  // have changed since. Only the updater removes it, however old it is: its
  // journal can still name the release that needs it.
  if (existsSync(copy) || !isOldState(stateRoot)) return;
  const staged = `${copy}.tmp`;
  rmSync(staged, { recursive: true, force: true });
  mkdirSync(staged, { mode: 0o700 });
  for (const name of readdirSync(stateRoot)) {
    const from = join(stateRoot, name);
    // Regular files only: no folder, link or socket.
    if (!lstatSync(from).isFile()) continue;
    const to = join(staged, name);
    copyFileSync(from, to, constants.COPYFILE_EXCL);
    syncPath(to);
  }
  syncPath(staged);
  renameSync(staged, copy);
  syncPath(dirname(copy));
  console.log(
    `[update] copied the previous release's settings and tasks to ${copy}`,
  );
}
