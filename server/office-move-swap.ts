// The swap of an office move-in (task 78733adf, slice 2c-1; design:
// internal-docs/office-move-design.md "The swap"). After the old office
// answered `done`, the new office stores the swap's inputs in
// `<home>/.isomux-move-in/swap.json` and restarts. The next boot, before any
// state module loads, puts the stage in place of the fresh office's home:
//
// - keep: every path of the home that the new box's move scope leaves out
//   (out or bound: its code folder, caches, the files bound to its origin,
//   its SSH login keys, the move's own files, the move-in folder), the office id, the
//   lock marker, the new office's own user unit, and its mail settings unless
//   the old office brings an SMTP account. The kept paths stay where they are.
// - ops: renames one level at a time ("a swap with holes"). A folder with a
//   kept path inside is entered; any other entry moves whole. The first swap
//   boot computes the ops from the home as it is then and writes them to
//   swap.json before the first rename; a resumed boot uses the stored ops.
// - folder modes: a folder that its owner cannot write to is made writable for
//   the renames that need it, and gets its mode back after the ops. The modes
//   are in swap.json with the ops, so a crash between the two loses none.
// - then the merges (users.json, office-config.json), the fresh office's
//   backups deleted, move-units.json, the state `moved` with the report, and
//   swap.json deleted last. Every step can run again with the same result.
//
// A failed op or step leaves swap.json: the process boots the swap-failed
// server (server/move-swap-failed-office.ts), which loads no state.

import {
  accessSync,
  chmodSync,
  constants,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  type Dirent,
} from "node:fs";
import { dirname, join } from "node:path";
import { errMessage } from "../shared/errors.ts";
import { lowercaseKey } from "../shared/identity.ts";
import { isBackupEntryName } from "./backup.ts";
import {
  LOCK_MARKER_FILE,
  readLockState,
  ROOT_MARKER_DIR,
} from "./lockdown.ts";
import {
  MOVE_IN_DIR,
  MOVE_IN_STATE_FILE,
  MOVE_MEMBERS_DIR,
  type MoveBoxInfo,
  type MoveOfficeUnit,
} from "./office-move.ts";
import {
  createMoveScope,
  moveScope,
  type MoveEntryKind,
} from "./office-move-scope.ts";
import {
  MOVE_IN_ASIDE,
  MOVE_IN_FROM_STAGE,
  MOVE_IN_STAGE,
  MOVE_IN_SWAP_FILE,
  removeMoveTree,
} from "./office-move-stage.ts";
import { clearMoveInOutside } from "./office-move-outside.ts";
import { writeUnitsRecord, type AgentUnit } from "./office-move-units.ts";
import { OFFICE_CONFIG_BOX_KEYS } from "./persistence.ts";
import { parseMailSettings } from "./mail/mail-settings.ts";
import { MEMBER_OS_USERS_FILE } from "./member-os-users.ts";
import { MOVED_MEMBER_ID } from "./office-move-members-in.ts";
import type { CopyPaused } from "../shared/office-copy.ts";
import { pauseCopiedOffice } from "./office-copy-pause.ts";
import { copyKeepsFresh } from "./office-copy-scope.ts";
import type { CopySetup } from "./office-copy-setup.ts";
import type { MoveInReport, MoveInReportInput } from "../shared/office-move.ts";
import { atomicWriteFileSync } from "./persistence/base.ts";

export { MOVE_IN_ASIDE, MOVE_IN_FROM_STAGE, MOVE_IN_SWAP_FILE };

/** The most entries the walk of the fresh home reads before it refuses (a
 *  fresh home is small). */
export const MOVE_IN_SWAP_WALK_MAX = 200_000;

const PROVIDER_STATE_FILE = "provider-account-state.json";

/** Slice 5c-2: every entry of the moved member-os-users.json under
 *  `stateRoot` gets `movedIn: {home}`, the home from `members` (an entry
 *  not listed there gets home "": it has no stage, and its go-on refuses).
 *  Name and uid stay. Runs again with the same result. */
export function markMembersMovedIn(
  stateRoot: string,
  members: { userId: string; home: string }[],
): void {
  const path = join(stateRoot, MEMBER_OS_USERS_FILE);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw err;
  }
  const record = JSON.parse(text) as unknown;
  if (typeof record !== "object" || record === null || Array.isArray(record))
    throw new Error(`${MEMBER_OS_USERS_FILE} is not a JSON object`);
  const homes = new Map(members.map((m) => [m.userId, m.home]));
  const next: Record<string, unknown> = {};
  for (const [userId, entry] of Object.entries(record))
    next[userId] =
      typeof entry === "object" && entry !== null && !Array.isArray(entry)
        ? { ...entry, movedIn: { home: homes.get(userId) ?? "" } }
        : entry;
  const out = `${JSON.stringify(next, null, 2)}\n`;
  if (out !== text) writeAtomic(path, out);
}

/** Slice 5c-2: a member's stage in the move-in folder. */
const memberStageOf = (home: string, userId: string) =>
  join(home, MOVE_IN_DIR, "members", userId, MOVE_IN_STAGE);

/** Slice 5c-2: one op per member, after every other op. */
function planMembers(inputs: MoveInSwapInputs): MoveInSwapOp[] {
  const rel = stateRel(inputs);
  if (rel === null) return [];
  return (inputs.members ?? [])
    .filter((m) => MOVED_MEMBER_ID.test(m.userId))
    .map((m) => ({
      op: "member" as const,
      userId: m.userId,
      path: [rel, MOVE_MEMBERS_DIR, m.userId, "home"]
        .filter((part) => part !== "")
        .join("/"),
    }));
}

