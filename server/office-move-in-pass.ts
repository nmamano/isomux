// One pass of the copy in a move into this office: the manifest, the free space,
// then the batches into the stage (office-move-stage.ts) of each part. A pass
// keeps what the last one copied whole. office-move-in.ts runs the passes and
// writes the state.

import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { errMessage } from "../shared/errors.ts";
import type { MoveInProgress } from "../shared/office-move.ts";
import {
  asFail,
  isObject,
  MoveInFail,
  type JsonObject,
  type OldOfficeClient,
} from "./office-move-in-client.ts";
import {
  blockedMessage,
  type MoveInPlaces,
  type OutsideListed,
  type PassTarget,
} from "./office-move-in-places.ts";
import type { MoveInPairing } from "./office-move-in-state.ts";
import type { MoveInDeps, MoveInStatfs } from "./office-move-in.ts";
import {
  membersBlockedMessage,
  membersOfSummary,
  MOVED_MEMBER_ID,
  type MemberListed,
  type MemberToMove,
} from "./office-move-members-in.ts";
import {
  dropMoveInOutside,
  readMoveInOutside,
  writeMoveInOutside,
} from "./office-move-outside.ts";
import {
  compareMoveWalkOrder,
  moveItemsHash,
  readMoveRecords,
  type MoveManifestEntry,
  type MoveSealContext,
} from "./office-move-pull.ts";
import { moveAlwaysFetch } from "./office-move-scope.ts";
import {
  createMoveStage,
  MoveStageError,
  readMoveLedger,
  removeMoveTree,
  type MoveLedgerRow,
  type MoveStage,
  type MoveStageBatch,
  type MoveStageItem,
} from "./office-move-stage.ts";

function asManifestEntry(v: unknown): MoveManifestEntry | null {
  if (!isObject(v)) return null;
  const num = (x: unknown) => typeof x === "number" && Number.isFinite(x);
  if (
    typeof v.p !== "string" ||
    (v.t !== "f" && v.t !== "d" && v.t !== "l") ||
    !num(v.s) ||
    (v.s as number) < 0 ||
    !num(v.m) ||
    !num(v.mode) ||
    (v.t === "l" && typeof v.l !== "string") ||
    (v.q !== undefined && v.q !== 1)
  )
    return null;
  return {
    p: v.p,
    t: v.t,
    s: v.s as number,
    m: v.m as number,
    mode: v.mode as number,
    ...(v.t === "l" ? { l: v.l as string } : {}),
    ...(v.q === 1 ? { q: 1 as const } : {}),
  };
}

/** The entries of a manifest file, line by line. */
export async function* manifestEntries(
  file: string,
): AsyncGenerator<MoveManifestEntry> {
  const decoder = new TextDecoder();
  let rest = "";
  const parse = (line: string) => {
    let v: unknown;
    try {
      v = JSON.parse(line);
    } catch {
      v = null;
    }
    const e = asManifestEntry(v);
    if (!e)
      throw new MoveInFail(
        "manifest_malformed",
        "The old office's manifest has an entry that does not parse.",
        true,
      );
    return e;
  };
  for await (const chunk of Bun.file(file).stream()) {
    rest += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = rest.indexOf("\n")) >= 0) {
      const line = rest.slice(0, nl);
      rest = rest.slice(nl + 1);
      if (line) yield parse(line);
    }
  }
  rest += decoder.decode();
  if (rest) yield parse(rest);
}

const GIB = 1024 ** 3;

/** A ledger read in step with a manifest (both in walk order): the row of
 *  a path, or null. Flat memory: one row at a time. */
const ledgerJoin = (file: string) => {
  const it = readMoveLedger(file)[Symbol.asyncIterator]();
  let cur: MoveLedgerRow | null | undefined;
  return async (path: string): Promise<MoveLedgerRow | null> => {
    for (;;) {
      if (cur === undefined) {
        const r = await it.next();
        cur = r.done ? null : r.value;
      }
      if (cur === null) return null;
      const c = compareMoveWalkOrder(cur.p, path);
      if (c > 0) return null;
      const row = cur;
      cur = undefined;
      if (c === 0) return row;
    }
  };
};

/** Whether an earlier pass's copy of a file may stay ([R]: the manifest
 *  values that pass recorded against this manifest's, never a stat). */
const keepable = (
  t: PassTarget,
  e: MoveManifestEntry,
  row: MoveLedgerRow | null,
) =>
  row !== null &&
  e.t === "f" &&
  e.q !== 1 &&
  row.s === e.s &&
  row.m === e.m &&
  !moveAlwaysFetch(t.fetchScope, e.p);

