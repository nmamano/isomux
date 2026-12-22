import { stat } from "node:fs/promises";
import { tmpdir } from "node:os";

// What a test waits for before it asserts that nothing happened. A fixed
// sleep has to be long enough for a loaded machine and costs that much on
// every run. A round here is a real file system call and a timer turn, so
// the rounds take longer when the machine is slow.
//
// ROUNDS is ten times what an allowed event of the agent manager needs (a
// send, a new session, a state change): at most one round over 1,390 waits,
// also with nine test processes on 1.5 CPUs (2026-12-22).
//
// It does not bound a path through a real timer, a child process or a first
// dynamic import: such a test waits longer than that timer.
const ROUNDS = 10;
const ROUND_MS = 2;

export async function settle(): Promise<void> {
  for (let round = 0; round < ROUNDS; round++) {
    await stat(tmpdir());
    await new Promise((resolve) => setTimeout(resolve, ROUND_MS));
  }
}
