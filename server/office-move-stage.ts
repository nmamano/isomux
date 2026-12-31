// The stage of an office move on the new office (task 78733adf, slice 2b;
// design: internal-docs/office-move-design.md "The new office"). The pull
// writes the old office's home into `<home>/.isomux-move-in/stage/`, never
// following a link:
//
// - pass 1 (`prepare`, one manifest entry at a time): directories made 0700,
//   every regular file made empty (O_CREAT|O_EXCL|O_NOFOLLOW, 0600), links
//   only listed;
// - batches (`writeBatch`): each record stream must match its request (order,
//   type, SQLite flag, offset, length); content is written by position into
//   the file pass 1 made (O_WRONLY|O_NOFOLLOW, fstat dev/ino checked), so a
//   retry rewrites its own bytes and deletes nothing; each item's `end`
//   goes in the ledger;
// - `finish`: files' mode and mtime by fd, then the links, then the
//   directories deepest first;
// - `check`: from the ledger (one end per requested item, with the
//   requested length; SQLite by its trailer), then lstat of the stage.
// - slice 4a: `writeLedger` writes the files that came whole and clean, in
//   manifest order, for the next pass; `keep` moves such a file from the
//   last pass's stage in place of `prepare`.
//
// Pure fs, no network: the pull job (office-move-in.ts) drives it.

import {
  closeSync,
  constants as fsConstants,
  fchmodSync,
  fstatSync,
  ftruncateSync,
  futimesSync,
  lstatSync,
  lutimesSync,
  mkdirSync,
  openSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeSync,
  type Stats,
} from "node:fs";
import { dirname, join } from "node:path";
import { errMessage } from "../shared/errors.ts";
import { MOVE_IN_DIR } from "./office-move.ts";
import type {
  MoveBatchItem,
  MoveManifestEntry,
  MoveRecordEvent,
} from "./office-move-pull.ts";
import type { MoveStageCheck } from "../shared/office-move.ts";

export { MOVE_IN_DIR };
/** The stage, under MOVE_IN_DIR. */
export const MOVE_IN_STAGE = "stage";
/** The swap file, in the move-in folder (MOVE_IN_DIR). */
export const MOVE_IN_SWAP_FILE = "swap.json";
/** The fresh office's entries that the swap replaced, in the move-in folder. */
export const MOVE_IN_ASIDE = "aside";
/** In the aside folder: stage entries the swap did not put in place (a kept
 *  path, the old office's own unit). */
export const MOVE_IN_FROM_STAGE = ".from-stage";

/** A manifest or a record stream the stage refuses. A batch that throws it
 *  fails as a whole (the pull runs it again); a manifest that throws it
 *  fails the pull. */
export class MoveStageError extends Error {
  constructor(
    readonly code:
      | "unsafe_path"
      | "duplicate_path"
      | "parent_not_dir"
      | "not_prepared"
      | "stream_mismatch"
      | "write_failed",
    message: string,
  ) {
    super(message);
    this.name = "MoveStageError";
  }
}

/** Whether a manifest or record path is safe to join to the stage:
 *  relative, "/" separators, no empty, "." or ".." segment, no NUL. */
export function isSafeMovePath(path: string): boolean {
  if (typeof path !== "string" || path === "" || path.includes("\0"))
    return false;
  return path
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== "..");
}

/** One item of a batch as the pull planned it: the request item and the
 *  manifest entry it comes from (a regular file). */
export interface MoveStageItem extends MoveBatchItem {
  entry: MoveManifestEntry;
}

export interface MoveStageBatch {
  /** The batch number (the AAD's). A retry keeps it. */
  n: number;
  items: MoveStageItem[];
  /** The second fetch of files that did not come as listed: each one whole,
   *  in the version and the size it has now. */
  again?: true;
}

/** One item's outcome in a batch. */
export type MoveStageItemResult =
  | { path: string; offset: number; bytes: number; changed?: true }
  | { path: string; offset: number; error: string };

export type { MoveStageCheck } from "../shared/office-move.ts";