/** Slice 5b: the outside folders of a ready manifest answer, as listed. */
export const outsideOfSummary = (summary: JsonObject): OutsideListed[] =>
  Array.isArray(summary.outside)
    ? summary.outside.filter(
        (f): f is OutsideListed =>
          isObject(f) &&
          typeof f.path === "string" &&
          typeof f.mode === "number" &&
          typeof f.mtime === "number",
      )
    : [];

/** Slice 5c-2: which part of the manifest a request asks for. */
const whichOf = (t: PassTarget): { outside?: number; member?: number } =>
  t.member
    ? { member: t.member.index }
    : t.outside === null
      ? {}
      : { outside: t.outside };

export function createMoveInPass({
  deps,
  places,
  requestSealed,
  generation,
}: {
  deps: Pick<MoveInDeps, "home" | "statfs" | "limits">;
  places: MoveInPlaces;
  requestSealed: OldOfficeClient["requestSealed"];
  /** The generation now: a cancel or a lock bumps it, and a pass of an older
   *  one ends. */
  generation: () => number;
}) {
  const {
    membersDir,
    localOf,
    homeTarget,
    copyTarget,
    outsideTarget,
    memberTarget,
    membersHere,
    deviceOf,
    checkFolder,
  } = places;

  /** Slice 5c-2: the manifest's members are the checked ones (C4), each
   *  one's home can land here (E1), and the folder of a member this pass
   *  does not list goes (C5). Returns the manifest's members. */
  const prepareMembers = (
    listed: MemberListed[],
    checked: MemberToMove[],
  ): MemberListed[] => {
    const a = listed.map((m) => m.userId).sort();
    const b = checked.map((m) => m.userId).sort();
    if (a.length !== b.length || a.some((id, i) => id !== b[i]))
      throw new MoveInFail(
        "members_changed",
        "The old office lists other members with their own OS user than the ones checked. Try again.",
        true,
      );
    for (const m of listed)
      if (!MOVED_MEMBER_ID.test(m.userId))
        throw new MoveInFail(
          "members_changed",
          "The old office lists a member id this office cannot use.",
          false,
        );
    const here = membersHere(
      listed.map((m) => ({
        ...checked.find((c) => c.userId === m.userId)!,
        osUser: m.osUser,
        home: m.home,
      })),
    );
    const blocked = here.filter((m) => m.block !== null);
    if (blocked.length > 0)
      throw new MoveInFail(
        "member_homes_blocked",
        membersBlockedMessage(blocked),
        true,
        502,
        { members: here },
      );
    const keep = new Set(listed.map((m) => m.userId));
    let names: string[] = [];
    try {
      names = readdirSync(membersDir);
    } catch {
      // None yet.
    }
    for (const name of names)
      if (!keep.has(name)) removeMoveTree(join(membersDir, name));
    if (listed.length > 0) {
      mkdirSync(membersDir, { recursive: true, mode: 0o700 });
      chmodSync(membersDir, 0o700);
    }
    return listed;
  };

  /** Slice 5b: before a pass writes anything: the manifest's folders are the
   *  checked ones (C4), each one can land here, the stage of a folder this
   *  pass does not list goes (C5), and the folders to make are recorded,
   *  then made. */
  const prepareOutside = (
    listed: OutsideListed[],
    checked: { path: string; mode: number }[],
  ): void => {
    const a = listed.map((f) => f.path).sort();
    const b = checked.map((f) => f.path).sort();
    if (a.length !== b.length || a.some((p, i) => p !== b[i]))
      throw new MoveInFail(
        "outside_folders_changed",
        "The old office lists other folders outside its home than the ones checked. Try again.",
        true,
      );
    const checks = listed.map((f) => checkFolder(f.path, f.mode));
    const blocked = checks.filter((c) => !c.ok);
    if (blocked.length > 0)
      throw new MoveInFail(
        "outside_folders_blocked",
        blockedMessage(blocked),
        true,
        502,
        { checks },
      );
    dropMoveInOutside(
      deps.home,
      listed.map((f) => localOf(f.path)),
    );
    const rec = readMoveInOutside(deps.home);
    const created = new Set(rec.created);
    const staged = new Set(rec.staged);
    const toMake: string[] = [];
    for (const c of checks)
      if (c.ok) {
        // `create` names this box's paths already.
        for (const part of c.create) {
          created.add(part);
          toMake.push(part);
        }
      }
    for (const f of listed) staged.add(localOf(f.path));
    // The record first: a cancel then removes what a crash left.
    writeMoveInOutside(deps.home, {
      staged: [...staged],
      created: [...created],
    });
    // Two folders can share the parts to make; each is made once, top down.
    for (const part of new Set(toMake)) mkdirSync(part, { mode: 0o755 });
  };

  /** One pass (slice 4: the live pass, or the final pass after the lock):
   *  the manifest data, the free space, then pass 1 and the batches on a
   *  new stage that keeps what the last pass copied whole and still
   *  matches. Writes the ledger whatever the end, unless cancelled. Slice
   *  5b: the home, then each folder outside it, each with its own stage. */
  const runPass = async (
    pair: MoveInPairing,
    manifestId: string,
    summary: JsonObject,
    opts: {
      live: boolean;
      /** The folders the owner's check covered (C4). */
      checked: { path: string; mode: number }[];
      /** Slice 5c-2: the members the owner's check covered (C4). */
      checkedMembers: MemberToMove[];
      signal: AbortSignal;
      gen: number;
      started(prog: MoveInProgress): void;
    },
  ): Promise<{
    stages: { target: PassTarget; stage: MoveStage }[];
    prog: MoveInProgress;
  }> => {
    const { signal, gen } = opts;
    if (gen !== generation()) throw new MoveInFail("cancelled", "Cancelled.");
    // Slice 5c-2: before any write, the members are the checked ones (C4)
    // and each one's home can still land here; the folder of a member this
    // pass does not list goes (C5).
    const members = prepareMembers(
      membersOfSummary(summary),
      opts.checkedMembers,
    );
    const listed = outsideOfSummary(summary);
    prepareOutside(listed, opts.checked);
    const targets: PassTarget[] = [
      pair.kind === "copy" ? copyTarget : homeTarget,
      ...listed.map((f, i) => outsideTarget(f, i)),
      ...members.map((m, i) => memberTarget(m, i)),
    ];
    for (const t of targets) {
      mkdirSync(t.dir, { recursive: true, mode: 0o700 });
      // A pass a crash cut left these.
      removeMoveTree(t.prevStageDir);
      rmSync(t.prevLedgerFile, { force: true });
      const fd = openSync(t.manifestFile, "w", 0o600);
      const q = t.member
        ? `?member=${t.member.index}`
        : t.outside === null
          ? ""
          : `?outside=${t.outside}`;
      try {
        for await (const chunk of await requestSealed(
          pair,
          "GET",
          `/api/move/manifest/${encodeURIComponent(manifestId)}/data${q}`,
          undefined,
          {
            route: "manifest",
            manifestId,
            batch: 0,
            itemsHash: "",
            ...whichOf(t),
          },
          signal,
        )) {
          let off = 0;
          while (off < chunk.byteLength)
            off += writeSync(fd, chunk, off, chunk.byteLength - off);
        }
      } finally {
        closeSync(fd);
      }
      if (gen !== generation()) throw new MoveInFail("cancelled", "Cancelled.");
    }

    // D5: whole blocks and inodes, before the first batch, per device (the
    // home's first); a file the last pass copied and that stays needs
    // neither.
    const devices = new Map<
      number,
      { fs: MoveInStatfs; blocks: number; entries: number }
    >();
    const reuse = new Map<PassTarget, boolean>();
    let entries = 0;
    for (const t of targets) {
      const dev = deviceOf(t.local);
      let d = devices.get(dev);
      if (!d) {
        d = { fs: deps.statfs(t.local), blocks: 0, entries: 0 };
        devices.set(dev, d);
      }
      const bsize = Math.max(1, d.fs.bsize);
      // The last pass's stage and ledger, when both are there.
      const again = existsSync(t.ledgerFile) && existsSync(t.stageDir);
      reuse.set(t, again);
      const spaceJoin = again ? ledgerJoin(t.ledgerFile) : null;
      for await (const e of manifestEntries(t.manifestFile)) {
        entries++;
        if (e.t === "f") {
          if (spaceJoin && keepable(t, e, await spaceJoin(e.p))) continue;
          d.blocks += Math.ceil(e.s / bsize) * bsize;
        } else if (e.t === "d") d.blocks += bsize;
        d.entries++;
      }
    }
    for (const d of devices.values()) {
      const bsize = Math.max(1, d.fs.bsize);
      const needBytes = d.blocks + Math.max(d.blocks * 0.1, GIB);
      const haveBytes = d.fs.bavail * bsize;
      const needInodes = d.entries + Math.ceil(d.entries * 0.1);
      if (haveBytes < needBytes)
        throw new MoveInFail(
          "no_space",
          `Not enough disk space: the copy needs ${Math.ceil(needBytes)} bytes, and ${haveBytes} are free. Free some space, then pull again.`,
          true,
        );
      if (d.fs.ffree < needInodes)
        throw new MoveInFail(
          "no_space",
          `The disk can hold ${d.fs.ffree} more files, and the copy needs ${needInodes}. Free some, then pull again.`,
          true,
        );
    }
    if (gen !== generation()) throw new MoveInFail("cancelled", "Cancelled.");

    const totalBytes =
      (typeof summary.totalBytes === "number" ? summary.totalBytes : 0) +
      [...listed, ...members].reduce(
        (n, f) => n + (typeof f.totalBytes === "number" ? f.totalBytes : 0),
        0,
      );
    const prog: MoveInProgress = {
      entries,
      totalBytes,
      filesDone: 0,
      bytesDone: 0,
      batchesDone: 0,
      batchesTotal: 0,
      retries: 0,
      filesKept: 0,
      bytesKept: 0,
    };
    const stages: { target: PassTarget; stage: MoveStage }[] = [];
    opts.started(prog);
    for (const t of targets) {
      const again = reuse.get(t) === true;
      if (again) {
        renameSync(t.stageDir, t.prevStageDir);
        renameSync(t.ledgerFile, t.prevLedgerFile);
      } else {
        rmSync(t.ledgerFile, { force: true });
        removeMoveTree(t.stageDir);
      }
      const stage = createMoveStage(t.stageDir);
      stages.push({ target: t, stage });
      try {
        const batches = await pullBatches(
          pair,
          manifestId,
          t,
          stage,
          signal,
          gen,
          {
            live: opts.live,
            prev: again
              ? { root: t.prevStageDir, ledger: t.prevLedgerFile }
              : null,
            prog,
          },
        );
        // Something else still wrote there. One time only: a log that never
        // rests must not keep the move here. After a live pass, the lock's
        // pass fetches these files.
        if (!opts.live) {
          // Not in the progress: these files count already.
          const uncounted = { ...prog };
          await pullBatches(pair, manifestId, t, stage, signal, gen, {
            live: false,
            prev: null,
            prog: uncounted,
            againFrom: batches,
          });
          prog.retries = uncounted.retries;
        }
      } finally {
        // What the batches wrote stays usable for the next pass, also after
        // a failure or a stop; never after a cancel (its folder is gone).
        if (gen === generation())
          try {
            await stage.writeLedger(
              manifestEntries(t.manifestFile),
              t.ledgerFile,
            );
          } catch (err) {
            console.error(
              "[move-in] could not write the ledger:",
              errMessage(err),
            );
            rmSync(t.ledgerFile, { force: true });
          }
        removeMoveTree(t.prevStageDir);
        rmSync(t.prevLedgerFile, { force: true });
      }
    }
    return { stages, prog };
  };

  /** Pass 1 over the manifest, and the batches it plans; or, with
   *  `againFrom`, the second fetch of the files that did not come as listed.
   *  Returns the next batch number. */
  const pullBatches = async (
    pair: MoveInPairing,
    manifestId: string,
    t: PassTarget,
    stage: MoveStage,
    signal: AbortSignal,
    gen: number,
    opts: {
      /** The live pass asks for no SQLite file. */
      live: boolean;
      prev: { root: string; ledger: string } | null;
      prog: MoveInProgress;
      /** The first batch number of the second fetch. */
      againFrom?: number;
    },
  ): Promise<number> => {
    const again = opts.againFrom !== undefined;
    const { batchBytes, batchItemsJsonBytes, concurrency } = deps.limits;
    let n = opts.againFrom ?? 0;
    let active = 0;
    let firstError: unknown = null;
    const slots: (() => void)[] = [];
    const running = new Set<Promise<void>>();

    const launch = async (batch: MoveStageBatch) => {
      while (active >= concurrency && firstError === null)
        await new Promise<void>((r) => slots.push(r));
      if (firstError !== null) return;
      active++;
      const p = runBatch(pair, manifestId, t, stage, batch, signal, opts.prog)
        .catch((err) => {
          if (firstError === null) firstError = err;
        })
        .finally(() => {
          active--;
          running.delete(p);
          slots.shift()?.();
        });
      running.add(p);
    };

    let items: MoveStageItem[] = [];
    let bytes = 0;
    let json = 2;
    const flush = async () => {
      if (items.length === 0) return;
      const batch: MoveStageBatch = {
        n: n++,
        items,
        ...(again ? { again: true as const } : {}),
      };
      items = [];
      bytes = 0;
      json = 2;
      opts.prog.batchesTotal++;
      await launch(batch);
    };
    const itemJson = (i: { path: string; offset?: number; length?: number }) =>
      JSON.stringify(i).length + 1;

    const prevJoin = opts.prev ? ledgerJoin(opts.prev.ledger) : null;
    try {
      for await (const e of manifestEntries(t.manifestFile)) {
        if (gen !== generation()) break;
        // A failed or stopped pass still carries what the last pass copied,
        // so the next one does not fetch it again: the walk goes on with no
        // batch, making folders and keeping files.
        const ended = firstError !== null || signal.aborted;
        if (ended && !prevJoin) break;
        if (e.t === "f" && prevJoin && opts.prev) {
          const row = await prevJoin(e.p);
          if (
            row &&
            keepable(t, e, row) &&
            stage.keep(e, opts.prev.root, row)
          ) {
            opts.prog.filesKept = (opts.prog.filesKept ?? 0) + 1;
            opts.prog.bytesKept = (opts.prog.bytesKept ?? 0) + e.s;
            continue;
          }
        }
        if (ended) {
          if (e.t !== "d") continue;
          try {
            stage.prepare(e);
          } catch {
            break; // The pass's own error stands.
          }
          continue;
        }
        if (again) {
          if (!stage.notAsListed(e)) continue;
        } else stage.prepare(e);
        if (e.t !== "f") continue;
        // The running office takes no snapshot: the final pass fetches every
        // SQLite file.
        if (opts.live && e.q === 1) continue;
        if (!again && e.q !== 1 && e.s > batchBytes) {
          // A big file: one range per batch. The second fetch reads it whole:
          // a write between two ranges would tear it again.
          await flush();
          for (let offset = 0; offset < e.s; offset += batchBytes) {
            items = [
              {
                path: e.p,
                offset,
                length: Math.min(batchBytes, e.s - offset),
                entry: e,
              },
            ];
            await flush();
            if (firstError !== null) break;
          }
          continue;
        }
        const size = itemJson({ path: e.p });
        if (
          items.length > 0 &&
          (bytes + e.s > batchBytes || json + size > batchItemsJsonBytes)
        )
          await flush();
        items.push({ path: e.p, entry: e });
        bytes += e.s;
        json += size;
      }
      if (firstError === null) await flush();
    } catch (err) {
      // A manifest the stage refuses: the batches in flight end first.
      if (firstError === null) firstError = err;
    }
    while (running.size > 0) await Promise.all([...running]);
    if (gen !== generation() || (signal.aborted && firstError === null))
      throw new MoveInFail("cancelled", "Cancelled.");
    if (firstError instanceof MoveStageError)
      throw new MoveInFail("manifest_refused", firstError.message, true);
    if (firstError !== null) throw asFail(firstError);
    return n;
  };

  /** One batch, run again on a failure up to batchAttempts. */
  const runBatch = async (
    pair: MoveInPairing,
    manifestId: string,
    t: PassTarget,
    stage: MoveStage,
    batch: MoveStageBatch,
    signal: AbortSignal,
    progress: MoveInProgress,
  ): Promise<void> => {
    const items = batch.items.map((i) => ({
      path: i.path,
      ...(i.offset !== undefined ? { offset: i.offset } : {}),
      ...(i.length !== undefined ? { length: i.length } : {}),
    }));
    const ctx: MoveSealContext = {
      route: "batch",
      manifestId,
      batch: batch.n,
      itemsHash: moveItemsHash(items),
      ...whichOf(t),
    };
    let last: unknown = null;
    for (let attempt = 1; attempt <= deps.limits.batchAttempts; attempt++) {
      if (signal.aborted) throw new MoveInFail("cancelled", "Cancelled.");
      try {
        const plain = await requestSealed(
          pair,
          "POST",
          "/api/move/batch",
          {
            manifestId,
            batch: batch.n,
            items,
            ...whichOf(t),
          },
          ctx,
          signal,
        );
        const results = await stage.writeBatch(batch, readMoveRecords(plain));
        progress.batchesDone++;
        for (const r of results)
          if (!("error" in r)) {
            progress.bytesDone += r.bytes;
            if ((r.offset ?? 0) === 0) progress.filesDone++;
          }
        return;
      } catch (err) {
        last = err;
        // A refusal of the session or the state does not get better.
        if (
          err instanceof MoveInFail &&
          (err.status === 401 || err.status === 409)
        )
          throw err;
        if (signal.aborted) throw err;
        progress.retries++;
        console.warn(
          `[move-in] batch ${batch.n} attempt ${attempt} failed:`,
          errMessage(err),
        );
      }
    }
    throw new MoveInFail(
      "batch_failed",
      `A part of the copy failed ${deps.limits.batchAttempts} times: ${errMessage(last)}`,
      true,
    );
  };

  return { runPass };
}
