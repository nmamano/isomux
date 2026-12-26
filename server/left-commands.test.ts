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