export interface MoveStage {
  /** The stage folder. */
  readonly root: string;
  /** Pass 1, in manifest order. Throws MoveStageError on an unsafe or
   *  duplicate path, or a parent the manifest lists as a link or a file. */
  prepare(entry: MoveManifestEntry): void;
  /** Writes one batch's records. Throws MoveStageError when the stream does
   *  not match the request; then the batch's ledger rows are dropped. A
   *  retry with the same `n` replaces them. */
  writeBatch(
    batch: MoveStageBatch,
    events: AsyncIterable<MoveRecordEvent>,
  ): Promise<MoveStageItemResult[]>;
  /** Whether a regular file did not come as the manifest's version: it
   *  changed, it came with another size or mtime, or it did not come. A
   *  SQLite snapshot is whole in any version, so only the flag or an error
   *  counts. */
  notAsListed(entry: MoveManifestEntry): boolean;
  /** Modes and mtimes (by fd for files), then the links, then the
   *  directories deepest first. The manifest is read again. */
  finish(entries: AsyncIterable<MoveManifestEntry>): Promise<void>;
  /** The final check, from the ledger, then lstat. */
  check(entries: AsyncIterable<MoveManifestEntry>): Promise<MoveStageCheck>;
  /** Slice 4, in place of `prepare` for a regular file an earlier pass
   *  copied whole: moves `<prevRoot>/<entry.p>` into this stage when it is
   *  a regular file with the row's ino under a real folder (lstat before
   *  and after the rename), and records it as whole. False when it does
   *  not hold: then nothing is in its place, and the caller prepares it. */
  keep(entry: MoveManifestEntry, prevRoot: string, row: MoveLedgerRow): boolean;
  /** Slice 4: writes the ledger (0600, atomic) in the order of `entries`
   *  (this pass's manifest): one row per regular file that came whole and
   *  clean. Returns the row count. */
  writeLedger(
    entries: AsyncIterable<MoveManifestEntry>,
    file: string,
  ): Promise<number>;
}

/** Slice 4: the ledger of a pass, next to its stage. */
export const MOVE_IN_LEDGER = "ledger.ndjson";

/** Removes a move-in folder: a staged copy can hold read-only folders, so
 *  each folder gets u+rwx first (by fd, never through a link). */
export function removeMoveTree(root: string): void {
  const stack = [root];
  while (stack.length > 0) {
    const p = stack.pop()!;
    let fd: number;
    try {
      fd = openSync(p, DIR_FLAGS);
    } catch {
      continue; // Not a folder (or a link, or gone): rm takes it.
    }
    try {
      fchmodSync(fd, 0o700);
    } catch {
      // rm reports what it cannot remove.
    } finally {
      closeSync(fd);
    }
    let names: string[] = [];
    try {
      names = readdirSync(p);
    } catch {
      names = [];
    }
    for (const n of names) stack.push(join(p, n));
  }
  rmSync(root, { recursive: true, force: true });
}

/** Slice 4: one regular file a pass copied whole and clean: the size and
 *  mtime of that pass's manifest (equal to the batch header's), and the
 *  stage file's inode. */
export interface MoveLedgerRow {
  p: string;
  s: number;
  m: number;
  ino: number;
}

/** What one requested item gave: its end, or why it failed. */
type Outcome =
  | {
      bytes: number;
      /** The bytes a whole copy has; null when any size is (a SQLite
       *  snapshot, a second fetch). */
      want: number | null;
      changed?: true;
      /** From the second fetch: the file has the header's mtime. */
      again?: true;
      /** The mtime in the record's header (slice 4: clean only when it is
       *  the manifest's). */
      mtime: number;
    }
  | {
      error: string;
    };

/** A regular file pass 1 made, and the ledger of its items. */
interface FileRow {
  ino: number;
  /** The whole file's outcome (no range). */
  whole?: Outcome;
  /** Per range offset. */
  ranges?: Map<number, Outcome>;
}

type Node = "d" | "l" | FileRow;

