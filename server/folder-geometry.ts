// The path geometry of the folder rules (agent-folder-rules.ts): where a
// path points, and whether one folder holds or overlaps another. The policy
// core's folder loader (server/policy/folders.ts) calls these and gives Cedar
// only their answers: Cedar never reads a path (task 00d83732 slice 14).

import { realpathSync } from "fs";
import { homedir } from "os";
import { join, resolve, sep } from "path";

// The provider homes of an environment: the Claude config dir, the Codex
// home and the OpenCode config and data dirs.
export function providerHomesOf(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
): string[] {
  return [
    env.CLAUDE_CONFIG_DIR || join(home, ".claude"),
    env.CODEX_HOME || join(home, ".codex"),
    join(env.XDG_CONFIG_HOME || join(home, ".config"), "opencode"),
    join(env.XDG_DATA_HOME || join(home, ".local", "share"), "opencode"),
  ];
}

// The real path, so a symlink is judged by where it points. A path that does
// not exist yet is judged as written.
function real(path: string): string {
  try {
    return realpathSync(resolve(path));
  } catch {
    return resolve(path);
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
  real: (path: string) => string;
  inside: (child: string, parent: string) => boolean;
  overlaps: (a: string, b: string) => boolean;
}

export const liveFolderGeometry: FolderGeometry = {
  resolve,
  real,
  inside,
  overlaps,
};
