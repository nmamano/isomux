// The root command isomux-member-user (deploy/isomux-member-user.sh,
// internal-docs/member-os-user-design.md 2.2-2.3; slice 1b-ii-a of task
// b94dfd25), run as a test user with every external command a PATH shim that
// logs its argv. The office is a curl shim that answers each admin.sock verb
// from a table. The properties: an owner, an isolated member and an existing
// OS user are refused before any change; a failure at any step after the
// first change undoes every change made so far, whatever the failing step
// (a refusal, a crash of the office, a failed start of the unit); disable
// deletes only a user that this command made, and asks the office before it
// stops anything; the command is installed root-owned by install.sh with the
// unit it starts.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { spawnSync } from "child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import {
  answer,
  at,
  called,
  COMMAND,
  etc,
  expectNothingLeft,
  expectOrder,
  fail,
  killAllAt,
  log,
  OS_USER,
  REPO,
  root,
  run,
  sent,
  setShimOsUser,
  setUpShims,
  share,
  tearDownShims,
  UNIT,
  UNIT_FILE,
  USER_ID,
} from "./isomux-member-user-fixture.ts";

beforeEach(setUpShims);
afterEach(tearDownShims);

describe("enable", () => {
  it("makes the user, the share and the marks, has the office prepare, starts the unit, then asks the office to go on", () => {
    const result = run("enable", "Alice");
    expect(result.code).toBe(0);
    // The order: no change before the office has answered info; prepare
    // before the unit; the root check before go-on.
    for (const [a, b] of [
      ["getent passwd", "useradd"],
      ["useradd", "install -d"],
      ["install -d", "loginctl enable-linger"],
      ["loginctl enable-linger", "systemctl enable --now"],
      ["systemctl enable --now", "sudo -n -l -U"],
    ])
      expect([a, b, at(a) < at(b), at(a) >= 0]).toEqual([a, b, true, true]);
    expect(log()).toContain(
      `useradd --create-home --user-group --shell /bin/bash ${OS_USER}`,
    );
    expect(log()).toContain(`systemctl enable --now ${UNIT}`);
    expect(called("userdel")).toBe(false);
    // The office gets the uid of the user database and the member's id.
    expect(sent("prepare")).toEqual({
      member: USER_ID,
      osUser: OS_USER,
      uid: 2001,
    });
    expect(sent("go-on")).toEqual({
      member: USER_ID,
      osUser: OS_USER,
      uid: 2001,
    });
    // go-on moves the member's files: it waits above the office's worst
    // path (30 s + 3600 s + 2 x 1800 s); prepare keeps the short limit.
    const limit = (verb: string) =>
      Number(
        /--max-time (\d+)/.exec(
          log().find(
            (l) => l.startsWith("curl ") && l.endsWith(`/member-user/${verb}`),
          ) ?? "",
        )?.[1],
      );
    expect(limit("prepare")).toBe(120);
    expect(limit("go-on")).toBeGreaterThan(7230);
    expect(readFileSync(etc(`${OS_USER}.made`), "utf8").trim()).toBe(USER_ID);
    expect(statSync(etc(`${OS_USER}.made`)).mode & 0o777).toBe(0o600);
    // Task 7db754d2: the members that ran on the user; the office reads it.
    expect(readFileSync(etc(`${OS_USER}.members`), "utf8")).toBe(
      `${USER_ID}\n`,
    );
    expect(statSync(etc(`${OS_USER}.members`)).mode & 0o777).toBe(0o644);
    expect(readFileSync(etc(`${OS_USER}.env`), "utf8")).toBe(
      "ISOMUX_OFFICE_UID=1000\n",
    );
    expect(statSync(share()).mode & 0o7777).toBe(0o2750);
    expect(statSync(join(root, "home", OS_USER)).mode & 0o777).toBe(0o700);
  });

  // Task 3b5234dc: with no --user, the new user's name is the one the office
  // gives (info's userName: the member's own name, or the next free one),
  // with nothing added.
  it("makes the user that the office names when no --user is given", () => {
    setShimOsUser("alice2");
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      name: "Alice",
      role: "member",
      userName: "alice2",
      osUser: null,
      state: "none",
    });
    const result = run("enable", "Alice");
    expect([result.code, result.stderr]).toEqual([0, ""]);
    expect(log()).toContain(
      "useradd --create-home --user-group --shell /bin/bash alice2",
    );
    expect(sent("prepare")).toEqual({
      member: USER_ID,
      osUser: "alice2",
      uid: 2001,
    });
  });

  it("takes --user, and refuses a name that is not a user name", () => {
    expect(run("enable", "Alice", "--user", "isomux-x/../y").code).toBe(1);
    expect(called("useradd")).toBe(false);
  });

  const refusals: [string, () => void][] = [
    [
      "the member already runs as an OS user",
      () =>
        answer("info", 200, {
          ok: true,
          userId: USER_ID,
          role: "member",
          userName: OS_USER,
          osUser: { name: "isomux-old", uid: 2999 },
        }),
    ],
    [
      "the office does not know the member",
      () =>
        answer("info", 404, {
          ok: false,
          error: "no_member",
          message: "no such member",
        }),
    ],
    [
      "the office is not ready for it",
      () =>
        answer("info", 409, {
          ok: false,
          error: "not_ready",
          message: "not yet",
        }),
    ],
    [
      "the OS user exists",
      () => {
        mkdirSync(join(root, "users"), { recursive: true });
        writeFileSync(join(root, "users", OS_USER), "");
      },
    ],
    [
      "it does not run as root",
      () => writeFileSync(join(root, "not-root"), ""),
    ],
    [
      "the install is a container",
      () =>
        writeFileSync(
          join(root, "update.conf"),
          `SERVICE_USER=office\nSTATE_ROOT=${root}/state\nDEPLOYMENT_KIND=container\n`,
        ),
    ],
    [
      "the install is user-level",
      () =>
        writeFileSync(
          join(root, "update.conf"),
          `SERVICE_USER=office\nSTATE_ROOT=${root}/state\nSERVICE_KIND=user\n`,
        ),
    ],
    [
      "the box does not run systemd",
      () => rmSync(join(root, "systemd"), { recursive: true }),
    ],
  ];
  for (const [name, setup] of refusals)
    it(`refuses before any change when ${name}`, () => {
      setup();
      const existed = existsSync(join(root, "users", OS_USER));
      const result = run("enable", "Alice");
      expect(result.code).not.toBe(0);
      expect(result.stderr.length).toBeGreaterThan(0);
      for (const change of [
        "useradd",
        "userdel",
        "install -d",
        "loginctl",
        "systemctl",
      ])
        expect([change, called(change)]).toEqual([change, false]);
      expect(sent("prepare")).toBeNull();
      expect(existsSync(join(root, "users", OS_USER))).toBe(existed);
    });

  // A failure after the first change: every change so far is undone, in
  // reverse, and the command says so.
  const failures: [string, () => void][] = [
    ["useradd fails", () => fail("useradd")],
    [
      "the office refuses prepare",
      () =>
        answer("prepare", 500, {
          ok: false,
          error: "prepare_failed",
          message: "disk full",
        }),
    ],
    ["the linger cannot be enabled", () => fail("loginctl", "enable-linger")],
    ["the unit does not start", () => fail("systemctl", "enable")],
    [
      "the user is in a privileged group",
      () => writeFileSync(join(root, "groups"), `${OS_USER} sudo\n`),
    ],
    [
      "sudo lists a rule for the user",
      () => {
        writeFileSync(
          join(root, "bin", "sudo"),
          '#!/bin/sh\necho "User may run the following commands: (ALL) ALL"\n',
        );
        chmodSync(join(root, "bin", "sudo"), 0o755);
      },
    ],
    [
      "the office does not take the OS user",
      () =>
        answer("go-on", 200, {
          ok: false,
          ready: false,
          reason: "the runner did not connect",
        }),
    ],
    [
      "the office answers go-on with an error",
      () =>
        answer("go-on", 409, {
          ok: false,
          error: "already_isolated",
          message: "no",
        }),
    ],
    // The office goes away mid-enable (a restart): no answer at all.
    [
      "the office does not answer prepare",
      () => rmSync(join(root, "answers", "prepare")),
    ],
  ];
  // R2 (4c-iii): a stop signal during the undo (a restart sends TERM to
  // sudo and to the command, and sudo relays it) does not cut it short.
  it("finishes the undo when a stop signal comes during it", () => {
    fail("systemctl", "enable");
    mkdirSync(join(root, "term-on"), { recursive: true });
    writeFileSync(join(root, "term-on", "systemctl"), "disable --now");
    const result = run("enable", "Alice");
    expect(result.code).not.toBe(0);
    // The enabling condition: the signal came from the first undo step.
    expect(called("systemctl disable --now")).toBe(true);
    expect(called(`userdel --remove ${OS_USER}`)).toBe(true);
    expectNothingLeft();
  });

  for (const [name, setup] of failures)
    it(`undoes every change when ${name}`, () => {
      setup();
      const result = run("enable", "Alice");
      expect(result.code).toBe(1);
      expectNothingLeft();
      if (called("useradd") && !existsSync(join(root, "fail", "useradd")))
        expect(called(`userdel --remove ${OS_USER}`)).toBe(true);
      // The unit stops before the user's processes are ended and the user
      // is removed.
      if (called("systemctl disable"))
        expect(at("systemctl disable")).toBeLessThan(at("userdel"));
    });
});

