// The state file of a move into this office (`<state>/office-move-in.json`,
// 0600, one union by phase; office-move-in.ts writes every phase), and what a
// state says about the old office's lock.

import { readFileSync, rmSync } from "node:fs";
import type { AuditActor } from "../shared/audit.ts";
import { errMessage } from "../shared/errors.ts";
import type {
  MoveInLive,
  MoveInPreflight,
  MoveInProgress,
  MoveOldOfficeLocked,
  MoveOutsideFolder,
  MoveOutsideLeft,
} from "../shared/office-move.ts";
import type { CopyFacts } from "./office-copy-setup.ts";
import { isObject, MoveInFail } from "./office-move-in-client.ts";
import type { MemberToMove } from "./office-move-members-in.ts";
import type { MoveExcludedUnit } from "./office-move-pull.ts";
import type { MoveStageCheck } from "./office-move-stage.ts";
import type { MoveInReport } from "./office-move-swap.ts";
import type { AgentUnit } from "./office-move-units.ts";
import type { MoveBoxInfo } from "./office-move.ts";
import { atomicWriteFileSync } from "./persistence/base.ts";

/** What a pairing gives (kept in the state file from `preflight` on). */
export interface MoveInPairing {
  /** Task 63490736: a copy of the old office, which stays open. Absent: a
   *  move. */
  kind?: "copy";
  /** The old office's origin, from the code. */
  oldOrigin: string;
  /** The move session (bearer), base64url. */
  session: string;
  sessionExpiresAt: number;
  /** The code's AEAD key, base64url. */
  key: string;
  pairedAt: number;
  /** The owner who started it. */
  by: AuditActor;
  /** The old office, as its redeem answered. */
  office: MoveBoxInfo;
  /** Slice 5b: the old office's folders outside its home, from the
   *  preflight the owner agreed to (set at the lock). The final pass refuses
   *  a manifest that lists others (C4). */
  outside?: { move: MoveOutsideFolder[]; left: MoveOutsideLeft[] };
  /** Slice 5c-2: the old office's members with their own OS user, from the
   *  preflight the owner agreed to (set at the lock). The final pass
   *  refuses a manifest that lists others (C4). */
  members?: MemberToMove[];
  /** A lock was sent, and its answer does not say what became of it. Stays
   *  through a later lock that is refused: the first one can still arrive. */
  lockUnclear?: true;
}

// lockedAt: null in a copy, which never locks the old office.
export type MoveInState =
  | ({
      phase: "preflight";
      preflightId: string;
      /** Slice 4: the live pass (written only by writeLive). */
      live?: MoveInLive;
    } & MoveInPairing)
  | ({
      phase: "confirm";
      preflightId: string;
      preflight: MoveInPreflight;
      live?: MoveInLive;
    } & MoveInPairing)
  | ({ phase: "locking"; preflightId: string } & MoveInPairing)
  /** Waiting for the old office to answer as locked: after the lock's
   *  202 (lockedAt set), or a pull again that asks whether a lost lock
   *  arrived (lockedAt null). */
  | ({ phase: "waiting"; lockedAt: number | null } & MoveInPairing)
  | ({
      phase: "manifest";
      lockedAt: number | null;
      manifestId: string;
    } & MoveInPairing)
  | ({
      phase: "pulling";
      lockedAt: number | null;
      manifestId: string;
      progress: MoveInProgress;
    } & MoveInPairing)
  | ({
      phase: "checking";
      lockedAt: number | null;
      manifestId: string;
      progress: MoveInProgress;
    } & MoveInPairing)
  | ({
      phase: "staged";
      lockedAt: number | null;
      manifestId: string;
      stagedAt: number;
      result: MoveStageCheck;
      /** Slice 2c-1: what the swap and the report need of the manifest. */
      manifest: MoveInManifestFacts;
      /** A finish that did not reach the old office. */
      error?: { code: string; message: string };
    } & MoveInPairing)
  | ({
      phase: "incomplete";
      lockedAt: number | null;
      manifestId: string;
      result: MoveStageCheck;
      manifest: MoveInManifestFacts;
      error?: { code: string; message: string };
    } & MoveInPairing)
  /** Slice 2c-1: finish runs (the dry run, then `done`). A boot that finds it
   *  goes back to `staged` or `incomplete` (`from`). */
  | ({
      phase: "finishing";
      from: "staged" | "incomplete";
      lockedAt: number | null;
      manifestId: string;
      stagedAt: number | null;
      result: MoveStageCheck;
      manifest: MoveInManifestFacts;
      acceptMissing: boolean;
    } & MoveInPairing)
  /** `done` answered and swap.json is written: the process restarts and the
   *  boot swaps. */
  | ({
      phase: "swapping";
      lockedAt: number | null;
      manifestId: string;
      finishedAt: number;
    } & MoveInPairing)
  | ({
      phase: "failed";
      /** Set when the old office was locked before the failure. */
      lockedAt: number | null;
      error: { code: string; message: string };
      /** Whether `retryPull` may run (after the lock only). */
      retryable: boolean;
      failedAt: number;
    } & MoveInPairing);

