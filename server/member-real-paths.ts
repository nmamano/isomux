// Where paths in an isolated member's home lead. The office cannot read a
// home of mode 0700, so the member's runner answers, in one synchronous call
// with a short bound: the folder rules are synchronous, and the member
// controls the runner. A call that fails opens the runner's breaker, and no
// call goes out until it closes.

import { basename, dirname, join, resolve } from "node:path";
import {
  checkedRealPaths,
  runnerSyncCall,
  type SyncCall,
} from "./member-app-host.ts";
import { memberAppRunner } from "./member-hosts.ts";

export const REAL_PATHS_BOUND_MS = 2_000;
export const REAL_PATHS_BREAKER_MS = 60_000;

export interface MemberRealPathsDeps {
  // The runner of `userId`, or null while it is not ready.
  runner: (userId: string) => { socketPath: string; uid: number } | null;
  call: (socketPath: string, uid: number) => SyncCall;
  now: () => number;
  boundMs: number;
  breakerMs: number;
  log: (line: string) => void;
}

// The real path of each of `paths` as the OS user of `userId` sees it. The
// part of a path that does not exist is added to the real path of its nearest
// parent that does. Null: the runner gave no answer.
export type MemberRealPaths = (
  userId: string,
  paths: readonly string[],
) => ReadonlyMap<string, string> | null;

const LIVE: MemberRealPathsDeps = {
  runner: (userId) => {
    const runner = memberAppRunner(userId);
    return runner && { socketPath: runner.socketPath, uid: runner.osUser.uid };
  },
  call: runnerSyncCall,
  now: Date.now,
  boundMs: REAL_PATHS_BOUND_MS,
  breakerMs: REAL_PATHS_BREAKER_MS,
  log: (line) => console.error(line),
};

export function createMemberRealPaths(
  overrides: Partial<MemberRealPathsDeps> = {},
): MemberRealPaths {
  const deps = { ...LIVE, ...overrides };
  // Per socket: the members on one OS user share its runner.
  const openUntil = new Map<string, number>();

  return (userId, paths) => {
    const runner = deps.runner(userId);
    if (!runner) return null;
    const { socketPath, uid } = runner;
    if (deps.now() < (openUntil.get(socketPath) ?? 0)) return null;
    const asked = new Set<string>();
    for (const path of paths)
      for (let at = resolve(path); !asked.has(at); at = dirname(at))
        asked.add(at);
    const real = new Map<string, string>();
    try {
      const answer = deps.call(socketPath, uid)(
        { op: "fs", call: "realpaths", path: "/", paths: [...asked] },
        undefined,
        deps.boundMs,
      );
      if (answer?.control.type !== "fs") throw new Error("no answer");
      const said = checkedRealPaths(answer.stdout.toString("utf8"), asked.size);
      [...asked].forEach((path, i) => {
        const to = said[i];
        if (to !== null) real.set(path, to);
      });
    } catch {
      openUntil.set(socketPath, deps.now() + deps.breakerMs);
      deps.log(
        `[folder-rules] the runner of member ${userId} did not say where their paths lead; their agents at Folder and Web wait ${deps.breakerMs / 1000} s`,
      );
      return null;
    }
    const below = (path: string): string => {
      const up = dirname(path);
      return (
        real.get(path) ?? (up === path ? path : join(below(up), basename(path)))
      );
    };
    return new Map(paths.map((path) => [path, below(resolve(path))]));
  };
}