/** One rename. Paths are relative to the home, with "/". */
export type MoveInSwapOp =
  /** home/path -> aside/path, only when home/path exists and aside/path
   *  does not. */
  | { op: "aside"; path: string }
  /** stage/path -> home/path, only when stage/path exists and home/path does
   *  not. Both present is a conflict: an error, never a skip. */
  | { op: "in"; path: string }
  /** stage/path -> aside/.from-stage/path (a kept path, the old office's own
   *  unit). */
  | { op: "drop"; path: string }
  /** Slice 5b: <folder>/.isomux-move-in/stage/<name> -> <folder>/<name>.
   *  `path` is the absolute <folder>/<name>. */
  | { op: "outside"; path: string; folder: string }
  /** Slice 5c-2: .isomux-move-in/members/<userId>/stage -> `path`, which is
   *  <state>/move-members/<userId>/home relative to the home (its folder
   *  made 0700 first), only when the stage is there and `path` is not.
   *  After the home's ops. */
  | { op: "member"; path: string; userId: string };

export type { MoveInReport, MoveInReportInput } from "../shared/office-move.ts";

/** What finish stores; the swap boot computes the rest from the disk. */
export interface MoveInSwapInputs {
  version: 1;
  home: string;
  stateRoot: string;
  /** The running server's code folder and the backup folder (the new box's
   *  move scope leaves them out). */
  codeDir: string | null;
  backupDir: string | null;
  /** The new office's own user unit, kept. null: a system unit or none. */
  newOfficeUnit: MoveOfficeUnit | null;
  /** The old office's own user unit, as its redeem answered: its file, its
   *  drop-in folder and its links go to aside/.from-stage. */
  oldOfficeUnit: MoveOfficeUnit | null;
  /** The fresh office's one owner, kept in users.json with this id. */
  ownerId: string;
  /** The old office's units record (the manifest's), written as
   *  move-units.json. */
  units: AgentUnit[];
  report: MoveInReportInput;
  /** The most entries the walk of the fresh home reads (default
   *  MOVE_IN_SWAP_WALK_MAX). */
  walkMax?: number;
  /** Whether this office listened on loopback only when the owner finished.
   *  A failed swap's page binds by it, never by the state root, which may
   *  hold the old office's settings by then. Absent: loopback. */
  loopbackOnly?: boolean;
  /** Slice 5b: the folders outside the home, at the local path where the
   *  swap works (MoveInDeps.outsideRoot already applied). Each one's stage
   *  is `<path>/.isomux-move-in/stage`; its top-level entries are renamed
   *  into `<path>`, then the folder gets `mode` and `mtime`. Absent: none. */
  outside?: { path: string; mode: number; mtime: number }[];
  /** Slice 5c-2: the members whose homes moved (the manifest's list), with
   *  their homes on the old machine. Absent: none. */
  members?: { userId: string; home: string }[];
  /** Task 63490736: a copy, not a move. The swap then enters only the state
   *  root (copyKeepsFresh says what of the fresh one stays), leaves the rest
   *  of the home alone, writes no units record, and pauses the office
   *  (office-copy-pause.ts). */
  copy?: { setup: CopySetup };
}

export interface MoveInSwapFile {
  inputs: MoveInSwapInputs;
  /** null until the first swap boot computes them. */
  ops: MoveInSwapOp[] | null;
  /** The folders that the ops make writable (needsOpening), with the modes
   *  they had: `path` is absolute, where the folder is after the ops. Written
   *  with the ops; absent until then, and in the file of an older version. */
  folderModes?: MoveInFolderMode[];
}

export interface MoveInFolderMode {
  path: string;
  mode: number;
}

/** Why finish refuses before it sends `done` (the dry run). */
export type MoveInSwapRefusal =
  | { code: "home_too_big"; entries: number }
  | { code: "home_has_mounts"; paths: string[] }
  | { code: "account_clash"; id: string }
  | { code: "swap_unreadable"; message: string }
  /** Slice 5b: an outside folder holds an entry other than its stage
   *  (`path` is the local path). */
  | { code: "outside_folder_not_empty"; path: string };

/** The walk of the fresh home passed its cap. */
export class MoveInSwapTooBig extends Error {
  constructor(readonly entries: number) {
    super(`The home has more than ${entries} entries to read.`);
    this.name = "MoveInSwapTooBig";
  }
}

// ---- paths ----

/** The folders of a user's own unit files, relative to the home. */
const UNIT_DIRS = [".config/systemd/user", ".local/share/systemd/user"];
/** The folders of a unit's enable links. */
const LINK_DIR_RE = /\.(?:wants|requires|upholds)$/;

const moveInDirOf = (home: string) => join(home, MOVE_IN_DIR);
const stageOf = (home: string) => join(moveInDirOf(home), MOVE_IN_STAGE);
const asideOf = (home: string) => join(moveInDirOf(home), MOVE_IN_ASIDE);
const swapFileOf = (home: string) => join(moveInDirOf(home), MOVE_IN_SWAP_FILE);

/** A path relative to the home with "/", or null outside it. */
function relInHome(home: string, abs: string | null): string | null {
  if (!abs) return null;
  const prefix = home.endsWith("/") ? home : `${home}/`;
  return abs.startsWith(prefix) ? abs.slice(prefix.length) : null;
}

function lstatOrNull(p: string) {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
}

const exists = (p: string) => lstatOrNull(p) !== null;
const isRealDir = (p: string) => lstatOrNull(p)?.isDirectory() === true;

