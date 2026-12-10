// The plans of a member or agent move, and the office move's read of the
// session folders, read each agent's sessions.json strictly (task
// d0bfc030). The properties: a sessions.json that cannot be read (a folder
// in its place, bad JSON) fails the plan with an error that names the
// agent, also when an agent before it reads well; a missing sessions.json
// is an agent with no conversations, and the plan goes on.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { join, resolve } from "path";
import { STATE_ROOT } from "../config.ts";
import { claudeConfigRoot } from "../claude-session-root.ts";
import { buildOfficeEnv } from "../env-loader.ts";
import { claudeProjectDir } from "../cwd-utils.ts";
import { hostFor } from "../member-hosts.ts";
import {
  planAgentMoveIn,
  planMemberMove,
  type MemberMoveAgent,
} from "../member-move.ts";
import { planAgentMoveOut, planMemberMoveOut } from "../member-move-out.ts";
import { readSessionCwds, setSessionClaudeConfigDir } from "../persistence.ts";
import { officePersonalProviderHome } from "../provider-homes.ts";
import { createMember, deleteUserById } from "../users.ts";
import { removeManagedUserEnv } from "../user-env.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";

const SESSION = "5e551011-eeee-4bbb-8ccc-0123456789ab";
const CWD = "/tmp/member-move-sessions-read-cwd";

let alice = "";
let iso: IsolatedMember | null = null;
const created: string[] = [];
const scratch: string[] = [];

beforeEach(() => {
  const made = createMember(`ReadAlice${created.length}`, { role: "member" });
  if (!made.ok) throw new Error(made.error);
  alice = made.user.id;
  created.push(alice);
});

afterEach(() => {
  iso?.dispose();
  iso = null;
  rmSync(join(officePersonalProviderHome(alice, "claude"), ".."), {
    recursive: true,
    force: true,
  });
  for (const p of scratch.splice(0))
    rmSync(p, { recursive: true, force: true });
  for (const id of created.splice(0)) {
    removeManagedUserEnv(id);
    deleteUserById(id);
  }
});

const sessionsFile = (id: string) =>
  join(STATE_ROOT, "logs", id, "sessions.json");

// An agent whose name is not its id, so a message that names it is told
// apart from one that gives the id.
function agent(): MemberMoveAgent {
  const id = `agent-${crypto.randomUUID()}`;
  scratch.push(join(STATE_ROOT, "logs", id));
  return {
    id,
    name: `Mapper ${id.slice(-8)}`,
    agentType: "claude",
    cwd: CWD,
  };
}

