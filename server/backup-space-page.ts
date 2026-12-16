// The owners' Inbox card when a backup run is refused for free space
// (backup.ts, BackupSpaceRefusal): an office page with no agent that rings
// nobody, one per owner. A refused run again updates the sizes; a
// successful run closes the card of every member, also one who is no longer
// an owner.

import { formatBytes } from "../shared/i18n/number.ts";
import type { BackupSpaceNotice } from "./backup.ts";

export const BACKUPS_OFFICE = { feature: "backups", name: "Backups" } as const;
export const BACKUP_SPACE_PAGE_KEY = "backup:space";

export interface BackupPager {
  raise(userId: string, key: string, title: string, body: string): void;
  close(userId: string, key: string): void;
}

export function backupSpaceNotice(
  pager: BackupPager,
  users: () => readonly { id: string; role: string }[],
): BackupSpaceNotice {
  return {
    refused(available, required) {
      const body =
        `The backup needs ${formatBytes("en", required)} free on its disk, and ${formatBytes("en", available)} is free. ` +
        `Earlier backups are kept. Free some space, or set a folder on a bigger disk in Settings > Housekeeping > Storage. ` +
        `Isomux tries again every hour.`;
      for (const owner of users().filter((u) => u.role === "owner"))
        pager.raise(
          owner.id,
          BACKUP_SPACE_PAGE_KEY,
          "Backup skipped: not enough free space",
          body,
        );
    },
    cleared() {
      for (const user of users()) pager.close(user.id, BACKUP_SPACE_PAGE_KEY);
    },
  };
}
