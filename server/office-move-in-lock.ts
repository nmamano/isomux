// What a lock does to a move INTO this office (task 471fe723; design:
// internal-docs/office-move-design.md "Cancel and lockdown"). A lock ends
// the move, except when swap.json is there: the old office is MOVED then, so
// the copy waits for the unlock, without the sign-ins the lock found in it.
//
// The rescue command imports this file, so it loads no state module.

import {
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { QUARANTINED_FILES } from "./lockdown.ts";
import { MOVE_IN_DIR, MOVE_IN_STATE_FILE } from "./office-move.ts";
import { dropMoveInOutside } from "./office-move-outside.ts";
import {
  MOVE_IN_ASIDE,
  MOVE_IN_FROM_STAGE,
  MOVE_IN_STAGE,
  MOVE_IN_SWAP_FILE,
  removeMoveTree,
} from "./office-move-stage.ts";

interface MoveInPlace {
  stateRoot: string;
  /** The office user's home. */
  home: string;
}

const swapFileOf = (home: string) => join(home, MOVE_IN_DIR, MOVE_IN_SWAP_FILE);

/** By lstat: a link of the stage can dangle until the swap. */
const exists = (path: string): boolean =>
  lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** Phase `moved`: the move into this office ended, and its file is the
 *  report. */
function isMoved(stateFile: string): boolean {
  try {
    const v = JSON.parse(readFileSync(stateFile, "utf8")) as {
      phase?: unknown;
    } | null;
    return v?.phase === "moved";
  } catch {
    return false;
  }
}

/** Whether a swap stopped between its first and its last step: swap.json has
 *  its ops stored, or does not parse. The state root can then hold parts of
 *  two offices: the old office's database next to the fresh -wal, which
 *  SQLite would replay into it. Nothing may open the database then. */
export function moveInHalfSwapped(home: string): boolean {
  if (!exists(swapFileOf(home))) return false;
  try {
    const v = JSON.parse(readFileSync(swapFileOf(home), "utf8")) as {
      ops?: unknown;
    } | null;
    return v?.ops !== null;
  } catch {
    return true;
  }
}

/** The lock's first step: the old office's session and key go, and with
 *  swap.json ("waits") the sign-ins of the copy too, where the swap puts what
 *  it leaves out of the stage. The swap then finds nothing to place there.
 *  Runs again with the same result. Throws when something stays. */
export function endMoveInForLockdown({
  stateRoot,
  home,
}: MoveInPlace): "none" | "ended" | "waits" {
  const stateFile = join(stateRoot, MOVE_IN_STATE_FILE);
  // A cut write leaves it, with the session.
  rmSync(`${stateFile}.tmp`, { force: true });
  const ended = exists(stateFile) && !isMoved(stateFile);
  if (ended) rmSync(stateFile, { force: true });
  if (!exists(swapFileOf(home))) return ended ? "ended" : "none";
  const rel = relative(home, stateRoot);
  const moveInDir = join(home, MOVE_IN_DIR);
  for (const name of QUARANTINED_FILES) {
    const from = join(moveInDir, MOVE_IN_STAGE, rel, name);
    if (!exists(from)) continue;
    const to = join(moveInDir, MOVE_IN_ASIDE, MOVE_IN_FROM_STAGE, rel, name);
    mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
    renameSync(from, to);
  }
  return "waits";
}

/** The lock's last step, because a big copy takes time: removes the copy of a
 *  move that ended, also outside the home. From the disk alone, so a later
 *  lock removes what a cut one left. Does nothing while a swap waits
 *  (swap.json) or after one (the aside folder, phase `moved`). */
export function removeEndedMoveIn({ stateRoot, home }: MoveInPlace): void {
  const moveInDir = join(home, MOVE_IN_DIR);
  if (
    exists(swapFileOf(home)) ||
    exists(join(moveInDir, MOVE_IN_ASIDE)) ||
    isMoved(join(stateRoot, MOVE_IN_STATE_FILE))
  )
    return;
  dropMoveInOutside(home, []);
  removeMoveTree(moveInDir);
}