function listDir(p: string): Dirent[] {
  return isRealDir(p) ? readdirSync(p, { withFileTypes: true }) : [];
}

const kindOf = (d: Dirent): MoveEntryKind =>
  d.isSymbolicLink()
    ? "symlink"
    : d.isDirectory()
      ? "dir"
      : d.isFile()
        ? "file"
        : "other";

/** The paths of an office's own unit under `root` (a home or the stage),
 *  relative: its file, its drop-in folder and its enable links. Only those
 *  that exist. */
function unitPaths(
  home: string,
  root: string,
  unit: MoveOfficeUnit | null,
): string[] {
  if (!unit) return [];
  const out = new Set<string>();
  const frag = relInHome(home, unit.fragmentPath);
  if (frag) {
    out.add(frag);
    out.add(`${frag}.d`);
  }
  for (const dir of UNIT_DIRS) {
    out.add(`${dir}/${unit.name}`);
    out.add(`${dir}/${unit.name}.d`);
    for (const d of listDir(join(root, dir)))
      if (d.isDirectory() && LINK_DIR_RE.test(d.name))
        out.add(`${dir}/${d.name}/${unit.name}`);
  }
  return [...out].filter((p) => exists(join(root, p))).sort();
}

// ---- the mail settings ----

/** The office's mail settings, relative to the home. */
const mailSettingsRel = (stateRootRel: string) =>
  `${stateRootRel}/mail/settings.json`;

/** Whether the old office's mail settings move: only an SMTP account does. A
 *  Hosted mail relay key belongs to one machine: the relay puts that office's
 *  address in the mails, and stops with it. */
function mailAccountMoves(inputs: MoveInSwapInputs): boolean {
  const rel = stateRel(inputs);
  if (rel === null) return false;
  let text: string;
  try {
    text = readFileSync(
      join(stageOf(inputs.home), mailSettingsRel(rel)),
      "utf8",
    );
  } catch {
    return false;
  }
  return parseMailSettings(text)?.mode === "smtp";
}

/** The stage's mail settings when they do not move, with the temp file that a
 *  cut save leaves (it can hold the key too). Only those that exist. */
function mailLeftOut(inputs: MoveInSwapInputs): string[] {
  const rel = stateRel(inputs);
  if (rel === null || inputs.copy || mailAccountMoves(inputs)) return [];
  const file = mailSettingsRel(rel);
  return [file, `${file}.tmp`].filter((p) =>
    exists(join(stageOf(inputs.home), p)),
  );
}

/** Whether the plan left the old office's mail settings out and this office
 *  has none. From the stored ops and the disk, so a resume says the same. */
function mailToSetUp(
  home: string,
  ops: MoveInSwapOp[],
  stateRootRel: string,
): boolean {
  const file = mailSettingsRel(stateRootRel);
  return (
    ops.some((o) => o.op === "drop" && o.path === file) &&
    !exists(join(home, file))
  );
}

// ---- the keep rule ----

/** The keep walk as a generator: it yields about every 10 ms, so finish's
 *  dry run can give the event loop a turn; the boot drives it to the end. */
function* keepWalk(inputs: MoveInSwapInputs): Generator<void, string[]> {
  const { home } = inputs;
  const copyRoot = inputs.copy ? stateRel(inputs) : null;
  const scope = createMoveScope({
    home,
    stateRoot: inputs.stateRoot,
    codeDir: inputs.codeDir,
    backupDir: inputs.backupDir,
  });
  const mailKept =
    copyRoot === null &&
    scope.stateRootRel !== null &&
    !mailAccountMoves(inputs)
      ? mailSettingsRel(scope.stateRootRel)
      : null;
  const max = inputs.walkMax ?? MOVE_IN_SWAP_WALK_MAX;
  const keep = new Set<string>();
  let entries = 0;
  let last = performance.now();
  const keeps = (r: string, kind: MoveEntryKind) =>
    copyRoot === null
      ? r === mailKept || !moveScope(scope, r, kind).in
      : copyKeepsFresh(r.slice(copyRoot.length + 1)) ||
        r === scope.codeDirRel ||
        r === scope.backupDirRel;
  const stack: string[] = [copyRoot ?? ""];
  while (stack.length > 0) {
    const rel = stack.pop()!;
    for (const d of listDir(rel ? join(home, rel) : home)) {
      if (++entries > max) throw new MoveInSwapTooBig(max);
      const r = rel ? `${rel}/${d.name}` : d.name;
      const kind = kindOf(d);
      // The side-file rule of the walk is not applied: a fresh -wal goes
      // aside with the fresh database, never next to the old one.
      if (keeps(r, kind)) keep.add(r);
      else if (kind === "dir") stack.push(r);
      if (performance.now() - last > 10) {
        yield;
        last = performance.now();
      }
    }
  }
  // The lock marker too: it can be written after the boot read the lock and
  // before this plan. One written after the plan is in no op, so it stays.
  if (scope.stateRootRel !== null)
    for (const name of ["office-id", LOCK_MARKER_FILE]) {
      const p = `${scope.stateRootRel}/${name}`;
      if (exists(join(home, p))) keep.add(p);
    }
  for (const p of unitPaths(home, home, inputs.newOfficeUnit)) keep.add(p);
  return [...keep].sort();
}

function runToEnd<T>(gen: Generator<void, T>): T {
  for (;;) {
    const r = gen.next();
    if (r.done) return r.value;
  }
}

