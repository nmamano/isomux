// The free space and the size of the file system that holds a folder. The
// backup (backup.ts) and the low-disk warning (disk-space-warning.ts) read
// it here.

import { statfsSync, type StatsFs } from "node:fs";
import { statfs } from "node:fs/promises";

export interface DiskSpace {
  // What a user without root can still write.
  availableBytes: number;
  sizeBytes: number;
}

// Bun 1.3.11 on Intel macOS returns statfs with its fields shifted (bsize 0),
// checked 2026-09-26. df gives the same numbers portably.
function fromStatfs(fs: StatsFs, dir: string): DiskSpace {
  const block = Number(fs.bsize);
  if (block <= 0) return dfDiskSpace(dir);
  return {
    availableBytes: Number(fs.bavail) * block,
    sizeBytes: Number(fs.blocks) * block,
  };
}

export function diskSpaceSync(dir: string): DiskSpace {
  return fromStatfs(statfsSync(dir), dir);
}

// For a folder that can be on a network mount: a hung one does not stop the
// event loop.
export async function diskSpace(dir: string): Promise<DiskSpace> {
  return fromStatfs(await statfs(dir), dir);
}

export function dfDiskSpace(dir: string): DiskSpace {
  const df = Bun.spawnSync(["df", "-Pk", dir], { stderr: "pipe" });
  // The columns: the file system, its size, used, available.
  const columns = df.stdout.toString().trim().split("\n").at(-1)?.split(/\s+/);
  const sizeKib = Number(columns?.[1]);
  const availableKib = Number(columns?.[3]);
  if (
    df.exitCode !== 0 ||
    !Number.isFinite(sizeKib) ||
    !Number.isFinite(availableKib)
  )
    throw new Error(
      `could not read the free space: df exit ${df.exitCode}: ${df.stderr.toString().trim()}`,
    );
  return { availableBytes: availableKib * 1024, sizeBytes: sizeKib * 1024 };
}
