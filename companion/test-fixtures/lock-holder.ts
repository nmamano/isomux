// Another companion process for companion/lock.test.ts. It takes the lock in
// the folder given as the first argument and prints one JSON line
// ({took, pid}), then stays alive until killed or --exit-after.
// Flags:
//   --busy-ms <n>      takeLock's busyMs
//   --wait-ms <n>      takeLock's waitMs
//   --go <path>        write <path>.<pid>.ready, then wait for <path>
//                      before takeLock (a start barrier)
//   --handover         write the hand-over file with its own pid (an update)
//   --pid <n>          then write this pid to companion.pid (0: remove it),
//                      as a holder between its lock and its pid write
//   --exit-after <n>   exit 0 after n ms
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOCK_FILE, takeLock, writeHandover } from "../lock";

const [dir, ...rest] = process.argv.slice(2);
if (!dir) throw new Error("usage: lock-holder.ts <dir> [flags]");
const flag = (name: string) => rest.includes(name);
const value = (name: string) => {
  const i = rest.indexOf(name);
  return i < 0 ? undefined : Number(rest[i + 1]);
};

const go = rest.includes("--go") ? rest[rest.indexOf("--go") + 1] : undefined;
if (go) {
  writeFileSync(`${go}.${process.pid}.ready`, "");
  while (!existsSync(go)) await Bun.sleep(5);
}

const took = await takeLock(dir, {
  busyMs: value("--busy-ms"),
  waitMs: value("--wait-ms"),
});
if (took && flag("--handover")) writeHandover(dir, process.pid);
const pid = value("--pid");
if (took && pid !== undefined) {
  if (pid === 0) rmSync(join(dir, LOCK_FILE), { force: true });
  else writeFileSync(join(dir, LOCK_FILE), String(pid));
}
console.log(JSON.stringify({ took, pid: process.pid }));

const exitAfter = value("--exit-after");
if (exitAfter !== undefined) {
  await Bun.sleep(exitAfter);
  process.exit(0);
}
setInterval(() => {}, 1 << 30);