/** Terminal, in the same state file: the swap boot wrote it. No session or
 *  key any more. Not a MoveInState: nothing pairs from it. */
export interface MoveInMovedState {
  phase: "moved";
  oldOrigin: string;
  office: MoveBoxInfo;
  report: MoveInReport;
}

/** What the swap and the report keep of the old office's manifest answer. */
export interface MoveInManifestFacts {
  excluded: MoveExcludedUnit[];
  secretCount: number;
  /** The old office's units record. */
  units: AgentUnit[];
  /** Slice 5b: the folders outside the home, as the manifest lists them
   *  (each one's own mode and mtime go on it at the swap). Absent: none. */
  outside?: { path: string; mode: number; mtime: number }[];
  /** Slice 5c-2: the members whose homes the pass staged, with their homes
   *  on the old machine. Absent: none. */
  members?: MemberToMove[];
  /** Task 63490736: what the old office says of its copy. */
  copy?: CopyFacts;
}

/** The phases a job runs in; a boot that finds one has no job. */
export const JOB_PHASES = new Set<MoveInState["phase"]>([
  "preflight",
  "locking",
  "waiting",
  "manifest",
  "pulling",
  "checking",
]);

/** What the state file holds. */
export function readMoveInState(file: string): {
  state: MoveInState | null;
  moved: MoveInMovedState | null;
} {
  const none = { state: null, moved: null };
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return none;
  }
  try {
    const v = JSON.parse(text) as MoveInState | MoveInMovedState;
    if (!isObject(v) || typeof v.phase !== "string") return none;
    return v.phase === "moved"
      ? { state: null, moved: v }
      : { state: v, moved: null };
  } catch {
    console.error("[move-in] the state file does not parse; ignored");
    return none;
  }
}

/** Runs a write of this office's own move files. A failure names this office
 *  and is retryable: nothing of the move is lost with it. */
export function ownWrite(write: () => void): void {
  try {
    write();
  } catch (err) {
    throw new MoveInFail(
      "state_write_failed",
      `This office could not save the move: ${errMessage(err)}`,
      true,
      500,
    );
  }
}

/** Writes the state file (atomic). Throws `state_write_failed`. */
export function saveMoveInState(file: string, next: MoveInState): void {
  ownWrite(() => atomicWriteFileSync(file, `${JSON.stringify(next)}\n`, 0o600));
}

/** Deletes one of the move's own files. Throws `state_write_failed`. */
export function deleteMoveInFile(file: string): void {
  ownWrite(() => rmSync(file, { force: true }));
}

// ---- the lock of the old office ----

export const pairingOf = (s: MoveInState): MoveInPairing => ({
  ...(s.kind ? { kind: s.kind } : {}),
  oldOrigin: s.oldOrigin,
  session: s.session,
  sessionExpiresAt: s.sessionExpiresAt,
  key: s.key,
  pairedAt: s.pairedAt,
  by: s.by,
  office: s.office,
  ...(s.outside ? { outside: s.outside } : {}),
  ...(s.members ? { members: s.members } : {}),
  // `locking` is on the disk before the request goes out.
  ...(s.lockUnclear || s.phase === "locking"
    ? { lockUnclear: true as const }
    : {}),
});

export const lockedAtOf = (s: MoveInState): number | null =>
  "lockedAt" in s && typeof s.lockedAt === "number" ? s.lockedAt : null;

/** What this office knows of the old office's lock: a cancel then leaves the
 *  old office locked until its owner enters the move code there. */
export function oldOfficeLocked(s: MoveInState): MoveOldOfficeLocked {
  if (s.kind === "copy") return false;
  if (lockedAtOf(s) !== null) return true;
  return s.lockUnclear || s.phase === "locking" ? "maybe" : false;
}

/** The answers of the lock route that prove that this lock did not lock the
 *  old office. Not `not_paired`: the running office also gives it when it is
 *  locked already and about to stop. */
const LOCK_REFUSALS = new Set([
  "invalid_request",
  "body_too_large",
  "preflight_stale",
  "no_service_manager",
  "member_os_users",
  "turns_changed",
  "folders_changed",
  "lock_failed",
  "copy_only",
  "move_session_invalid",
]);

/** Whether an answer of the lock says that nothing was locked. Every other
 *  answer than a 202 leaves it open (a proxy's error, the locked page, a code
 *  of a later release). */
export const lockRefused = (f: MoveInFail): boolean =>
  LOCK_REFUSALS.has(f.code);
