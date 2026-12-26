// The programs that the commands of an engine session left running, found by
// the marker in their environment (server/marked-process-end.ts): which ones
// count, and which ones get a signal. The table, the markers and the kill are
// stand-ins, so no case sends a real signal; the last cases read real
// processes. Who asks for it, and when, is in
// test-support/agent-host-work-routes.test.ts.
import { afterEach, describe, expect, it } from "bun:test";
import {
  bootTicksNow,
  checkedMarkedAnswer,
  checkedMarkedRequest,
  endMarkedProcesses,
  setMarkedProcessDepsForTests,
  stillRunning,
  uptimeTicks,
} from "./marked-process-end.ts";
import {
  mintProcessMarker,
  PROCESS_MARKER_ENV,
  type ProcessMarker,
} from "./process-guard.ts";
import { readProcRow } from "./proc-table.ts";

const OFFICE = "0123456789abcdef";
const PAT = "agent-1700000000000-aaaa";
const RUN = "cronrun-1700000000000-bbbb";
const OWN = 900;

afterEach(() => setMarkedProcessDepsForTests(null));

const markerOf = (over: Partial<ProcessMarker> = {}) =>
  mintProcessMarker({ office: OFFICE, kind: "session", owner: PAT, ...over });

interface Fake {
  marker?: string | null;
  start?: number;
  ppid?: number;
  zombie?: true;
  name?: string;
}

function fake(processes: Record<number, Fake>) {
  const live = new Map(
    Object.entries(processes).map(([pid, one]) => [Number(pid), one]),
  );
  const sent: [number, string][] = [];
  const onKill = new Map<number, (signal: string) => void>();
  setMarkedProcessDepsForTests({
    table: () =>
      new Map(
        [...live].map(([pid, { start = 50, ppid = 1, zombie }]) => [
          pid,
          {
            ppid,
            threads: 1,
            sid: pid,
            starttime: String(start),
            ...(zombie ? { zombie } : {}),
          },
        ]),
      ),
    marker: (pid) => live.get(pid)?.marker ?? null,
    name: (pid) => live.get(pid)?.name ?? `p${pid}`,
    kill: (pid, signal) => {
      sent.push([pid, signal]);
      const act = onKill.get(pid);
      if (act) act(signal);
      else live.delete(pid);
    },
    ownPid: OWN,
    // The time of the real waits, without their length.
    sleep: () => Bun.sleep(0),
  });
  return { live, sent, onKill };
}

const pids = (list: { pid: number }[]) =>
  list.map(({ pid }) => pid).sort((a, b) => a - b);
const reached = (sent: [number, string][], signal: string) =>
  [...new Set(sent.filter(([, s]) => s === signal).map(([pid]) => pid))].sort(
    (a, b) => a - b,
  );
const end = (over: Partial<Parameters<typeof endMarkedProcesses>[0]> = {}) =>
  endMarkedProcesses({ office: OFFICE, owners: [PAT], ...over });

