// The processes of one session (server/process-session-end.ts): which ones
// count, and which ones get a signal. The table and the kill are stand-ins,
// so no case sends a real signal; the last case reads a real process. Who
// asks for it, and when, is in test-support/agent-host-work-routes.test.ts.
import { afterEach, describe, expect, it } from "bun:test";
import { readProcRow, type ProcRow, type ProcTable } from "./proc-table.ts";
import {
  checkedLeftProcesses,
  checkedProcessSession,
  checkedSessionRequest,
  endProcessSession,
  processesLeft,
  seesSessionLeader,
  setProcessSessionDepsForTests,
} from "./process-session-end.ts";

const OWN = 900;

afterEach(() => setProcessSessionDepsForTests(null));

const row = (sid: number, starttime: string, zombie?: true): ProcRow => ({
  ppid: 1,
  threads: 1,
  sid,
  starttime,
  ...(zombie ? { zombie } : {}),
});

function fake(rows: [number, ProcRow][]) {
  const table: ProcTable = new Map(rows);
  const sent: [number, string][] = [];
  const onKill = new Map<number, () => void>();
  setProcessSessionDepsForTests({
    table: () => new Map(table),
    name: (pid) => `p${pid}`,
    kill: (pid, signal) => {
      sent.push([pid, signal]);
      const act = onKill.get(pid);
      if (act) act();
      else if (signal === "SIGKILL") table.delete(pid);
    },
    ownSid: () => OWN,
    sleep: () => Bun.sleep(0),
  });
  return { table, sent, onKill };
}

const errno = (code: string) => () => {
  throw Object.assign(new Error(code), { code });
};
const pids = (left: { pid: number }[]) => left.map((p) => p.pid).sort();

describe("the processes of a session", () => {
  const rows: [number, ProcRow][] = [
    [100, row(100, "50")],
    [101, row(100, "60")],
    // Dead, and never collected in a container without an init.
    [102, row(100, "61", true)],
    [200, row(200, "50")],
    // A child of the shell in a session of its own.
    [201, row(201, "62")],
  ];

  it("are the live ones with its id, by pid and short name", () => {
    const { sent } = fake(rows);
    expect(processesLeft({ sid: 100, starttime: "50" })).toEqual([
      { pid: 100, name: "p100" },
      { pid: 101, name: "p101" },
    ]);
    expect(sent).toEqual([]);
  });

  it("still count after the leader ended, also when nobody read its start", () => {
    fake(rows.slice(1));
    for (const session of [{ sid: 100, starttime: "50" }, { sid: 100 }])
      expect(pids(processesLeft(session))).toEqual([101]);
  });

  it("are none once the id belongs to a newer session, and that one gets no signal", async () => {
    const { sent } = fake([
      [100, row(100, "99")],
      [101, row(100, "99")],
    ]);
    for (const session of [{ sid: 100, starttime: "50" }, { sid: 100 }]) {
      expect(processesLeft(session)).toEqual([]);
      expect(await endProcessSession(session, "SIGKILL")).toEqual([]);
    }
    expect(sent).toEqual([]);
  });

  it("have a leader that is seen only with its start and its own session", () => {
    fake([...rows, [300, row(100, "50")]]);
    expect(
      [
        { sid: 100, starttime: "50" },
        { sid: 100, starttime: "51" },
        { sid: 300, starttime: "50" },
        { sid: 400, starttime: "50" },
      ].map(seesSessionLeader),
    ).toEqual([true, false, false, false]);
  });
});