// An enable that the office cut during go-on (a restart, or the owner
// stopped the command): the office may have recorded the user, so the
// command undoes nothing, and a rerun of the same enable finishes it with
// nothing to undo (design 2.2).
// Task 41ecf13c: the undo of a user this command made ends what is left of
// its processes as disable does: one kill -1 as the user, after the unit
// stops (Restart=always) and before userdel.
describe("the undo of a made user", () => {
  it("undoes a made user's processes with one kill as that user, between the unit's stop and userdel", () => {
    answer("go-on", 200, {
      ok: false,
      ready: false,
      reason: "the runner did not connect",
    });
    expect(run("enable", "Alice").code).toBe(1);
    expectOrder([
      ["unit-stop", at(`systemctl disable --now ${UNIT}`)],
      ["kill-all", killAllAt(2001)],
      ["userdel", at(`userdel --remove ${OS_USER}`)],
    ]);
    expect(called("pkill")).toBe(false);
    expectNothingLeft();
  });
});

describe("an enable that go-on did not finish", () => {
  // The office's record of the member, as info answers it after the cut.
  function recorded(over: { uid?: number; userName?: string } = {}) {
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      role: "member",
      userName: over.userName ?? OS_USER,
      osUser: { name: OS_USER, uid: over.uid ?? 2001 },
      state: "isolated",
    });
  }
  // Forget the first run's calls.
  function fresh(): void {
    rmSync(join(root, "log"), { force: true });
    for (const verb of ["info", "prepare", "go-on"])
      rmSync(join(root, `sent-${verb}`), { force: true });
  }
  function expectUserKept(): void {
    expect(existsSync(join(root, "users", OS_USER))).toBe(true);
    expect(readFileSync(etc(`${OS_USER}.made`), "utf8").trim()).toBe(USER_ID);
    expect(existsSync(share())).toBe(true);
    for (const undo of [
      "userdel",
      "systemctl disable",
      "loginctl disable-linger",
      "pkill",
      "setpriv",
    ])
      expect([undo, called(undo)]).toEqual([undo, false]);
  }
  const goOnAt = () =>
    log().findIndex(
      (l) => l.startsWith("curl ") && l.endsWith("/member-user/go-on"),
    );

  // Recorded: the office recorded the user before the cut (the member may
  // have a new name since: the record wins). Not recorded: the cut came
  // first.
  for (const [name, record] of [
    ["the office recorded the user", () => recorded({ userName: "renamed" })],
    ["the office did not record the user", () => {}],
  ] as const)
    it(`keeps the user when the office does not answer, and a rerun finishes when ${name}`, () => {
      rmSync(join(root, "answers", "go-on"));
      const cut = run("enable", "Alice");
      expect(cut.code).toBe(1);
      expect(cut.stderr.length).toBeGreaterThan(0);
      expect(sent("go-on")).not.toBeNull();
      expectUserKept();

      answer("go-on", 200, { ok: true, ready: true });
      record();
      fresh();
      const rerun = run("enable", "Alice");
      expect(rerun.code).toBe(0);
      expect(called("useradd")).toBe(false);
      expectUserKept();
      const body = { member: USER_ID, osUser: OS_USER, uid: 2001 };
      expect(sent("prepare")).toEqual(body);
      expect(sent("go-on")).toEqual(body);
      // The runner starts, and the root check runs, before go-on.
      for (const step of [
        "loginctl enable-linger",
        `systemctl enable --now ${UNIT}`,
        "sudo -n -l -U",
      ])
        expect([step, at(step) >= 0 && at(step) < goOnAt()]).toEqual([
          step,
          true,
        ]);
    });

  for (const [signal, code] of [
    ["INT", 130],
    ["TERM", 143],
  ] as const)
    it(`keeps the user when the owner stops the command with ${signal} during go-on`, () => {
      writeFileSync(join(root, "signal"), signal);
      const result = run("enable", "Alice");
      expect(result.code).toBe(code);
      expect(sent("go-on")).not.toBeNull();
      expectUserKept();
    });

  // F1: the office answers that it keeps its record (the files moved, or it
  // could not remove the record): the user and its home stay.
  it("keeps the user when the office answers go-on that it keeps its record", () => {
    answer("go-on", 200, {
      ok: false,
      ready: false,
      kept: true,
      reason: "the record still says the files move",
    });
    const result = run("enable", "Alice");
    expect(result.code).toBe(1);
    expect(result.stderr.length).toBeGreaterThan(0);
    expectUserKept();
  });

  it("undoes nothing when the office refuses the rerun's go-on", () => {
    rmSync(join(root, "answers", "go-on"));
    expect(run("enable", "Alice").code).toBe(1);
    answer("go-on", 200, { ok: false, ready: false, reason: "no runner" });
    recorded();
    fresh();
    const rerun = run("enable", "Alice");
    expect(rerun.code).toBe(1);
    expect(sent("go-on")).not.toBeNull();
    expectUserKept();
  });

  // The user that would be resumed is not one this command made for this
  // member as the office records it: no change, no call to the office past
  // info.
  const refusals: [string, () => void, string[]][] = [
    ["the office records another uid", () => recorded({ uid: 2999 }), []],
    [
      "the recorded user is no OS user here",
      () => {
        recorded();
        rmSync(join(root, "users", OS_USER));
      },
      [],
    ],
    [
      "this command did not make the user",
      () => {
        recorded();
        rmSync(etc(`${OS_USER}.made`));
      },
      [],
    ],
    [
      "--user names another user than the recorded one",
      () => recorded(),
      ["--user", "isomux-other"],
    ],
  ];
  for (const [name, setup, extra] of refusals)
    it(`refuses a rerun before any change when ${name}`, () => {
      rmSync(join(root, "answers", "go-on"));
      expect(run("enable", "Alice").code).toBe(1);
      answer("go-on", 200, { ok: true, ready: true });
      setup();
      fresh();
      const result = run("enable", "Alice", ...extra);
      expect(result.code).toBe(1);
      expect(result.stderr.length).toBeGreaterThan(0);
      for (const change of [
        "useradd",
        "userdel",
        "install -d",
        "loginctl",
        "systemctl",
      ])
        expect([change, called(change)]).toEqual([change, false]);
      expect(sent("prepare")).toBeNull();
      expect(sent("go-on")).toBeNull();
    });
});

