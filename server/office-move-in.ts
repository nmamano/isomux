// The new office's side of an office move (task 78733adf, slice 2b; design:
// internal-docs/office-move-design.md "The new office"). An owner pastes the
// move code here; this office pairs with the old office, shows its
// preflight, locks it after the owner's yes, then pulls its home into the
// stage (office-move-stage.ts) and checks the copy. Slice 2b ends at
// `staged`: it does not send `done` (2c sends it, with the swap at boot).
//
// This file has the state, the jobs and the answers of the routes.
// office-move-in-client.ts asks the old office, office-move-in-places.ts says
// where each part lands here, and office-move-in-pass.ts copies.
//
// The state file (office-move-in-state.ts) keeps the old office's origin, the
// move session and the key. Nothing of them goes in a status answer. The pull
// job lives in this process only: a boot that finds a phase from `locking` on
// sets `failed` (interrupted).

import {
  dropMoveInOutside,
  type MoveInFolderFs,
} from "./office-move-outside.ts";
import {
  membersBlockedMessage,
  membersOfSummary,
  preflightMembers,
  type MemberHere,
  type MemberToMove,
} from "./office-move-members-in.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AuditActor } from "../shared/audit.ts";
import { errMessage } from "../shared/errors.ts";
import type {
  MoveInLive,
  MoveInPreflight,
  MoveInProgress,
  MoveInStartBlocker,
  MoveInStatus,
} from "../shared/office-move.ts";
import { MOVE_COPY_OUTDATED } from "../shared/office-move.ts";
import {
  MOVE_IN_STATE_FILE,
  moveStateRootRefusal,
  parseMoveCode,
  type MoveBoxInfo,
  type MoveOfficeUnit,
} from "./office-move.ts";
import { readCopyFacts } from "./office-copy-setup.ts";
import {
  checkMoveInFresh,
  type MoveInFreshInput,
} from "./office-move-fresh.ts";
import {
  checkMoveInSwap,
  MOVE_IN_ASIDE,
  MOVE_IN_SWAP_FILE,
  writeMoveInSwapFile,
  type MoveInSwapInputs,
  type MoveInSwapRefusal,
} from "./office-move-swap.ts";
import type { AgentUnit } from "./office-move-units.ts";
import { type MoveExcludedUnit } from "./office-move-pull.ts";
import {
  removeMoveTree,
  MOVE_IN_STAGE,
  type MoveStageCheck,
} from "./office-move-stage.ts";
import {
  answerFail,
  asBox,
  asFail,
  createOldOfficeClient,
  isObject,
  MoveInFail,
  withTimeout,
} from "./office-move-in-client.ts";
import {
  createMoveInPass,
  manifestEntries,
  outsideOfSummary,
} from "./office-move-in-pass.ts";
import {
  blockedMessage,
  createMoveInPlaces,
  preflightOutside,
  type PassTarget,
} from "./office-move-in-places.ts";
import {
  deleteMoveInFile,
  JOB_PHASES,
  lockedAtOf,
  lockRefused,
  oldOfficeLocked,
  ownWrite,
  pairingOf,
  readMoveInState,
  saveMoveInState,
  type MoveInManifestFacts,
  type MoveInMovedState,
  type MoveInPairing,
  type MoveInState,
} from "./office-move-in-state.ts";

export { MOVE_IN_STATE_FILE };
export { checkMoveInFresh, type MoveInFreshInput };
export type { MoveInLive, MoveInPreflight, MoveInProgress, MoveInStatus };
export type {
  MoveInManifestFacts,
  MoveInMovedState,
  MoveInPairing,
  MoveInState,
};

// ---- the job ----

export interface MoveInTiming {
  /** One request to the old office (headers and a JSON body). */
  requestMs: number;
  /** A sealed stream with no bytes for this long fails (the batch runs
   *  again). */
  idleMs: number;
  /** Between two status polls. */
  pollMs: number;
  /** The old office's restart into the MOVE-locked server. */
  restartWaitMs: number;
  /** The old office's preflight job. */
  preflightWaitMs: number;
  /** The old office's manifest walk. */
  manifestWaitMs: number;
}

export interface MoveInLimits {
  /** The most content one batch asks for. */
  batchBytes: number;
  /** The most JSON of a batch's item list (the old office reads 1 MB). */
  batchItemsJsonBytes: number;
  /** Batches at the same time. */
  concurrency: number;
  /** Runs of one batch, the first included. */
  batchAttempts: number;
  /** The most bytes of a JSON answer of the old office. */
  jsonMaxBytes: number;
}

export const MOVE_IN_TIMING: MoveInTiming = {
  requestMs: 30_000,
  idleMs: 120_000,
  pollMs: 2_000,
  restartWaitMs: 5 * 60_000,
  preflightWaitMs: 10 * 60_000,
  manifestWaitMs: 60 * 60_000,
};

export const MOVE_IN_LIMITS: MoveInLimits = {
  batchBytes: 64 * 1024 * 1024,
  batchItemsJsonBytes: 800 * 1024,
  concurrency: 3,
  batchAttempts: 3,
  jsonMaxBytes: 1024 * 1024,
};

export interface MoveInStatfs {
  bavail: number;
  bsize: number;
  ffree: number;
}

/** This box, as finish needs it. */
export interface MoveInBox {
  codeDir: string | null;
  backupDir: string | null;
  /** The office's own user unit, or null. */
  officeUnit: MoveOfficeUnit | null;
  /** The office unit's Restart= value, or null when it runs under no unit. */
  restartPolicy: string | null;
  /** The public origin, or null (finish then sends the request's origin). */
  publicOrigin: string | null;
  /** Whether the office listens on loopback only (absent: yes). */
  loopbackOnly?: boolean;
  /** Slice 5b: the office OS user, for checkMoveInFolder (gid: the primary
   *  group). Absent: the process's own (userInfo, getgid, the group's name
   *  from /etc/group). */
  osUser?: { uid: number; gid: number; user: string; group: string };
}

/** The job's own audit row (the routes audit start, lock, retry and
 *  cancel through the executor). */
export type MoveInAuditOperation = "office.moveInStaged";