async function runYielding<T>(gen: Generator<void, T>): Promise<T> {
  for (;;) {
    const r = gen.next();
    if (r.done) return r.value;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

/** The paths of the home that the swap keeps, from the disk as it is now.
 *  Sorted. Throws MoveInSwapTooBig past the walk's cap. */
export function moveInKeepPaths(inputs: MoveInSwapInputs): string[] {
  return runToEnd(keepWalk(inputs));
}

// ---- the plan ----

function planWithKeep(
  inputs: MoveInSwapInputs,
  keepList: string[],
): MoveInSwapOp[] {
  const { home } = inputs;
  const stage = stageOf(home);
  const keep = new Set(keepList);
  const ops: MoveInSwapOp[] = [];
  // B2: the old office's own unit leaves the stage first, so the rest of
  // its folder moves as usual.
  // So do its mail settings when they do not move.
  const dropped = new Set([
    ...unitPaths(home, stage, inputs.oldOfficeUnit),
    ...mailLeftOut(inputs),
  ]);
  for (const p of dropped) ops.push({ op: "drop", path: p });
  const keepUnder = (p: string) => {
    const prefix = `${p}/`;
    for (const k of keep) if (k.startsWith(prefix)) return true;
    return false;
  };
  const visit = (rel: string) => {
    const at = (root: string) => (rel ? join(root, rel) : root);
    const inHome = new Set(listDir(at(home)).map((d) => d.name));
    const inStage = new Map<string, Dirent>();
    for (const d of listDir(at(stage))) {
      const p = rel ? `${rel}/${d.name}` : d.name;
      if (!dropped.has(p)) inStage.set(d.name, d);
    }
    const names = [...new Set([...inHome, ...inStage.keys()])].sort();
    for (const name of names) {
      const p = rel ? `${rel}/${name}` : name;
      const fromStage = inStage.get(name);
      if (keep.has(p)) {
        if (fromStage) ops.push({ op: "drop", path: p });
        continue;
      }
      if (keepUnder(p)) {
        // A hole folder: it stays, and its entries go one by one.
        if (fromStage && !fromStage.isDirectory()) {
          ops.push({ op: "drop", path: p });
          dropped.add(p);
        }
        visit(p);
        continue;
      }
      if (inHome.has(name)) ops.push({ op: "aside", path: p });
      if (fromStage) ops.push({ op: "in", path: p });
    }
  };
  visit(inputs.copy ? (stateRel(inputs) ?? "") : "");
  return ops;
}

/** Slice 5b: an outside folder's stage. */
const outsideStageOf = (folder: string) =>
  join(folder, MOVE_IN_DIR, MOVE_IN_STAGE);

/** Slice 5b: one op per top-level entry of each outside folder's stage. */
function planOutside(inputs: MoveInSwapInputs): MoveInSwapOp[] {
  const ops: MoveInSwapOp[] = [];
  for (const { path: folder } of inputs.outside ?? [])
    for (const d of listDir(outsideStageOf(folder)).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    ))
      ops.push({ op: "outside", path: join(folder, d.name), folder });
  return ops;
}

/** Slice 5b: the first entry of an outside folder that is not its stage and
 *  not an entry the swap put there already, as "<folder>/<name>", or null. */
function outsideStray(
  inputs: MoveInSwapInputs,
  ops: MoveInSwapOp[],
): string | null {
  for (const { path: folder } of inputs.outside ?? []) {
    const placed = new Set(
      ops
        .filter((o) => o.op === "outside" && o.folder === folder)
        .map((o) => o.path.slice(folder.length + 1)),
    );
    const stage = outsideStageOf(folder);
    for (const d of listDir(folder)) {
      if (d.name === MOVE_IN_DIR) continue;
      // Put there by an earlier run of this swap: its stage entry is gone.
      if (placed.has(d.name) && !exists(join(stage, d.name))) continue;
      return join(folder, d.name);
    }
  }
  return null;
}

/** The ops, from the home and the stage as they are now. */
export function planMoveInSwap(inputs: MoveInSwapInputs): MoveInSwapOp[] {
  return [
    ...planWithKeep(inputs, moveInKeepPaths(inputs)),
    ...planOutside(inputs),
    ...planMembers(inputs),
  ];
}

// ---- the renames, and the folders they need ----

/** The two ends of an op's rename, absolute. */
function opPaths(home: string, op: MoveInSwapOp): { src: string; dst: string } {
  switch (op.op) {
    case "aside":
      return { src: join(home, op.path), dst: join(asideOf(home), op.path) };
    case "in":
      return { src: join(stageOf(home), op.path), dst: join(home, op.path) };
    case "drop":
      return {
        src: join(stageOf(home), op.path),
        dst: join(asideOf(home), MOVE_IN_FROM_STAGE, op.path),
      };
    case "outside":
      return {
        src: join(
          outsideStageOf(op.folder),
          op.path.slice(op.folder.length + 1),
        ),
        dst: op.path,
      };
    case "member":
      return { src: memberStageOf(home, op.userId), dst: join(home, op.path) };
  }
}

/** Whether the op still has its rename to do. An `aside` is done when its
 *  place is taken: what is at `src` then came in from the stage. */
const isPending = (op: MoveInSwapOp, src: string, dst: string) =>
  exists(src) && !(op.op === "aside" && exists(dst));

/** What a rename needs write permission on: the entry itself when it is a
 *  folder (its parent changes), and both parents. */
const renameNeeds = (src: string, dst: string) => [
  src,
  dirname(src),
  dirname(dst),
];

/** A folder (never a link) that this process cannot change entries in. */
function needsOpening(p: string): boolean {
  if (!isRealDir(p)) return false;
  try {
    accessSync(p, constants.W_OK | constants.X_OK);
    return false;
  } catch {
    return true;
  }
}

const modeBits = (p: string) => lstatSync(p).mode & 0o7777;

/** The folders that `ops` will open, with their modes now and their places
 *  after the ops. Not one that the swap removes (what stays of a stage), nor
 *  an outside folder itself: finishOutside gives it its mode. */
function planFolderModes(
  home: string,
  ops: MoveInSwapOp[],
): MoveInFolderMode[] {
  const moves = ops.flatMap((op) => {
    const { src, dst } = opPaths(home, op);
    return isPending(op, src, dst) ? [{ op, src, dst }] : [];
  });
  const inside = (p: string, dir: string) =>
    p === dir || p.startsWith(`${dir}/`);
  const placeAfter = (dir: string): string => {
    const move = moves.find((m) => inside(dir, m.src));
    return move ? move.dst + dir.slice(move.src.length) : dir;
  };
  const out = new Map<string, number>();
  for (const { op, src, dst } of moves)
    for (const dir of renameNeeds(src, dst)) {
      if (!needsOpening(dir)) continue;
      const path = placeAfter(dir);
      const stays = path === dir;
      if (stays && inside(dir, moveInDirOf(home))) continue;
      if (stays && op.op === "outside") continue;
      out.set(path, modeBits(dir));
    }
  return [...out].map(([path, mode]) => ({ path, mode }));
}

/** After the ops. Deepest first: a parent's mode can close the way down. */
function restoreFolderModes(folders: MoveInFolderMode[]): void {
  for (const { path, mode } of [...folders].sort(
    (a, b) => b.path.length - a.path.length,
  ))
    if (isRealDir(path)) chmodSync(path, mode);
}

// ---- finish's dry run ----

function readJsonObject(p: string): Record<string, unknown> | null {
  let text: string;
  try {
    text = readFileSync(p, "utf8");
  } catch {
    return null;
  }
  const v: unknown = JSON.parse(text);
  if (!v || typeof v !== "object" || Array.isArray(v))
    throw new Error(`${p} is not a JSON object.`);
  return v as Record<string, unknown>;
}

const stateRel = (inputs: MoveInSwapInputs) =>
  relInHome(inputs.home, inputs.stateRoot);

/** finish's dry run, before `done`: the walk and its cap, the devices, the
 *  account id, another user's folder in the way. Changes nothing. Yields to
 *  the event loop about every 10 ms. */
export async function checkMoveInSwap(
  inputs: MoveInSwapInputs,
): Promise<MoveInSwapRefusal[]> {
  const out: MoveInSwapRefusal[] = [];
  try {
    const rel = stateRel(inputs);
    if (rel === null)
      return [
        {
          code: "swap_unreadable",
          message: "The office's data folder is not inside the home.",
        },
      ];
    let keep: string[];
    try {
      keep = await runYielding(keepWalk(inputs));
    } catch (err) {
      if (err instanceof MoveInSwapTooBig)
        return [{ code: "home_too_big", entries: err.entries }];
      throw err;
    }
    // D6: the fresh owner, and an old user with the same id.
    const fresh = readJsonObject(join(inputs.home, rel, "users.json"));
    if (!fresh || !fresh[inputs.ownerId])
      out.push({
        code: "swap_unreadable",
        message: "This office's owner is not in its users.json.",
      });
    const old = readJsonObject(join(stageOf(inputs.home), rel, "users.json"));
    if (old && Object.hasOwn(old, inputs.ownerId))
      out.push({ code: "account_clash", id: inputs.ownerId });
    // D4: every rename stays on the home's device.
    const dev = statSync(inputs.home).dev;
    const mounts = new Set<string>();
    const check = (abs: string, shown: string) => {
      const st = lstatOrNull(abs);
      if (st && st.dev !== dev) mounts.add(shown);
    };
    check(moveInDirOf(inputs.home), MOVE_IN_DIR);
    check(stageOf(inputs.home), `${MOVE_IN_DIR}/${MOVE_IN_STAGE}`);
    check(asideOf(inputs.home), `${MOVE_IN_DIR}/${MOVE_IN_ASIDE}`);
    // Slice 5b: a folder outside the home holds its stage only.
    for (const { path: folder } of inputs.outside ?? [])
      if (listDir(folder).some((d) => d.name !== MOVE_IN_DIR))
        out.push({ code: "outside_folder_not_empty", path: folder });
    const ops = planWithKeep(inputs, keep);
    for (const op of ops) {
      if (op.op === "aside") check(join(inputs.home, op.path), op.path);
      else {
        check(join(stageOf(inputs.home), op.path), op.path);
        if (op.op === "in") {
          const parent = dirname(op.path);
          check(join(inputs.home, parent === "." ? "" : parent), op.path);
        }
      }
    }
    if (mounts.size > 0)
      out.push({ code: "home_has_mounts", paths: [...mounts].sort() });
    // Only its owner can open a folder for the renames. The error of another
    // user's folder names it.
    const uid = process.getuid?.();
    for (const op of ops) {
      const { src, dst } = opPaths(inputs.home, op);
      for (const dir of renameNeeds(src, dst))
        if (needsOpening(dir) && lstatSync(dir).uid !== uid)
          accessSync(dir, constants.W_OK | constants.X_OK);
    }
  } catch (err) {
    out.push({ code: "swap_unreadable", message: errMessage(err) });
  }
  return out;
}

// ---- swap.json ----

function writeAtomic(path: string, text: string): void {
  atomicWriteFileSync(path, text, 0o600);
}

/** Writes swap.json (atomic, 0600). */
export function writeMoveInSwapFile(home: string, file: MoveInSwapFile): void {
  mkdirSync(moveInDirOf(home), { recursive: true, mode: 0o700 });
  writeAtomic(swapFileOf(home), `${JSON.stringify(file)}\n`);
}

function readMoveInSwapFile(home: string): MoveInSwapFile | null {
  let text: string;
  try {
    text = readFileSync(swapFileOf(home), "utf8");
  } catch {
    return null;
  }
  const v = JSON.parse(text) as MoveInSwapFile;
  if (!v || typeof v !== "object" || !v.inputs || v.inputs.version !== 1)
    throw new Error("swap.json does not parse.");
  return v;
}

// ---- the swap ----

export type MoveInSwapBoot =
  | { kind: "none" }
  | { kind: "swapped"; report: MoveInReport }
  | {
      kind: "failed";
      /** The op or step that failed. */
      step: string;
      message: string;
      /** Where the swap-failed page listens (swap.json's; loopback when it
       *  did not read). */
      loopbackOnly: boolean;
    };

class StepFailed extends Error {
  constructor(
    readonly step: string,
    message: string,
  ) {
    super(message);
    this.name = "StepFailed";
  }
}

function runOp(home: string, op: MoveInSwapOp): void {
  const { src, dst } = opPaths(home, op);
  // Done already, or nothing to move.
  if (!isPending(op, src, dst)) return;
  if (exists(dst)) throw new Error(takenMessage(op));
  // The parent of an `in` is the home or a hole folder, and the one of an
  // `outside` its folder: they exist.
  if (op.op !== "in" && op.op !== "outside")
    mkdirSync(dirname(dst), { recursive: true, mode: 0o700 });
  // Office data, readable by the office user only.
  if (op.op === "member") chmodSync(dirname(dst), 0o700);
  for (const dir of renameNeeds(src, dst))
    if (needsOpening(dir)) chmodSync(dir, modeBits(dir) | 0o700);
  renameSync(src, dst);
}

/** Why an op stops when its place is taken. */
function takenMessage(op: MoveInSwapOp): string {
  if (op.op === "drop")
    return `${op.path} was set aside from the copy already.`;
  const what = op.op === "member" ? `The moved home of ${op.userId}` : op.path;
  return `${what} is in the copy and also on this machine. Move one of them away, then try again.`;
}

/** Slice 5b: each outside folder after its entries are in place: its stage
 *  folder and the record go, then the folder gets its old mode and mtime
 *  (last: removing the stage changes the mtime). */
function finishOutside(inputs: MoveInSwapInputs): void {
  for (const { path: folder } of inputs.outside ?? [])
    removeMoveTree(join(folder, MOVE_IN_DIR));
  clearMoveInOutside(inputs.home);
  for (const { path: folder, mode, mtime } of inputs.outside ?? []) {
    chmodSync(folder, mode & 0o7777);
    utimesSync(folder, mtime / 1000, mtime / 1000);
  }
}

/** The first `in` whose home path is taken by an entry no earlier op sets
 *  aside, or null. */
function inConflict(home: string, ops: MoveInSwapOp[]): string | null {
  const asideOps = new Set(
    ops.filter((o) => o.op === "aside").map((o) => o.path),
  );
  for (const op of ops) {
    if (op.op !== "in") continue;
    if (!exists(join(stageOf(home), op.path))) continue; // in place already
    if (!exists(join(home, op.path))) continue;
    // home/p goes aside first, unless it went aside already (then what is
    // there now came later).
    if (asideOps.has(op.path) && !exists(join(asideOf(home), op.path)))
      continue;
    return op.path;
  }
  return null;
}

/** The files and links left in the stage (empty folders may stay). */
function stageLeft(home: string): string[] {
  const left: string[] = [];
  const stack = [""];
  const stage = stageOf(home);
  while (stack.length > 0 && left.length < 10) {
    const rel = stack.pop()!;
    for (const d of listDir(rel ? join(stage, rel) : stage)) {
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) stack.push(r);
      else left.push(r);
    }
  }
  return left.sort();
}

