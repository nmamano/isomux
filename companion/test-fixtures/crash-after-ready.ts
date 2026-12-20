// Preloaded into the companion by companion/main-exit.test.ts (bun
// --preload): once the file CRASH_AFTER exists (the fake driver's ready
// marker), it throws CRASH_TOKEN from a timer (CRASH_KIND=throw) or leaves a
// rejected promise with no handler (CRASH_KIND=reject): an error that no
// code of the companion catches, after its start.
import { existsSync } from "node:fs";

const after = process.env.CRASH_AFTER;
const token = process.env.CRASH_TOKEN ?? "crash";
const kind = process.env.CRASH_KIND;
if (after) {
  const poll = setInterval(() => {
    if (!existsSync(after)) return;
    clearInterval(poll);
    if (kind === "reject") void Promise.reject(new Error(token));
    else
      setTimeout(() => {
        throw new Error(token);
      }, 0);
  }, 20);
}
