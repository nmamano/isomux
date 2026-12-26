// Whether the office runs files that were replaced on disk since it started:
// a package upgrade (a glibc security fix) or a new Bun replaced a library or
// binary the office process has mapped. The office keeps the old copy until it
// restarts. The installer keeps needrestart from restarting the office on its
// own (deploy/install.sh configure_needrestart), so the Updates pane shows
// this instead and the owner picks the time.

import { existsSync, readFileSync } from "fs";

// A maps line: address, perms, offset, device, inode, then the pathname,
// which can hold spaces. The kernel marks a file that is gone from disk with
// a trailing " (deleted)".
const MAPS_LINE = /^\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+(.+)$/;
const DELETED = " (deleted)";
// Where packages put libraries and binaries; needrestart's rule.
const SYSTEM_PATH = /^\/(usr|lib|lib32|lib64)\//;

/** Pure. True when a mapping in a /proc/<pid>/maps text names a file under
 *  /usr/ or /lib* that is marked " (deleted)". */
export function restartDueFromMaps(maps: string): boolean {
  for (const line of maps.split("\n")) {
    const path = MAPS_LINE.exec(line)?.[1];
    if (!path?.endsWith(DELETED)) continue;
    if (SYSTEM_PATH.test(path.slice(0, -DELETED.length))) return true;
  }
  return false;
}

// Ubuntu's packages create this file when an installed update, such as a new
// kernel, takes effect only after a restart of the whole server. /run is a
// tmpfs, so that restart removes it.
export const REBOOT_REQUIRED_PATH = "/var/run/reboot-required";

/** True when Ubuntu asks for a restart of the server; false on any error. */
export function readServerRestartDue(path = REBOOT_REQUIRED_PATH): boolean {
  return existsSync(path);
}

/** Reads this process's maps; false where there is no procfs. */
export function readRestartDue(): boolean {
  let maps: string;
  try {
    maps = readFileSync("/proc/self/maps", "utf8");
  } catch {
    return false;
  }
  return restartDueFromMaps(maps);
}
