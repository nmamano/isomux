// The wire contract for the disk-usage breakdown and the manual pruner. Defined
// here rather than in the server modules so the route table and the
// implementation cannot drift: server/storage-usage.ts and
// server/storage-prune.ts import these as their own domain types.

// Stable kebab-case ids - a response key, not an index.
export type StorageCategoryId =
  | "transcripts"
  | "token-logs"
  | "terminal-recordings"
  | "attachments"
  | "session-metadata"
  | "codex-home"
  | "provider-homes"
  | "cronjobs"
  | "memory"
  | "webhooks"
  | "other-state"
  | "backups"
  | "update-snapshots";

export interface StorageCategoryWire {
  id: StorageCategoryId;
  // Where the category lives. null when the location is not configured on this
  // box (e.g. update snapshots off an updater-managed box) AND for every caller
  // who is not the office owner - a member gets sizes, not filesystem layout.
  path: string | null;
  // False when the location does not exist or could not be read. Distinguishes
  // "no backups have run yet" from "the backup dir holds zero bytes", which
  // `bytes: 0` alone cannot.
  available: boolean;
  bytes: number;
  files: number;
}

export interface AgentStorageWire {
  agentId: string;
  transcriptBytes: number;
  attachmentBytes: number;
  sessions: number;
  lastActivityAt: number | null;
}

export interface StorageUsageWire {
  // null for every caller who is not the office owner (see StorageCategoryWire
  // .path - non-owners get sizes only, no filesystem layout).
  stateRoot: string | null;
  measuredAt: number;
  // The in-root categories sum to exactly this; backups and update-snapshots
  // live outside the state root and are extra.
  stateRootBytes: number;
  categories: StorageCategoryWire[];
  // Owner-only; empty for members and agents (it enumerates log dirs for
  // agents in rooms the caller may not see).
  agents: AgentStorageWire[];
}

export interface UsageBucketWire {
  totalIn: number;
  cacheRead: number;
  cacheCreation: number;
  totalOut: number;
  costUSD: number;
}

export interface AgentUsageWire {
  id: string;
  name: string;
  roomId: string;
  roomName: string;
  session: UsageBucketWire;
  lifetime: UsageBucketWire;
  // Lifetime. Absent when no turn was counted since the split exists.
  split?: UsageSplitWire;
}

// Who started a turn: a member, another agent, a schedule (a scheduled
// message or a schedule run), an app, webhook or messaging app (outside), or
// the office itself (a resume after a limit or a restart, a handoff, a
// notice).
export type TurnStarter =
  "member" | "agent" | "schedule" | "outside" | "office";

// What the tokens went to (server/usage-split.ts). `office` and
// `agentMessages` are estimates; messages are a part of office.
export interface UsageSplitWire {
  officeCalls: number;
  agentMessageCalls: number;
  office: { in: number; out: number };
  agentMessages: { in: number; out: number };
  startedBy: Record<TurnStarter, { in: number; out: number; costUSD: number }>;
}

export interface RoomUsageWire {
  id: string;
  name: string;
  deleted: boolean;
  session: UsageBucketWire;
  lifetime: UsageBucketWire;
}

export interface CronjobUsageWire {
  id: string;
  name: string;
  deleted: boolean;
  lifetime: UsageBucketWire;
}

export interface UsageReportWire {
  scoped: boolean;
  agents: AgentUsageWire[];
  rooms: RoomUsageWire[];
  // Cron jobs have no room projection, so this field exists only for owners.
  cronjobs?: CronjobUsageWire[];
  total: {
    session: UsageBucketWire;
    lifetime: UsageBucketWire;
    split?: UsageSplitWire;
  };
}

export type PruneTarget =
  "transcripts" | "attachments" | "token-logs" | "terminal-recordings";

export interface PrunePolicy {
  olderThanDays: number;
  keepPerAgent: number;
}

export interface PruneCandidateWire {
  // RELATIVE to the target root (logs/ or token-logs/), always ("<agentId>/<session>.jsonl",
  // "<agentId>/files/<name>", "<tokenId>.jsonl", "<tokenId>.jsonl.corrupt-<ms>").
  // Never absolute: the apply pass joins it onto the
  // server's target root and rejects anything that escapes, so a candidate
  // cannot name a path outside the fence in the first place.
  path: string;
  bytes: number;
  agentId: string;
  sessionId?: string;
  ageDays: number;
  mtimeMs: number;
}

export type PruneSkipReason =
  | "too-recent"
  | "keep-newest"
  | "active-session"
  | "fork-ancestor"
  // Attachments only: still referenced by a surviving transcript, or still
  // owed to an undelivered queued message. Deleting it would leave a broken
  // file chip in a conversation you can still read, or destroy an attachment
  // before it is ever delivered.
  | "referenced"
  // Attachments only, FAIL-CLOSED: the durable message queue could not be read,
  // so whether these files are still owed is UNKNOWN. Unknown is not empty -
  // everything is spared and an apply is refused.
  | "queue-state-unknown"
  // Terminal recordings only: the terminal session is still recording.
  | "live-recording";