describe("the programs of the sessions of an owner", () => {
  it("are those with this office, a session's kind and an owner that is asked for, each exactly", async () => {
    const mine = markerOf();
    const { live, sent } = fake({
      101: { marker: mine },
      102: { marker: mine },
      // An earlier session of the same agent.
      103: { marker: markerOf(), start: 60 },
      104: { marker: markerOf({ owner: RUN }) },
      // The engine server that several sessions share.
      201: { marker: markerOf({ kind: "server" }) },
      202: { marker: markerOf({ office: "fedcba9876543210" }) },
      203: { marker: markerOf({ owner: `${PAT}a` }) },
      204: { marker: markerOf({ owner: PAT.slice(0, -1) }) },
      205: { marker: markerOf({ owner: `x.${PAT}` }) },
      206: { marker: markerOf({ owner: null }) },
      207: { marker: null },
      208: { marker: PAT },
      // Dead, and never collected in a container without an init.
      209: { marker: mine, zombie: true },
    });
    const { found, left } = await end({ owners: [PAT, RUN] });
    expect(left).toEqual([]);
    expect(pids(found)).toEqual([101, 102, 103, 104]);
    expect(found.find((one) => one.pid === 103)).toEqual({
      pid: 103,
      name: "p103",
      starttime: "60",
    });
    // Each went at the request: no force.
    expect(sent.sort()).toEqual([
      [101, "SIGTERM"],
      [102, "SIGTERM"],
      [103, "SIGTERM"],
      [104, "SIGTERM"],
    ]);
    expect(pids([...live.keys()].map((pid) => ({ pid })))).toEqual([
      201, 202, 203, 204, 205, 206, 207, 208, 209,
    ]);
  });

  it("are never the process that looks or one above it, also with the marker", async () => {
    const marker = markerOf();
    const { sent } = fake({
      1: { marker, ppid: 0 },
      700: { marker, ppid: 1 },
      800: { marker, ppid: 700 },
      [OWN]: { marker, ppid: 800 },
      // Beside them, and below the one that looks.
      801: { marker, ppid: 700 },
      901: { marker, ppid: OWN },
    });
    const { found, left } = await end();
    expect([pids(found), left]).toEqual([[801, 901], []]);
    expect(reached(sent, "SIGTERM")).toEqual([801, 901]);
  });

  it("get SIGTERM once, time to end, and then SIGKILL, also those that start meanwhile", async () => {
    const marker = markerOf();
    const { live, sent, onKill } = fake({
      101: { marker },
      102: { marker },
      103: { marker },
    });
    // 101 ends at the request; 102 ignores it and leaves a child when it is
    // killed; 103 ended between the list and the signal.
    onKill.set(102, (signal) => {
      if (signal !== "SIGKILL") return;
      live.delete(102);
      live.set(104, { marker, start: 70 });
    });
    onKill.set(103, () => {
      live.delete(103);
      throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
    });
    const { found, left } = await end();
    expect([left, [...live.keys()]]).toEqual([[], []]);
    expect(sent.filter(([pid, s]) => pid === 102 && s === "SIGTERM")).toEqual([
      [102, "SIGTERM"],
    ]);
    expect(reached(sent, "SIGKILL")).toEqual([102, 104]);
    expect(pids(found)).toEqual([101, 102, 103, 104]);
  });

  it("that no signal ends are named, with a clean name, and the others still end", async () => {
    const marker = markerOf();
    const { live, onKill } = fake({
      101: { marker, name: "roots\u001b[2J-job\n" },
      102: { marker },
    });
    onKill.set(101, () => {
      throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
    });
    const { left } = await end();
    expect(left).toEqual([{ pid: 101, name: "roots[2J-job", starttime: "50" }]);
    expect([...live.keys()]).toEqual([101]);
  }, 15_000);

  it("get no second signal once their pid belongs to another process", async () => {
    const marker = markerOf();
    const { live, sent, onKill } = fake({ 101: { marker } });
    onKill.set(101, () => live.set(101, { marker: null, start: 99 }));
    const { found, left } = await end();
    expect([pids(found), left]).toEqual([[101], []]);
    expect(sent).toEqual([[101, "SIGTERM"]]);
  });
});

describe("with a limit of time", () => {
  it("a session counts with all of its programs when one of them started in time; a later session does not", async () => {
    // The numbers have different lengths: an order of texts fails here.
    const [old, atLimit, revived] = [markerOf(), markerOf(), markerOf()];
    const { sent } = fake({
      101: { marker: old, start: 999 },
      102: { marker: old, start: 1_500 },
      103: { marker: atLimit, start: 1_000 },
      201: { marker: revived, start: 1_001 },
      202: { marker: revived, start: 10_000 },
    });
    const { found, left } = await end({ startedBefore: "1000" });
    expect([pids(found), left]).toEqual([[101, 102, 103], []]);
    expect(reached(sent, "SIGTERM")).toEqual([101, 102, 103]);
  });

  it("a program that starts after the first one of its session ended still counts", async () => {
    const marker = markerOf();
    const { live, onKill } = fake({ 101: { marker, start: 900 } });
    onKill.set(101, () => {
      live.delete(101);
      live.set(102, { marker, start: 1_100 });
    });
    const { found, left } = await end({ startedBefore: "1000" });
    expect([pids(found), left, [...live.keys()]]).toEqual([[101, 102], [], []]);
  });
});

describe("what still runs of a list", () => {
  it("is each with its pid and its start, and not the dead", () => {
    fake({
      101: { start: 50 },
      102: { start: 51 },
      103: { start: 50, zombie: true },
    });
    const list = [101, 102, 103, 104].map((pid) => ({
      pid,
      name: `p${pid}`,
      starttime: "50",
    }));
    expect(stillRunning(list)).toEqual([list[0]]);
  });
});

