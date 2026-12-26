// The disable verb moves the member's files back (server/member-user-admin.ts,
// internal-docs/member-os-user-design.md 2.3; slice 1c-ii-b of task
// b94dfd25). The member is isolated and connected through the real connect
// (member-host-fixture.ts); each step of the move is a recording dep. The
// properties: the refusals come before any hold (not isolated, not
// connected, a move in progress); keepFiles holds and forgets the member with
// no move, and only when each of the member's apps is stopped (task 0b07e33e);
// a disable holds, plans and moves after the hold, writes the pins
// after the files, removes the member's copy after the pins, and forgets the
// record last; a failure at any step keeps the record and the member's copy,
// undoes the office's side once it was written, and releases.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  handleMemberUserAdmin,
  setMemberUserAdminDeps,
  type MemberUserAdminDeps,
} from "../member-user-admin.ts";
import {
  forgetMemberHost,
  hostFor,
  memberHostConnected,
  memberShareOf,
  onMemberHostForgotten,
} from "../member-hosts.ts";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { setMemberShareRoot } from "../member-runtime.ts";
import {
  forgetMemberOsUser,
  memberOsUsersPath,
  memberOsUserState,
  recordMemberOsUser,
  reloadMemberOsUsers,
} from "../member-os-users.ts";
import { officeAgentHost, type AgentHost } from "../agent-host.ts";
import type { MemberMoveOutPlan, MoveOutResult } from "../member-move-out.ts";
import {
  conversationsLeft,
  moveLeftWarnings,
  type MoveLeft,
} from "../member-move-left.ts";
import { createMember, deleteUserById } from "../users.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";

let iso: IsolatedMember;
let alice: string;
let steps: string[];
let seen: Record<string, string>;
let holds: (() => void)[];
const created: string[] = [];

beforeEach(async () => {
  const made = createMember(`DisAlice${created.length}`, { role: "member" });
  if (!made.ok) throw new Error(made.error);
  alice = made.user.id;
  created.push(alice);
  iso = await isolateMember(alice);
  steps = [];
  seen = {};
  holds = [];
});

afterEach(() => {
  for (const release of holds.splice(0)) release();
  setMemberUserAdminDeps(null);
  iso.dispose();
  for (const id of created.splice(0)) deleteUserById(id);
});

const PLAN = { userId: "", sources: [], personal: [] } as MemberMoveOutPlan;

// Every step recorded with the record state it saw; `fail` throws there.
// `waitHold` keeps the hold pending until releaseHolds().
function moveDeps(
  fail?: string,
  waitHold = false,
  left: MoveLeft[] = [],
  extra: Partial<MemberUserAdminDeps> = {},
) {
  const step = (name: string) => {
    steps.push(name);
    seen[name] = memberOsUserState(alice).kind;
    if (name === fail) throw new Error(`${name} failed`);
  };
  setMemberUserAdminDeps({
    support: { ok: true, shape: "installer" },
    holdMember: async () => {
      steps.push("hold");
      if (waitHold) await new Promise<void>((resolve) => holds.push(resolve));
      steps.push("held");
      return { serversLeft: false };
    },
    releaseMember: () => void steps.push("release"),
    memberAgents: () => [],
    moveHost: (userId) => (step("moveHost"), hostFor(userId) as AgentHost),
    planMoveOut: () => (step("plan"), PLAN),
    transferOut: async (): Promise<MoveOutResult> => {
      step("transfer");
      return {
        pins: [],
        left,
        undo: () => void steps.push("undo"),
        removeMemberCopy: async () => step("remove"),
        done: () => void steps.push("done"),
      };
    },
    applyPins: () => step("pins"),
    ...extra,
  });
}

const holdAnswers = (serversLeft: boolean) => async () => {
  steps.push("hold");
  return { serversLeft };
};
const HOLDS = { gaveUp: holdAnswers(true), stopped: holdAnswers(false) };

async function disable(body: Record<string, unknown> = {}) {
  const response = await handleMemberUserAdmin("/admin/member-user/disable", {
    member: alice,
    ...body,
  });
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}

