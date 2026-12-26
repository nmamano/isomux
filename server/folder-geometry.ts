// The path geometry of the folder rules (agent-folder-rules.ts): where a
// path points, and whether one folder holds or overlaps another. The policy
// core's folder loader (server/policy/folders.ts) calls these and gives Cedar
// only their answers: Cedar never reads a path (task 00d83732 slice 14).

import { realpathSync } from "fs";
import { basename, dirname, join, resolve, sep } from "path";
import { errCode } from "../shared/errors.ts";

// The real path, so a symlink is judged by where it points. The part of a
// path that does not exist yet is added to the real path of its nearest
// parent that does: a folder made there later is judged now. `seen` keeps the
// answers of one check, which asks for many folders below the same homes.
function real(path: string, seen?: Map<string, string>): string {
  const at = resolve(path);
  const known = seen?.get(at);
  if (known !== undefined) return known;
  let to: string;
  try {
    to = realpathSync(at);
  } catch {
    const up = dirname(at);
    to = up === at ? at : join(real(up, seen), basename(at));
  }
  seen?.set(at, to);
  return to;
}

// The office cannot tell where the path leads: it may not look inside a
// folder on the way (a member's private home). A path that is only not there
// is known.
export function officeCannotResolve(path: string): boolean {
  try {
    realpathSync(resolve(path));
    return false;
  } catch (error) {
    const code = errCode(error);
    return code !== "ENOENT" && code !== "ENOTDIR";
  }
}

function inside(child: string, parent: string): boolean {
  return (
    child === parent ||
    child.startsWith(parent.endsWith(sep) ? parent : parent + sep)
  );
}

function overlaps(a: string, b: string): boolean {
  return inside(a, b) || inside(b, a);
}

// The geometry the folder loader calls. A seam for the tests, which check
// that each fact is the geometry's answer as it is.
export interface FolderGeometry {
  // The path as written, made absolute.
  resolve: (path: string) => string;
  // `seen`: the answers given so far in the same check.
  real: (path: string, seen?: Map<string, string>) => string;
  inside: (child: string, parent: string) => boolean;
  overlaps: (a: string, b: string) => boolean;
}

export const liveFolderGeometry: FolderGeometry = {
  resolve,
  real,
  inside,
  overlaps,
};
