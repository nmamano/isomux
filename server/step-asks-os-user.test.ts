// A member-os-user action step (task 4088f164): an agent asks the owner to
// turn a member's own OS user on or off from the ask card, as the Run on
// Settings › Members › OS user does. The properties, through createStepAsks
// with a fake of the office's reads:
// - the create stores the member by id and the target the agent named, and
//   refuses a bad shape (400), an unknown member (422), a member the asked
//   one could not run it for (403), an office with no Run (409), a done step
//   (409), a named user for a member who has one (409), an off for a member
//   who came with an office move (409), and a name that is not an existing
//   user (existing) or is taken (new) when the names were read in full
//   (422); a name that could not be read is accepted;
// - the step is done when the state reaches the asked one, and only then;
// - a done step's ask is held open (task 34574d6e) while an office Run goes
//   on, and while the member of the ask has a result to see: the warnings of
//   the step's own action since the ask opened, or its failure for an off.
//   What a command in a terminal leaves holds nothing;
// - the line of the agent that asked says how the command ended;
// - a held step still counts as done for the create, and Apply refuses it;
// - the run is the Members page's Run route under the member's name now,
//   with the target from the step only and the card's password only when it
//   is a string; it refuses a run when the state has changed since the create
//   so that the root command must refuse it, or a run or a move goes on.
// The office wiring, the password's path and the hooks are in
// server/test-support/routes-action-asks-os-user.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AskEntry } from "../shared/types.ts";
import type { MemberOsUserWire } from "../shared/contract-shapes.ts";
import { localizeLogParts } from "../shared/i18n/log-message.ts";
import { translatorFor } from "../shared/i18n/translate.ts";
import { createAskStore } from "./asks.ts";
import { createAskFilePersistence } from "./ask-persistence.ts";
import { createStepAsks } from "./step-asks.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

const OWNER = "u-owner";
const BOB = "u-bob";
const MIA = "u-mia";
const RUN_PATH = (name: string) =>
  `/api/users/${encodeURIComponent(name)}/os-user/run`;

const COMMANDS = {
  enable: "sudo /usr/local/sbin/isomux-member-user enable 0a1b2c3d",
  disable: "sudo /usr/local/sbin/isomux-member-user disable 0a1b2c3d",
};

// The Members page's view of Mia, as memberOsUserView gives it.
function view(over: Partial<MemberOsUserWire> = {}): MemberOsUserWire {
  return {
    state: "off",
    commands: COMMANDS,
    run: "password",
    support: { ok: true },
    newUserName: "mia",
    ...over,
  };
}
const on = (name: string, over: Partial<MemberOsUserWire> = {}) =>
  view({ state: "on", osUser: { name, uid: 2001 }, ...over });

// `line` is what the agent that asked reads, in English.
type Settled = { askId: string; line: string };