describe("the end of a session", () => {
  const session = { sid: 100, starttime: "50" };

  it("asks each process once, by its own pid, and says what is left", async () => {
    const { table, sent, onKill } = fake([
      [100, row(100, "50")],
      [101, row(100, "60")],
      [200, row(200, "50")],
    ]);
    onKill.set(101, () => table.delete(101));
    expect(pids(await endProcessSession(session, "SIGTERM"))).toEqual([100]);
    expect(sent.sort()).toEqual([
      [100, "SIGTERM"],
      [101, "SIGTERM"],
    ]);
  });

  it("goes on by force until the processes that start meanwhile are gone too", async () => {
    const { table, sent, onKill } = fake([
      [101, row(100, "60")],
      [102, row(100, "61")],
      [200, row(200, "50")],
    ]);
    onKill.set(101, () => {
      table.delete(101);
      table.set(103, row(100, "70"));
    });
    // It ended between the list and the signal.
    onKill.set(102, () => {
      table.delete(102);
      errno("ESRCH")();
    });
    expect(await endProcessSession(session, "SIGKILL")).toEqual([]);
    expect(pids(sent.map(([pid]) => ({ pid })))).toEqual([101, 102, 103]);
    expect([...table.keys()]).toEqual([200]);
  });

  it("names a process that it may not signal, and still ends the others", async () => {
    const { table, onKill } = fake([
      [101, row(100, "60")],
      [102, row(100, "61")],
    ]);
    onKill.set(101, errno("EPERM"));
    expect(await endProcessSession(session, "SIGKILL")).toEqual([
      { pid: 101, name: "p101" },
    ]);
    expect([...table.keys()]).toEqual([101]);
  }, 10_000);

  it("refuses the session of init, no session and its own", async () => {
    const { sent } = fake(
      [0, 1, OWN].flatMap((sid): [number, ProcRow][] => [
        [sid || 5, row(sid, "50")],
        [sid + 10, row(sid, "60")],
      ]),
    );
    for (const sid of [0, 1, OWN, -100, 1.5, NaN]) {
      const outcome = await endProcessSession({ sid }, "SIGKILL").then(
        () => "ended",
        () => "refused",
      );
      expect([sid, outcome]).toEqual([sid, "refused"]);
    }
    expect(sent).toEqual([]);
  });
});

describe("the messages about a session", () => {
  const good = { sid: 100, starttime: "50" };
  const refuses = (check: (value: unknown) => unknown, values: unknown[]) => {
    for (const value of values)
      expect(() => check(value), JSON.stringify(value)).toThrow();
  };

  it("take a whole session, request and answer", () => {
    expect(checkedProcessSession(good)).toEqual(good);
    expect(checkedProcessSession({ sid: 100 })).toEqual({ sid: 100 });
    for (const signal of ["SIGTERM", "SIGKILL", null] as const)
      expect(checkedSessionRequest({ session: good, signal })).toEqual({
        session: good,
        signal,
      });
    expect(checkedLeftProcesses([])).toEqual([]);
    expect(checkedLeftProcesses([{ pid: 7, name: "sleep" }])).toEqual([
      { pid: 7, name: "sleep" },
    ]);
  });

  it("refuse anything else: a bad answer never means that nothing is left", () => {
    const badSessions = [
      null,
      {},
      ...[0, 1, -100, 1.5, "100"].map((sid) => ({ ...good, sid })),
      ...["", "x", "-5", 50].map((starttime) => ({ ...good, starttime })),
    ];
    refuses(checkedProcessSession, badSessions);
    refuses(checkedSessionRequest, [
      null,
      { session: good },
      { session: good, signal: "SIGSTOP" },
      ...badSessions.map((session) => ({ session, signal: null })),
    ]);
    refuses(checkedLeftProcesses, [
      null,
      undefined,
      {},
      0,
      [null],
      [{ pid: 7 }],
      [{ pid: "7", name: "sleep" }],
      [{ pid: 0, name: "sleep" }],
    ]);
  });
});

describe.skipIf(process.platform !== "linux")("a real session", () => {
  it("is found with the short name of its process, never its arguments", async () => {
    // Ends by itself when its input closes.
    const child = Bun.spawn(["cat", "-", "/dev/null"], {
      stdin: "pipe",
      stdout: "ignore",
      detached: true,
    });
    try {
      const { starttime } = readProcRow("/proc", child.pid)!;
      const session = { sid: child.pid, starttime };
      expect(processesLeft(session)).toEqual([{ pid: child.pid, name: "cat" }]);
      expect(seesSessionLeader(session)).toBe(true);
    } finally {
      void child.stdin.end();
      await child.exited;
    }
    expect(processesLeft({ sid: child.pid })).toEqual([]);
  });
});
