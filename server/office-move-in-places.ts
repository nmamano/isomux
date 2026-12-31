// Where each part of the old office lands on this box in a move into this
// office: the home, the folders outside it and the homes of members with their
// own OS user, each with its stage; and whether it can land there.

import { lstatSync, readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, join, relative } from "node:path";
import type {
  MoveInFolderCheck,
  MoveInPreflight,
  MoveOutsideFolder,
  MoveOutsideLeft,
} from "../shared/office-move.ts";
import {
  memberUserCommands,
  memberUserSupport,
} from "./member-os-user-view.ts";
import { isObject } from "./office-move-in-client.ts";
import type { MoveInDeps } from "./office-move-in.ts";
import { passwdEntry } from "./office-move-member-wiring.ts";
import {
  memberHomesHere,
  readUseraddHomeBase,
  type MemberHere,
  type MemberListed,
  type MemberToMove,
} from "./office-move-members-in.ts";
import {
  checkMoveInFolder,
  createMoveOutsideScope,
} from "./office-move-outside.ts";
import { createMoveScope, type MoveScope } from "./office-move-scope.ts";
import { MOVE_IN_LEDGER, MOVE_IN_STAGE } from "./office-move-stage.ts";
import { MOVE_IN_DIR } from "./office-move.ts";

/** Slice 5b: one stage of a pass: the home, or a folder outside it. */
export interface PassTarget {
  /** The index in the manifest's outside list; null for the home. */
  outside: number | null;
  /** Slice 5c-2: a member's home: her id, her index in this manifest's
   *  member list, and her home on the old machine. */
  member?: { userId: string; index: number; oldHome: string };
  /** The old office's path of the folder; null for the home. */
  oldPath: string | null;
  /** Where it lands here (the home, or the folder). */
  local: string;
  dir: string;
  stageDir: string;
  manifestFile: string;
  ledgerFile: string;
  prevStageDir: string;
  prevLedgerFile: string;
  fetchScope: MoveScope;
}

/** Slice 5b: a folder of a ready manifest answer. */
export interface OutsideListed {
  path: string;
  mode: number;
  mtime: number;
  totalBytes?: number;
  unreadable?: unknown;
}

/** The office OS user of this process, for the folder checks. */
function processOsUser(): {
  uid: number;
  gid: number;
  user: string;
  group: string;
} {
  const uid = process.getuid?.() ?? 0;
  const gid = process.getgid?.() ?? 0;
  const user = userInfo().username;
  let group = String(gid);
  try {
    for (const line of readFileSync("/etc/group", "utf8").split("\n")) {
      const [name, , id] = line.split(":");
      if (id !== undefined && Number(id) === gid && name) {
        group = name;
        break;
      }
    }
  } catch {
    // No group file: the command names the group by its number.
  }
  return { uid, gid, user, group };
}

/** Slice 5b: the old office's folders outside its home, as its preflight
 *  answered (an older release sends none). */
export function preflightOutside(pf: MoveInPreflight | undefined): {
  move: MoveOutsideFolder[];
  left: MoveOutsideLeft[];
} {
  const o = pf?.outsideFolders;
  if (!isObject(o)) return { move: [], left: [] };
  const move = Array.isArray(o.move)
    ? o.move
        .filter(
          (f): f is MoveOutsideFolder =>
            isObject(f) &&
            typeof f.path === "string" &&
            typeof f.mode === "number",
        )
        .map((f) => ({ path: f.path, mode: f.mode }))
    : [];
  const left = Array.isArray(o.left)
    ? o.left
        .filter(
          (f): f is MoveOutsideLeft =>
            isObject(f) &&
            typeof f.path === "string" &&
            typeof f.reason === "string",
        )
        .map((f) => ({ path: f.path, reason: f.reason }))
    : [];
  return { move, left };
}

/** Slice 5b: why a folder cannot land here, in plain words. */
function blockedWhy(c: MoveInFolderCheck): string {
  if (c.ok) return "";
  switch (c.reason) {
    case "in_home":
      return "it would be inside this office's home";
    case "link":
      return `${c.at} is a link`;
    case "not_dir":
      return `${c.at} is not a folder`;
    case "owner":
      return `another user owns ${c.at}`;
    case "unsafe_parent":
      return `other users can write to ${c.at}`;
    case "not_empty":
      return `${c.at} is not empty`;
    case "no_write":
      return `this office cannot make folders in ${c.at}`;
  }
}

export function blockedMessage(blocked: MoveInFolderCheck[]): string {
  return `These folders of the old office cannot be copied to this machine: ${blocked
    .map((c) => `${c.path} (${blockedWhy(c)})`)
    .join("; ")}. Fix them, then try again.`;
}

