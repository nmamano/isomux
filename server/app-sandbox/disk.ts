// The free space a sandboxed app must leave on the disk of its data folder. A
// stranger can make an app write; the server stops without disk space.

export interface DiskRule {
  // The floor is `share` of the disk, held between these two.
  share: number;
  minBytes: number;
  maxBytes: number;
  // Free inodes, as a share of all.
  inodeShare: number;
}

const GIB = 1024 ** 3;

export const DISK_RULE: DiskRule = {
  share: 0.05,
  minBytes: 3 * GIB,
  maxBytes: 10 * GIB,
  inodeShare: 0.05,
};

// The fields of statfs this reads. `bavail`, not `bfree`: root's reserve is not
// the app's. A filesystem that reports no inodes in total (btrfs) has no inode
// rule.
export interface DiskStat {
  bsize: number;
  blocks: number;
  bavail: number;
  files: number;
  ffree: number;
}

export function diskRefusal(stat: DiskStat, rule: DiskRule): string | null {
  const floor = Math.min(
    rule.maxBytes,
    Math.max(rule.minBytes, rule.share * stat.blocks * stat.bsize),
  );
  if (stat.bavail * stat.bsize < floor)
    return `the server's disk has less than ${(floor / GIB).toFixed(1)} GB free`;
  if (stat.files > 0 && stat.ffree < rule.inodeShare * stat.files)
    return `the server's disk has less than ${rule.inodeShare * 100}% of its inodes free`;
  return null;
}
