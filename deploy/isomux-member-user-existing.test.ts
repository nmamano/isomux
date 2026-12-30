// isomux-member-user enable with an OS user that exists already.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import {
  answer,
  at,
  called,
  etc,
  expectOrder,
  fail,
  log,
  OS_USER,
  root,
  run,
  sent,
  setShimOsUser,
  setUpShims,
  tearDownShims,
  USER_ID,
} from "./isomux-member-user-fixture.ts";

beforeEach(setUpShims);
afterEach(tearDownShims);

// Task e15a82e7: enable --existing-user runs the member's agents as a
// person's existing OS user. Root adds only Isomux's parts (the share, the
// env file, the linger, the unit and a root-owned .adopted mark). It never
// makes, changes, locks or deletes the user or its home, and never ends the
// user's processes: they include the person's own sessions. disable removes
// only Isomux's parts, and puts the linger back as it was before the enable.
describe("an existing OS user", () => {
  const PERSON = "alice";
  const PERSON_UID = 2002;
  const PERSON_UNIT = `isomux-member-runner@${PERSON}.service`;
  const home = () => join(root, "people", PERSON);
  const mark = () => etc(`${PERSON}.adopted`);
  const personShare = () => join(root, "share", PERSON);

  function passwd(name: string, line: string): void {
    mkdirSync(join(root, "passwd"), { recursive: true });
    writeFileSync(join(root, "passwd", name), `${line}\n`);
  }
  // Task 41ecf13c: the group entry of a gid ("" for no such group).
  function group(gid: number, line: string): void {
    mkdirSync(join(root, "group"), { recursive: true });
    writeFileSync(join(root, "group", String(gid)), line ? `${line}\n` : "");
  }
  // One line per path: a second call for a path replaces its line.
  function owner(path: string, uid: number): void {
    const file = join(root, "stat-owner");
    const old = existsSync(file) ? readFileSync(file, "utf8") : "";
    const kept = old
      .split("\n")
      .filter((l) => l && !l.startsWith(`${path} `))
      .map((l) => `${l}\n`)
      .join("");
    writeFileSync(file, `${kept}${path} ${uid}\n`);
  }
  // The person: a passwd line, a home of their own (0750, with a file of
  // theirs in it). Each field can be changed for one case.
  function person(
    over: { uid?: number; gid?: number; home?: string; shell?: string } = {},
  ): void {
    const uid = over.uid ?? PERSON_UID;
    passwd(
      PERSON,
      `${PERSON}:x:${uid}:${over.gid ?? uid}:Alice:${over.home ?? home()}:${over.shell ?? "/bin/bash"}`,
    );
    owner(home(), uid);
    owner(join(home(), ".isomux-agent"), uid);
  }
  function lingers(): void {
    mkdirSync(join(root, "linger"), { recursive: true });
    writeFileSync(join(root, "linger", PERSON), "");
  }
  function memberInfo(osUser: { name: string; uid: number } | null): void {
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      role: "member",
      userName: OS_USER,
      osUser,
      ...(osUser ? { state: "isolated" } : { state: "none" }),
    });
  }
  // Forget the calls of an earlier run.
  function fresh(): void {
    rmSync(join(root, "log"), { force: true });
    for (const verb of ["info", "prepare", "go-on", "disable"])
      rmSync(join(root, `sent-${verb}`), { force: true });
  }
  const adopt = (...extra: string[]) =>
    run("enable", "Alice", "--existing-user", PERSON, ...extra);

  beforeEach(() => {
    setShimOsUser(PERSON);
    mkdirSync(home(), { recursive: true });
    chmodSync(home(), 0o750);
    writeFileSync(join(home(), "notes.txt"), "the person's own file\n");
    mkdirSync(join(root, "office-home"));
    passwd("office", `office:x:1000:1000::${root}/office-home:/bin/bash`);
    person();
  });

  // The person's account and home are as they were.
  function expectPersonUntouched(): void {
    for (const change of ["useradd", "userdel", "usermod", "pkill", "setpriv"])
      expect([change, called(change)]).toEqual([change, false]);
    expect(called("loginctl terminate-user")).toBe(false);
    expect(called("crontab -r")).toBe(false);
    expect(existsSync(join(root, "passwd", PERSON))).toBe(true);
    expect(statSync(home()).mode & 0o777).toBe(0o750);
    expect(readFileSync(join(home(), "notes.txt"), "utf8")).toBe(
      "the person's own file\n",
    );
  }
  // None of Isomux's parts are left.
  function expectNoIsomuxParts(): void {
    expect(existsSync(personShare())).toBe(false);
    expect(existsSync(etc(`${PERSON}.env`))).toBe(false);
    expect(existsSync(mark())).toBe(false);
    expect(existsSync(etc(`${PERSON}.made`))).toBe(false);
  }
  const goOnAt = () =>
    log().findIndex(
      (l) => l.startsWith("curl ") && l.endsWith("/member-user/go-on"),
    );

  it("adds the share, the mark, the linger and the unit, has the office prepare, and tells go-on the user is adopted", () => {
    const result = adopt();
    expect(result.code).toBe(0);
    expectPersonUntouched();
    expect(readFileSync(mark(), "utf8").split("\n")[0]).toBe(USER_ID);
    expect(statSync(mark()).mode & 0o777).toBe(0o600);
    expect(existsSync(etc(`${PERSON}.made`))).toBe(false);
    expect(statSync(personShare()).mode & 0o7777).toBe(0o2750);
    expect(readFileSync(etc(`${PERSON}.env`), "utf8")).toBe(
      "ISOMUX_OFFICE_UID=1000\n",
    );
    expect(log()).toContain(`loginctl enable-linger ${PERSON}`);
    expect(log()).toContain(`systemctl enable --now ${PERSON_UNIT}`);
    expect(sent("prepare")).toEqual({
      member: USER_ID,
      osUser: PERSON,
      uid: PERSON_UID,
    });
    expect(sent("go-on")).toEqual({
      member: USER_ID,
      osUser: PERSON,
      uid: PERSON_UID,
      adopted: true,
    });
    // The root check runs before go-on, after the unit.
    expect(at("sudo -n -l -U")).toBeGreaterThan(at("systemctl enable --now"));
    expect(at("sudo -n -l -U")).toBeLessThan(goOnAt());
  });

  it("reads the uid range of login users from login.defs", () => {
    writeFileSync(
      join(root, "login.defs"),
      "# a comment\nUID_MIN\t\t\t  500\nUID_MAX\t\t\t60000\n",
    );
    person({ uid: 600 });
    expect(adopt().code).toBe(0);
    expect(sent("go-on")?.uid).toBe(600);
  });

  it("takes an agent space that an earlier enable left: a 0700 folder of the user", () => {
    mkdirSync(join(home(), ".isomux-agent"), { mode: 0o700 });
    chmodSync(join(home(), ".isomux-agent"), 0o700);
    expect(adopt().code).toBe(0);
  });

  // Task 63490736: her record names a user of the old machine. That name can
  // be a person's own here too, and any other user is as good.
  it.each([
    ["her recorded user", PERSON],
    ["another one", "isomux-recorded"],
  ])(
    "takes the user for a member of a copied office: %s",
    (_what, recorded) => {
      answer("info", 200, {
        ok: true,
        userId: USER_ID,
        role: "member",
        userName: OS_USER,
        osUser: { name: recorded, uid: 1501 },
        state: "isolated",
        movedIn: true,
        oldHome: "",
        copied: true,
      });
      const result = adopt();
      expect([result.code, result.stderr]).toEqual([0, ""]);
      expect(readFileSync(mark(), "utf8").split("\n")[0]).toBe(USER_ID);
      expect(sent("go-on")).toMatchObject({
        member: USER_ID,
        osUser: PERSON,
        uid: PERSON_UID,
        adopted: true,
      });
      expect(called("useradd")).toBe(false);
    },
  );

  it("does not take --user and --existing-user together", () => {
    const result = run(
      "enable",
      "Alice",
      "--user",
      "isomux-x",
      "--existing-user",
      PERSON,
    );
    expect(result.code).toBe(2);
    expect(log().filter((l) => l.startsWith("curl")).length).toBe(0);
  });

  // Each case changes one property of the person, the member or the box.
  const refusals: [string, () => void, string?][] = [
    // Task 41ecf13c (G1): the share takes the user's primary group, so the
    // group must be the user's own.
    [
      "another user has the user's primary group as theirs",
      () => passwd("bob", `bob:x:2003:${PERSON_UID}::/home/bob:/bin/bash`),
    ],
    [
      "the group entry of the user's primary group lists another user",
      () => group(PERSON_UID, `${PERSON}:x:${PERSON_UID}:${PERSON},carol`),
    ],
    [
      "the office's user has the user's primary group as its own",
      () =>
        passwd(
          "office",
          `office:x:1000:${PERSON_UID}::${root}/office-home:/bin/bash`,
        ),
    ],
    [
      "the user's primary group is a common group of another name",
      () => {
        person({ gid: 100 });
        group(100, "users:x:100:");
      },
    ],
    ["the user's primary group cannot be read", () => group(PERSON_UID, "")],
    ["the user does not exist", () => {}, "carol"],
    ["the name is not a user name", () => {}, "alice/../x"],
    ["the uid is 0", () => person({ uid: 0 })],
    ["the uid is the office's", () => person({ uid: 1000 })],
    [
      "the user is the office's user",
      () => owner(join(root, "office-home"), 1000),
      "office",
    ],
    ["the uid is below the login range", () => person({ uid: 999 })],
    ["the uid is above the login range", () => person({ uid: 60001 })],
    [
      "login.defs puts the uid below the login range",
      () => writeFileSync(join(root, "login.defs"), "UID_MIN 3000\n"),
    ],
    ["the shell is nologin", () => person({ shell: "/usr/sbin/nologin" })],
    ["the shell is false", () => person({ shell: "/bin/false" })],
    [
      "another uid owns the home",
      () => {
        writeFileSync(join(root, "stat-owner"), "");
        owner(home(), 2999);
      },
    ],
    [
      "the home is a link",
      () => {
        const link = join(root, "people", "link");
        symlinkSync(home(), link);
        person({ home: link });
        owner(link, PERSON_UID);
      },
    ],
    [
      "the home does not exist",
      () => person({ home: join(root, "people", "gone") }),
    ],
    ["the home is /", () => person({ home: "/" })],
    [
      "the home is not normalised",
      () => {
        // The same folder, owned by the user: only the path's form differs.
        const odd = `${root}/people/../people/${PERSON}`;
        person({ home: odd });
        owner(odd, PERSON_UID);
      },
    ],
    [
      "the home is in the office's state root",
      () => {
        const inState = join(root, "state", PERSON);
        mkdirSync(inState);
        person({ home: inState });
        owner(inState, PERSON_UID);
      },
    ],
    [
      "the home is the office's home",
      () => {
        person({ home: join(root, "office-home") });
        owner(join(root, "office-home"), PERSON_UID);
      },
    ],
    [
      "the home holds the office's home",
      () => {
        const officeHome = join(home(), "office");
        mkdirSync(officeHome);
        passwd("office", `office:x:1000:1000::${officeHome}:/bin/bash`);
      },
    ],
    [
      "the agent space is open to others",
      () => mkdirSync(join(home(), ".isomux-agent"), { mode: 0o755 }),
    ],
    [
      "the agent space is a link",
      () => {
        mkdirSync(join(root, "elsewhere"), { mode: 0o700 });
        symlinkSync(join(root, "elsewhere"), join(home(), ".isomux-agent"));
      },
    ],
    [
      "another uid owns the agent space",
      () => {
        mkdirSync(join(home(), ".isomux-agent"), { mode: 0o700 });
        writeFileSync(join(root, "stat-owner"), "");
        owner(home(), PERSON_UID);
        owner(join(home(), ".isomux-agent"), 2999);
      },
    ],
    [
      "the member already runs as another OS user",
      () => memberInfo({ name: "isomux-old", uid: 2999 }),
    ],
    [
      "the install is the container's",
      () => {
        writeFileSync(
          join(root, "update.conf"),
          `SERVICE_USER=office\nSTATE_ROOT=${root}/state\nSERVICE_KIND=system\nDEPLOYMENT_KIND=inside-container\n`,
        );
        rmSync(join(root, "systemd"), { recursive: true });
      },
    ],
  ];
  for (const [name, setup, user] of refusals)
    it(`refuses before any change when ${name}`, () => {
      setup();
      const result = run("enable", "Alice", "--existing-user", user ?? PERSON);
      expect(result.code).not.toBe(0);
      expect(result.stderr.length).toBeGreaterThan(0);
      for (const change of [
        "useradd",
        "userdel",
        "usermod",
        "groupadd",
        "install -d",
        "loginctl",
        "systemctl",
        "pkill",
        "setpriv",
        "python3",
      ])
        expect([change, called(change)]).toEqual([change, false]);
      expect(sent("prepare")).toBeNull();
      expect(sent("go-on")).toBeNull();
      expect(existsSync(personShare())).toBe(false);
      expect(existsSync(etc(`${PERSON}.env`))).toBe(false);
      expect(statSync(home()).mode & 0o777).toBe(0o750);
    });

  // A failure after the first change: Isomux's parts go, the person's
  // account, home and processes stay, and the linger is as it was.
  const failures: [string, () => void][] = [
    [
      "the office refuses prepare",
      () =>
        answer("prepare", 500, {
          ok: false,
          error: "prepare_failed",
          message: "disk full",
        }),
    ],
    ["the unit does not start", () => fail("systemctl", "enable")],
    [
      "the office does not take the OS user",
      () =>
        answer("go-on", 200, {
          ok: false,
          ready: false,
          reason: "the runner did not connect",
        }),
    ],
  ];
  for (const [name, setup] of failures)
    for (const lingered of [false, true])
      it(`undoes only its own parts when ${name}, with the linger ${lingered ? "on" : "off"} before`, () => {
        setup();
        if (lingered) lingers();
        const result = adopt();
        expect(result.code).toBe(1);
        expectPersonUntouched();
        expectNoIsomuxParts();
        if (called("systemctl enable"))
          expect(log()).toContain(`systemctl disable --now ${PERSON_UNIT}`);
        // The linger was enabled before each of these failures.
        expect(log()).toContain(`loginctl enable-linger ${PERSON}`);
        expect(log().includes(`loginctl disable-linger ${PERSON}`)).toBe(
          !lingered,
        );
      });

  // Nil, 2026-11-17: a person's user that can become root is accepted, and
  // the page warns. go-on hears rootCapable; a user the command makes is
  // still refused (the enable cases above).
  const rootWays: [string, () => void][] = [
    [
      "in a privileged group",
      () => writeFileSync(join(root, "groups"), `${PERSON} sudo\n`),
    ],
    [
      "with a sudo rule",
      () => {
        // A logging shim, as the others are.
        writeFileSync(
          join(root, "bin", "sudo"),
          `#!/usr/bin/env bash\nprintf '%s' sudo >> "$T/log"; printf ' %q' "$@" >> "$T/log"; echo >> "$T/log"\necho "User may run the following commands: (ALL) ALL"\n`,
        );
        chmodSync(join(root, "bin", "sudo"), 0o755);
      },
    ],
  ];
  for (const [name, setup] of rootWays)
    it(`takes a user that can become root (${name}) and tells go-on`, () => {
      setup();
      const result = adopt();
      expect(result.code).toBe(0);
      expectPersonUntouched();
      expect(sent("go-on")).toEqual({
        member: USER_ID,
        osUser: PERSON,
        uid: PERSON_UID,
        adopted: true,
        rootCapable: true,
      });
      // The root check still ran, before go-on.
      expect(at("sudo -n -l -U")).toBeGreaterThan(-1);
      expect(at("sudo -n -l -U")).toBeLessThan(goOnAt());
    });

  describe("disable", () => {
    // A finished adopt, then the office's record of it.
    function adopted(lingered: boolean): void {
      if (lingered) lingers();
      expect(adopt().code).toBe(0);
      expect(existsSync(mark())).toBe(true);
      memberInfo({ name: PERSON, uid: PERSON_UID });
      fresh();
    }

    for (const lingered of [false, true])
      it(`removes only Isomux's parts and puts the linger back ${lingered ? "on" : "off"}`, () => {
        adopted(lingered);
        const result = run("disable", "Alice");
        expect(result.code).toBe(0);
        expect(sent("disable")).toEqual({ member: USER_ID });
        expect(log()).toContain(`systemctl disable --now ${PERSON_UNIT}`);
        expectPersonUntouched();
        expectNoIsomuxParts();
        expect(called("atrm")).toBe(false);
        expect(log().includes(`loginctl disable-linger ${PERSON}`)).toBe(
          !lingered,
        );
      });

    // The mark is the only thing on the box that says the user is a
    // person's own. When it is gone (a wiped /etc/isomux, a restore), disable
    // must still never end, lock or delete the user: only a user with this
    // member's .made mark gets those steps.
    it("never ends, locks or deletes the user when the mark is gone", () => {
      adopted(false);
      rmSync(mark());
      const result = run("disable", "Alice");
      expect(sent("disable")).toEqual({ member: USER_ID });
      expect(log()).toContain(`systemctl disable --now ${PERSON_UNIT}`);
      expect(result.code).toBe(0);
      expectPersonUntouched();
      expect(called("atrm")).toBe(false);
      expect(existsSync(personShare())).toBe(false);
      expect(existsSync(etc(`${PERSON}.env`))).toBe(false);
    });

    it("refuses --delete-user before any change", () => {
      adopted(false);
      const result = run("disable", "Alice", "--delete-user");
      expect(result.code).toBe(1);
      expect(result.stderr.length).toBeGreaterThan(0);
      expect(sent("disable")).toBeNull();
      for (const change of ["systemctl", "loginctl", "userdel", "usermod"])
        expect([change, called(change)]).toEqual([change, false]);
      expectPersonUntouched();
      expect(existsSync(personShare())).toBe(true);
      expect(existsSync(mark())).toBe(true);
    });
  });

  // Task 12c796b2: a person's user that another member's enable adopted.
  // The next member joins it as adopted, whatever the flag: the mark, the
  // linger, the share and the unit are the first member's, and stay.
  describe("that other members run as", () => {
    function adoptedForOther(onUser: string[], osUser: object | null): void {
      writeFileSync(mark(), "u-first\nlinger=0\n");
      mkdirSync(personShare(), { recursive: true });
      chmodSync(join(root, "share"), 0o755);
      chmodSync(personShare(), 0o2750);
      writeFileSync(etc(`${PERSON}.env`), "ISOMUX_OFFICE_UID=1000\n");
      answer("info", 200, {
        ok: true,
        userId: USER_ID,
        role: "member",
        userName: OS_USER,
        osUser,
        state: osUser ? "isolated" : "none",
        onUser,
      });
    }
    function expectAdoptKept(): void {
      expectPersonUntouched();
      expect(readFileSync(mark(), "utf8")).toBe("u-first\nlinger=0\n");
      expect(existsSync(personShare())).toBe(true);
      expect(existsSync(etc(`${PERSON}.env`))).toBe(true);
      for (const step of ["systemctl disable", "loginctl disable-linger"])
        expect([step, called(step)]).toEqual([step, false]);
    }

    for (const flag of ["--existing-user", "--user"])
      it(`joins it with ${flag}, and tells go-on the user is adopted`, () => {
        adoptedForOther(["Bob"], null);
        const result = run("enable", "Alice", flag, PERSON);
        expect(result.code).toBe(0);
        expect(sent("go-on")).toEqual({
          member: USER_ID,
          osUser: PERSON,
          uid: PERSON_UID,
          adopted: true,
        });
        expectAdoptKept();
      });

    it("undoes nothing when the office refuses the join's go-on", () => {
      adoptedForOther(["Bob"], null);
      answer("go-on", 200, {
        ok: false,
        ready: false,
        reason: "the runner did not connect",
      });
      const result = adopt();
      expect(result.code).toBe(1);
      expect(sent("go-on")).not.toBeNull();
      expectAdoptKept();
    });

    it("disable of one of them changes nothing on the user", () => {
      adoptedForOther(["Bob"], { name: PERSON, uid: PERSON_UID });
      answer("disable", 200, { ok: true, userStays: true });
      const result = run("disable", "Alice");
      expect(result.code).toBe(0);
      expect(sent("disable")).toEqual({ member: USER_ID });
      expectAdoptKept();
      expect(called("systemctl")).toBe(false);
    });
  });

  // Task 41ecf13c: the refusal names the group and the other users in it.
  it("names the other users in the user's primary group when it refuses", () => {
    group(PERSON_UID, `${PERSON}:x:${PERSON_UID}:carol`);
    passwd("bob", `bob:x:2003:${PERSON_UID}::/home/bob:/bin/bash`);
    const result = adopt();
    expect(result.code).toBe(1);
    for (const name of ["bob", "carol"])
      expect([name, result.stderr.includes(name)]).toEqual([name, true]);
    expect(existsSync(mark())).toBe(false);
  });

  it("names a primary group of another name when it refuses", () => {
    person({ gid: 100 });
    group(100, "users:x:100:");
    const result = adopt();
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("users");
    expect(existsSync(mark())).toBe(false);
  });

  it("takes a user whose primary group lists only itself and root, and has root as another user of it", () => {
    group(PERSON_UID, `${PERSON}:x:${PERSON_UID}:root,${PERSON}`);
    passwd("root", `root:x:0:${PERSON_UID}:root:/root:/bin/bash`);
    expect(adopt().code).toBe(0);
    expect(sent("go-on")).not.toBeNull();
  });

  describe("an adopt that go-on did not finish", () => {
    function cut(): void {
      rmSync(join(root, "answers", "go-on"));
      expect(adopt().code).toBe(1);
      expect(sent("go-on")).not.toBeNull();
      // Kept for the rerun: the office may hold the record.
      expect(existsSync(mark())).toBe(true);
      expect(existsSync(personShare())).toBe(true);
      expect(called("systemctl disable")).toBe(false);
      expect(called("loginctl disable-linger")).toBe(false);
      expectPersonUntouched();
      answer("go-on", 200, { ok: true, ready: true });
      memberInfo({ name: PERSON, uid: PERSON_UID });
      fresh();
    }

    for (const extra of [[], ["--existing-user", PERSON]])
      it(`finishes on a rerun of enable${extra.length ? " --existing-user" : ""}, and tells go-on the user is adopted`, () => {
        cut();
        const result = run("enable", "Alice", ...extra);
        expect(result.code).toBe(0);
        expectPersonUntouched();
        const body = { member: USER_ID, osUser: PERSON, uid: PERSON_UID };
        expect(sent("prepare")).toEqual(body);
        expect(sent("go-on")).toEqual({ ...body, adopted: true });
        for (const step of [
          `systemctl enable --now ${PERSON_UNIT}`,
          "sudo -n -l -U",
        ])
          expect([step, at(step) >= 0 && at(step) < goOnAt()]).toEqual([
            step,
            true,
          ]);
      });

    // Task 41ecf13c: a group shared since the first run is refused before
    // the rerun starts anything (check_existing_user runs first).
    it("refuses a rerun when another user joined the user's primary group since, before the linger or the unit", () => {
      cut();
      group(PERSON_UID, `${PERSON}:x:${PERSON_UID}:carol`);
      const result = run("enable", "Alice");
      expect(result.code).toBe(1);
      expect(
        log().filter(
          (l) =>
            l.startsWith("loginctl enable-linger") ||
            l.startsWith("systemctl enable"),
        ),
      ).toEqual([]);
      expect(sent("go-on")).toBeNull();
    });

    // RESUME_STEPS: the root check before the linger and the unit.
    it("reads the root check of a rerun before the linger and the unit", () => {
      cut();
      writeFileSync(join(root, "groups"), `${PERSON} sudo\n`);
      expect(run("enable", "Alice").code).toBe(0);
      expectOrder([
        ["root-check", at("sudo -n -l -U")],
        ["linger", at(`loginctl enable-linger ${PERSON}`)],
        ["unit-start", at(`systemctl enable --now ${PERSON_UNIT}`)],
      ]);
    });

    it("finishes the rerun of a user that can become root, and tells go-on so", () => {
      cut();
      writeFileSync(join(root, "groups"), `${PERSON} sudo\n`);
      const result = run("enable", "Alice");
      expect(result.code).toBe(0);
      expect(sent("go-on")).toEqual({
        member: USER_ID,
        osUser: PERSON,
        uid: PERSON_UID,
        adopted: true,
        rootCapable: true,
      });
    });

    // Task 12c796b2: the mark names the first member on the user; any
    // member's rerun on a marked user finishes as adopted.
    it("finishes a rerun when the mark names another member, and leaves the mark as it was", () => {
      cut();
      writeFileSync(mark(), "u-another\nlinger=0\n");
      const result = run("enable", "Alice");
      expect(result.code).toBe(0);
      expect(sent("go-on")).toEqual({
        member: USER_ID,
        osUser: PERSON,
        uid: PERSON_UID,
        adopted: true,
      });
      expect(readFileSync(mark(), "utf8")).toBe("u-another\nlinger=0\n");
      expectPersonUntouched();
    });
  });
});