export interface MoveInDeps {
  stateRoot: string;
  /** The office user's home (the stage is under it). */
  home: string;
  /** Every request to the old office. Production: globalThis.fetch. */
  fetch(url: string, init: RequestInit): Promise<Response>;
  /** This box, as the redeem sends it. */
  ours(): MoveBoxInfo;
  freshness(): MoveInFreshInput;
  statfs(path: string): MoveInStatfs;
  audit(operation: MoveInAuditOperation, actor: AuditActor): void;
  /** Slice 2c-1: this box, for the swap's inputs and finish's checks. */
  box(): MoveInBox;
  /** Restarts the office process (the office's own self-restart path). */
  requestRestart(): void;
  /** Slice 5b, a test seam: put in front of every outside folder's path on
   *  this office (the check, the stage, outside.json, the swap inputs). The
   *  status and the report keep the old office's paths. Production omits
   *  it. */
  outsideRoot?: string;
  /** Slice 5b: checkMoveInFolder's reads. Default: node:fs. */
  folderFs?: MoveInFolderFs;
  /** Slice 5b: the device of a path, for the free-space check by device
   *  (statfs runs once per device, on its first path; the home first). For
   *  a folder not made yet, its deepest existing ancestor. Default:
   *  lstat(path).dev. */
  deviceOf?(path: string): number;
  /** Slice 5c-2: each member of the old office's preflight, checked on this
   *  box (office-move-members-in.ts memberHomesHere), at the status in
   *  `confirm`, at the lock and at each pass. Also gives the report's
   *  enable command. Default: memberHomesHere with this box's reads. */
  membersHere?(members: MemberToMove[]): MemberHere[];
  /** Slice 5c-2: the enable command for a member here, for the report;
   *  null when this office cannot name it. */
  enableCommand?(userId: string): string | null;
  now(): Date;
  timing: MoveInTiming;
  limits: MoveInLimits;
}

/** A route's answer. */
export type MoveInAnswer =
  | { ok: true; status: 200 | 202; body: unknown }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      extra?: Record<string, unknown>;
    };

export interface MoveIn {
  /** POST /api/office/move-in {code}: freshness, the redeem, the preflight.
   *  One move-in at a time (a synchronous guard). */
  start(input: { code: string; by: AuditActor }): Promise<MoveInAnswer>;
  /** GET /api/office/move-in. */
  status(): MoveInStatus;
  /** POST /api/office/move-in/preflight: phase `confirm` only. */
  rerunPreflight(input: { by: AuditActor }): Promise<MoveInAnswer>;
  /** POST /api/office/move-in/lock {preflightId}: the owner's yes. */
  lock(input: { preflightId: string; by: AuditActor }): Promise<MoveInAnswer>;
  /** POST /api/office/move-in/live (slice 4): the live pass again, in
   *  `confirm` with no live pass running. It keeps what the last pass
   *  copied whole. */
  copyLive(input: { by: AuditActor }): Promise<MoveInAnswer>;
  /** POST /api/office/move-in/pull: a retryable `failed`, or a ready copy with
   *  the error MOVE_COPY_OUTDATED. */
  retryPull(input: { by: AuditActor }): Promise<MoveInAnswer>;
  /** POST /api/office/move-in/finish {acceptMissing?} (owner browser
   *  session), slice 2c-1: `staged`, or `incomplete` with acceptMissing.
   *  The dry run, then `done`, then swap.json, then a restart. 202. */
  finish(input: {
    acceptMissing: boolean;
    by: AuditActor;
    /** The origin of the owner's request. */
    requestOrigin: string;
  }): Promise<MoveInAnswer>;
  /** DELETE /api/office/move-in: the state file and the stage. In `moved`:
   *  the report and the move-in folder (the fresh office set aside). */
  cancel(input: { by: AuditActor }): Promise<MoveInAnswer>;
  /** At boot: a phase from `locking` on with no job -> `failed`
   *  (interrupted, retryable). */
  recoverAtBoot(): void;
  /** The office is locked: the jobs end, and from here no write of the state
   *  file and no `done`. A finish whose `done` is out already still writes
   *  swap.json, when the copy is there. */
  endForLock(): void;
  /** Resolves when no job runs (tests). */
  settled(): Promise<void>;
}

// ---- the move-in ----

const STATE_ROOT_REFUSAL_MESSAGE =
  "This office's data folder is not a real folder inside the office user's home.";

