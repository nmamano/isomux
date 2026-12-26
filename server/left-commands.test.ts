// The end of what the commands of an engine session left, asked on one host
// (server/left-commands.ts): what the office makes of the answer of a
// member's runner. The host and the office's process table are stand-ins.
// Which programs count is in marked-process-end.test.ts, and who asks is in
// test-support/agent-host-work-routes.test.ts.
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  AgentHostLostError,
  OFFICE_MARKER,
  type AgentHost,
} from "./agent-host.ts";
import { MAX_FRAME_BYTES } from "./agent-runner/frames.ts";
import { endLeftCommands } from "./left-commands.ts";
import {
  setMarkedProcessDepsForTests,
  type MarkedProcess,
} from "./marked-process-end.ts";
import { MEMBER_HOST_NOT_READY } from "./member-hosts.ts";

const OWNERS = ["agent-1700000000000-aaaa"];
const job: MarkedProcess = { pid: 101, name: "nohup-job", starttime: "50" };

afterEach(() => setMarkedProcessDepsForTests(null));

// A member's host whose runner gives these answers in turn, and then the last
// one again; the office sees the processes in `seen`.
function runner(answers: unknown[], seen: MarkedProcess[] = []) {
  const calls: [string, unknown][] = [];
  const signals: number[] = [];
  setMarkedProcessDepsForTests({
    table: () =>
      new Map(
        seen.map(({ pid, starttime }) => [
          pid,
          { ppid: 1, threads: 1, sid: pid, starttime },
        ]),
      ),
    marker: () => null,
    name: () => "",
    kill: (pid) => void signals.push(pid),
    sleep: () => Bun.sleep(0),
  });
  const host = {
    kind: "runner",
    member: "alice",
    runEntry: async (name: string, input: unknown) => {
      const answer = answers[Math.min(calls.length, answers.length - 1)];
      calls.push([name, input]);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as unknown as AgentHost;
  return { host, calls, signals };
}

const outcome = (end: Promise<void>) =>
  end.then(
    () => "went on",
    (err: Error) => err.message,
  );
const nothing = { found: [], left: [] };
const lost = new AgentHostLostError("the runner is gone");
const notReady = Object.assign(new Error("not ready"), {
  code: MEMBER_HOST_NOT_READY,
});

describe("the end of left commands on a member's host", () => {
  it("asks their runner once, for these owners of this office", async () => {
    const { host, calls } = runner([{ found: [job], left: [] }]);
    expect(await outcome(endLeftCommands(host, OWNERS, "123"))).toBe("went on");
    expect(calls).toEqual([
      [
        "marked-process-end",
        { office: OFFICE_MARKER, owners: OWNERS, startedBefore: "123" },
      ],
    ]);
  });

  it("fails with the name of each program that goes on, for the runner or for the office", async () => {
    const other = { pid: 102, name: "other-job", starttime: "60" };
    // The office does not see that host: the answer alone counts.
    const answered = runner([{ found: [job, other], left: [job, other] }]);
    const both = await outcome(endLeftCommands(answered.host, OWNERS));
    expect(both).toContain("nohup-job");
    expect(both).toContain("other-job");
    // The runner says that it ended, and the office still sees it.
    const seen = runner([{ found: [job, other], left: [] }], [job]);
    const one = await outcome(endLeftCommands(seen.host, OWNERS));
    expect(one).toContain("nohup-job");
    expect(one).not.toContain("other-job");
    // Never a signal of the office to a process that the answer names.
    expect([answered.signals, seen.signals]).toEqual([[], []]);
  });

  it("goes on when the pid of a program that ended belongs to another process", async () => {
    const { host } = runner(
      [{ found: [job], left: [] }],
      [{ ...job, starttime: "99" }],
    );
    expect(await outcome(endLeftCommands(host, OWNERS))).toBe("went on");
  });

  // The runs of a schedule that runs each minute, in six weeks.
  const MANY = Array.from(
    { length: 60_000 },
    (_, i) => `cronrun-${i.toString(16).padStart(8, "0")}`,
  );
  const ownersOf = (calls: [string, unknown][]) =>
    calls.map(([, input]) => (input as { owners: string[] }).owners);

  it("asks for more owners than one request can hold in several, each owner once", async () => {
    const { host, calls } = runner([nothing]);
    expect(JSON.stringify(MANY).length).toBeGreaterThan(MAX_FRAME_BYTES);
    expect(await outcome(endLeftCommands(host, MANY, "123"))).toBe("went on");
    expect(ownersOf(calls).flat()).toEqual(MANY);
    for (const [, input] of calls) {
      expect(input).toMatchObject({
        office: OFFICE_MARKER,
        startedBefore: "123",
      });
      // Room for what the frame adds.
      expect(JSON.stringify(input).length).toBeLessThan(MAX_FRAME_BYTES * 0.9);
    }
  });

  it("asks each request also after one that did not end all or lost the runner, and none of a runner that is not there", async () => {
    const other = { pid: 102, name: "other-job", starttime: "60" };
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      const both = runner([
        { found: [job], left: [job] },
        { found: [other], left: [other] },
        nothing,
      ]);
      const said = await outcome(endLeftCommands(both.host, MANY));
      expect(said).toContain("nohup-job");
      expect(said).toContain("other-job");
      expect(ownersOf(both.calls).flat()).toEqual(MANY);

      const back = runner([
        lost,
        lost,
        lost,
        { found: [other], left: [other] },
        nothing,
      ]);
      expect(await outcome(endLeftCommands(back.host, MANY))).toContain(
        "other-job",
      );
      expect(new Set(ownersOf(back.calls).flat()).size).toBe(MANY.length);
      // It does not write out thousands of ids.
      for (const line of log.mock.calls)
        expect(line.join(" ").length).toBeLessThan(1_000);

      const gone = runner([notReady]);
      expect(await outcome(endLeftCommands(gone.host, MANY))).toBe("went on");
      expect(gone.calls).toHaveLength(1);
    } finally {
      log.mockRestore();
    }
  }, 20_000);

  it("gives up only a runner that is gone, and says so in the log", async () => {
    const rows: [string, unknown[], number, "went on" | "fails"][] = [
      ["gone", [lost], 3, "went on"],
      ["back, and nothing is left", [lost, lost, nothing], 3, "went on"],
      [
        "back, and a program goes on",
        [lost, { found: [job], left: [job] }],
        2,
        "fails",
      ],
      ["back, and the step fails", [lost, new Error("it failed")], 2, "fails"],
      ["not there at all", [notReady], 1, "went on"],
      ["there, and the step fails", [new Error("it failed")], 1, "fails"],
      ["there, and answers nonsense", [null], 1, "fails"],
    ];
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const [name, answers, asked, end] of rows) {
        const { host, calls } = runner(answers);
        log.mockClear();
        const got = await outcome(endLeftCommands(host, OWNERS));
        expect([
          name,
          calls.length,
          got === "went on" ? "went on" : "fails",
        ]).toEqual([name, asked, end]);
        if (name === "gone") expect(log).toHaveBeenCalled();
      }
    } finally {
      log.mockRestore();
    }
  }, 20_000);
});