type UserRec = Record<string, unknown> & { name?: unknown };

/** The name the fresh owner gets: its own, or a free "<name> new machine".
 *  `taken` holds lowercaseKey names. */
function freeName(name: string, taken: Set<string>): string {
  if (!taken.has(lowercaseKey(name))) return name;
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? " new machine" : ` new machine ${n}`;
    const candidate = `${name.slice(0, 64 - suffix.length).trimEnd()}${suffix}`;
    if (!taken.has(lowercaseKey(candidate))) return candidate;
  }
}

/** The names the old office's removed members keep reserved until a restore
 *  or a delete (removed-members.ts). A missing or unreadable index reserves
 *  none: it must not stop the swap. */
function removedNames(home: string, rel: string): string[] {
  let index: Record<string, unknown> | null;
  try {
    index = readJsonObject(join(home, rel, "removed-members.json"));
  } catch {
    return [];
  }
  return Object.values(index ?? {})
    .map((m) => (m as { user?: UserRec } | null)?.user?.name)
    .filter((n): n is string => typeof n === "string");
}

function mergeUsers(inputs: MoveInSwapInputs, rel: string): void {
  const path = join(inputs.home, rel, "users.json");
  const users = readJsonObject(path) ?? {};
  if (Object.hasOwn(users, inputs.ownerId)) return; // merged already
  const fresh = readJsonObject(join(asideOf(inputs.home), rel, "users.json"));
  const rec = fresh?.[inputs.ownerId] as UserRec | undefined;
  if (!rec || typeof rec.name !== "string")
    throw new Error("The fresh office's owner is not in its users.json.");
  const taken = new Set(
    [
      ...Object.values(users).map((u) => (u as UserRec)?.name),
      ...removedNames(inputs.home, rel),
    ]
      .filter((n): n is string => typeof n === "string")
      .map(lowercaseKey),
  );
  users[inputs.ownerId] = { ...rec, name: freeName(rec.name, taken) };
  writeAtomic(path, JSON.stringify(users, null, 2));
}