describe("disable", () => {
  it("holds, plans after the hold, writes the pins after the files, removes the member's copy after the pins, and forgets the record last", async () => {
    moveDeps();
    expect(memberHostConnected(alice)).toBe(true);
    const answer = await disable();
    expect(answer.body).toMatchObject({ ok: true });
    expect(steps).toEqual([
      "hold",
      "held",
      "moveHost",
      "plan",
      "transfer",
      "pins",
      "remove",
      "release",
      "done",
    ]);
    for (const name of ["plan", "transfer", "pins", "remove"])
      expect([name, seen[name]]).toEqual([name, "isolated"]);
    expect(memberOsUserState(alice).kind).toBe("none");
    expect(hostFor(alice) === officeAgentHost()).toBe(true);
  });

  // Task b7fb422c.
  it("names the public apps that the move made private, also when it failed", async () => {
    for (const fail of ["transfer", undefined]) {
      moveDeps(fail, false, [], {
        appsLeave: async () => [
          { name: "gallery", running: true, madePrivate: true },
        ],
        appsArrive: () => {},
      });
      const { body } = await disable();
      expect([fail, body.ok]).toEqual([fail, fail === undefined]);
      expect(
        String(fail === undefined ? body.warnings : body.reason),
      ).toContain("gallery");
    }
  });

  // Task 0410d3d9: conversationsStay makes the root command keep the OS user
  // and its home (--delete-user). MUTANTS: the field left out (the home goes,
  // with the conversation in it); set for other files too (no --delete-user
  // of a member with a hard link in a plugin folder ever works).
  for (const { stays, left } of [
    {
      stays: "a conversation",
      left: [
        { kind: "conversation", agent: "Scout", reason: "links", path: "/p" },
      ] satisfies MoveLeft[],
    },
    {
      stays: "another file",
      left: [{ kind: "files", count: 2 }] satisfies MoveLeft[],
    },
  ])
    it(`answers what stayed in the member's home as warnings, and conversationsStay for a conversation only: ${stays}`, async () => {
      moveDeps(undefined, false, left);
      const { body } = await disable();
      const lines = moveLeftWarnings(left, "member");
      expect(lines).toHaveLength(1);
      expect(body).toMatchObject({ ok: true, warnings: lines });
      expect(body.conversationsStay ?? false).toBe(stays === "a conversation");
      expect(conversationsLeft(left)).toBe(stays === "a conversation");
    });

  for (const fail of ["plan", "transfer", "pins"])
    it(`keeps the record and the member's copy after a failure at ${fail}, and releases`, async () => {
      moveDeps(fail);
      const answer = await disable();
      expect(answer.body.ok).toBe(false);
      expect(steps).not.toContain("remove");
      expect(steps.filter((s) => s === "undo")).toHaveLength(
        fail === "pins" ? 1 : 0,
      );
      expect(steps.filter((s) => s === "release")).toHaveLength(1);
      expect(memberOsUserState(alice).kind).toBe("isolated");
      expect(memberHostConnected(alice)).toBe(true);
    });

  it("refuses a member whose runner is not connected, and holds nothing", async () => {
    moveDeps();
    forgetMemberHost(alice);
    const answer = await disable();
    expect([answer.status, answer.body.error]).toEqual([409, "not_connected"]);
    expect(steps).toEqual([]);
    expect(memberOsUserState(alice).kind).toBe("isolated");
  });

  it("with keepFiles, holds and then forgets the member with no move, even when not connected", async () => {
    moveDeps(undefined, true);
    forgetMemberHost(alice);
    const disabled = disable({ keepFiles: true });
    for (let i = 0; i < 200 && !steps.includes("hold"); i++) await Bun.sleep(1);
    await Bun.sleep(5);
    expect([steps, memberOsUserState(alice).kind]).toEqual([
      ["hold"],
      "isolated",
    ]);
    for (const release of holds.splice(0)) release();
    expect((await disabled).body).toEqual({ ok: true, kept: true });
    expect(steps).toEqual(["hold", "held", "release"]);
    expect(memberOsUserState(alice).kind).toBe("none");
  });

  // Task ba3a613d: the hold gave up on a runner that did not answer. The real
  // hold is member-hold-lost-runner.test.ts. A server that goes on there would
  // write in the files that move. MUTANT: the answer of the hold not read.
  it("moves nothing after a hold that could not stop the servers", async () => {
    moveDeps(undefined, false, [], { holdMember: HOLDS.gaveUp });
    const { body } = await disable();
    expect(body).toMatchObject({
      ok: false,
      ready: false,
      reason: expect.stringContaining("--keep-files"),
    });
    expect(steps).toEqual(["hold", "release"]);
    expect(memberOsUserState(alice).kind).toBe("isolated");
  });

  // Root ends each process of a user that the command made, once no member is
  // on it, and says so when one goes on. MUTANTS: a line for each user; none
  // for a shared one.
  for (const { user, hold, warns } of [
    { user: "made for this member", hold: "gaveUp", warns: false },
    { user: "adopted", hold: "gaveUp", warns: true },
    { user: "shared", hold: "gaveUp", warns: true },
    { user: "adopted", hold: "stopped", warns: false },
    { user: "shared", hold: "stopped", warns: false },
  ] as const)
    it(`with keepFiles, ${warns ? "says" : "does not say"} that a server may go on: a user ${user}, the hold ${hold}`, async () => {
      const state = memberOsUserState(alice);
      if (state.kind !== "isolated") throw new Error("not isolated");
      if (user === "adopted")
        recordMemberOsUser(alice, state.osUser, { adopted: true });
      let other: string | null = null;
      if (user === "shared") {
        const bob = createMember(`DisBob${created.length}`, { role: "member" });
        if (!bob.ok) throw new Error(bob.error);
        other = bob.user.id;
        created.push(other);
        recordMemberOsUser(other, state.osUser);
      }
      try {
        // Only the last answer says it: the call after appsStopped holds again.
        for (const mayRun of [true, false]) {
          moveDeps(undefined, false, [], {
            holdMember: HOLDS[hold],
            appsGiveUp: async () =>
              mayRun
                ? {
                    mayRun: [{ name: "gallery", unit: "isomux-app-g.service" }],
                    reason: "gallery may still run",
                    madePrivate: null,
                  }
                : { left: [] },
          });
          const { body } = await disable({ keepFiles: true });
          expect([mayRun, body.ok, body.warnings]).toEqual([
            mayRun,
            !mayRun,
            warns && !mayRun ? [expect.any(String)] : undefined,
          ]);
        }
        expect(memberOsUserState(alice).kind).toBe("none");
      } finally {
        if (other) forgetMemberOsUser(other);
      }
    });

  it("refuses a member with no OS user of their own", async () => {
    moveDeps();
    const bobMade = createMember(`DisBob${created.length}`, { role: "member" });
    if (!bobMade.ok) throw new Error(bobMade.error);
    created.push(bobMade.user.id);
    const response = await handleMemberUserAdmin("/admin/member-user/disable", {
      member: bobMade.user.id,
    });
    expect([
      response.status,
      ((await response.json()) as { error?: string }).error,
    ]).toEqual([409, "not_isolated"]);
    expect(steps).toEqual([]);
  });

  it("refuses a second disable while one moves, and holds nothing for it", async () => {
    moveDeps(undefined, true);
    const first = disable();
    for (let i = 0; i < 200 && !steps.includes("hold"); i++) await Bun.sleep(1);
    const second = await Promise.race([
      disable(),
      Bun.sleep(300).then(() => null),
    ]);
    const holdsAsked = steps.filter((s) => s === "hold").length;
    for (const release of holds.splice(0)) release();
    expect(second?.body.error).toBe("move_in_progress");
    expect(holdsAsked).toBe(1);
    expect((await first).body).toMatchObject({ ok: true });
  });
});

