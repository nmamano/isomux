// The companion: its process, its file lock and its short waits come from stand-ins/computer.ts.
import type { Changes } from "../code.ts";
import { all, edit, replaceFunction } from "../text.ts";

export const companion: Changes = {
  globals: { process: "computer.ts" },
  files: {
    // The tries to remove a file come at once.
    "companion/files.ts": edit(["Bun.sleepSync(WAIT_MS)", "undefined"]),
    "companion/lock.ts": all(
      replaceFunction(
        "posixLock",
        "const posixLock = (_library: string): OsLock => modelLock;",
      ),
      replaceFunction(
        "windowsLock",
        "const windowsLock = (): OsLock => modelLock;",
      ),
      edit([
        "const held = new Map<string, () => void>();",
        "const held = heldBy;",
      ]),
      (text) =>
        `import { heldBy, nap, osLock as modelLock } from "${import.meta.dir}/../stand-ins/computer.ts";\n${text.replaceAll("Bun.sleep(100)", "nap(100)").replaceAll("?? Date.now;", "?? (() => Date.now());")}`,
    ),
  },
};