function ownerRenamedTo(inputs: MoveInSwapInputs, rel: string): string | null {
  const users = readJsonObject(join(inputs.home, rel, "users.json")) ?? {};
  const fresh =
    readJsonObject(join(asideOf(inputs.home), rel, "users.json")) ?? {};
  const now = (users[inputs.ownerId] as UserRec | undefined)?.name;
  const was = (fresh[inputs.ownerId] as UserRec | undefined)?.name;
  return typeof now === "string" && now !== was ? now : null;
}

function mergeConfig(inputs: MoveInSwapInputs, rel: string): void {
  const path = join(inputs.home, rel, "office-config.json");
  const old = readJsonObject(path);
  const fresh =
    readJsonObject(join(asideOf(inputs.home), rel, "office-config.json")) ?? {};
  if (!old && !OFFICE_CONFIG_BOX_KEYS.some((k) => Object.hasOwn(fresh, k)))
    return;
  const merged: Record<string, unknown> = { ...(old ?? {}) };
  for (const k of OFFICE_CONFIG_BOX_KEYS) {
    if (Object.hasOwn(fresh, k)) merged[k] = fresh[k];
    else delete merged[k];
  }
  writeAtomic(path, JSON.stringify(merged, null, 2));
}

/** Task 63490736: which members use a provider sign-in of their own. The
 *  copy keeps the sign-ins made in the new office (copyKeepsFresh), so their
 *  entries stay too. A file that does not read counts as empty, as in
 *  provider-homes.ts. */