function setup() {
  const root = mkdtempSync(join(tmpdir(), "isomux-step-asks-os-user-"));
  roots.push(root);
  const asks = createAskStore({
    persistence: createAskFilePersistence(join(root, "asks.json")),
  });
  // The state the fake reads; tests change it in place.
  const box = {
    names: new Map<string, string>([
      ["mia", MIA],
      ["bob", BOB],
    ]),
    memberName: new Map<string, string>([
      [MIA, "mia"],
      [BOB, "bob"],
    ]),
    view: view() as MemberOsUserWire | null,
    // Whether a Run the office started goes on for Mia.
    running: false,
    run: "password" as MemberOsUserWire["run"],
    names_: {
      existing: ["alice", "carol"] as string[] | null,
      taken: ["alice", "carol", "mia2", "root"] as string[] | null,
    },
    namesOf: new Map<
      string,
      { existing: string[] | null; taken: string[] | null }
    >(),
  };
  const settled: Settled[] = [];
  const runs = {
    memberIdByName: (username: string) => box.names.get(username) ?? null,
    member: (userId: string) => {
      const name = box.memberName.get(userId);
      return name === undefined
        ? null
        : { name, role: "member" as const, allowedRooms: [] };
    },
    memberOsUser: (userId: string) =>
      box.memberName.has(userId) ? box.view : null,
    osUserRunning: (userId: string) => userId === MIA && box.running,
    agentHasOwnerReach: () => true,
    osUserRunMode: async () => box.run,
    // Task 7db754d2: the names depend on the member (a made user is a
    // candidate, and free, only for a member that ran on it).
    osUserNames: async (userId?: string) =>
      box.namesOf.get(userId ?? "") ?? box.names_,
    // The run route is owner-only, browser sessions only.
    authorizeAs: (userId: string) =>
      userId === OWNER
        ? null
        : { status: 403, code: "forbidden", message: "owner only" },
  } as unknown as NonNullable<Parameters<typeof createStepAsks>[0]["runs"]>;
  const steps = createStepAsks({
    asks,
    isOfficeOwner: (userId) => userId === OWNER,
    providerConnected: async () => false,
    mcpServer: () => null,
    browserPaired: () => false,
    roomLinked: () => false,
    settled: (_agentId, askId, line) =>
      settled.push({
        askId,
        line: localizeLogParts(translatorFor("en"), [line]) ?? "",
      }),
    runs,
  });
  const check = (step: unknown, memberUserId = OWNER) =>
    steps.check({
      step,
      agentId: "a1",
      roomId: "r1",
      managerUserId: OWNER,
      memberUserId,
      memberNamed: true,
    });
  async function open(step: Record<string, unknown>): Promise<AskEntry> {
    const checked = await check(step);
    if (!checked.ok) throw new Error(`check refused: ${checked.code}`);
    const made = asks.create({
      agentId: "a1",
      memberUserId: OWNER,
      prompt: "Please turn on Mia's OS user.",
      link: checked.link,
      step: checked.step,
    });
    if (!made.ok) throw new Error("create refused");
    return made.entry;
  }
  const openIds = () =>
    asks
      .listAll()
      .map((e) => e.id)
      .sort();
  return { asks, steps, box, settled, check, open, openIds };
}

const answer = (result: { ok: boolean; status?: number; code?: string }) =>
  result.ok ? "ok" : `${result.status} ${result.code}`;

const step = (over: Record<string, unknown> = {}) => ({
  kind: "member-os-user",
  username: "mia",
  on: true,
  ...over,
});

