// Whether a connected member's runner answers now (server/member-hosts.ts,
// task d29ba18c). memberHostConnected stays true for a runner that stopped,
// so the office watches the runner's guard connection. The properties:
// - a runner is lost once it was gone for ten seconds without a break; each
//   failed try in between does not start the time again, and an answer ends it;
// - each return of a runner that was gone is told once, also after a short
//   gap and while the member's files move or their move did not finish; the
//   first answer after a connect is no return;
// - a host that is replaced or dropped is watched no more, and what it left
//   does not mark the next one;
// - hostAnswers: a runner that is gone and a host that is not ready do not
//   answer; an error the runner sent and a call that ran out of time do.
// The connection itself: server/agent-runner/process-stops.test.ts.
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { localAgentFs, type AgentHost } from "./agent-host.ts";
import {
  clearMemberMoving,
  connectMemberHost,
  createNotReadyHost,
  forgetMemberHost,
  hostAnswers,
  markMemberMoving,
  memberHostConnected,
  memberRunnerLost,
  onMemberRunnerBack,
  resetMemberHosts,
  setMemberHostDeps,
} from "./member-hosts.ts";
import {
  forgetMemberOsUser,
  memberOsUserState,
  recordMemberOsUser,
} from "./member-os-users.ts";
import {
  fixtureMemberHostDeps,
  isolateMember,
  type IsolatedMember,
} from "./test-support/member-host-fixture.ts";
import { createMember, deleteUserById } from "./users.ts";

let alice = "";
let iso: IsolatedMember;
let clock: ReturnType<typeof spyOn>;
// How far the clock is ahead of the real one.
let ahead = 0;
let made = 0;
const ends: (() => void)[] = [];

beforeEach(async () => {
  const user = createMember(`RunnerAnswers${made++}`, { role: "member" });
  if (!user.ok) throw new Error(user.error);
  alice = user.user.id;
  iso = await isolateMember(alice);
  ahead = 0;
  const real = performance.now.bind(performance);
  clock = spyOn(performance, "now").mockImplementation(() => real() + ahead);
});
afterEach(() => {
  clock.mockRestore();
  for (const end of ends.splice(0)) end();
  clearMemberMoving(alice);
  iso.dispose();
  deleteUserById(alice);
});

const gone = () => iso.member.tellAnswers(false);
const answers = () => iso.member.tellAnswers(true);
function returns(): string[] {
  const heard: string[] = [];
  ends.push(onMemberRunnerBack((userId) => heard.push(userId)));
  return heard;
}
const osUserOf = (userId: string) => {
  const state = memberOsUserState(userId);
  if (state.kind !== "isolated") throw new Error("not isolated");
  return state.osUser;
};

describe("a member's runner is lost", () => {
  it("after ten seconds without an answer, failed tries in between or not, until it answers", () => {
    ahead = 60_000;
    // A runner that said nothing yet connected a moment ago.
    expect(memberRunnerLost(alice)).toBe(false);
    answers();
    expect(memberRunnerLost(alice)).toBe(false);
    gone();
    expect(memberRunnerLost(alice)).toBe(false);
    ahead += 9_000;
    gone();
    expect(memberRunnerLost(alice)).toBe(false);
    ahead += 1_001;
    expect(memberRunnerLost(alice)).toBe(true);
    // It stays the member's host: work starts at the next call that it answers.
    expect(memberHostConnected(alice)).toBe(true);
    answers();
    expect(memberRunnerLost(alice)).toBe(false);
    // Two short gaps are not one long one.
    gone();
    ahead += 9_000;
    answers();
    gone();
    ahead += 9_000;
    expect(memberRunnerLost(alice)).toBe(false);
    ahead += 1_001;
    expect(memberRunnerLost(alice)).toBe(true);
  });
});

