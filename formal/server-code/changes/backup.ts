import type { Changes } from "../code.ts";
import { exported } from "../text.ts";

export const backup: Changes = {
  files: { "server/backup.ts": exported("exclusionTest") },
};