function mergeProviderState(inputs: MoveInSwapInputs, rel: string): void {
  const read = (root: string) => {
    try {
      return readJsonObject(join(root, rel, PROVIDER_STATE_FILE)) ?? {};
    } catch {
      return {};
    }
  };
  const fresh = read(asideOf(inputs.home));
  if (Object.keys(fresh).length === 0) return;
  writeAtomic(
    join(inputs.home, rel, PROVIDER_STATE_FILE),
    JSON.stringify({ ...read(inputs.home), ...fresh }, null, 2),
  );
}

function deleteBackups(dir: string | null): void {
  if (!dir) return;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return; // No backup folder: nothing to delete.
  }
  for (const name of names)
    if (isBackupEntryName(name))
      rmSync(join(dir, name), { recursive: true, force: true });
}

function treeBytes(root: string): number {
  let bytes = 0;
  const stack = [root];
  while (stack.length > 0) {
    const p = stack.pop()!;
    const st = lstatOrNull(p);
    if (!st) continue;
    if (st.isDirectory())
      for (const n of readdirSync(p)) stack.push(join(p, n));
    else if (st.isFile()) bytes += st.size;
  }
  return bytes;
}

function buildReport(
  file: MoveInSwapFile,
  ops: MoveInSwapOp[],
  rel: string,
  now: Date,
): MoveInReport {
  const { inputs } = file;
  const old = inputs.oldOfficeUnit;
  const unitDropped =
    old !== null &&
    ops.some((o) => {
      if (o.op !== "drop") return false;
      const base = o.path.slice(o.path.lastIndexOf("/") + 1);
      return (
        (base === old.name || base === `${old.name}.d`) &&
        (UNIT_DIRS.some((d) => o.path.startsWith(`${d}/`)) ||
          o.path === relInHome(inputs.home, old.fragmentPath))
      );
    });
  const aside = asideOf(inputs.home);
  return {
    ...inputs.report,
    swappedAt: now.getTime(),
    ownerRenamedTo: ownerRenamedTo(inputs, rel),
    oldOfficeUnitSetAside: unitDropped ? old.name : null,
    ...(mailToSetUp(inputs.home, ops, rel) ? { mailToSetUp: true } : {}),
    aside: {
      entries: isRealDir(aside) ? readdirSync(aside).sort() : [],
      bytes: treeBytes(aside),
    },
    units: null,
    audited: false,
  };
}

/** The pause of a copy (office-copy-pause.ts), whose own steps are steps of
 *  the swap: a throw of the seam is a crash, any other a failed step. */
function pauseCopy(
  stateRoot: string,
  setup: CopySetup,
  now: Date,
  at: (step: string) => void,
): CopyPaused {
  let seam: { threw: unknown } | null = null;
  let step = "pause";
  try {
    return pauseCopiedOffice({
      stateRoot,
      setup,
      now,
      onStep: (name) => {
        step = `pause ${name}`;
        try {
          at(step);
        } catch (err) {
          seam = { threw: err };
          throw err;
        }
      },
    });
  } catch (err) {
    if (seam) throw err;
    throw new StepFailed(step, errMessage(err));
  }
}

/** At boot, before moveBootMode and before any state module reads the disk.
 *  No swap.json, or a locked office: nothing. The swap then waits for the
 *  boot after the unlock. */