describe("a member-os-user step's create", () => {
  it("stores the member by id and the target the agent named, with no link", async () => {
    const s = setup();
    for (const [sent, stored] of [
      [step(), { kind: "member-os-user", userId: MIA, on: true }],
      [
        step({ osUser: "mia" }),
        { kind: "member-os-user", userId: MIA, on: true, osUser: "mia" },
      ],
      [
        step({ osUser: "alice", existing: true }),
        {
          kind: "member-os-user",
          userId: MIA,
          on: true,
          osUser: "alice",
          existing: true,
        },
      ],
    ] as const) {
      expect(await s.check(sent)).toEqual({ ok: true, step: stored });
    }
    s.box.view = on("mia");
    expect(await s.check(step({ on: false }))).toEqual({
      ok: true,
      step: { kind: "member-os-user", userId: MIA, on: false },
    });
  });

  it("refuses a bad shape: on not a boolean, a name the root command does not take, existing without a name or not a boolean, a target with off, and any other key such as a password (400)", async () => {
    const s = setup();
    const bad: Record<string, unknown>[] = [
      { kind: "member-os-user", username: "mia" },
      step({ on: "yes" }),
      step({ osUser: "Root!" }),
      step({ osUser: "-mia" }),
      step({ osUser: "" }),
      step({ osUser: 7 }),
      step({ existing: true }),
      step({ osUser: "alice", existing: "yes" }),
      step({ on: false, osUser: "mia" }),
      step({ on: false, existing: false }),
      step({ password: "hunter2" }),
      step({ userId: MIA }),
      { kind: "member-os-user", on: true },
    ];
    for (const sent of bad)
      expect({ sent, got: answer(await s.check(sent)) }).toEqual({
        sent,
        got: "400 invalid_request",
      });
  });

  it("refuses an unknown member (422) and a member the asked one cannot run it for (403)", async () => {
    const s = setup();
    expect(answer(await s.check(step({ username: "nobody" })))).toBe(
      "422 unknown_member",
    );
    // The enabling condition: the same step opens for the owner.
    expect(answer(await s.check(step()))).toBe("ok");
    expect(answer(await s.check(step(), BOB))).toBe("403 member_not_allowed");
  });

  it("refuses an office where the server cannot run the command (409 run_unavailable), and opens where sudo needs no password", async () => {
    const s = setup();
    s.box.run = null;
    expect(answer(await s.check(step()))).toBe("409 run_unavailable");
    s.box.run = "no_password";
    expect(answer(await s.check(step()))).toBe("ok");
  });

  it("refuses a step that is done (409 step_done): on as any user for a plain on, on as the named user, off for an off", async () => {
    const s = setup();
    s.box.view = on("isomux-mia");
    expect(answer(await s.check(step()))).toBe("409 step_done");
    s.box.view = on("alice", { adopted: true });
    expect(
      answer(await s.check(step({ osUser: "alice", existing: true }))),
    ).toBe("409 step_done");
    s.box.view = view();
    expect(answer(await s.check(step({ on: false })))).toBe("409 step_done");
  });

  it("refuses a named user for a member who has an OS user (409 os_user_on), with the fix in its message; a plain on for them opens", async () => {
    const s = setup();
    for (const now of [
      view({ state: "not_ready", osUser: { name: "mia", uid: 2001 } }),
      on("bob"),
      view({ state: "broken", reason: "bad record" }),
    ]) {
      s.box.view = now;
      const got = await s.check(step({ osUser: "mia" }));
      expect({ state: now.state, got: answer(got) }).toEqual({
        state: now.state,
        got: "409 os_user_on",
      });
      // The fix names the field to leave out: an agent on /mcp reads no
      // reference page.
      expect(!got.ok && got.message.includes("osUser")).toBe(true);
    }
    // A not-ready member: a plain on runs the enable again.
    s.box.view = view({
      state: "not_ready",
      osUser: { name: "mia", uid: 2001 },
      unfinished: true,
    });
    expect(answer(await s.check(step()))).toBe("ok");
  });

  it("refuses an off for a member who came with an office move (409 moved_in); an on for them opens", async () => {
    const s = setup();
    s.box.view = view({
      state: "not_ready",
      osUser: { name: "mia", uid: 2001 },
      movedIn: true,
    });
    expect(answer(await s.check(step({ on: false })))).toBe("409 moved_in");
    expect(answer(await s.check(step()))).toBe("ok");
  });

  it("refuses an existing user that is not one of the box's (422 unknown_os_user) and a new name that is taken (422 os_user_taken), and accepts either when the names were not read in full", async () => {
    const s = setup();
    expect(
      answer(await s.check(step({ osUser: "mallory", existing: true }))),
    ).toBe("422 unknown_os_user");
    expect(answer(await s.check(step({ osUser: "mia2" })))).toBe(
      "422 os_user_taken",
    );
    // An existing user's name is taken as a new user's, and the other way.
    expect(
      answer(await s.check(step({ osUser: "carol", existing: true }))),
    ).toBe("ok");
    expect(answer(await s.check(step({ osUser: "mia3" })))).toBe("ok");
    s.box.names_ = { existing: null, taken: null };
    expect(
      answer(await s.check(step({ osUser: "mallory", existing: true }))),
    ).toBe("ok");
    expect(answer(await s.check(step({ osUser: "mia2" })))).toBe("ok");
  });
});