// Slice 5c-2 (task 78733adf, E8, D1-D3): a member who came with an office
// move. The office records her with the old box's uid and no OS user here;
// enable makes the user as a fresh enable does, and go-on places her home as
// a job that the command asks after until it ends.
describe("a member who came with an office move", () => {
  function movedIn(): void {
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      name: "Alice",
      role: "member",
      userName: OS_USER,
      osUser: { name: OS_USER, uid: 1501 },
      state: "isolated",
      movedIn: true,
      oldHome: `${root}/home/${OS_USER}`,
    });
    writeFileSync(join(root, "useradd-defaults"), `HOME=${root}/home\n`);
  }
  function goOnAnswers(...bodies: object[]): void {
    rmSync(join(root, "answers", "go-on"), { force: true });
    bodies.forEach((body, i) => answer(`go-on.${i + 1}`, 200, body));
  }
  const goOnCalls = () =>
    log().filter(
      (l) => l.startsWith("curl ") && l.endsWith("/member-user/go-on"),
    ).length;

  it("makes her OS user as a fresh enable does, and asks go-on again while her home is placed, until it is ready", () => {
    movedIn();
    goOnAnswers(
      { ok: true, ready: false, running: true, placed: 1, total: 3 },
      { ok: true, ready: false, running: true, placed: 2, total: 3 },
      { ok: true, ready: true, warnings: [] },
    );
    const result = run("enable", "Alice");
    expect([result.code, result.stderr]).toEqual([0, ""]);
    expect(log()).toContain(
      `useradd --create-home --user-group --shell /bin/bash ${OS_USER}`,
    );
    expect(goOnCalls()).toBe(3);
    // It waits between two calls.
    expect(log().filter((l) => l.startsWith("sleep")).length).toBeGreaterThan(
      1,
    );
    expect(sent("go-on")).toEqual({
      member: USER_ID,
      osUser: OS_USER,
      uid: 2001,
    });
    expect(called("userdel")).toBe(false);
  });

  it("refuses before any change when her home's path exists here before the user does", () => {
    movedIn();
    mkdirSync(join(root, "home", OS_USER), { recursive: true });
    writeFileSync(join(root, "home", OS_USER, "someone.txt"), "here before");
    const result = run("enable", "Alice");
    expect(result.code).toBe(1);
    expect(result.stderr.length).toBeGreaterThan(0);
    expect(called("useradd")).toBe(false);
    expect(goOnCalls()).toBe(0);
    expect(
      readFileSync(join(root, "home", OS_USER, "someone.txt"), "utf8"),
    ).toBe("here before");
  });

  it("D1: undoes the user it made when go-on refuses without kept (her home here is not her old one)", () => {
    movedIn();
    goOnAnswers({
      ok: false,
      ready: false,
      reason: "her home here differs from her home on the old machine",
    });
    const result = run("enable", "Alice");
    expect(result.code).toBe(1);
    expect(called("useradd")).toBe(true);
    expectNothingLeft();
  });

  // Task 7db754d2: a user of her name that this command made here for
  // another member is not hers: her moved home would go next to what that
  // member's agents left, and their code would run as her uid.
  it("refuses before any change when a user of her name here was made for another member", () => {
    movedIn();
    mkdirSync(join(root, "users"), { recursive: true });
    writeFileSync(join(root, "users", OS_USER), "");
    mkdirSync(join(root, "home", OS_USER), { recursive: true });
    writeFileSync(etc(`${OS_USER}.made`), "u-first\n");
    writeFileSync(etc(`${OS_USER}.members`), "u-first\n");
    const result = run("enable", "Alice");
    expect(result.code).toBe(1);
    expect(result.stderr.length).toBeGreaterThan(0);
    for (const change of ["useradd", "loginctl", "systemctl", "usermod"])
      expect([change, called(change)]).toEqual([change, false]);
    expect(sent("prepare")).toBeNull();
    expect(goOnCalls()).toBe(0);
    expect(readFileSync(etc(`${OS_USER}.members`), "utf8")).toBe("u-first\n");
  });

  it("resumes her own user that a cut enable made here", () => {
    movedIn();
    mkdirSync(join(root, "users"), { recursive: true });
    writeFileSync(join(root, "users", OS_USER), "");
    mkdirSync(join(root, "home", OS_USER), { recursive: true });
    mkdirSync(share(), { recursive: true });
    writeFileSync(etc(`${OS_USER}.made`), `${USER_ID}\n`);
    writeFileSync(etc(`${OS_USER}.members`), `${USER_ID}\n`);
    expect(run("enable", "Alice").code).toBe(0);
    expect(called("useradd")).toBe(false);
    expect(sent("go-on")).toEqual({
      member: USER_ID,
      osUser: OS_USER,
      uid: 2001,
    });
  });

  it("keeps the user when the place fails after it started (kept), so the same enable resumes", () => {
    movedIn();
    goOnAnswers(
      { ok: true, ready: false, running: true, placed: 1, total: 3 },
      { ok: false, ready: false, kept: true, reason: "no room in her home" },
    );
    const result = run("enable", "Alice");
    expect(result.code).toBe(1);
    expect(result.stderr.length).toBeGreaterThan(0);
    expect(goOnCalls()).toBe(2);
    expect(existsSync(join(root, "users", OS_USER))).toBe(true);
    expect(readFileSync(etc(`${OS_USER}.made`), "utf8").trim()).toBe(USER_ID);
    expect(called("userdel")).toBe(false);
  });
});