export function runMoveInSwapAtBoot(input: {
  home: string;
  stateRoot: string;
  /** Where the root marker is (default ROOT_MARKER_DIR). */
  rootMarkerDir?: string;
  now(): Date;
  /** Test seam: called with a name before each op and each step (the plan's
   *  write included). A throw from it stands for a crash at that point: it
   *  leaves the function as it is, never caught or turned into `failed`. */
  onStep?: (step: string) => void;
}): MoveInSwapBoot {
  const { home } = input;
  if (
    readLockState(input.stateRoot, input.rootMarkerDir ?? ROOT_MARKER_DIR)
      .locked
  )
    return { kind: "none" };
  const at = (step: string) => input.onStep?.(step);
  const run = (step: string, fn: () => void) => {
    at(step);
    try {
      fn();
    } catch (err) {
      throw new StepFailed(step, errMessage(err));
    }
  };
  let loopbackOnly = true;
  try {
    let file: MoveInSwapFile | null;
    try {
      file = readMoveInSwapFile(home);
    } catch (err) {
      throw new StepFailed("read swap.json", errMessage(err));
    }
    if (!file) return { kind: "none" };
    const { inputs } = file;
    loopbackOnly = inputs.loopbackOnly !== false;
    const rel = stateRel(inputs);
    if (inputs.home !== home || rel === null)
      throw new StepFailed(
        "read swap.json",
        "swap.json names another home or a data folder outside it.",
      );
    // B1: the ops come from the home as it is at this boot, and are on disk
    // before the first rename. So are the folder modes, before the first
    // chmod. An older version stored ops alone and changed no mode.
    if (file.ops === null || !file.folderModes) {
      const f = file;
      run("plan", () => {
        f.ops ??= planMoveInSwap(inputs);
        f.folderModes = planFolderModes(home, f.ops);
        writeMoveInSwapFile(home, f);
      });
    }
    const ops = file.ops!;
    // An `in` that would find home/p in its way fails here, before any
    // rename: the swap never stops halfway on a conflict it could see.
    at("check the ops");
    const conflict = inConflict(home, ops);
    if (conflict)
      throw new StepFailed(
        `in ${conflict}`,
        `${conflict} is in the copy and also on this machine. Move one of them away, then try again.`,
      );
    const stray = outsideStray(inputs, ops);
    if (stray)
      throw new StepFailed(
        `outside ${stray}`,
        `${stray} is not part of the copy. Move it away, then try again.`,
      );
    for (const op of ops) run(`${op.op} ${op.path}`, () => runOp(home, op));
    run("folder modes", () => restoreFolderModes(file.folderModes!));
    run("check the copy is in place", () => {
      const left = stageLeft(home);
      if (left.length > 0)
        throw new Error(
          `The copy still holds entries the move did not place: ${left.join(", ")}`,
        );
    });
    run("check the folders outside the home", () => {
      for (const { path: folder } of inputs.outside ?? []) {
        const left = listDir(outsideStageOf(folder)).map((d) => d.name);
        if (left.length > 0)
          throw new Error(
            `The copy of ${folder} still holds entries the move did not place: ${left.sort().join(", ")}`,
          );
      }
    });
    run("folders outside the home", () => finishOutside(inputs));
    run("users.json", () => mergeUsers(inputs, rel));
    run("office-config.json", () => mergeConfig(inputs, rel));
    let paused: CopyPaused | null = null;
    if (inputs.copy) {
      run(PROVIDER_STATE_FILE, () => mergeProviderState(inputs, rel));
      paused = pauseCopy(inputs.stateRoot, inputs.copy.setup, input.now(), at);
    } else
      run("member-os-users.json", () =>
        markMembersMovedIn(inputs.stateRoot, inputs.members ?? []),
      );
    // Not for a copy: the old office lives on, and the two may share the
    // backup folder.
    if (!inputs.copy) run("backups", () => deleteBackups(inputs.backupDir));
    if (!inputs.copy)
      run("move-units.json", () =>
        writeUnitsRecord(inputs.stateRoot, inputs.units),
      );
    let report: MoveInReport | null = null;
    run("state", () => {
      report = buildReport(file, ops, rel, input.now());
      if (report.copy) report.copy = { ...report.copy, paused };
      writeAtomic(
        join(inputs.stateRoot, MOVE_IN_STATE_FILE),
        `${JSON.stringify({
          phase: "moved",
          oldOrigin: inputs.report.oldOrigin,
          office: inputs.report.office,
          report,
        })}\n`,
      );
    });
    run("delete swap.json", () => rmSync(swapFileOf(home), { force: true }));
    return { kind: "swapped", report: report! };
  } catch (err) {
    if (err instanceof StepFailed)
      return {
        kind: "failed",
        step: err.step,
        message: err.message,
        loopbackOnly,
      };
    throw err;
  }
}

// ---- after the swap ----

/** The state `moved` as the swap wrote it, or null in any other state. */
export function readMovedIn(
  stateRoot: string,
): { oldOrigin: string; office: MoveBoxInfo; report: MoveInReport } | null {
  try {
    const v = readJsonObject(join(stateRoot, MOVE_IN_STATE_FILE));
    if (!v || v.phase !== "moved" || !v.report || typeof v.report !== "object")
      return null;
    return v as unknown as {
      oldOrigin: string;
      office: MoveBoxInfo;
      report: MoveInReport;
    };
  } catch {
    return null;
  }
}

/** The first normal boot after a move-in: the units put back, the audit
 *  row written. The report is written again with what it learned. */
export function writeMovedInReport(
  stateRoot: string,
  report: MoveInReport,
): void {
  const current = readMovedIn(stateRoot);
  if (!current) return;
  writeAtomic(
    join(stateRoot, MOVE_IN_STATE_FILE),
    `${JSON.stringify({ ...current, phase: "moved", report })}\n`,
  );
}
