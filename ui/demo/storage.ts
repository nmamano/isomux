// The demo's storage numbers, backups and log cleanup.
import type {
  BackupStatusWire,
  StoragePruneReq,
  StorageCompressReq,
  StorageCompressRes,
  LogRetentionReq,
  LogRetentionWire,
  BackupSettingsReq,
  BackupSettingsRes,
  StoragePruneRes,
  StorageUsageWire,
} from "../../shared/contract-shapes.ts";
import {
  IN_ROOT_ORDER,
  OUT_OF_ROOT_ORDER,
} from "../../shared/storage-labels.ts";
import { demoSeededAt } from "./seed.ts";
import { type DemoCall, NO_ROUTE, state } from "./state.ts";

// The automatic log cleanup's settings (GET/PUT /api/storage/retention).
let demoLogRetention: LogRetentionWire = {
  compressAfterDays: 7,
  deleteAfterDays: null,
  keepPerAgent: 2,
  // The cleanup runs once a day, so an office as old as the demo's has a
  // last run (the Storage pane holds a line for it while it loads).
  lastRunAt: Date.now() - 5 * 60 * 60 * 1000,
  lastRun: {
    compressed: 14,
    compressBytesSaved: 21_400_000,
    transcriptsDeleted: 0,
    filesDeleted: 0,
    bytesDeleted: 0,
  },
  lastError: null,
  running: false,
};

const DEMO_STORAGE_CATEGORIES: StorageUsageWire["categories"] = [
  {
    id: "transcripts",
    path: "~/.isomux/logs",
    available: true,
    bytes: 188_743_680,
    files: 412,
  },
  {
    id: "token-logs",
    path: "~/.isomux/token-logs",
    available: true,
    bytes: 32768,
    files: 2,
  },
  {
    id: "terminal-recordings",
    path: "~/.isomux/terminal-recordings",
    available: true,
    bytes: 4_718_592,
    files: 3,
  },
  {
    id: "attachments",
    path: "~/.isomux/logs/*/files",
    available: true,
    bytes: 92_274_688,
    files: 86,
  },
  {
    id: "session-metadata",
    path: "~/.isomux/logs/*/sessions.json",
    available: true,
    bytes: 1_572_864,
    files: 8,
  },
  {
    id: "codex-home",
    path: "~/.isomux/codex-home",
    available: true,
    bytes: 54_525_952,
    files: 137,
  },
  {
    id: "provider-homes",
    path: "~/.isomux/provider-homes",
    available: true,
    bytes: 12_582_912,
    files: 24,
  },
  {
    id: "cronjobs",
    path: "~/.isomux/cronjobs",
    available: true,
    bytes: 8_388_608,
    files: 31,
  },
  {
    id: "memory",
    path: "~/.isomux/memory",
    available: true,
    bytes: 196_608,
    files: 12,
  },
  {
    id: "webhooks",
    path: "~/.isomux/webhooks",
    available: true,
    bytes: 65_536,
    files: 4,
  },
  {
    id: "other-state",
    path: "~/.isomux",
    available: true,
    bytes: 3_670_016,
    files: 24,
  },
  {
    id: "backups",
    path: "~/.isomux-backups",
    available: true,
    bytes: 629_145_600,
    files: 7,
  },
  {
    id: "update-snapshots",
    path: "~/.isomux-updates",
    available: true,
    bytes: 314_572_800,
    files: 3,
  },
];

const DEMO_STATE_ROOT_BYTES = DEMO_STORAGE_CATEGORIES.filter((category) =>
  IN_ROOT_ORDER.includes(category.id),
).reduce((sum, category) => sum + category.bytes, 0);

const DEMO_STORAGE_CATEGORY_IDS = [...IN_ROOT_ORDER, ...OUT_OF_ROOT_ORDER];
if (
  DEMO_STORAGE_CATEGORY_IDS.some(
    (id) => !DEMO_STORAGE_CATEGORIES.some((category) => category.id === id),
  )
) {
  throw new Error("Every storage category needs a demo fixture");
}

function demoStorageUsage(): StorageUsageWire {
  return {
    stateRoot: "~/.isomux",
    measuredAt: Date.now(),
    stateRootBytes: DEMO_STATE_ROOT_BYTES,
    categories: DEMO_STORAGE_CATEGORIES,
    agents: state.getState().agents.map((agent, index) => ({
      agentId: agent.id,
      transcriptBytes: 12_000_000 + index * 2_750_000,
      attachmentBytes: index % 3 === 0 ? 18_000_000 + index * 900_000 : 0,
      sessions: 18 + index * 7,
      lastActivityAt: demoSeededAt - index * 3_600_000,
    })),
  };
}

function demoBackupStatus(): BackupStatusWire {
  return {
    lastRunAt: demoSeededAt - 6 * 3_600_000,
    ok: true,
    error: null,
    retention: 7,
    intervalHours: 24,
    destDir: "~/.isomux-backups",
    destDirFromEnv: false,
  };
}

export function storageRoutes(call: DemoCall): unknown {
  const { route, body } = call;
  switch (route) {
    case "GET /api/storage/usage":
      return demoStorageUsage();
    case "GET /api/backup/status":
      return demoBackupStatus();
    case "POST /api/storage/prune": {
      const request = (body ?? {}) as StoragePruneReq;
      const plan: StoragePruneRes["plan"] = {
        target: request.target,
        policy: {
          olderThanDays: request.olderThanDays,
          keepPerAgent: request.keepPerAgent ?? 0,
        },
        candidates: [],
        bytes: 0,
        skipped: [],
      };
      return request.apply
        ? { plan, applied: { deleted: 0, bytes: 0, refused: [] } }
        : { plan, applied: null };
    }
    // The demo keeps no backups and no transcripts on disk: a save echoes the
    // status with the values changed, and a compress finds nothing.
    case "PUT /api/backup/settings": {
      const b = (body ?? {}) as BackupSettingsReq;
      const status = demoBackupStatus();
      return {
        ...status,
        intervalHours: b.intervalHours ?? status.intervalHours,
        retention: b.retention ?? status.retention,
        destDir: b.dir ?? status.destDir,
        oldBackupsDir: null,
      } satisfies BackupSettingsRes;
    }
    case "POST /api/storage/compress": {
      const request = (body ?? {}) as StorageCompressReq;
      const plan: StorageCompressRes["plan"] = {
        olderThanDays: request.olderThanDays,
        candidates: [],
        bytes: 0,
        skipped: [],
      };
      return request.apply
        ? {
            plan,
            applied: {
              compressed: 0,
              bytesBefore: 0,
              bytesAfter: 0,
              refused: [],
            },
          }
        : { plan, applied: null };
    }
    // The demo's automatic cleanup never runs: the defaults, and a save that
    // keeps what it was sent.
    case "GET /api/storage/retention":
      return demoLogRetention;
    case "PUT /api/storage/retention": {
      const b = (body ?? {}) as LogRetentionReq;
      demoLogRetention = {
        ...demoLogRetention,
        ...(b.compressAfterDays !== undefined
          ? { compressAfterDays: b.compressAfterDays }
          : {}),
        ...(b.deleteAfterDays !== undefined
          ? { deleteAfterDays: b.deleteAfterDays }
          : {}),
      };
      return demoLogRetention;
    }
  }
  return NO_ROUTE;
}