// Task 63490736: a member of a copied office. No home of hers waits, so her
// enable is a first one: a user of any name. deploy/isomux-member-user-
// existing.test.ts has the one that takes an existing user.
describe("a member of a copied office", () => {
  const copied = () =>
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      name: "Alice",
      role: "member",
      userName: "isomux-default",
      osUser: { name: "isomux-recorded", uid: 1501 },
      state: "isolated",
      movedIn: true,
      oldHome: "",
      copied: true,
    });

  it.each([
    ["the recorded name with no --user", [], "isomux-recorded"],
    ["the name of --user", ["--user", "isomux-other"], "isomux-other"],
  ])("makes her a new user: %s", (_what, args, name) => {
    copied();
    setShimOsUser(name);
    const result = run("enable", "Alice", ...args);
    expect([result.code, result.stderr]).toEqual([0, ""]);
    expect(log()).toContain(
      `useradd --create-home --user-group --shell /bin/bash ${name}`,
    );
    expect(sent("go-on")).toEqual({
      member: USER_ID,
      osUser: name,
      uid: 2001,
    });
  });
});

describe("the runner unit", () => {
  const text = readFileSync(UNIT_FILE, "utf8");
  const value = (key: string) =>
    text
      .split("\n")
      .filter((line) => line.startsWith(`${key}=`))
      .map((line) => line.slice(key.length + 1));

  it("runs the share's runtime as the member, with paths from the instance name only", () => {
    expect(value("User")).toEqual(["%i"]);
    const [exec] = value("ExecStart");
    const argv = exec.split(" ");
    // systemd does not expand a variable in the executable position.
    expect(argv[0]).toBe("/var/lib/isomux-share/%i/runtime/current/bun");
    expect(argv[1]).toBe("/var/lib/isomux-share/%i/runtime/current/runner.js");
    expect(argv.slice(2)).toEqual([
      "runner",
      "--socket",
      "/run/isomux-runner-%i/runner.sock",
      "--server-uid",
      "${ISOMUX_OFFICE_UID}",
      "--socket-mode",
      "0666",
    ]);
    expect(value("RuntimeDirectory")).toEqual(["isomux-runner-%i"]);
    expect(value("RuntimeDirectoryMode")).toEqual(["0711"]);
    expect(value("EnvironmentFile")).toEqual([
      "/etc/isomux/member-runner/%i.env",
    ]);
  });

  // Task 82adfb7c: systemd's default, "stop", ends every agent of the member
  // when the kernel kills one build for its memory.
  it("goes on after an out-of-memory kill of one process", () => {
    expect(value("OOMPolicy")).toEqual(["continue"]);
  });

  it("keeps restarting without a start limit, with no new privileges and a private /tmp", () => {
    expect(value("Restart")).toEqual(["always"]);
    expect(Number(value("RestartSec")[0])).toBeGreaterThan(0);
    expect(value("StartLimitIntervalSec")).toEqual(["0"]);
    expect(text.indexOf("StartLimitIntervalSec")).toBeLessThan(
      text.indexOf("[Service]"),
    );
    expect(value("NoNewPrivileges")).toEqual(["yes"]);
    expect(value("PrivateTmp")).toEqual(["yes"]);
  });
});