describe("the messages about marked programs", () => {
  const request = { office: OFFICE, owners: [PAT, RUN], startedBefore: "123" };
  const one = { pid: 7, name: "sleep", starttime: "50" };
  const refuses = (check: (value: unknown) => unknown, values: unknown[]) => {
    for (const value of values)
      expect(() => check(value), JSON.stringify(value)).toThrow();
  };

  it("take a whole request and answer", () => {
    const { startedBefore: _, ...noLimit } = request;
    for (const value of [request, noLimit])
      expect(checkedMarkedRequest(value)).toEqual(value);
    for (const value of [
      { found: [], left: [] },
      { found: [one], left: [one] },
    ])
      expect(checkedMarkedAnswer(value)).toEqual(value);
    // The name goes into the reason of a failed move.
    expect(
      checkedMarkedAnswer({
        found: [],
        left: [{ ...one, name: "a\u001bb".padEnd(500, "x") }],
      }).left[0].name,
    ).toMatch(/^ab.{1,60}$/);
  });

  it("refuse anything else: never an empty owner, never a bad answer as nothing left", () => {
    refuses(checkedMarkedRequest, [
      null,
      {},
      { ...request, office: "" },
      { ...request, office: undefined },
      { ...request, owners: PAT },
      { ...request, owners: [""] },
      { ...request, owners: [PAT, ""] },
      { ...request, owners: [PAT, null] },
      { ...request, startedBefore: 123 },
      { ...request, startedBefore: "" },
      { ...request, startedBefore: "soon" },
    ]);
    refuses(checkedMarkedAnswer, [
      null,
      undefined,
      [],
      {},
      { found: [] },
      { left: [] },
      { found: [one], left: null },
      { found: [{ ...one, pid: 0 }], left: [] },
      { found: [{ ...one, pid: "7" }], left: [] },
      { found: [{ pid: 7, name: "sleep" }], left: [] },
      { found: [], left: [{ ...one, starttime: 50 }] },
      { found: [], left: [{ pid: 7, starttime: "50" }] },
    ]);
  });
});

describe("the text of /proc/uptime", () => {
  it("gives the exact count of 1/100 s, in the form of a start time", () => {
    const ticks = (seconds: string) => uptimeTicks(`${seconds} 1234.56\n`);
    // As a float, 66632.26 * 100 is 6663225.999999999.
    expect(ticks("66632.26")).toBe("6663226");
    expect(ticks("100.00")).toBe("10000");
    expect(ticks("0.05")).toBe("5");
    expect(ticks("0.00")).toBe("0");
  });

  it("gives nothing in any other form, never a count in another unit", () => {
    for (const text of ["", "up 12.34\n", "66632 1234\n", "66632.2 1234.5\n"])
      expect({ text, ticks: uptimeTicks(text) ?? null }).toEqual({
        text,
        ticks: null,
      });
  });
});

describe.skipIf(process.platform !== "linux")("real processes", () => {
  // Each ends by itself when its input closes.
  const program = (env: Record<string, string>) =>
    Bun.spawn(["cat", "-", "/dev/null"], {
      stdin: "pipe",
      stdout: "ignore",
      env: { PATH: process.env.PATH!, ...env },
      detached: true,
    });

  it("are found by the marker in their environment, and no other variable counts", async () => {
    // An office that no other process on this machine names.
    const office = `test-${crypto.randomUUID()}`;
    const marker = mintProcessMarker({ office, kind: "session", owner: PAT });
    const mine = program({ [PROCESS_MARKER_ENV]: marker });
    const other = program({
      OTHER: marker,
      [`X${PROCESS_MARKER_ENV}`]: marker,
    });
    const sent: number[] = [];
    // The signal is a stand-in: it closes the input.
    setMarkedProcessDepsForTests({
      kill: (pid) => {
        sent.push(pid);
        if (pid === mine.pid) void mine.stdin.end();
      },
    });
    try {
      const { starttime } = readProcRow("/proc", mine.pid)!;
      const seen = [{ pid: mine.pid, name: "cat", starttime }];
      expect(stillRunning(seen)).toEqual(seen);
      expect(await endMarkedProcesses({ office, owners: [PAT] })).toEqual({
        found: seen,
        left: [],
      });
      expect([...new Set(sent)]).toEqual([mine.pid]);
      await mine.exited;
      expect(stillRunning(seen)).toEqual([]);
    } finally {
      for (const one of [mine, other]) {
        void one.stdin.end();
        await one.exited;
      }
    }
  }, 15_000);

  it("start between two readings of the clock of their start times", async () => {
    const before = Number(bootTicksNow());
    const one = program({});
    try {
      const start = Number(readProcRow("/proc", one.pid)!.starttime);
      const after = Number(bootTicksNow());
      expect(before).toBeGreaterThan(0);
      expect(start).toBeGreaterThanOrEqual(before);
      expect(after).toBeGreaterThanOrEqual(start);
    } finally {
      void one.stdin.end();
      await one.exited;
    }
  });
});