// Task 0b07e33e. The stop itself is member-app-move.test.ts; here it answers
// from a table. The root command reads the answer: a refusal keeps the record
// and names the units for root to stop, and the next call says which root did.
describe("a disable that gives the apps up", () => {
  const UNIT = "isomux-app-gallery.service";
  const MAY_RUN = {
    mayRun: [{ name: "gallery", unit: UNIT }],
    reason: "gallery may still run",
    madePrivate: null,
  };
  let asked: { userId: string; stopped: readonly string[]; kind: string }[];
  function gives(
    answer: Awaited<ReturnType<MemberUserAdminDeps["appsGiveUp"]>>,
  ) {
    asked = [];
    moveDeps(undefined, false, [], {
      appsGiveUp: async (userId, stopped) => {
        steps.push("apps");
        asked.push({ userId, stopped, kind: memberOsUserState(userId).kind });
        return answer;
      },
    });
  }
  // The member's entry, as a hand edit left it.
  function breakRecord() {
    const entries = JSON.parse(
      readFileSync(memberOsUsersPath(), "utf8"),
    ) as Record<string, unknown>;
    entries[alice] = { name: 7 };
    writeFileSync(memberOsUsersPath(), JSON.stringify(entries));
    reloadMemberOsUsers();
    expect(memberOsUserState(alice).kind).toBe("broken");
  }

  // MUTANTS: the record forgotten all the same (dies on the kind); the units
  // not named (root could stop none).
  it("keeps the record while an app may run, and names its unit", async () => {
    gives(MAY_RUN);
    const { status, body } = await disable({ keepFiles: true });
    expect([status, body]).toEqual([
      200,
      {
        ok: false,
        ready: false,
        reason: expect.stringContaining("gallery"),
        appsMayRun: [{ name: "gallery", unit: UNIT }],
      },
    ]);
    expect(steps).toEqual(["hold", "held", "apps", "release"]);
    expect(asked).toEqual([{ userId: alice, stopped: [], kind: "isolated" }]);
    expect(memberOsUserState(alice).kind).toBe("isolated");
    expect(memberHostConnected(alice)).toBe(true);
  });

  // Root closes the OS user only when no other member runs as it, and must
  // read that under its own lock: the first answer says it too. The line on
  // the private app is lost at the next call, where the app is private.
  it("says that the user stays, and which public app is private, while an app may run", async () => {
    const bob = createMember(`DisBob${created.length}`, { role: "member" });
    if (!bob.ok) throw new Error(bob.error);
    created.push(bob.user.id);
    const state = memberOsUserState(alice);
    if (state.kind !== "isolated") throw new Error("not isolated");
    recordMemberOsUser(bob.user.id, state.osUser);
    try {
      gives({ ...MAY_RUN, madePrivate: "gallery is private now" });
      expect((await disable({ keepFiles: true })).body).toMatchObject({
        ok: false,
        userStays: true,
        warnings: ["gallery is private now"],
        appsMayRun: [{ name: "gallery", unit: UNIT }],
      });
    } finally {
      forgetMemberOsUser(bob.user.id);
    }
  });

  it("forgets the record when each app is stopped, with the names that root stopped passed on", async () => {
    gives({ left: [{ name: "gallery", running: true, madePrivate: true }] });
    const { body } = await disable({
      keepFiles: true,
      appsStopped: ["gallery"],
    });
    expect(asked).toEqual([
      { userId: alice, stopped: ["gallery"], kind: "isolated" },
    ]);
    expect(body).toEqual({
      ok: true,
      kept: true,
      warnings: [expect.stringContaining("gallery")],
    });
    expect(memberOsUserState(alice).kind).toBe("none");
  });

  // A broken record takes this branch with no keepFiles. Its reason says what
  // an owner has to repair.
  it("keeps a broken record while an app may run, and says why it is broken", async () => {
    breakRecord();
    const state = memberOsUserState(alice);
    if (state.kind !== "broken") throw new Error("not broken");
    gives(MAY_RUN);
    const { body } = await disable();
    expect(body).toMatchObject({
      ok: false,
      appsMayRun: [{ name: "gallery", unit: UNIT }],
    });
    expect(body.reason).toContain(state.reason);
    expect(body.reason).toContain("gallery");
    expect(memberOsUserState(alice).kind).toBe("broken");
    // The root command finds no OS user in it, and prints this.
    const info = await handleMemberUserAdmin("/admin/member-user/info", {
      member: alice,
    });
    expect(await info.json()).toMatchObject({
      state: "broken",
      osUser: null,
      reason: state.reason,
    });
  });

  it("forgets a broken record of a member with no app that may run", async () => {
    breakRecord();
    gives({ left: [] });
    expect((await disable()).body).toEqual({ ok: true, kept: true });
    expect(memberOsUserState(alice).kind).toBe("none");
  });

  it("refuses an appsStopped that is not a list of names, and holds nothing", async () => {
    gives({ left: [] });
    for (const appsStopped of ["gallery", [7], { gallery: true }, null]) {
      const { status, body } = await disable({ keepFiles: true, appsStopped });
      expect([appsStopped, status, body.error]).toEqual([
        appsStopped,
        400,
        "bad_request",
      ]);
    }
    expect(steps).toEqual([]);
  });
});