// O_NONBLOCK: a fifo another process puts in the stage must not block the
// office's event loop at the open (the fstat checks come after it).
const WRITE_FLAGS =
  fsConstants.O_WRONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK;
const CREATE_FLAGS =
  fsConstants.O_WRONLY |
  fsConstants.O_CREAT |
  fsConstants.O_EXCL |
  fsConstants.O_NOFOLLOW;
const READ_FLAGS =
  fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK;
const DIR_FLAGS =
  fsConstants.O_RDONLY |
  fsConstants.O_NOFOLLOW |
  fsConstants.O_DIRECTORY |
  fsConstants.O_NONBLOCK;

/** The mode bits a staged entry keeps: no setuid or setgid. */
const keptMode = (mode: number) => mode & 0o1777;

const parentOf = (path: string) => {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
};

const mismatch = (message: string) =>
  new MoveStageError("stream_mismatch", message);

const lstatOrNull = (path: string): Stats | null => {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
};

/** Slice 4: whether one outcome is a clean copy of `want` bytes of the
 *  manifest's version (the header's mtime is the manifest's). */
const cleanOutcome = (o: Outcome, want: number, m: number) =>
  !("error" in o) &&
  !o.changed &&
  o.bytes === want &&
  o.want === want &&
  o.mtime === m;

/** Slice 4: whether a file came whole and clean, by its ledger. */
function cleanRow(row: FileRow, e: MoveManifestEntry): boolean {
  if (row.ranges && row.ranges.size > 0) {
    let pos = 0;
    for (const off of [...row.ranges.keys()].sort((a, b) => a - b)) {
      const o = row.ranges.get(off)!;
      if (off !== pos || "error" in o || !cleanOutcome(o, o.bytes, e.m))
        return false;
      if (o.want !== o.bytes) return false;
      pos += o.bytes;
    }
    return pos === e.s;
  }
  return row.whole !== undefined && cleanOutcome(row.whole, e.s, e.m);
}

/** Slice 4: the rows of a ledger file, in its order. A line that does not
 *  parse ends the ledger. */
export async function* readMoveLedger(
  file: string,
): AsyncGenerator<MoveLedgerRow> {
  const decoder = new TextDecoder();
  let rest = "";
  const parse = (line: string): MoveLedgerRow | null => {
    let v: unknown;
    try {
      v = JSON.parse(line);
    } catch {
      return null;
    }
    if (!v || typeof v !== "object") return null;
    const r = v as Record<string, unknown>;
    return typeof r.p === "string" &&
      typeof r.s === "number" &&
      typeof r.m === "number" &&
      typeof r.ino === "number"
      ? { p: r.p, s: r.s, m: r.m, ino: r.ino }
      : null;
  };
  for await (const chunk of Bun.file(file).stream()) {
    rest += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = rest.indexOf("\n")) >= 0) {
      const line = rest.slice(0, nl);
      rest = rest.slice(nl + 1);
      if (line === "") continue;
      const row = parse(line);
      if (!row) return;
      yield row;
    }
  }
  rest += decoder.decode();
  if (rest !== "") {
    const row = parse(rest);
    if (row) yield row;
  }
}

