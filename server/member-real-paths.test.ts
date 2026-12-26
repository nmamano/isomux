// Where the paths in an isolated member's home lead, as their runner answers
// (member-real-paths.ts), on a stand-in runner. The member controls the
// runner, and the call blocks the office: a bad answer or none is null, and
// a silent runner is not asked again for a while. The check of one answer's
// shape is in test-support/member-app-host.test.ts.

import { describe, expect, it } from "bun:test";
import type { SyncReply } from "./member-app-host.ts";
import {
  createMemberRealPaths,
  REAL_PATHS_BOUND_MS,
  REAL_PATHS_BREAKER_MS,
} from "./member-real-paths.ts";
import {
  createFakeMemberRunner,
  type FakeMemberRunner,
} from "./test-support/fake-member-runner.ts";

const HOME = "/home/alice";

function runnerAt(home: string, uid: number): FakeMemberRunner {
  return createFakeMemberRunner({
    uid,
    home,
    agentRoot: `${home}/.isomux-agent`,
  });
}

// Alice and Bob, each with a runner on their own socket.
function setup(opts: { answer?: () => SyncReply; ready?: () => boolean } = {}) {
  const alice = runnerAt(HOME, 2001);
  const bob = runnerAt("/home/bob", 2002);
  const clock = { t: 1_000_000 };
  const bounds: number[] = [];
  const calls: string[] = [];
  const lines: string[] = [];
  const real = createMemberRealPaths({
    runner: (id) =>
      opts.ready && !opts.ready()
        ? null
        : { socketPath: `/run/${id}.sock`, uid: id === "alice" ? 2001 : 2002 },
    call: (socketPath, uid) => (request, input, boundMs) => {
      calls.push(`${socketPath} ${uid}`);
      bounds.push(boundMs);
      if (opts.answer) return opts.answer();
      return (uid === 2001 ? alice : bob).call(request, input, boundMs);
    },
    now: () => clock.t,
    log: (line) => void lines.push(line),
  });
  return { real, alice, bob, clock, bounds, calls, lines };
}

const reply = (text: string): SyncReply => ({
  control: { type: "fs" },
  stdout: Buffer.from(text),
  stderr: Buffer.alloc(0),
});

describe("the real path of a path in a member's home", () => {
  it("is where a link leads, in one call with a short bound", () => {
    const { real, alice, bounds, calls } = setup();
    alice.links.set(`${HOME}/project`, `${HOME}/.claude`);
    const answer = real("alice", [`${HOME}/project`, HOME])!;
    expect([answer.get(`${HOME}/project`), answer.get(HOME)]).toEqual([
      `${HOME}/.claude`,
      HOME,
    ]);
    expect(calls).toEqual(["/run/alice.sock 2001"]);
    expect(bounds).toEqual([REAL_PATHS_BOUND_MS]);
    expect(REAL_PATHS_BOUND_MS).toBeLessThanOrEqual(2_000);
  });

  // ~/.config is a link into a dotfiles folder and holds no opencode folder
  // yet. MUTANT: a path that is not there is taken as written.
  it("follows a link above a part that does not exist yet", () => {
    const { real, alice, calls } = setup();
    alice.links.set(`${HOME}/.config`, `${HOME}/dotfiles/config`);
    const answer = real("alice", [
      `${HOME}/.config/opencode`,
      `${HOME}/.config/opencode/plugins`,
      `${HOME}/none/below`,
    ])!;
    expect([
      answer.get(`${HOME}/.config/opencode`),
      answer.get(`${HOME}/.config/opencode/plugins`),
      answer.get(`${HOME}/none/below`),
    ]).toEqual([
      `${HOME}/dotfiles/config/opencode`,
      `${HOME}/dotfiles/config/opencode/plugins`,
      `${HOME}/none/below`,
    ]);
    expect(calls).toHaveLength(1);
  });

  it("stays as written when the runner can resolve no part of it", () => {
    const { real } = setup();
    const path = "/mnt/gone/project";
    const answer = real("alice", [path]);
    expect(answer).not.toBeNull();
    expect(answer!.get(path) ?? path).toBe(path);
  });

  // MUTANT: an answer kept from an earlier check.
  it("is asked again at the next check", () => {
    const { real, alice } = setup();
    alice.fs.set(`${HOME}/project`, { kind: "dir" });
    expect(real("alice", [`${HOME}/project`])!.get(`${HOME}/project`)).toBe(
      `${HOME}/project`,
    );
    alice.links.set(`${HOME}/project`, `${HOME}/.codex`);
    expect(real("alice", [`${HOME}/project`])!.get(`${HOME}/project`)).toBe(
      `${HOME}/.codex`,
    );
  });
});

describe("a runner that gives no answer", () => {
  it("is null with no call while the runner is not ready", () => {
    let ready = false;
    const { real, calls } = setup({ ready: () => ready });
    expect(real("alice", [HOME])).toBeNull();
    expect(calls).toEqual([]);
    // Not ready is no failure of the runner: the next check asks it.
    ready = true;
    expect(real("alice", [HOME])).not.toBeNull();
  });

  // MUTANT: no breaker (each check of the office waits the whole bound), or
  // one breaker for all members (one member stops another's agents).
  it("is null when it is silent, and is not asked again until the breaker closes; another member's still is", () => {
    const { real, alice, clock, calls } = setup();
    alice.hung = true;
    expect(real("alice", [HOME])).toBeNull();
    clock.t += REAL_PATHS_BREAKER_MS - 1_000;
    alice.hung = false;
    expect(real("alice", [HOME])).toBeNull();
    expect(calls).toHaveLength(1);
    expect(real("bob", ["/home/bob"])!.get("/home/bob")).toBe("/home/bob");
    clock.t += 2_000;
    expect(real("alice", [HOME])!.get(HOME)).toBe(HOME);
  });

  // MUTANT: an exception, or a map with what the bad answer holds.
  it("is null for an error or a malformed answer", () => {
    const BAD: [string, SyncReply][] = [
      [
        "an error",
        {
          control: { type: "error", code: "EPROTO", message: "unknown call" },
          stdout: Buffer.alloc(0),
          stderr: Buffer.alloc(0),
        },
      ],
      ["no JSON", reply("{")],
      ["too few paths", reply("[]")],
      ["a relative path", reply('["x"]')],
    ];
    for (const [label, answer] of BAD) {
      const { real } = setup({ answer: () => answer });
      expect({ label, answer: real("alice", [HOME]) }).toEqual({
        label,
        answer: null,
      });
    }
  });
});
