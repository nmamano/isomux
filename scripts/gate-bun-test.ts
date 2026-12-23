// Runs `bun test` with the given arguments, as one process, for
// `scripts/ci-remote.sh --gate`, and exits with its code. When the box stalled
// during the run it adds CI's report: the stall lines and, on a red run, the
// mark.
//
//   bun scripts/gate-bun-test.ts ./<path>...
import { recordStalls, STALL_MARK, stallLine } from "./test-shards.ts";

const watch = recordStalls();
const code = await Bun.spawn(["bun", "test", ...process.argv.slice(2)], {
  stdio: ["inherit", "inherit", "inherit"],
}).exited;
watch.stop();
if (code !== 0 && watch.stalls.length > 0)
  console.log(`✗ bun test (exit ${code}, ${STALL_MARK})`);
for (const stall of watch.stalls) console.log(stallLine(stall));
process.exitCode = code;