/** A stage at `root` (made 0700; it must not exist yet). */
export function createMoveStage(root: string): MoveStage {
  mkdirSync(dirname(root), { recursive: true, mode: 0o700 });
  // Not recursive: an existing stage throws EEXIST.
  mkdirSync(root, { mode: 0o700 });
  const realRoot = realpathSync(root);
  const rootDev = lstatSync(realRoot).dev;
  const nodes = new Map<string, Node>();

  // Whether a folder of the stage is still the real folder pass 1 made (no
  // link put on the way). Cached for the last parent: entries come in
  // folder order.
  let lastParent: { rel: string; ok: boolean } | null = null;
  const parentIsReal = (rel: string): boolean => {
    if (rel === "") return true;
    if (lastParent?.rel === rel) return lastParent.ok;
    const expected = join(realRoot, rel);
    let ok: boolean;
    try {
      ok = realpathSync(expected) === expected;
    } catch {
      ok = false;
    }
    lastParent = { rel, ok };
    return ok;
  };

  const abs = (rel: string) => join(realRoot, rel);

  // Opens a file pass 1 made, never through a link; null with the reason
  // otherwise.
  const openMade = (
    rel: string,
    row: FileRow,
    flags: number,
  ): { fd: number } | { error: string } => {
    if (!parentIsReal(parentOf(rel)))
      return {
        error: "A folder on the path in the stage is a link or is gone.",
      };
    let fd: number;
    try {
      fd = openSync(abs(rel), flags);
    } catch (err) {
      return { error: `The stage file does not open: ${errMessage(err)}` };
    }
    const st = fstatSync(fd);
    if (!st.isFile() || st.dev !== rootDev || st.ino !== row.ino) {
      closeSync(fd);
      return { error: "The stage file is not the one the move made." };
    }
    return { fd };
  };

  const fileRow = (path: string): FileRow | null => {
    const n = nodes.get(path);
    return n && typeof n === "object" ? n : null;
  };

  const clearOutcome = (item: MoveStageItem, again: boolean) => {
    const row = fileRow(item.path);
    if (!row) return;
    // The second fetch replaces the whole file, also one that came in ranges.
    if (again) delete row.ranges;
    if (item.length === undefined) delete row.whole;
    else row.ranges?.delete(item.offset ?? 0);
  };

  const setOutcome = (item: MoveStageItem, outcome: Outcome) => {
    const row = fileRow(item.path);
    if (!row) return;
    if (item.length === undefined) row.whole = outcome;
    else (row.ranges ??= new Map()).set(item.offset ?? 0, outcome);
  };

  return {
    root,

    prepare(entry) {
      const p = entry.p;
      if (!isSafeMovePath(p))
        throw new MoveStageError(
          "unsafe_path",
          `An unsafe path: ${JSON.stringify(p)}`,
        );
      if (nodes.has(p))
        throw new MoveStageError("duplicate_path", `A path twice: ${p}`);
      const parent = parentOf(p);
      if (parent !== "" && nodes.get(parent) !== "d")
        throw new MoveStageError(
          "parent_not_dir",
          `The folder of ${p} is not a folder of the manifest.`,
        );
      if (!parentIsReal(parent))
        throw new MoveStageError(
          "write_failed",
          `A folder on the path of ${p} is a link or is gone.`,
        );
      try {
        if (entry.t === "d") {
          mkdirSync(abs(p), { mode: 0o700 });
          nodes.set(p, "d");
        } else if (entry.t === "l") {
          if (typeof entry.l !== "string")
            throw new MoveStageError(
              "unsafe_path",
              `A link with no target: ${p}`,
            );
          // Made in finish, after every file and folder.
          nodes.set(p, "l");
        } else if (entry.t === "f") {
          const fd = openSync(abs(p), CREATE_FLAGS, 0o600);
          try {
            nodes.set(p, { ino: fstatSync(fd).ino });
          } finally {
            closeSync(fd);
          }
        } else {
          throw new MoveStageError(
            "unsafe_path",
            `An unknown entry type: ${p}`,
          );
        }
      } catch (err) {
        if (err instanceof MoveStageError) throw err;
        throw new MoveStageError(
          "write_failed",
          `The stage could not make ${p}: ${errMessage(err)}`,
        );
      }
    },

    async writeBatch(batch, events) {
      const items = batch.items;
      const again = batch.again === true;
      // A link can be put in the stage between two batches: check again.
      lastParent = null;
      for (const item of items) clearOutcome(item, again);
      const results: MoveStageItemResult[] = [];
      const done: { item: MoveStageItem; outcome: Outcome }[] = [];
      let next = 0;
      let cur: {
        item: MoveStageItem;
        fd: number | null;
        error: string | null;
        /** The content that came, written or not. */
        got: number;
        /** The most bytes that are written. */
        room: number;
        mtime: number;
      } | null = null;
      const closeCur = () => {
        if (cur?.fd != null) closeSync(cur.fd);
        if (cur) cur.fd = null;
      };
      const finishItem = (item: MoveStageItem, outcome: Outcome) => {
        done.push({ item, outcome });
        results.push(
          "error" in outcome
            ? {
                path: item.path,
                offset: item.offset ?? 0,
                error: outcome.error,
              }
            : {
                path: item.path,
                offset: item.offset ?? 0,
                bytes: outcome.bytes,
                ...(outcome.changed ? { changed: true as const } : {}),
              },
        );
        next++;
      };
      try {
        for await (const ev of events) {
          switch (ev.type) {
            case "entry": {
              if (cur) throw mismatch("An entry starts inside another.");
              const item = items[next];
              if (!item || ev.path !== item.path)
                throw mismatch(
                  `An entry the batch did not ask for next: ${ev.path}`,
                );
              if ((ev.offset ?? 0) !== (item.offset ?? 0))
                throw mismatch(`Another offset than asked: ${ev.path}`);
              const room =
                item.length !== undefined
                  ? item.length
                  : again || item.entry.q === 1
                    ? Number.POSITIVE_INFINITY
                    : item.entry.s;
              const row = fileRow(item.path);
              // Another kind than the manifest's is the file's own failure.
              const opened =
                ev.t !== "f"
                  ? { error: "It is not a regular file any more." }
                  : !again && (ev.q === 1) !== (item.entry.q === 1)
                    ? { error: "It changed to another kind of file." }
                    : row
                      ? openMade(item.path, row, WRITE_FLAGS)
                      : {
                          error:
                            "The file is not in the manifest's first pass.",
                        };
              cur = {
                item,
                fd: "fd" in opened ? opened.fd : null,
                error: "error" in opened ? opened.error : null,
                got: 0,
                room,
                mtime: ev.mtime,
              };
              break;
            }
            case "data": {
              if (!cur) throw mismatch("Content outside an entry.");
              const len = ev.bytes.byteLength;
              if (cur.item.length !== undefined && cur.got + len > cur.room)
                throw mismatch(`More content than asked: ${cur.item.path}`);
              if (cur.fd !== null) {
                const at = (cur.item.offset ?? 0) + cur.got;
                // A file that grew after the manifest: the rest is counted,
                // so it does not come as listed, and not written.
                const end = Math.min(len, cur.room - cur.got);
                let off = 0;
                try {
                  while (off < end)
                    off += writeSync(
                      cur.fd,
                      ev.bytes,
                      off,
                      end - off,
                      at + off,
                    );
                } catch (err) {
                  cur.error = `The stage file could not be written: ${errMessage(err)}`;
                  closeCur();
                }
              }
              cur.got += len;
              break;
            }
            case "end": {
              if (!cur) throw mismatch("A trailer outside an entry.");
              if (ev.bytes !== cur.got)
                throw mismatch(
                  `A trailer that does not match: ${cur.item.path}`,
                );
              if (cur.fd !== null && cur.item.length === undefined) {
                try {
                  // A retry that got fewer bytes leaves no tail.
                  ftruncateSync(cur.fd, Math.min(cur.got, cur.room));
                } catch (err) {
                  cur.error = `The stage file could not be cut: ${errMessage(err)}`;
                }
              }
              closeCur();
              const want =
                cur.item.length !== undefined
                  ? cur.item.length
                  : again || cur.item.entry.q === 1
                    ? null
                    : cur.item.entry.s;
              finishItem(
                cur.item,
                cur.error !== null
                  ? { error: cur.error }
                  : {
                      bytes: ev.bytes,
                      want,
                      mtime: cur.mtime,
                      ...(ev.changed ? { changed: true as const } : {}),
                      ...(again ? { again: true as const } : {}),
                    },
              );
              cur = null;
              break;
            }
            case "error": {
              if (cur) {
                if (ev.path !== cur.item.path)
                  throw mismatch(`An error for another path: ${ev.path}`);
                closeCur();
                finishItem(cur.item, { error: ev.error });
                cur = null;
                break;
              }
              const item = items[next];
              if (!item || ev.path !== item.path)
                throw mismatch(
                  `An error the batch did not ask for next: ${ev.path}`,
                );
              finishItem(item, { error: ev.error });
              break;
            }
          }
        }
        if (cur || next !== items.length)
          throw mismatch("The batch ends before every item it asked for.");
      } catch (err) {
        closeCur();
        for (const item of items) clearOutcome(item, again);
        throw err;
      }
      for (const { item, outcome } of done) setOutcome(item, outcome);
      return results;
    },

    notAsListed(entry) {
      const row = entry.t === "f" ? fileRow(entry.p) : null;
      if (!row) return false;
      if (entry.q !== 1) return !cleanRow(row, entry);
      const o = row.whole;
      return !o || "error" in o || o.changed === true;
    },

    async finish(entries) {
      lastParent = null;
      const dirs: { path: string; mode: number; m: number; depth: number }[] =
        [];
      const links: MoveManifestEntry[] = [];
      for await (const e of entries) {
        if (e.t === "d") {
          dirs.push({
            path: e.p,
            mode: e.mode,
            m: e.m,
            depth: e.p.split("/").length,
          });
          continue;
        }
        if (e.t === "l") {
          links.push(e);
          continue;
        }
        const row = fileRow(e.p);
        if (!row) continue;
        const opened = openMade(e.p, row, READ_FLAGS);
        if ("error" in opened) continue;
        try {
          const o = row.whole;
          const m = o && !("error" in o) && o.again ? o.mtime : e.m;
          fchmodSync(opened.fd, keptMode(e.mode));
          futimesSync(opened.fd, m / 1000, m / 1000);
        } catch (err) {
          console.error(`[move-in] mode of ${e.p}:`, errMessage(err));
        } finally {
          closeSync(opened.fd);
        }
      }
      for (const e of links) {
        if (nodes.get(e.p) !== "l" || typeof e.l !== "string") continue;
        if (!parentIsReal(parentOf(e.p))) continue;
        try {
          symlinkSync(e.l, abs(e.p));
          lutimesSync(abs(e.p), e.m / 1000, e.m / 1000);
        } catch (err) {
          console.error(`[move-in] link ${e.p}:`, errMessage(err));
        }
      }
      // Deepest first: a read-only folder gets its mode after its content.
      dirs.sort((a, b) => b.depth - a.depth);
      for (const d of dirs) {
        if (nodes.get(d.path) !== "d") continue;
        if (!parentIsReal(parentOf(d.path))) continue;
        let fd: number;
        try {
          fd = openSync(abs(d.path), DIR_FLAGS);
        } catch (err) {
          console.error(`[move-in] folder ${d.path}:`, errMessage(err));
          continue;
        }
        try {
          if (fstatSync(fd).dev !== rootDev) continue;
          fchmodSync(fd, keptMode(d.mode));
          futimesSync(fd, d.m / 1000, d.m / 1000);
        } catch (err) {
          console.error(`[move-in] folder ${d.path}:`, errMessage(err));
        } finally {
          closeSync(fd);
        }
      }
    },

    async check(entries) {
      lastParent = null;
      const result: MoveStageCheck = {
        complete: false,
        files: 0,
        bytes: 0,
        missing: [],
        changed: [],
      };
      const miss = (path: string, reason: string) =>
        result.missing.push({ path, reason });
      const onDisk = (rel: string) => {
        try {
          return lstatSync(abs(rel));
        } catch {
          return null;
        }
      };
      for await (const e of entries) {
        const real = parentIsReal(parentOf(e.p));
        const st = real ? onDisk(e.p) : null;
        if (e.t === "d") {
          if (!st?.isDirectory()) miss(e.p, "The folder is not in the stage.");
          continue;
        }
        if (e.t === "l") {
          let target: string | null = null;
          if (st?.isSymbolicLink())
            try {
              target = readlinkSync(abs(e.p));
            } catch {
              target = null;
            }
          if (target !== e.l) miss(e.p, "The link is not in the stage.");
          continue;
        }
        const row = fileRow(e.p);
        if (!row) {
          miss(e.p, "The file was not made in the stage.");
          continue;
        }
        let size: number | null = null;
        let reason: string | null = null;
        let changed = false;
        if (row.ranges && row.ranges.size > 0) {
          let pos = 0;
          for (const off of [...row.ranges.keys()].sort((a, b) => a - b)) {
            const o = row.ranges.get(off)!;
            if ("error" in o) {
              reason = o.error;
              break;
            }
            if (off !== pos || o.bytes !== o.want) {
              reason = "A part of the file did not come whole.";
              break;
            }
            pos += o.bytes;
            if (o.changed) changed = true;
          }
          if (reason === null && pos !== e.s)
            reason = "A part of the file did not come.";
          size = pos;
        } else if (row.whole) {
          const o = row.whole;
          if ("error" in o) reason = o.error;
          else if (o.want !== null && o.bytes !== o.want)
            reason = "The file came with another size than the manifest's.";
          else {
            size = o.bytes;
            if (o.changed) changed = true;
          }
        } else {
          reason = "The file did not come.";
        }
        if (reason === null && (!st?.isFile() || st.size !== size))
          reason = "The file in the stage is not the one the move wrote.";
        if (reason !== null) {
          miss(e.p, reason);
          continue;
        }
        if (changed) result.changed.push(e.p);
        result.files++;
        result.bytes += size ?? 0;
      }
      result.complete =
        result.missing.length === 0 && result.changed.length === 0;
      return result;
    },

    keep(entry, prevRoot, row) {
      const p = entry.p;
      if (
        entry.t !== "f" ||
        entry.q === 1 ||
        !isSafeMovePath(p) ||
        nodes.has(p) ||
        row.p !== p ||
        row.s !== entry.s ||
        row.m !== entry.m
      )
        return false;
      const parent = parentOf(p);
      if (parent !== "" && nodes.get(parent) !== "d") return false;
      if (!parentIsReal(parent)) return false;
      let realPrev: string;
      try {
        realPrev = realpathSync(prevRoot);
        if (parent !== "") {
          const expected = join(realPrev, parent);
          if (realpathSync(expected) !== expected) return false;
        }
      } catch {
        return false;
      }
      const from = join(realPrev, p);
      const isRow = (st: Stats | null) =>
        st !== null &&
        st.isFile() &&
        st.dev === rootDev &&
        st.ino === row.ino &&
        st.size === entry.s;
      if (!isRow(lstatOrNull(from))) return false;
      const to = abs(p);
      // Nothing may sit in its place: rename would replace it.
      if (lstatOrNull(to) !== null) return false;
      try {
        renameSync(from, to);
      } catch {
        return false;
      }
      if (!isRow(lstatOrNull(to))) {
        // Swapped between the check and the rename: what came goes, never
        // followed.
        rmSync(to, { recursive: true, force: true });
        return false;
      }
      nodes.set(p, {
        ino: row.ino,
        whole: { bytes: entry.s, want: entry.s, mtime: entry.m },
      });
      return true;
    },

    async writeLedger(entries, file) {
      const tmp = `${file}.tmp`;
      const fd = openSync(tmp, "w", 0o600);
      let count = 0;
      try {
        fchmodSync(fd, 0o600);
        let pending = "";
        for await (const e of entries) {
          if (e.t !== "f" || e.q === 1) continue;
          const row = fileRow(e.p);
          if (!row || !cleanRow(row, e)) continue;
          pending += `${JSON.stringify({ p: e.p, s: e.s, m: e.m, ino: row.ino })}\n`;
          count++;
          if (pending.length > 1024 * 1024) {
            writeSync(fd, pending);
            pending = "";
          }
        }
        if (pending.length > 0) writeSync(fd, pending);
      } catch (err) {
        closeSync(fd);
        rmSync(tmp, { force: true });
        throw err;
      }
      closeSync(fd);
      renameSync(tmp, file);
      return count;
    },
  };
}