export function createMoveIn(deps: MoveInDeps): MoveIn {
  const stateFile = join(deps.stateRoot, MOVE_IN_STATE_FILE);
  const places = createMoveInPlaces(deps);
  const {
    moveInDir,
    localOf,
    outsideTarget,
    membersHere,
    enableCommand,
    checkFolder,
  } = places;
  const swapFile = join(moveInDir, MOVE_IN_SWAP_FILE);

  /** A finish runs (from its first line): a cancel waits for its end. */
  let finishRunning = false;
  /** Phase `moved` (slice 2c-1): terminal, in the same state file. */
  let moved: MoveInMovedState | null = null;
  let state: MoveInState | null = null;
  const loadState = () => {
    ({ state, moved } = readMoveInState(stateFile));
  };
  loadState();
  /** The redeem in flight (in memory only). */
  let pairing: { oldOrigin: string } | null = null;
  /** Set before the first await of a start or a lock (D9). */
  let busy = false;
  let progress: MoveInProgress | null = null;
  let job: Promise<void> | null = null;
  let jobAbort: AbortController | null = null;
  /** Slice 4: the live pass, in its own slot (a preflight again may run
   *  next to it). */
  let liveJob: Promise<void> | null = null;
  let liveAbort: AbortController | null = null;
  /** The lock stops the live pass: it ends `stopped`, not `failed`. */
  let liveStopping = false;
  let liveProgress: MoveInProgress | null = null;
  /** The office is locked (endForLock): memory reaches the disk no more. */
  let endedByLock = false;
  const lockedFail = () =>
    new MoveInFail("office_locked", "This office is locked.", false, 409);
  /** A cancel bumps it; a job of an older generation writes nothing. */
  let generation = 0;

  /** The file first: a write that fails leaves the move as it was. */
  const writeState = (next: MoveInState) => {
    if (endedByLock) throw lockedFail();
    saveMoveInState(stateFile, next);
    state = next;
  };

  /** For a state that ends a step: memory takes it also when the file does
   *  not, because no job is left to leave the phase before it. The file then
   *  holds that phase, which a boot recovers from. */
  const landState = (next: MoveInState) => {
    state = next;
    if (endedByLock) return;
    try {
      saveMoveInState(stateFile, next);
    } catch (err) {
      console.error(
        `[move-in] could not record the phase ${next.phase}:`,
        errMessage(err),
      );
    }
  };

  /** The live pass of the state now (phases preflight and confirm only). */
  const currentLive = (): MoveInLive | undefined =>
    state && (state.phase === "preflight" || state.phase === "confirm")
      ? state.live
      : undefined;

  /** C6: the one writer of `preflight` and `confirm`: `live` comes from the
   *  state now, never from a snapshot taken before an await. */
  const writePre = (
    next:
      | Extract<MoveInState, { phase: "preflight" }>
      | Extract<MoveInState, { phase: "confirm" }>,
  ) => {
    const { live: _ignored, ...rest } = next;
    const live = currentLive();
    writeState(live ? { ...rest, live } : rest);
  };

  /** C6: the one writer of `live`. Written only in preflight and confirm,
   *  and only for the current generation. Lands: the pass goes on or ends
   *  whatever the disk says. */
  const writeLive = (gen: number, live: MoveInLive) => {
    if (gen !== generation || !state) return;
    if (state.phase !== "preflight" && state.phase !== "confirm") return;
    landState({ ...state, live });
  };

  const {
    requestJson,
    requestSealed,
    poll,
    startPreflight,
    waitForLockedOffice,
    oldStateAfterDone,
  } = createOldOfficeClient(deps);
  const { runPass } = createMoveInPass({
    deps,
    places,
    requestSealed,
    generation: () => generation,
  });

  // ---- jobs ----

  const runJob = (
    fn: (signal: AbortSignal, gen: number) => Promise<void>,
  ): void => {
    const ctl = new AbortController();
    const gen = generation;
    jobAbort = ctl;
    const p = (async () => {
      try {
        await fn(ctl.signal, gen);
      } catch (err) {
        if (gen === generation) fail(err);
        else if (!(err instanceof MoveInFail && err.code === "cancelled"))
          console.error(
            "[move-in] a cancelled job ended with:",
            errMessage(err),
          );
      }
    })()
      .catch((err) => {
        console.error("[move-in] the job failed:", errMessage(err));
      })
      .finally(() => {
        if (job === p) {
          job = null;
          jobAbort = null;
          progress = null;
        }
      });
    job = p;
  };

  /** `pair` as `failed`, and why. */
  const landFailed = (
    pair: MoveInPairing,
    f: MoveInFail,
    lockedAt: number | null,
    retryable: boolean,
  ) =>
    landState({
      phase: "failed",
      ...pair,
      lockedAt,
      error: { code: f.code, message: f.message },
      retryable,
      failedAt: deps.now().getTime(),
    });

  /** The current state as `failed`. */
  const fail = (err: unknown) => {
    if (!state) return;
    const f = asFail(err);
    console.error(
      `[move-in] failed in ${state.phase}: ${f.code}: ${f.message}`,
    );
    // The live pass stops with the move-in it belongs to.
    liveAbort?.abort();
    landFailed(
      pairingOf(state),
      f,
      lockedAtOf(state),
      f.retryable ??
        (state.kind === "copy"
          ? // A copy pulls again until the old office ends the pairing.
            f.status !== 401
          : oldOfficeLocked(state) !== false || state.phase === "waiting"),
    );
  };

  /** Writes `next` only for a job of the current generation. */
  const setFor = (gen: number, next: MoveInState) => {
    if (gen !== generation)
      throw new MoveInFail("cancelled", "The move-in was cancelled.");
    if (next.phase === "preflight" || next.phase === "confirm") writePre(next);
    else writeState(next);
  };

  /** The old office's preflight: start it, then poll it to `confirm`. */
  const preflightJob = (pair: MoveInPairing, preflightId: string) =>
    runJob(async (signal, gen) => {
      const result = await poll(
        pair,
        `/api/move/preflight/${encodeURIComponent(preflightId)}`,
        deps.timing.preflightWaitMs,
        "preflight",
        signal,
        (b) => (b.state === "ready" && isObject(b.result) ? b.result : null),
      );
      setFor(gen, {
        phase: "confirm",
        ...pair,
        preflightId,
        preflight: result,
      });
      // Slice 4: the live pass starts at the first confirm of a pairing.
      if (!currentLive() && !liveJob) startLive(pair);
    });

  /** Slice 4: the live pass, while the old office still runs. Ends
   *  `ready` (then the preflight again, N3, so the Lock works at once with a
   *  fresh preflight), `stopped` (the lock), `unsupported` (an old office of
   *  an older release) or `failed`. */
  const startLive = (pair: MoveInPairing) => {
    const ctl = new AbortController();
    const gen = generation;
    liveAbort = ctl;
    liveStopping = false;
    const startedAt = deps.now().getTime();
    let manifestId: string | undefined;
    // Slice 5b: the folders of the preflight the owner sees now.
    const startChecked =
      state?.phase === "confirm" ? preflightOutside(state.preflight).move : [];
    const liveChecked = () =>
      state?.phase === "confirm"
        ? preflightOutside(state.preflight).move
        : startChecked;
    // Slice 5c-2: the members of the same preflight.
    const startMembers =
      state?.phase === "confirm" ? preflightMembers(state.preflight) : [];
    const liveMembers = () =>
      state?.phase === "confirm"
        ? preflightMembers(state.preflight)
        : startMembers;
    const set = (live: Omit<MoveInLive, "startedAt">) =>
      writeLive(gen, {
        ...live,
        startedAt,
        ...(manifestId ? { manifestId } : {}),
      });
    const p = (async () => {
      set({ phase: "manifest" });
      try {
        const started = await requestJson(
          pair.oldOrigin,
          "POST",
          "/api/move/manifest",
          { session: pair.session, signal: ctl.signal },
        );
        if (started.status === 404) {
          set({ phase: "unsupported", finishedAt: deps.now().getTime() });
          return;
        }
        if (
          started.status !== 202 ||
          !isObject(started.body) ||
          typeof started.body.id !== "string"
        )
          throw answerFail(started.status, started.body);
        manifestId = started.body.id;
        set({ phase: "manifest" });
        const summary = await poll(
          pair,
          `/api/move/manifest/${encodeURIComponent(manifestId)}`,
          deps.timing.manifestWaitMs,
          "manifest",
          ctl.signal,
          (b) => (b.state === "ready" ? b : null),
        );
        await runPass(pair, manifestId, summary, {
          live: true,
          checked: liveChecked(),
          checkedMembers: liveMembers(),
          signal: ctl.signal,
          gen,
          started: (prog) => {
            liveProgress = prog;
            set({ phase: "copying" });
          },
        });
        const ready = {
          phase: "ready" as const,
          finishedAt: deps.now().getTime(),
        };
        // N3: a fresh preflight, unless one runs or the owner already acts.
        if (gen === generation && !job && !busy && state?.phase === "confirm") {
          try {
            const preflightId = await startPreflight(pair, ctl.signal);
            if (
              gen === generation &&
              !job &&
              !busy &&
              state?.phase === "confirm"
            ) {
              set(ready);
              setFor(gen, { phase: "preflight", ...pair, preflightId });
              preflightJob(pair, preflightId);
              return;
            }
          } catch (err) {
            console.warn(
              "[move-in] the preflight after the live pass failed:",
              errMessage(err),
            );
          }
        }
        set(ready);
      } catch (err) {
        if (gen !== generation) return;
        const finishedAt = deps.now().getTime();
        if (liveStopping) set({ phase: "stopped", finishedAt });
        else {
          const f = asFail(err);
          console.error(
            `[move-in] the live pass failed: ${f.code}: ${f.message}`,
          );
          set({
            phase: "failed",
            finishedAt,
            error: { code: f.code, message: f.message },
          });
        }
      }
    })()
      .catch((err) => {
        console.error("[move-in] the live pass failed:", errMessage(err));
      })
      .finally(() => {
        if (liveJob === p) {
          liveJob = null;
          liveAbort = null;
          liveProgress = null;
        }
      });
    liveJob = p;
  };

  /** From the lock's answer to `staged` (or `incomplete`). */
  const pullJob = (pair: MoveInPairing, lockedAt: number | null) =>
    runJob((signal, gen) => pull(pair, lockedAt, signal, gen));

  const pull = async (
    pair: MoveInPairing,
    lockedAt: number | null,
    signal: AbortSignal,
    gen: number,
  ): Promise<void> => {
    if (gen !== generation)
      throw new MoveInFail("cancelled", "The move-in was cancelled.");
    // Lands: the old office may just have said that it is locked, and the
    // file already holds `locking` or `waiting`.
    landState({ phase: "waiting", ...pair, lockedAt });
    if (pair.kind !== "copy") await waitForLockedOffice(pair, signal);

    // The manifest.
    const started = await requestJson(
      pair.oldOrigin,
      "POST",
      "/api/move/manifest",
      {
        session: pair.session,
        signal,
      },
    );
    if (
      started.status !== 202 ||
      !isObject(started.body) ||
      typeof started.body.id !== "string"
    )
      throw answerFail(started.status, started.body);
    const manifestId = started.body.id;
    setFor(gen, { phase: "manifest", ...pair, lockedAt, manifestId });
    const summary = await poll(
      pair,
      `/api/move/manifest/${encodeURIComponent(manifestId)}`,
      deps.timing.manifestWaitMs,
      "manifest",
      signal,
      (b) => (b.state === "ready" ? b : null),
    );
    // Slice 2c-1: the swap and the report keep these.
    const manifestFacts: MoveInManifestFacts = {
      excluded: Array.isArray(summary.excluded)
        ? summary.excluded.filter(
            (u): u is MoveExcludedUnit =>
              isObject(u) &&
              typeof u.unit === "string" &&
              typeof u.entries === "number" &&
              typeof u.bytes === "number",
          )
        : [],
      secretCount:
        typeof summary.secretCount === "number" ? summary.secretCount : 0,
      units: Array.isArray(summary.units)
        ? summary.units.filter(
            (u): u is AgentUnit => isObject(u) && typeof u.name === "string",
          )
        : [],
      // Slice 5b: at this box's path, for the swap.
      outside: outsideOfSummary(summary).map((f) => ({
        path: localOf(f.path),
        mode: f.mode,
        mtime: f.mtime,
      })),
      // Slice 5c-2: with the names the owner saw.
      ...(membersOfSummary(summary).length > 0
        ? {
            members: membersOfSummary(summary).map((m) => ({
              userId: m.userId,
              name:
                (pair.members ?? []).find((c) => c.userId === m.userId)?.name ??
                m.userId,
              osUser: m.osUser,
              home: m.home,
            })),
          }
        : {}),
      ...(pair.kind === "copy" ? { copy: readCopyFacts(summary.copy) } : {}),
    };
    const unreadable = Array.isArray(summary.unreadable)
      ? summary.unreadable.filter((p): p is string => typeof p === "string")
      : [];

    const { stages, prog } = await runPass(pair, manifestId, summary, {
      live: false,
      checked: pair.outside?.move ?? [],
      checkedMembers: pair.members ?? [],
      signal,
      gen,
      started: (prog) => {
        progress = prog;
        setFor(gen, {
          phase: "pulling",
          ...pair,
          lockedAt,
          manifestId,
          progress: { ...prog },
        });
      },
    });

    setFor(gen, {
      phase: "checking",
      ...pair,
      lockedAt,
      manifestId,
      progress: { ...prog },
    });
    const result: MoveStageCheck = {
      complete: true,
      files: 0,
      bytes: 0,
      missing: [],
      changed: [],
    };
    // Slice 5b: a folder outside the home names its paths absolute, as on
    // the old office.
    const shown = (t: PassTarget, p: string) =>
      t.oldPath === null ? p : join(t.oldPath, p);
    for (const { target, stage } of stages) {
      await stage.finish(manifestEntries(target.manifestFile));
      const r = await stage.check(manifestEntries(target.manifestFile));
      result.files += r.files;
      result.bytes += r.bytes;
      for (const m of r.missing)
        result.missing.push({ ...m, path: shown(target, m.path) });
      for (const c of r.changed) result.changed.push(shown(target, c));
    }
    for (const p of unreadable)
      result.missing.push({
        path: p,
        reason: "The old office could not read it.",
      });
    for (const m of membersOfSummary(summary))
      for (const p of Array.isArray(m.unreadable) ? m.unreadable : [])
        if (typeof p === "string")
          result.missing.push({
            path: join(m.home, p),
            reason: "Their runner on the old office could not read it.",
          });
    outsideOfSummary(summary).forEach((f, i) => {
      const t = outsideTarget(f, i);
      const list = Array.isArray(f.unreadable) ? f.unreadable : [];
      for (const p of list)
        if (typeof p === "string")
          result.missing.push({
            path: shown(t, p),
            reason: "The old office could not read it.",
          });
    });
    result.complete =
      result.missing.length === 0 && result.changed.length === 0;
    if (result.complete) {
      setFor(gen, {
        phase: "staged",
        ...pair,
        lockedAt,
        manifestId,
        stagedAt: deps.now().getTime(),
        result,
        manifest: manifestFacts,
      });
      try {
        deps.audit("office.moveInStaged", pair.by);
      } catch (err) {
        console.error(
          "[move-in] could not write the audit row:",
          errMessage(err),
        );
      }
    } else {
      setFor(gen, {
        phase: "incomplete",
        ...pair,
        lockedAt,
        manifestId,
        result,
        manifest: manifestFacts,
      });
    }
  };

  // ---- answers ----

  const okStatus = (status: 200 | 202): MoveInAnswer => ({
    ok: true,
    status,
    body: api.status(),
  });

  const refuse = (
    status: number,
    code: string,
    message: string,
    extra?: Record<string, unknown>,
  ): MoveInAnswer => ({
    ok: false,
    status,
    code,
    message,
    ...(extra ? { extra } : {}),
  });

  const fromFail = (err: unknown): MoveInAnswer => {
    const f = asFail(err);
    return refuse(f.status, f.code, f.message, f.extra);
  };

  const notFresh = (): MoveInAnswer | null => {
    const fresh = checkMoveInFresh(deps.freshness());
    return fresh.fresh
      ? null
      : refuse(
          409,
          "office_not_fresh",
          "This office already has members, agents, apps or tasks of its own. A move goes only into a new office.",
          { reasons: fresh.reasons },
        );
  };

  const movedRefusal = () =>
    refuse(409, "move_in_done", "The move into this office is done.");

  const restartRefusal = (): MoveInAnswer | null => {
    const policy = deps.box().restartPolicy;
    return policy === "always"
      ? null
      : refuse(
          409,
          "restart_policy",
          "This office's service does not restart by itself (it needs Restart=always), so it cannot take a move.",
          { restart: policy },
        );
  };

  /** Why this office cannot take a move in now: the start's refusals before
   *  the redeem, in its order. The status in phase none shows the same answer
   *  (slice 2c-2), so the owner learns it before minting a code. */
  const startBlocker = (): MoveInStartBlocker | null => {
    const answer = notFresh() ?? restartRefusal();
    if (answer && !answer.ok)
      return {
        code: answer.code,
        message: answer.message,
        ...(answer.extra ? { extra: answer.extra } : {}),
      };
    const ours = deps.ours();
    const rootRefusal = moveStateRootRefusal(ours);
    return rootRefusal
      ? {
          code: rootRefusal,
          message: STATE_ROOT_REFUSAL_MESSAGE,
          extra: { ours },
        }
      : null;
  };

  const swapRefusalMessage = (r: MoveInSwapRefusal): string => {
    switch (r.code) {
      case "home_too_big":
        return `This office's home has more than ${r.entries} entries. A move goes only into a new office.`;
      case "home_has_mounts":
        return `These folders are on another disk than the home, so the move cannot replace them: ${r.paths.join(", ")}.`;
      case "account_clash":
        return "A member of the old office has the same id as this office's owner.";
      case "swap_unreadable":
        return `The move cannot read this machine's files: ${r.message}`;
      case "outside_folder_not_empty":
        return `${r.path} holds files that are not the move's copy. Move them away, then finish again.`;
    }
  };

  const api: MoveIn = {
    async start({ code, by }) {
      if (moved) return movedRefusal();
      if (busy || job || liveJob || pairing)
        return refuse(
          409,
          "move_in_running",
          "A move into this office is already running.",
        );
      if (state && !(state.phase === "failed" && !state.retryable))
        return refuse(
          409,
          "move_in_running",
          "A move into this office is already running.",
        );
      busy = true;
      try {
        const parsed = parseMoveCode(code);
        let origin: string | null = null;
        try {
          const u = parsed ? new URL(parsed.origin) : null;
          if (u && (u.protocol === "https:" || u.protocol === "http:"))
            origin = u.origin;
        } catch {
          origin = null;
        }
        if (!parsed || !origin)
          return refuse(400, "move_code_malformed", "This is not a move code.");
        // Freshness, the restart policy (the swap needs a restart) and the
        // state root, before the old office is asked anything.
        const blocker = startBlocker();
        if (blocker)
          return refuse(409, blocker.code, blocker.message, blocker.extra);
        const ours = deps.ours();
        pairing = { oldOrigin: origin };
        // A cancel while a request is in flight wins: nothing is written.
        const gen = generation;
        const cancelled = () =>
          refuse(409, "cancelled", "The move-in was cancelled.");
        const r = await requestJson(origin, "POST", "/api/move/redeem", {
          body: { token: parsed.token, newBox: ours },
        });
        if (generation !== gen) return cancelled();
        if (r.status !== 200) return fromFail(answerFail(r.status, r.body));
        const b = isObject(r.body) ? r.body : {};
        const office = asBox(b.office);
        if (
          typeof b.session !== "string" ||
          typeof b.sessionExpiresAt !== "number"
        )
          return refuse(
            502,
            "old_office_answer",
            "The old office's answer does not parse.",
          );
        if (!office)
          return refuse(
            409,
            "old_office_outdated",
            "The old office runs an older Isomux. Update the old office, then make a new move code.",
          );
        if (office.stateRoot !== ours.stateRoot)
          return refuse(
            409,
            "state_root_differs",
            "The office's data folder is in another place on the two machines.",
            // As in the old office's own refusal: ours is the old office.
            { ours: office, theirs: ours },
          );
        const pair: MoveInPairing = {
          ...(b.kind === "copy" ? { kind: b.kind } : {}),
          oldOrigin: origin,
          session: b.session,
          sessionExpiresAt: b.sessionExpiresAt,
          key: parsed.key,
          pairedAt: deps.now().getTime(),
          by,
          office,
        };
        try {
          // The old office of a copy stays open: nothing to check or lock.
          if (pair.kind === "copy") {
            writeState({ phase: "waiting", ...pair, lockedAt: null });
            pullJob(pair, null);
            return okStatus(202);
          }
          const preflightId = await startPreflight(pair, null);
          if (generation !== gen) return cancelled();
          writePre({ phase: "preflight", ...pair, preflightId });
          preflightJob(pair, preflightId);
          return okStatus(202);
        } catch (err) {
          if (generation !== gen) return cancelled();
          // The code is used: the pairing stays, for Try again.
          landFailed(pair, asFail(err), null, true);
          return fromFail(err);
        }
      } catch (err) {
        return fromFail(err);
      } finally {
        pairing = null;
        busy = false;
      }
    },

    status() {
      if (moved)
        return {
          phase: "moved",
          oldOrigin: moved.oldOrigin,
          office: moved.office,
          report: moved.report,
          // The folder the delete removes, so the owner can look first.
          asidePath: join(moveInDir, MOVE_IN_ASIDE),
        };
      if (pairing) return { phase: "pairing", oldOrigin: pairing.oldOrigin };
      const s = state;
      if (!s) return { phase: "none", blocker: startBlocker() };
      const out: MoveInStatus = {
        phase: s.phase,
        oldOrigin: s.oldOrigin,
        office: s.office,
        oldOfficeLocked: oldOfficeLocked(s),
        ...(s.kind ? { kind: s.kind } : {}),
      };
      if ("preflightId" in s) out.preflightId = s.preflightId;
      if (s.phase === "confirm") {
        out.preflight = s.preflight;
        // Slice 5b: checked at each request (a few reads).
        const folders = preflightOutside(s.preflight).move;
        if (folders.length > 0)
          out.outsideChecks = folders.map((f) => checkFolder(f.path, f.mode));
        // Slice 5c-2: the same for the members' homes.
        const members = preflightMembers(s.preflight);
        if (members.length > 0) out.membersHere = membersHere(members);
      }
      if ((s.phase === "preflight" || s.phase === "confirm") && s.live)
        out.live =
          s.live.phase === "copying" && liveProgress
            ? { ...s.live, progress: { ...liveProgress } }
            : s.live;
      if ("lockedAt" in s) out.lockedAt = s.lockedAt;
      if (s.phase === "pulling" || s.phase === "checking")
        out.progress = progress ? { ...progress } : s.progress;
      if (s.phase === "staged" || s.phase === "incomplete") {
        out.result = s.result;
        if (s.error) out.error = s.error;
      }
      if (s.phase === "failed") {
        out.error = s.error;
        out.retryable = s.retryable;
        // Slice 5b-2: the folders the lock kept, checked at each request, so
        // the owner sees what to fix before Try again.
        const folders = s.outside?.move ?? [];
        if (s.error.code === "outside_folders_blocked" && folders.length > 0)
          out.outsideChecks = folders.map((f) => checkFolder(f.path, f.mode));
        const members = s.members ?? [];
        if (s.error.code === "member_homes_blocked" && members.length > 0)
          out.membersHere = membersHere(members);
      }
      return out;
    },

    async rerunPreflight() {
      if (busy || job || !state || state.phase !== "confirm")
        return refuse(
          409,
          "not_confirming",
          "The move is not waiting for the owner's yes.",
        );
      busy = true;
      try {
        const pair = pairingOf(state);
        const gen = generation;
        const preflightId = await startPreflight(pair, null);
        // A cancel while the request was in flight wins.
        if (generation !== gen)
          return refuse(409, "cancelled", "The move-in was cancelled.");
        writePre({ phase: "preflight", ...pair, preflightId });
        preflightJob(pair, preflightId);
        return okStatus(202);
      } catch (err) {
        return fromFail(err);
      } finally {
        busy = false;
      }
    },

    async lock({ preflightId }) {
      if (busy || job || !state || state.phase !== "confirm")
        return refuse(
          409,
          "not_confirming",
          "The move is not waiting for the owner's yes.",
        );
      const notFreshAnswer = notFresh();
      if (notFreshAnswer) return notFreshAnswer;
      // C4: set before the first await; every other verb sees it.
      busy = true;
      const gen = generation;
      try {
        // Slice 4: the live pass stops first; what it copied whole stays.
        const running = liveJob;
        if (running) {
          liveStopping = true;
          liveAbort?.abort();
          await running;
          if (gen !== generation)
            return refuse(409, "cancelled", "The move-in was cancelled.");
        }
        // Read after the live pass ended: `live` is final, and no writer of
        // it runs until the refusal below writes it back.
        const before = state;
        if (!before || before.phase !== "confirm")
          return refuse(
            409,
            "not_confirming",
            "The move is not waiting for the owner's yes.",
          );
        // Slice 5b: every folder outside the home must land here.
        const agreed = preflightOutside(before.preflight);
        const checks = agreed.move.map((f) => checkFolder(f.path, f.mode));
        const blocked = checks.filter((c) => !c.ok);
        if (blocked.length > 0) {
          return refuse(
            409,
            "outside_folders_blocked",
            blockedMessage(blocked),
            {
              checks,
            },
          );
        }
        // Slice 5c-2: every member's home must land here.
        const agreedMembers = preflightMembers(before.preflight);
        const here = membersHere(agreedMembers);
        const blockedMembers = here.filter((m) => m.block !== null);
        if (blockedMembers.length > 0) {
          return refuse(
            409,
            "member_homes_blocked",
            membersBlockedMessage(blockedMembers),
            { members: here },
          );
        }
        const pair = {
          ...pairingOf(before),
          outside: agreed,
          ...(agreedMembers.length > 0 ? { members: agreedMembers } : {}),
        };
        writeState({ phase: "locking", ...pair, preflightId });
        const r = await requestJson(pair.oldOrigin, "POST", "/api/move/lock", {
          session: pair.session,
          body: { preflightId },
        }).catch((err) => asFail(err));
        if (gen !== generation)
          return refuse(409, "cancelled", "The move-in was cancelled.");
        if (r.status !== 202) {
          const f = r instanceof MoveInFail ? r : answerFail(r.status, r.body);
          if (f !== r && lockRefused(f)) {
            // Nothing locked; the owner sees why and may say yes again.
            landState(before);
            return fromFail(f);
          }
          // It may be locked: the pull again asks it.
          const code = f.code === `old_office_${f.status}` ? "" : `, ${f.code}`;
          const unknown = new MoveInFail(
            "lock_unknown",
            f === r
              ? f.message
              : `The old office gave no clear answer to the lock (${f.status}${code}).`,
            true,
          );
          fail(unknown);
          return fromFail(unknown);
        }
        pullJob(pair, deps.now().getTime());
        return okStatus(202);
      } catch (err) {
        return fromFail(err);
      } finally {
        busy = false;
      }
    },

    async finish({ acceptMissing, by, requestOrigin }) {
      if (moved) return movedRefusal();
      if (busy || job || liveJob || pairing)
        return refuse(
          409,
          "move_in_running",
          "A move into this office is already running.",
        );
      const s = state;
      if (!s || (s.phase !== "staged" && s.phase !== "incomplete"))
        return refuse(409, "not_staged", "The copy is not ready.");
      if (s.phase === "incomplete" && !acceptMissing)
        return refuse(
          409,
          "copy_incomplete",
          "Some files of the old office are missing in the copy, or changed while they were copied. Finish with acceptMissing: true to move anyway.",
          {
            missing: s.result.missing.length,
            changed: s.result.changed.length,
          },
        );
      busy = true;
      finishRunning = true;
      try {
        // Every refusal comes before `done`: after it, only writes fail.
        const restartAnswer = restartRefusal();
        if (restartAnswer) return restartAnswer;
        const notFreshAnswer = notFresh();
        if (notFreshAnswer) return notFreshAnswer;
        const box = deps.box();
        const pair = pairingOf(s);
        const finishedAt = deps.now().getTime();
        const inputs: MoveInSwapInputs = {
          version: 1,
          home: deps.home,
          stateRoot: deps.stateRoot,
          codeDir: box.codeDir,
          backupDir: box.backupDir,
          newOfficeUnit: box.officeUnit,
          // A copy holds no unit files.
          oldOfficeUnit: s.manifest.copy ? null : (s.office.officeUnit ?? null),
          ownerId: by.id,
          units: s.manifest.units,
          loopbackOnly: box.loopbackOnly !== false,
          report: {
            oldOrigin: pair.oldOrigin,
            office: pair.office,
            finishedAt,
            by,
            excluded: s.manifest.excluded,
            secretCount: s.manifest.secretCount,
            missing: s.phase === "incomplete" ? s.result.missing : [],
            changed: s.phase === "incomplete" ? s.result.changed : [],
            outsideMoved: (pair.outside?.move ?? []).map((f) => f.path),
            outsideLeft: pair.outside?.left ?? [],
            ...(s.manifest.copy
              ? {
                  copy: {
                    openCodeSkipped: s.manifest.copy.openCodeSkipped,
                    paused: null,
                  },
                }
              : {}),
            ...(s.manifest.members && s.manifest.members.length > 0
              ? {
                  members: s.manifest.members.map((m) => ({
                    userId: m.userId,
                    name: m.name,
                    osUser: m.osUser,
                    command: enableCommand(m.userId),
                  })),
                }
              : {}),
          },
          ...(s.manifest.outside && s.manifest.outside.length > 0
            ? { outside: s.manifest.outside }
            : {}),
          ...(s.manifest.members && s.manifest.members.length > 0
            ? {
                members: s.manifest.members.map((m) => ({
                  userId: m.userId,
                  home: m.home,
                })),
              }
            : {}),
          ...(s.manifest.copy
            ? { copy: { setup: s.manifest.copy.setup } }
            : {}),
        };
        const refusals = await checkMoveInSwap(inputs);
        if (refusals.length > 0)
          return refuse(
            409,
            refusals[0].code,
            swapRefusalMessage(refusals[0]),
            { refusals },
          );
        // No `done` after a lock: the old office stays as it is.
        if (endedByLock) throw lockedFail();
        const { error: _lastError, ...back } = s;
        // A finish that went back can have left it. With it, a boot swaps.
        deleteMoveInFile(swapFile);
        writeState({
          phase: "finishing",
          from: s.phase,
          ...pair,
          lockedAt: s.lockedAt,
          manifestId: s.manifestId,
          stagedAt: s.phase === "staged" ? s.stagedAt : null,
          result: s.result,
          manifest: s.manifest,
          acceptMissing,
        });
        let done = false;
        let outdated = false;
        try {
          const r = await requestJson(
            pair.oldOrigin,
            "POST",
            "/api/move/done",
            {
              session: pair.session,
              body: {
                manifestId: s.manifestId,
                newOrigin: box.publicOrigin ?? requestOrigin,
              },
            },
          );
          done = r.status === 200;
          outdated =
            answerFail(r.status, r.body).code === "manifest_not_served";
        } catch {
          // No answer: the old office's state says whether it got it.
        }
        // The whole copy is here, and the old office stays open whatever it
        // says: its pairing ends by itself.
        if (!done && pair.kind !== "copy") {
          const st = await oldStateAfterDone(pair);
          if (st === "moved") done = true;
          else if (st === "move" || st === null) {
            // The old office lost its record of this copy at a restart, and
            // its files can have changed since. Only this answer says so: a
            // pull after any other one can throw away the only copy.
            const error = outdated
              ? {
                  code: MOVE_COPY_OUTDATED,
                  message:
                    "The old office restarted after the copy, so the copy can be out of date. Copy again, then finish.",
                }
              : {
                  code: "done_failed",
                  message:
                    "The old office did not confirm the end of the move. Finish again.",
                };
            landState({ ...back, error });
            return refuse(outdated ? 409 : 502, error.code, error.message);
          } else {
            const ended = new MoveInFail(
              "old_office_state",
              st === "gone"
                ? "The old office no longer knows this move. Cancel here and start again with a new code."
                : `The old office is in the state "${st}". The move cannot end.`,
              false,
              409,
            );
            landFailed(pair, ended, s.lockedAt, false);
            return fromFail(ended);
          }
        }
        // The old office is MOVED: from here, only writes.
        if (endedByLock) {
          // A lock while `done` was out. swap.json keeps the copy for the
          // boot after the unlock, unless the lock removed the copy already.
          if (existsSync(join(moveInDir, MOVE_IN_STAGE)))
            ownWrite(() =>
              writeMoveInSwapFile(deps.home, { inputs, ops: null }),
            );
          throw lockedFail();
        }
        try {
          ownWrite(() => writeMoveInSwapFile(deps.home, { inputs, ops: null }));
          writeState({
            phase: "swapping",
            ...pair,
            lockedAt: s.lockedAt,
            manifestId: s.manifestId,
            finishedAt,
          });
        } catch (err) {
          // Back to the ready copy: finish again reads `moved` and goes on
          // here. swap.json goes first, so that no boot swaps before that.
          const f = asFail(err);
          try {
            deleteMoveInFile(swapFile);
          } catch (left) {
            console.error("[move-in] swap.json stays:", errMessage(left));
          }
          landState({ ...back, error: { code: f.code, message: f.message } });
          return fromFail(f);
        }
        deps.requestRestart();
        return okStatus(202);
      } catch (err) {
        return fromFail(err);
      } finally {
        busy = false;
        finishRunning = false;
      }
    },

    async copyLive() {
      if (busy || job || liveJob || !state || state.phase !== "confirm")
        return refuse(
          409,
          "not_confirming",
          "The move is not waiting for the owner's yes, or a copy runs.",
        );
      startLive(pairingOf(state));
      return okStatus(202);
    },

    async retryPull() {
      if (
        busy ||
        job ||
        liveJob ||
        !state ||
        !(state.phase === "failed"
          ? state.retryable
          : (state.phase === "staged" || state.phase === "incomplete") &&
            state.error?.code === MOVE_COPY_OUTDATED)
      )
        return refuse(
          409,
          "not_retryable",
          "There is no failed copy to run again.",
        );
      const pair = pairingOf(state);
      const lockedAt = lockedAtOf(state);
      busy = true;
      try {
        // Before the answer: the job asks the old office. Never only in
        // memory: a boot must not find a ready copy that a pass has changed.
        writeState({ phase: "waiting", ...pair, lockedAt });
        if (pair.kind === "copy") {
          pullJob(pair, null);
          return okStatus(202);
        }
        runJob(async (signal, gen) => {
          const r = await requestJson(
            pair.oldOrigin,
            "GET",
            "/api/move/status",
            {
              session: pair.session,
              signal,
            },
          );
          const st =
            r.status === 200 &&
            isObject(r.body) &&
            typeof r.body.state === "string"
              ? r.body.state
              : null;
          if (r.status !== 200 || st === null) {
            throw new MoveInFail(
              r.status === 401 ? "move_session_invalid" : "old_office_state",
              r.status === 401
                ? "The old office no longer knows this move. Cancel it here and start again with a new code."
                : `The old office answered ${r.status}.`,
              r.status !== 401,
            );
          }
          if (st === "paired") {
            // The lock never arrived: the owner says yes again.
            const preflightId = await startPreflight(pair, signal);
            setFor(gen, { phase: "preflight", ...pair, preflightId });
            const result = await poll(
              pair,
              `/api/move/preflight/${encodeURIComponent(preflightId)}`,
              deps.timing.preflightWaitMs,
              "preflight",
              signal,
              (b) =>
                b.state === "ready" && isObject(b.result) ? b.result : null,
            );
            setFor(gen, {
              phase: "confirm",
              ...pair,
              preflightId,
              preflight: result,
            });
            if (!currentLive() && !liveJob) startLive(pair);
            return;
          }
          if (st !== "move")
            throw new MoveInFail(
              "old_office_state",
              `The old office is in the state "${st}". The move cannot go on.`,
              false,
            );
          // Locked: the pull from the start.
          await pull(pair, lockedAt ?? deps.now().getTime(), signal, gen);
        });
        return okStatus(202);
      } catch (err) {
        return fromFail(err);
      } finally {
        busy = false;
      }
    },

    async cancel() {
      if (
        finishRunning ||
        state?.phase === "finishing" ||
        state?.phase === "swapping"
      )
        return refuse(
          409,
          "move_in_finishing",
          "The move is ending. Wait for the office to restart.",
        );
      const s = state;
      const wasMoved = moved !== null;
      // swap.json first: without the state file, a boot would still swap. A
      // failed delete refuses the cancel, with the move and its jobs as they
      // were; after both, the cancel is done.
      try {
        deleteMoveInFile(swapFile);
        deleteMoveInFile(stateFile);
      } catch (err) {
        return fromFail(err);
      }
      state = null;
      moved = null;
      generation++;
      jobAbort?.abort();
      liveAbort?.abort();
      for (const running of [job, liveJob])
        if (running)
          await withTimeout(running, deps.timing.requestMs, "the cancel").catch(
            () => {},
          );
      const removals: [string, () => void][] = [
        ["the move-in folder", () => removeMoveTree(moveInDir)],
      ];
      // Slice 5b (C5): every folder outside the home where this box staged.
      if (!wasMoved)
        removals.unshift([
          "the copies outside the home",
          () => dropMoveInOutside(deps.home, []),
        ]);
      for (const [what, remove] of removals)
        try {
          remove();
        } catch (err) {
          console.error(`[move-in] could not remove ${what}:`, errMessage(err));
        }
      const locked = s ? oldOfficeLocked(s) : false;
      return {
        ok: true,
        status: 200,
        body: {
          cancelled: s !== null || wasMoved,
          oldOfficeLocked: locked,
          ...(locked === false
            ? {}
            : {
                message:
                  locked === true
                    ? "The old office stays locked for the move. Its owner cancels the move there with the move code."
                    : "The old office may be locked for the move. If it is, its owner cancels the move there with the move code.",
              }),
        },
      };
    },

    recoverAtBoot() {
      if (busy || job || pairing) return;
      // The disk as the boot left it (the swap boot writes `moved`).
      loadState();
      // Slice 2c-1: a finish the restart cut goes back to the copy it had;
      // finish again asks the old office. Never the pull again (it wipes the
      // stage).
      if (state?.phase === "finishing" && !busy) {
        const f = state;
        const common = {
          ...pairingOf(f),
          lockedAt: f.lockedAt,
          manifestId: f.manifestId,
          result: f.result,
          manifest: f.manifest,
        };
        landState(
          f.from === "staged"
            ? {
                phase: "staged",
                ...common,
                stagedAt: f.stagedAt ?? deps.now().getTime(),
              }
            : { phase: "incomplete", ...common },
        );
        return;
      }
      // Slice 4: a live pass the restart cut.
      if (
        state?.phase === "confirm" &&
        !liveJob &&
        (state.live?.phase === "manifest" || state.live?.phase === "copying")
      ) {
        landState({
          ...state,
          live: {
            ...state.live,
            phase: "failed",
            finishedAt: deps.now().getTime(),
            error: {
              code: "interrupted",
              message: "The office restarted during the copy.",
            },
          },
        });
        return;
      }
      if (!state || !JOB_PHASES.has(state.phase) || job) return;
      landState({
        phase: "failed",
        ...pairingOf(state),
        lockedAt: lockedAtOf(state),
        error: {
          code: "interrupted",
          message:
            "The office restarted during the move-in. Pull again to go on.",
        },
        retryable: true,
        failedAt: deps.now().getTime(),
      });
    },

    endForLock() {
      endedByLock = true;
      generation++;
      jobAbort?.abort();
      liveAbort?.abort();
    },

    async settled() {
      while (job || liveJob) await (job ?? liveJob)!.catch(() => {});
    },
  };
  return api;
}