export interface PruneSkipWire {
  reason: PruneSkipReason;
  count: number;
  bytes: number;
}

export interface PrunePlanWire {
  target: PruneTarget;
  policy: PrunePolicy;
  candidates: PruneCandidateWire[];
  bytes: number;
  skipped: PruneSkipWire[];
}

export interface PruneResultWire {
  deleted: number;
  bytes: number;
  refused: { path: string; reason: string }[];
  // Set when the apply was ABANDONED before deleting anything (a candidate
  // escaped the logs root, or the target directory could not be re-read). A
  // malformed plan aborts the whole run rather than deleting the well-formed
  // part of it.
  aborted?: string;
}

export interface StoragePruneReq {
  target: PruneTarget;
  olderThanDays: number;
  keepPerAgent?: number;
  // Absent or false = dry run. The plan comes back either way.
  apply?: boolean;
}

export interface StoragePruneRes {
  plan: PrunePlanWire;
  // null on a dry run - never an empty result, which would read like a prune
  // that found nothing to do.
  applied: PruneResultWire | null;
}

// GET /api/backup/status. The NORMALIZED wire shape - a projection of the
// server's internal BackupStatus, not that type (lastBackupAt→lastRunAt,
// lastBackupOk→ok with null→false, lastBackupError→error, backupDir→destDir;
// `running` is deliberately omitted). Moved here from the handler alongside the
// storage shapes when the storage panel became its first UI consumer: ui/
// imports nothing from server/, and the route table declared this shape inline,
// which is the drift this file exists to stop.
export interface BackupStatusWire {
  lastRunAt: number | null;
  ok: boolean;
  error: string | null;
  retention: number;
  intervalHours: number;
  destDir: string;
  // ISOMUX_BACKUP_DIR sets the folder; the settings cannot change it.
  destDirFromEnv: boolean;
  // The isolated members whose agent space the newest backup did not copy
  // in its run (it holds an earlier copy of it, or none), by name.
  membersSkipped?: string[];
  // How many OpenCode databases the newest backup did not copy in its run
  // (it holds an earlier version, or none).
  openCodeSkipped?: number;
}

// PUT /api/backup/settings. An omitted field keeps its value; dir null resets
// the folder to the default.
export interface BackupSettingsReq {
  intervalHours?: number;
  retention?: number;
  dir?: string | null;
}

// The whole-number ranges PUT /api/backup/settings accepts.
export const BACKUP_INTERVAL_HOURS_RANGE = { min: 1, max: 720 } as const;
export const BACKUP_RETENTION_RANGE = { min: 1, max: 100 } as const;

export interface BackupSettingsRes extends BackupStatusWire {
  // Set when the save moved the folder: the earlier backups stay here.
  oldBackupsDir: string | null;
}

// POST /api/storage/compress. Gzips old session transcripts in logs/; nothing
// is lost, so there is no keep-newest or fork-ancestor rule. Dry run unless
// apply is true.
export interface StorageCompressReq {
  olderThanDays: number;
  apply?: boolean;
}

export interface CompressCandidateWire {
  // RELATIVE to logs/: "<agentId>/<sessionId>.jsonl".
  path: string;
  bytes: number;
  agentId: string;
  sessionId: string;
  mtimeMs: number;
}

export type CompressSkipReason = "too-recent" | "active-session";

export interface CompressPlanWire {
  olderThanDays: number;
  candidates: CompressCandidateWire[];
  bytes: number;
  skipped: { reason: CompressSkipReason; count: number; bytes: number }[];
}

export interface CompressResultWire {
  compressed: number;
  bytesBefore: number;
  bytesAfter: number;
  refused: { path: string; reason: string }[];
  aborted?: string;
}

export interface StorageCompressRes {
  plan: CompressPlanWire;
  // null on a dry run.
  applied: CompressResultWire | null;
}

// What one automatic log cleanup did (server/storage-retention.ts). A run
// that failed part way keeps what it did before the error.
export interface LogRetentionRunWire {
  compressed: number;
  // bytesBefore - bytesAfter of the compressed transcripts.
  compressBytesSaved: number;
  transcriptsDeleted: number;
  filesDeleted: number;
  // Bytes of the deleted transcripts and files.
  bytesDeleted: number;
}

// GET /api/storage/retention: the automatic cleanup of logs/ and its last run.
export interface LogRetentionWire {
  compressAfterDays: number;
  // null: automatic deletes are off.
  deleteAfterDays: number | null;
  // The newest sessions of each live agent an automatic delete keeps.
  keepPerAgent: number;
  lastRunAt: number | null;
  lastRun: LogRetentionRunWire | null;
  lastError: string | null;
  running: boolean;
}

// PUT /api/storage/retention. An omitted field keeps its value;
// deleteAfterDays null turns automatic deletes off.
export interface LogRetentionReq {
  compressAfterDays?: number;
  deleteAfterDays?: number | null;
}

// The whole-number range PUT /api/storage/retention accepts for both ages.
export const LOG_RETENTION_DAYS_RANGE = { min: 1, max: 3650 } as const;