export type MoveInPlaces = ReturnType<typeof createMoveInPlaces>;

export function createMoveInPlaces(deps: MoveInDeps) {
  const moveInDir = join(deps.home, MOVE_IN_DIR);
  // Slice 5b: the old office's folder outside its home, at its place here.
  const localOf = (p: string) =>
    deps.outsideRoot === undefined ? p : join(deps.outsideRoot, p);
  // Slice 4: every pass builds on the last one. Its ledger lists what came
  // whole and clean; a new pass moves the last stage and ledger aside, keeps
  // what still matches, and removes the rest.
  const targetOf = (
    local: string,
    outside: number | null,
    oldPath: string | null,
    fetchScope: MoveScope,
  ): PassTarget => {
    const dir = join(local, MOVE_IN_DIR);
    return {
      outside,
      oldPath,
      local,
      dir,
      stageDir: join(dir, MOVE_IN_STAGE),
      manifestFile: join(dir, "manifest.ndjson"),
      ledgerFile: join(dir, MOVE_IN_LEDGER),
      prevStageDir: join(dir, `${MOVE_IN_STAGE}.prev`),
      prevLedgerFile: join(dir, "ledger.prev.ndjson"),
      fetchScope,
    };
  };
  // Only the state root's place matters to moveAlwaysFetch; it is the same
  // path on both boxes (the redeem refuses otherwise).
  const homeTarget = targetOf(
    deps.home,
    null,
    null,
    createMoveScope({
      home: deps.home,
      stateRoot: deps.stateRoot,
      codeDir: null,
      backupDir: null,
    }),
  );
  // Task 63490736: a copy holds the state root only, and its manifest's paths
  // are relative to it. Its files land in the same stage, at their place in
  // the home.
  const copyTarget: PassTarget = {
    ...homeTarget,
    stageDir: join(homeTarget.stageDir, relative(deps.home, deps.stateRoot)),
  };
  // Slice 5c-2: each member's stage, keyed by her id (N3), in
  // <home>/.isomux-move-in/members/<userId>/.
  const membersDir = join(moveInDir, "members");
  const memberTarget = (m: MemberListed, index: number): PassTarget => {
    const dir = join(membersDir, m.userId);
    return {
      outside: null,
      member: { userId: m.userId, index, oldHome: m.home },
      oldPath: m.home,
      local: dir,
      dir,
      stageDir: join(dir, MOVE_IN_STAGE),
      manifestFile: join(dir, "manifest.ndjson"),
      ledgerFile: join(dir, MOVE_IN_LEDGER),
      prevStageDir: join(dir, `${MOVE_IN_STAGE}.prev`),
      prevLedgerFile: join(dir, "ledger.prev.ndjson"),
      fetchScope: createMoveOutsideScope(dir),
    };
  };
  const membersHere = (members: MemberToMove[]): MemberHere[] => {
    if (members.length === 0) return [];
    if (deps.membersHere) return deps.membersHere(members);
    const support = memberUserSupport();
    return memberHomesHere(members, {
      support,
      passwd: passwdEntry,
      exists: (path) => {
        try {
          lstatSync(path);
          return true;
        } catch {
          return false;
        }
      },
      homeBase: readUseraddHomeBase,
    });
  };
  const enableCommand = (userId: string): string | null =>
    deps.enableCommand
      ? deps.enableCommand(userId)
      : (memberUserCommands(userId, memberUserSupport())?.enable ?? null);
  const outsideTarget = (f: OutsideListed, i: number): PassTarget => {
    const local = localOf(f.path);
    return targetOf(local, i, f.path, createMoveOutsideScope(local));
  };
  const deviceOf = (path: string): number => {
    if (deps.deviceOf) return deps.deviceOf(path);
    for (let p = path; ; p = dirname(p)) {
      try {
        return lstatSync(p).dev;
      } catch {
        if (p === dirname(p)) return 0;
      }
    }
  };
  /** Slice 5b: where the old office's folder `path` lands here, checked. The
   *  answer names the old office's path; `at`, `create` and `command` name
   *  this box's. */
  const checkFolder = (path: string, mode: number): MoveInFolderCheck => {
    const own = deps.box().osUser ?? processOsUser();
    return {
      ...checkMoveInFolder(localOf(path), {
        home: deps.home,
        uid: own.uid,
        gid: own.gid,
        user: own.user,
        group: own.group,
        mode,
        ...(deps.folderFs ? { fs: deps.folderFs } : {}),
      }),
      path,
    };
  };

  return {
    moveInDir,
    membersDir,
    localOf,
    homeTarget,
    copyTarget,
    outsideTarget,
    memberTarget,
    membersHere,
    enableCommand,
    deviceOf,
    checkFolder,
  };
}