describe("a member-os-user step's names", () => {
  // Task 7db754d2: a made user that no member runs as is reopened only for
  // a member that ran on it: it is an existing user for that member and a
  // taken name for the others.
  it("are the names of the step's member", async () => {
    const s = setup();
    s.box.namesOf.set(MIA, {
      existing: ["alice", "isomux-old"],
      taken: ["alice", "root"],
    });
    s.box.namesOf.set(BOB, {
      existing: ["alice"],
      taken: ["alice", "isomux-old", "root"],
    });
    expect(
      answer(await s.check(step({ osUser: "isomux-old", existing: true }))),
    ).toBe("ok");
    expect(
      answer(
        await s.check(
          step({ username: "bob", osUser: "isomux-old", existing: true }),
        ),
      ),
    ).toBe("422 unknown_os_user");
    expect(
      answer(await s.check(step({ username: "bob", osUser: "isomux-old" }))),
    ).toBe("422 os_user_taken");
  });
});

describe("a member-os-user step's done predicate", () => {
  const STATES: [string, MemberOsUserWire][] = [
    ["off", view()],
    ["on as mia", on("mia")],
    ["on as alice", on("alice", { adopted: true })],
    [
      "not_ready",
      view({ state: "not_ready", osUser: { name: "mia", uid: 2001 } }),
    ],
    ["moving", view({ state: "moving", osUser: { name: "mia", uid: 2001 } })],
    ["broken", view({ state: "broken", reason: "bad record" })],
  ];

  // Opens the ask from a state where it is not done, moves to each state,
  // and gives the states where the reconcile closed it.
  async function closesAt(
    sent: Record<string, unknown>,
    from: MemberOsUserWire,
  ): Promise<string[]> {
    const closed: string[] = [];
    for (const [label, now] of STATES) {
      const s = setup();
      s.box.view = from;
      const entry = await s.open(sent);
      s.box.view = now;
      await s.steps.reconcile();
      if (!s.openIds().includes(entry.id)) {
        closed.push(label);
        expect(s.settled.map((x) => x.askId)).toEqual([entry.id]);
      }
    }
    return closed;
  }

  it("a plain on is done on as any user, and only then", async () => {
    expect(await closesAt(step(), view())).toEqual([
      "on as mia",
      "on as alice",
    ]);
  });

  it("an on as a named user is done on as that user, and only then", async () => {
    expect(
      await closesAt(step({ osUser: "alice", existing: true }), view()),
    ).toEqual(["on as alice"]);
  });

  it("an off is done off, and only then", async () => {
    expect(await closesAt(step({ on: false }), on("mia"))).toEqual(["off"]);
  });
});