describe("the return of a member's runner", () => {
  it("is told once for each time it was gone, however short, and not for the first answer", () => {
    const heard = returns();
    answers();
    expect(heard).toEqual([]);
    gone();
    gone();
    expect(heard).toEqual([]);
    answers();
    answers();
    expect(heard).toEqual([alice]);
    gone();
    ahead += 20_000;
    answers();
    expect(heard).toEqual([alice, alice]);
  });

  // The put-back of a failed switch-off needs it then (task e0c9869b).
  it("is told while the member's files move, and when their move did not finish", () => {
    const heard = returns();
    markMemberMoving(alice);
    gone();
    answers();
    expect(heard).toEqual([alice]);
    clearMemberMoving(alice);
    recordMemberOsUser(alice, osUserOf(alice), { moving: true });
    gone();
    answers();
    expect(heard).toEqual([alice, alice]);
  });

  it("reaches each listener when one throws, and none that ended", () => {
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      const ended: string[] = [];
      onMemberRunnerBack((userId) => ended.push(userId))();
      ends.push(
        onMemberRunnerBack(() => {
          throw new Error("a listener broke");
        }),
      );
      const heard = returns();
      gone();
      answers();
      expect([heard, ended]).toEqual([[alice], []]);
    } finally {
      errors.mockRestore();
    }
  });
});

describe("the watch of a member's runner", () => {
  // Each way that a connected host goes, from a runner that is lost.
  const DROPS: [string, () => unknown][] = [
    ["forgotten", () => forgetMemberHost(alice)],
    ["reset", () => resetMemberHosts()],
    [
      "refused at a connect",
      async () => {
        setMemberHostDeps({
          ...fixtureMemberHostDeps(),
          connectRunner: () => Promise.reject(new Error("no runner")),
        });
        expect(await connectMemberHost(alice)).toBe(false);
      },
    ],
    [
      "without a record at a connect",
      async () => {
        forgetMemberOsUser(alice);
        expect(await connectMemberHost(alice)).toBe(false);
      },
    ],
  ];
  for (const [how, drop] of DROPS)
    it(`ends with a host that is ${how}`, async () => {
      const errors = spyOn(console, "error").mockImplementation(() => {});
      try {
        const heard = returns();
        expect(iso.member.answerWatches()).toBe(1);
        gone();
        ahead += 20_000;
        expect(memberRunnerLost(alice)).toBe(true);
        await drop();
        expect(iso.member.answerWatches()).toBe(0);
        expect(memberRunnerLost(alice)).toBe(false);
        expect(heard).toEqual([]);
      } finally {
        errors.mockRestore();
      }
    });

  it("goes to the new host at a second connect, which starts as one that answers", async () => {
    const heard = returns();
    gone();
    ahead += 20_000;
    expect(memberRunnerLost(alice)).toBe(true);
    expect(await connectMemberHost(alice)).toBe(true);
    // One watch: the old one ended.
    expect(iso.member.answerWatches()).toBe(1);
    expect(memberRunnerLost(alice)).toBe(false);
    answers();
    expect(heard).toEqual([]);
    gone();
    ahead += 20_000;
    expect(memberRunnerLost(alice)).toBe(true);
  });
});

describe("hostAnswers", () => {
  const failing = (code?: string): AgentHost => ({
    ...iso.member.host,
    fs: {
      ...localAgentFs,
      exists: () =>
        Promise.reject(Object.assign(new Error("stand-in"), { code })),
    },
  });
  it("is false for a runner that is gone and a host that is not ready only", async () => {
    const rows: [string, AgentHost, boolean][] = [
      ["a runner that answers", iso.member.host, true],
      ["a closed connection", failing("ECONNRESET"), false],
      ["a host not ready", createNotReadyHost(alice, "test"), false],
      ["an error the runner sent", failing("EACCES"), true],
      ["an error with no code", failing(), true],
      ["no answer in time", failing("ETIMEDOUT"), true],
    ];
    for (const [label, host, expected] of rows)
      expect([label, await hostAnswers(host)]).toEqual([label, expected]);
  });
});
