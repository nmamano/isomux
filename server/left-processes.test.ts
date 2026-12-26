// What a terminal or a command left running, as host work
// (server/left-processes.ts), over time. What a move, a switch and a kill do
// with it is in test-support/agent-host-work-routes.test.ts and
// member-switch-work.test.ts.
import { afterEach, expect, it } from "bun:test";
import { localAgentHost } from "./agent-host.ts";
import { sessionWork } from "./left-processes.ts";
import type { ProcTable } from "./proc-table.ts";
import { setProcessSessionDepsForTests } from "./process-session-end.ts";

afterEach(() => setProcessSessionDepsForTests(null));

// A schedule can leave a program at each run. Without this, every one stays
// in memory until the office restarts, and a move looks for all of them.
it("forgets a program that ended by itself, at the latest when a later command ends", async () => {
  const table: ProcTable = new Map();
  setProcessSessionDepsForTests({ table: () => new Map(table) });
  const command = (sid: number) => {
    const main = Promise.withResolvers<void>();
    const { work, found } = sessionWork({
      what: "a command run",
      host: localAgentHost,
      main: main.promise,
      endMain: () => {},
    });
    found({ sid, starttime: "50" });
    const state = { over: false, end: main.resolve };
    void work.done.then(() => (state.over = true));
    // Its program goes on after it.
    table.set(sid + 1, { ppid: 1, threads: 1, starttime: "60", sid });
    return state;
  };
  const [ended, runs, last] = [5_000_000, 5_000_100, 5_000_200].map(command);
  ended.end();
  runs.end();
  await Bun.sleep(20);
  expect([ended.over, runs.over]).toEqual([false, false]);
  table.delete(5_000_001);
  last.end();
  await Bun.sleep(20);
  expect([ended.over, runs.over, last.over]).toEqual([true, false, false]);
});