// Task 34574d6e: the state is the asked one, but the owner has not seen how
// the command ended.
describe("a member-os-user ask whose step is done", () => {
  type AttemptWire = NonNullable<MemberOsUserWire["attempt"]>;
  // `at` is from when the ask opened.
  const result = (
    action: "enable" | "disable",
    status: AttemptWire["status"],
    at = 5,
  ) => ({ action, status, at });

  it("is held open by an office Run that goes on and by an unseen result of its own action, and closes otherwise", async () => {
    const cases: [
      string,
      "on" | "off",
      {
        running?: boolean;
        attempt?: {
          action: "enable" | "disable";
          status: AttemptWire["status"];
          at: number;
        };
      },
      "held" | "closed",
    ][] = [
      ["off, nothing left of the command", "off", {}, "closed"],
      [
        "off, the Run goes on",
        "off",
        { running: true, attempt: result("disable", "running") },
        "held",
      ],
      ["off, warned", "off", { attempt: result("disable", "warned") }, "held"],
      [
        "off, warned in the ask's own millisecond",
        "off",
        { attempt: result("disable", "warned", 0) },
        "held",
      ],
      [
        "off, failed after the change",
        "off",
        { attempt: result("disable", "failed") },
        "held",
      ],
      [
        "off, warned before the ask",
        "off",
        { attempt: result("disable", "warned", -5) },
        "closed",
      ],
      [
        "off, the warnings of an on",
        "off",
        { attempt: result("enable", "warned") },
        "closed",
      ],
      ["on, the Run goes on", "on", { running: true }, "held"],
      ["on, warned", "on", { attempt: result("enable", "warned") }, "held"],
      // No step after the change can fail an on: this failure is from
      // before the member's runner connected.
      ["on, failed", "on", { attempt: result("enable", "failed") }, "closed"],
      // A terminal's prepare reads as running, or as stopped once it is old.
      [
        "on, a terminal command that did not end",
        "on",
        { attempt: result("enable", "running") },
        "closed",
      ],
      [
        "on, a terminal command that stopped",
        "on",
        { attempt: result("enable", "stopped") },
        "closed",
      ],
    ];
    const got: [string, string][] = [];
    for (const [label, to, { running, attempt }] of cases) {
      const s = setup();
      s.box.view = to === "on" ? view() : on("mia");
      const entry = await s.open(step({ on: to === "on" }));
      const end = attempt && {
        attempt: {
          ...attempt,
          at: entry.createdAt + attempt.at,
          ...(attempt.status === "warned" ? { warnings: ["w"] } : {}),
          ...(attempt.status === "failed" ? { message: "m" } : {}),
        } as AttemptWire,
      };
      s.box.view = to === "on" ? on("mia", end) : view(end);
      s.box.running = running ?? false;
      await s.steps.reconcile();
      got.push([label, s.openIds().includes(entry.id) ? "held" : "closed"]);
      expect({ label, settled: s.settled.length }).toEqual({
        label,
        settled: got.at(-1)![1] === "closed" ? 1 : 0,
      });
    }
    expect(got).toEqual(cases.map(([label, , , want]) => [label, want]));
  });

  it("is done for a create, and its Apply is refused: 409 run_in_progress while the Run goes on, then 409 step_done, also for a named on", async () => {
    for (const [sent, from, to, action] of [
      [step({ on: false }), on("mia"), view(), "disable"],
      [step({ osUser: "mia3" }), view(), on("mia3"), "enable"],
    ] as const) {
      const s = setup();
      s.box.view = from;
      const entry = await s.open(sent);
      const at = entry.createdAt + 5;
      const run = () =>
        answer(
          s.steps.routeOf(entry.step!, OWNER, undefined, {
            password: "pa55-word",
          })!,
        );
      // The enabling condition: before the change, Apply runs.
      expect({ action, run: run() }).toEqual({ action, run: "ok" });
      s.box.view = { ...to, attempt: { action, status: "running", at } };
      s.box.running = true;
      expect({ action, run: run() }).toEqual({
        action,
        run: "409 run_in_progress",
      });
      s.box.view = {
        ...to,
        attempt: { action, status: "warned", at, warnings: ["w"] },
      };
      s.box.running = false;
      expect({ action, run: run() }).toEqual({ action, run: "409 step_done" });
      expect({ action, create: answer(await s.check(sent)) }).toEqual({
        action,
        create: "409 step_done",
      });
    }
  });

  it("closed by the owner, tells the agent that asked which end it was: warnings, a failure with its words or without, or neither", async () => {
    const lines: string[] = [];
    for (const end of [
      null,
      { status: "warned", warnings: ["its words"] },
      { status: "failed", message: "its words" },
      { status: "failed" },
    ] as const) {
      const s = setup();
      s.box.view = on("mia");
      const entry = await s.open(step({ on: false }));
      const at = entry.createdAt + 5;
      s.box.view = view(
        end
          ? { attempt: { action: "disable", at, ...end } as AttemptWire }
          : {},
      );
      if (end)
        expect(
          await s.steps.closeSeen({ ...entry, step: entry.step! }, at),
        ).toBeNull();
      else await s.steps.reconcile();
      expect(s.settled.map((x) => x.askId)).toEqual([entry.id]);
      lines.push(s.settled[0]!.line);
    }
    expect(new Set(lines).size).toBe(4);
    expect(lines.map((l) => l.includes("its words"))).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });
});