// A Claude session of `a` with its transcript in the office root, so the
// whole-member and agent move-in plans list it.
function goodSession(a: MemberMoveAgent): void {
  setSessionClaudeConfigDir(a.id, SESSION, null);
  const dir = claudeProjectDir(CWD, {
    CLAUDE_CONFIG_DIR: resolve(claudeConfigRoot(buildOfficeEnv())),
  });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${SESSION}.jsonl`), "T");
  scratch.push(join(dir, `${SESSION}.jsonl`));
}

// A sessions.json written as the office writes it, with one session in the
// folder `cwd`.
function sessionIn(a: MemberMoveAgent, cwd: string): void {
  mkdirSync(join(sessionsFile(a.id), ".."), { recursive: true });
  writeFileSync(
    sessionsFile(a.id),
    JSON.stringify({ [SESSION]: { topic: null, lastModified: 1, cwd } }),
  );
}

// The two damaged forms. breakSessions asserts the file is in place and
// not missing (the condition the throw needs).
const BROKEN: [string, (a: MemberMoveAgent) => void][] = [
  [
    "a folder in place of sessions.json",
    (a) => mkdirSync(sessionsFile(a.id), { recursive: true }),
  ],
  [
    "a sessions.json with bad JSON",
    (a) => {
      mkdirSync(join(sessionsFile(a.id), ".."), { recursive: true });
      writeFileSync(sessionsFile(a.id), '{"5e551011-": {');
    },
  ],
];

function breakSessions(a: MemberMoveAgent, how: (a: MemberMoveAgent) => void) {
  how(a);
  expect(existsSync(sessionsFile(a.id))).toBe(true);
}

// The member is isolated once per test: the move-out plans need their host.
const memberOut = async (agents: MemberMoveAgent[]) => {
  iso ??= await isolateMember(alice);
  return planMemberMoveOut(alice, agents, hostFor(alice));
};
const agentOut = async (a: MemberMoveAgent) => {
  iso ??= await isolateMember(alice);
  return planAgentMoveOut(a, alice, hostFor(alice), []);
};
const outSessions = (p: ReturnType<typeof planMemberMoveOut>) =>
  p.sources.flatMap((s) =>
    s.kind === "claude-file"
      ? [`${s.session.agentId}/${s.session.sessionId}`]
      : [],
  );

describe("a sessions.json that cannot be read fails the plan, naming the agent", () => {
  for (const [label, how] of BROKEN) {
    // MUTANT: the lenient read (loadSessionsMap) at member-move.ts addSessions
    // (no throw); a wrap that gives the id, not the name.
    it(`move in of a member, after an agent that reads well: ${label}`, () => {
      const good = agent();
      goodSession(good);
      const bad = agent();
      breakSessions(bad, how);
      // The good agent alone plans its session (the read works at all).
      expect(
        planMemberMove(alice, [good]).claude.map((c) => c.agentId),
      ).toEqual([good.id]);
      expect(() => planMemberMove(alice, [good, bad])).toThrow(bad.name);
      if (how === BROKEN[0][1])
        expect(() => planMemberMove(alice, [good, bad])).toThrow("EISDIR");
    });

    // MUTANT: the lenient read at addSessions, through planAgentMoveIn.
    it(`move in of one agent: ${label}`, () => {
      const bad = agent();
      breakSessions(bad, how);
      expect(() => planAgentMoveIn(bad, null, alice, [])).toThrow(bad.name);
    });

    // MUTANT: the lenient read at member-move-out.ts planMemberMoveOut.
    it(`move out of a member, after an agent that reads well: ${label}`, async () => {
      const good = agent();
      setSessionClaudeConfigDir(good.id, SESSION, null);
      const bad = agent();
      breakSessions(bad, how);
      expect(outSessions(await memberOut([good]))).toEqual([
        `${good.id}/${SESSION}`,
      ]);
      expect(() =>
        planMemberMoveOut(alice, [good, bad], hostFor(alice)),
      ).toThrow(bad.name);
    });

    // MUTANT: the lenient read at member-move-out.ts planAgentMoveOut.
    it(`move out of one agent: ${label}`, async () => {
      const bad = agent();
      breakSessions(bad, how);
      iso ??= await isolateMember(alice);
      expect(() => planAgentMoveOut(bad, alice, hostFor(alice), [])).toThrow(
        bad.name,
      );
    });

    // MUTANT: the lenient read in readSessionCwds (the office move's
    // outside folders).
    it(`the session folders of the office move, after an agent that reads well: ${label}`, () => {
      const good = agent();
      sessionIn(good, `/srv/${good.id}`);
      const bad = agent();
      breakSessions(bad, how);
      expect(readSessionCwds([good])).toEqual([`/srv/${good.id}`]);
      expect(() => readSessionCwds([good, bad])).toThrow(bad.name);
    });
  }
});

describe("a missing sessions.json is an agent with no conversations", () => {
  // MUTANT: a strict read that does not check for the file (readFileSync
  // throws ENOENT) in readSessionsMapOf.
  it("every plan goes on, with the sessions of the other agents only", async () => {
    const good = agent();
    goodSession(good);
    const none = agent();
    expect(existsSync(sessionsFile(none.id))).toBe(false);

    expect(
      planMemberMove(alice, [none, good]).claude.map((c) => c.agentId),
    ).toEqual([good.id]);
    expect(planAgentMoveIn(none, null, alice, []).claude).toEqual([]);
    expect(outSessions(await memberOut([none, good]))).toEqual([
      `${good.id}/${SESSION}`,
    ]);
    expect(outSessions(await agentOut(none))).toEqual([]);
  });

  // MUTANT: readSessionCwds that throws on a missing file, or that drops
  // the sessions of the agents after it.
  it("the session folders of the office move are those of the other agents", () => {
    const good = agent();
    sessionIn(good, `/srv/${good.id}`);
    const none = agent();
    expect(existsSync(sessionsFile(none.id))).toBe(false);
    expect(readSessionCwds([none, good])).toEqual([`/srv/${good.id}`]);
    expect(readSessionCwds([none])).toEqual([]);
  });
});