describe("install.sh", () => {
  it("installs the command and the unit from its embedded copies, root's (it runs as root), 0755 and 0644", () => {
    const out = join(root, "out");
    const script = `
set -euo pipefail
DRY_RUN=
MEMBER_USER_PATH=/usr/local/sbin/isomux-member-user
MEMBER_RUNNER_UNIT=/etc/systemd/system/isomux-member-runner@.service
write_file() { mkdir -p "$(dirname "${out}$1")"; cat > "${out}$1"; echo "$1 $2" >> "${out}/modes"; }
systemctl() { echo "systemctl $*" >> "${out}/modes"; }
eval "$(awk '/^install_member_user_command[(][)]/{f=1} f{print} f&&/^ISOMUX_MEMBER_RUNNER_UNIT$/{u=1} u&&/^}$/{exit}' "${REPO}/deploy/install.sh")"
install_member_user_command
`;
    mkdirSync(out);
    const result = spawnSync("bash", ["-c", script], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(
      readFileSync(join(out, "modes"), "utf8").split("\n").filter(Boolean),
    ).toEqual([
      "/usr/local/sbin/isomux-member-user 755",
      "/etc/systemd/system/isomux-member-runner@.service 644",
      "systemctl daemon-reload",
    ]);
    expect(
      readFileSync(join(out, "usr/local/sbin/isomux-member-user"), "utf8"),
    ).toBe(readFileSync(COMMAND, "utf8"));
    expect(
      readFileSync(
        join(out, "etc/systemd/system/isomux-member-runner@.service"),
        "utf8",
      ),
    ).toBe(text());
  });
  const text = () => readFileSync(UNIT_FILE, "utf8");
});