describe("a member-os-user step's run", () => {
  const route = (name: string, body: Record<string, unknown>): unknown => ({
    ok: true,
    routes: [{ method: "POST", path: RUN_PATH(name), body }],
  });
  const runOf = (
    s: ReturnType<typeof setup>,
    entry: AskEntry,
    pick: unknown,
  ): unknown => s.steps.routeOf(entry.step!, OWNER, undefined, pick);

  it("runs the Members page's Run with the step's verb and target and the card's password", async () => {
    const s = setup();
    const plain = await s.open(step());
    const named = await s.open(step({ osUser: "mia3" }));
    const existing = await s.open(step({ osUser: "alice", existing: true }));
    s.box.view = on("mia");
    const off = await s.open(step({ on: false }));
    s.box.view = view();
    const pw = { password: "pa55-word" };
    expect(runOf(s, plain, pw)).toEqual(
      route("mia", { action: "enable", password: "pa55-word" }),
    );
    expect(runOf(s, named, pw)).toEqual(
      route("mia", { action: "enable", osUser: "mia3", password: "pa55-word" }),
    );
    expect(runOf(s, existing, pw)).toEqual(
      route("mia", {
        action: "enable",
        osUser: "alice",
        existing: true,
        password: "pa55-word",
      }),
    );
    s.box.view = on("mia");
    expect(runOf(s, off, pw)).toEqual(
      route("mia", { action: "disable", password: "pa55-word" }),
    );
  });

  it("sends a password only when the card's is a string, and takes nothing else from the card", async () => {
    const s = setup();
    const entry = await s.open(step({ osUser: "mia3" }));
    const bare = route("mia", { action: "enable", osUser: "mia3" });
    for (const pick of [undefined, null, {}, { password: 5 }, "pa55-word"])
      expect({ pick, run: runOf(s, entry, pick) }).toEqual({ pick, run: bare });
    // The card cannot change the verb or the target.
    expect(
      runOf(s, entry, {
        password: "pa55-word",
        action: "disable",
        osUser: "root",
        existing: true,
      }),
    ).toEqual(
      route("mia", { action: "enable", osUser: "mia3", password: "pa55-word" }),
    );
  });

  it("runs under the member's name now, and refuses a member who is gone (422)", async () => {
    const s = setup();
    const entry = await s.open(step());
    s.box.memberName.set(MIA, "mia-renamed");
    expect(runOf(s, entry, {})).toEqual(
      route("mia-renamed", { action: "enable" }),
    );
    s.box.memberName.delete(MIA);
    expect(answer(s.steps.routeOf(entry.step!, OWNER, undefined, {})!)).toBe(
      "422 unknown_member",
    );
  });

  it("refuses a run the root command must refuse since the state changed, and a run while a run or a move goes on (409)", async () => {
    const s = setup();
    const named = await s.open(step({ osUser: "mia3" }));
    const plain = await s.open(step());
    s.box.view = on("mia");
    const off = await s.open(step({ on: false }));
    const run = (entry: AskEntry) =>
      answer(s.steps.routeOf(entry.step!, OWNER, undefined, {})!);

    // Turned on from Settings with another user since the create.
    s.box.view = view({
      state: "not_ready",
      osUser: { name: "bob", uid: 2002 },
    });
    expect(run(named)).toBe("409 os_user_on");
    // A plain on finishes the enable: it runs.
    expect(run(plain)).toBe("ok");

    // Came with an office move since the create: a plain off is refused.
    s.box.view = view({
      state: "not_ready",
      osUser: { name: "mia", uid: 2001 },
      movedIn: true,
    });
    expect(run(off)).toBe("409 moved_in");

    // A run from Settings or by hand, or a move of the member's files.
    for (const busy of [
      view({ attempt: { action: "enable", status: "running", at: 1 } }),
      view({ state: "moving", osUser: { name: "mia", uid: 2001 } }),
    ]) {
      s.box.view = busy;
      expect({ busy: busy.state, got: run(plain) }).toEqual({
        busy: busy.state,
        got: "409 run_in_progress",
      });
    }
    // A failed attempt is not a run that goes on: the card can try again.
    s.box.view = view({
      attempt: { action: "enable", status: "failed", at: 1, message: "no" },
    });
    expect(run(plain)).toBe("ok");
  });
});