// Slice 2d-ii-b of task b94dfd25: the copies of the member's uploads in their
// share, and what the forget hooks hold for them (their OpenCode authority
// broker), go at every disable, also with keepFiles: forgetMemberHost runs
// while the record still names the share.
describe("disable and the member's share files", () => {
  let root: string;
  const forgotten: string[] = [];
  let throwing = false;
  let registered = false;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "disable-share-"));
    setMemberShareRoot(root);
    forgotten.length = 0;
    throwing = false;
    if (!registered) {
      registered = true;
      // A hook that throws first does not stop the next one.
      onMemberHostForgotten(() => {
        if (throwing) throw new Error("a hook failed");
      });
      onMemberHostForgotten((userId) => void forgotten.push(userId));
    }
  });

  afterEach(() => {
    throwing = false;
    setMemberShareRoot(null);
    rmSync(root, { recursive: true, force: true });
  });

  function shareFile(): string {
    const share = memberShareOf(alice);
    if (!share) throw new Error("no share");
    const dir = join(share, "files", "agent-1");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "up.png"), "x");
    return join(share, "files");
  }

  it("removes them at a disable that moves the files", async () => {
    moveDeps();
    const files = shareFile();
    expect((await disable()).body).toMatchObject({ ok: true });
    expect(existsSync(files)).toBe(false);
    expect(forgotten).toEqual([alice]);
  });

  it("removes them at a disable with keepFiles, and runs every hook when one throws", async () => {
    moveDeps();
    const files = shareFile();
    throwing = true;
    expect((await disable({ keepFiles: true })).body).toEqual({
      ok: true,
      kept: true,
    });
    expect(existsSync(files)).toBe(false);
    expect(forgotten).toEqual([alice]);
  });
});
