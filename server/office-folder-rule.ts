// The folder rule of the office user (internal-docs/member-os-user-design.md
// 2.4 and 3.2): nothing that runs as the office user works in a folder that
// another member's OS user owns, also a former one. An owner can rename and
// change what is in its folder, and that code would run as the office user.
// Asked at each change that puts an agent, an app or a schedule on the
// office user, and before an old conversation or an ended or cut run goes on in a
// folder that its agent or schedule does not work in now. Never at another
// start: a person may choose such a folder by hand.

import { lstatSync, readlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { foreignOsUids, hasMemberOsUser } from "./member-os-users.ts";

// "foreign": a part of the path belongs to another member's OS user.
// "unchecked": the office cannot read whose OS users there are, so any
// folder can be foreign: the caller takes it away as it does a foreign one.
// "unreadable": a part of the path cannot be read, and no part before it is
// foreign. The office user can run nothing there.
export type OfficeFolderVerdict =
  "fits" | "foreign" | "unchecked" | "unreadable";

// The uids that own a path and each folder and link on the way to it.
// `complete` is false when the walk stopped at a part it cannot read.
export interface FolderOwners {
  uids: number[];
  complete: boolean;
}

// More links than this in one path is a loop.
const MAX_LINKS = 40;

// The owners of each folder and link on the way to `path`, through every
// link.
function lstatOwners(path: string): FolderOwners {
  const uids: number[] = [];
  try {
    uids.push(lstatSync("/").uid);
    const rest = resolve(path).split("/").filter(Boolean);
    let at = "/";
    let links = 0;
    while (rest.length > 0) {
      const name = rest.shift()!;
      if (name === ".") continue;
      if (name === "..") {
        at = dirname(at);
        continue;
      }
      const next = join(at, name);
      const stat = lstatSync(next);
      uids.push(stat.uid);
      if (!stat.isSymbolicLink()) {
        at = next;
        continue;
      }
      if (++links > MAX_LINKS) return { uids, complete: false };
      const target = readlinkSync(next);
      if (isAbsolute(target)) at = "/";
      rest.unshift(...target.split("/").filter(Boolean));
    }
    return { uids, complete: true };
  } catch {
    return { uids, complete: false };
  }
}

let folderOwners: (path: string) => FolderOwners = lstatOwners;

// Tests: the owners of a path, since a test cannot chown; null restores the
// walk over the disk.
export function setFolderOwnersForTest(
  owners: ((path: string) => FolderOwners) | null,
): void {
  folderOwners = owners ?? lstatOwners;
}

// Why something of `userId` may not keep the folder `cwd` where its host does
// not change, or null. A folder that the office user cannot read stays: it
// can run nothing there. Null too for a member with their own OS user.
export type TakenFolder = Extract<OfficeFolderVerdict, "foreign" | "unchecked">;
export function officeFolderTaken(
  cwd: string,
  userId: string | null,
): TakenFolder | null {
  if (hasMemberOsUser(userId)) return null;
  return takenVerdict(officeFolderVerdict(cwd, userId));
}

// The verdict when it takes the folder where the host does not change.
export function takenVerdict(verdict: OfficeFolderVerdict): TakenFolder | null {
  return verdict === "foreign" || verdict === "unchecked" ? verdict : null;
}

// Whether something of `userId` that runs as the office user may work in
// `cwd`.
export function officeFolderVerdict(
  cwd: string,
  userId: string | null,
): OfficeFolderVerdict {
  // The office user's home is what a folder is changed to.
  if (resolve(cwd) === homedir()) return "fits";
  let foreign: Set<number>;
  try {
    foreign = foreignOsUids(userId);
  } catch (error) {
    console.error(
      `[office-folder-rule] cannot check who owns ${cwd}: ${(error as Error).message}`,
    );
    return "unchecked";
  }
  const { uids, complete } = folderOwners(cwd);
  if (uids.some((uid) => foreign.has(uid))) return "foreign";
  return complete ? "fits" : "unreadable";
}
