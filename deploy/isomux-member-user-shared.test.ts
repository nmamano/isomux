// isomux-member-user with several members on one OS user.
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
  etc,
  expectOrder,
  killAllAt,
  log,
  OS_USER,
  root,
  run,
  sent,
  setUpShims,
  share,
  tearDownShims,
  UNIT,
  USER_ID,
} from "./isomux-member-user-fixture.ts";

beforeEach(setUpShims);
afterEach(tearDownShims);

// Task 12c796b2: several members on one OS user, and an owner on one. The
// root command adds a member to a user it made for another member (a join),
// reopens a made user that no member runs as any more, leaves a user that
// other members still run as when one of them is disabled, and runs one
// enable or disable per OS user at a time.
describe("several members on one OS user", () => {
  const OTHER = "u-first";
  // The user this command made for the first member on it, as a finished
  // enable left it.
  // ran: the lines of its .members file (task 7db754d2); null: none, as a
  // user made before that file.
  function madeForOther(
    onUser: string[],
    markId = OTHER,
    ran: string[] | null = [markId],
  ): void {
    if (ran !== null)
      writeFileSync(
        etc(`${OS_USER}.members`),
        ran.map((id) => `${id}\n`).join(""),
      );
    mkdirSync(join(root, "users"), { recursive: true });
    writeFileSync(join(root, "users", OS_USER), "");
    mkdirSync(join(root, "home", OS_USER), { recursive: true });
    mkdirSync(share(), { recursive: true });
    // The share root as root keeps it, whatever the test's umask.
    chmodSync(join(root, "share"), 0o755);
    chmodSync(share(), 0o2750);
    writeFileSync(etc(`${OS_USER}.made`), `${markId}\n`);
    writeFileSync(etc(`${OS_USER}.env`), "ISOMUX_OFFICE_UID=1000\n");
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      role: "member",
      userName: OS_USER,
      osUser: null,
      state: "none",
      onUser,
    });
  }
  // Nothing of the shared user was undone or ended.
  function expectSharedUserKept(markId = OTHER): void {
    expect(existsSync(join(root, "users", OS_USER))).toBe(true);
    expect(readFileSync(etc(`${OS_USER}.made`), "utf8")).toBe(`${markId}\n`);
    expect(existsSync(share())).toBe(true);
    expect(readFileSync(etc(`${OS_USER}.env`), "utf8")).toBe(
      "ISOMUX_OFFICE_UID=1000\n",
    );
    for (const step of [
      "useradd",
      "userdel",
      "usermod",
      "systemctl disable",
      "loginctl disable-linger",
      "loginctl terminate-user",
      "pkill",
      "setpriv",
      "crontab",
    ])
      expect([step, called(step)]).toEqual([step, false]);
  }

  it("makes an owner's OS user as a member's", () => {
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      role: "owner",
      userName: OS_USER,
      osUser: null,
      state: "none",
    });
    const result = run("enable", "Alice");
    expect(result.code).toBe(0);
    expect(log()).toContain(
      `useradd --create-home --user-group --shell /bin/bash ${OS_USER}`,
    );
    expect(sent("go-on")).toEqual({
      member: USER_ID,
      osUser: OS_USER,
      uid: 2001,
    });
  });

  for (const extra of [[], ["--user", OS_USER]])
    it(`joins a user it made for another member${extra.length ? " named by --user" : ""}: no new user, the mark as it was, prepare and go-on with its uid`, () => {
      madeForOther(["Bob"]);
      const result = run("enable", "Alice", ...extra);
      expect(result.code).toBe(0);
      const body = { member: USER_ID, osUser: OS_USER, uid: 2001 };
      expect(sent("prepare")).toEqual(body);
      expect(sent("go-on")).toEqual(body);
      expectSharedUserKept();
      // The root check still runs before go-on.
      expect(at("sudo -n -l -U")).toBeGreaterThan(-1);
    });

  // The page offers a made user among the existing users, and its command
  // says --existing-user: on a user with a .made mark that flag joins as
  // --user does.
  it("joins a user it made for another member when named by --existing-user", () => {
    madeForOther(["Bob"]);
    const result = run("enable", "Alice", "--existing-user", OS_USER);
    expect(result.code).toBe(0);
    expect(sent("go-on")).toEqual({
      member: USER_ID,
      osUser: OS_USER,
      uid: 2001,
    });
    expectSharedUserKept();
  });

  it("undoes nothing of the user when the office refuses the join's go-on", () => {
    madeForOther(["Bob"]);
    answer("go-on", 200, {
      ok: false,
      ready: false,
      reason: "the runner did not connect",
    });
    const result = run("enable", "Alice");
    expect(result.code).toBe(1);
    expect(sent("go-on")).not.toBeNull();
    expectSharedUserKept();
  });

  // D7: a made user whose last member was disabled without --delete-user:
  // its account expired at the disable, and its share went.
  it("reopens a made user that no member runs as: the expiry cleared, the share and the unit again, then go-on", () => {
    madeForOther([], OTHER, [OTHER, USER_ID]);
    rmSync(share(), { recursive: true });
    const result = run("enable", "Alice");
    expect(result.code).toBe(0);
    const reopen = log().findIndex((l) =>
      /^usermod .*(--expiredate|-e) '' isomux-alice$/.test(l),
    );
    expect(reopen).toBeGreaterThan(-1);
    expect(at(`systemctl enable --now ${UNIT}`)).toBeGreaterThan(reopen);
    expect(statSync(share()).mode & 0o7777).toBe(0o2750);
    expect(sent("go-on")).toEqual({
      member: USER_ID,
      osUser: OS_USER,
      uid: 2001,
    });
    expect(called("useradd")).toBe(false);
    expect(readFileSync(etc(`${OS_USER}.made`), "utf8")).toBe(`${OTHER}\n`);
  });

  it("expires a reopened user again, and keeps it, when the office refuses its go-on", () => {
    madeForOther([], OTHER, [OTHER, USER_ID]);
    rmSync(share(), { recursive: true });
    answer("go-on", 200, {
      ok: false,
      ready: false,
      reason: "the runner did not connect",
    });
    const result = run("enable", "Alice");
    expect(result.code).toBe(1);
    expect(
      log().some((l) =>
        /^usermod .*(--expiredate|-e) 1( |$).*isomux-alice$/.test(l),
      ),
    ).toBe(true);
    expect(called("userdel")).toBe(false);
    expect(existsSync(join(root, "users", OS_USER))).toBe(true);
    expect(existsSync(share())).toBe(false);
    expect(readFileSync(etc(`${OS_USER}.made`), "utf8")).toBe(`${OTHER}\n`);
    if (called("systemctl enable"))
      expect(called(`systemctl disable --now ${UNIT}`)).toBe(true);
  });

  // Task 41ecf13c (G2): a made user that became root-capable while no
  // member ran as it is refused before its account opens or the linger
  // starts its manager: code left in its home would start as a uid that
  // can become root.
  it("refuses to reopen a made user that can become root before its account opens or anything of it starts", () => {
    madeForOther([], OTHER, [OTHER, USER_ID]);
    rmSync(share(), { recursive: true });
    writeFileSync(join(root, "groups"), `${OS_USER} sudo\n`);
    expect(run("enable", "Alice").code).toBe(1);
    // The enabling condition: the command reached the reopen's check.
    expect(called(`id -Gn ${OS_USER}`)).toBe(true);
    expect(
      log().filter(
        (l) =>
          /^usermod .*(--expiredate|-e) ''/.test(l) ||
          l.startsWith("loginctl enable-linger") ||
          l.startsWith("systemctl enable"),
      ),
    ).toEqual([]);
    expect(sent("prepare")).toBeNull();
    expect(sent("go-on")).toBeNull();
    expect(existsSync(share())).toBe(false);
  });

  // The undo of a reopen ends what the open account let start (a login
  // with a planted key, a planted user unit): the account expires first,
  // then one kill -1 as the user, then its crontab and at jobs.
  it("expires a reopened user, then ends its processes as that user, then removes its crontab and at jobs, when the office refuses its go-on", () => {
    madeForOther([], OTHER, [OTHER, USER_ID]);
    rmSync(share(), { recursive: true });
    writeFileSync(
      join(root, "atq"),
      `7\tSat Dec  5 10:00:00 2026 a ${OS_USER}\n8\tSat Dec  5 10:00:00 2026 a bob\n`,
    );
    answer("go-on", 200, {
      ok: false,
      ready: false,
      reason: "the runner did not connect",
    });
    expect(run("enable", "Alice").code).toBe(1);
    expectOrder([
      [
        "expire",
        log().findIndex((l) =>
          /^usermod .*(--expiredate|-e) 1( |$).*isomux-alice$/.test(l),
        ),
      ],
      ["kill-all", killAllAt(2001)],
      ["crontab-remove", at(`crontab -r -u ${OS_USER}`)],
      ["at-remove", at("atrm 7")],
    ]);
    expect(called("atrm 8")).toBe(false);
    expect(called("pkill")).toBe(false);
    expect(called("userdel")).toBe(false);
  });

  // A join (resume) of a made user that became root-capable: refused before
  // the linger, the unit or prepare.
  it("refuses a join of a made user that can become root before the linger, the unit or prepare", () => {
    madeForOther(["Bob"]);
    writeFileSync(join(root, "groups"), `${OS_USER} sudo\n`);
    expect(run("enable", "Alice").code).toBe(1);
    expect(called(`id -Gn ${OS_USER}`)).toBe(true);
    expect(
      log().filter(
        (l) =>
          l.startsWith("loginctl enable-linger") ||
          l.startsWith("systemctl enable"),
      ),
    ).toEqual([]);
    expect(sent("prepare")).toBeNull();
    expect(sent("go-on")).toBeNull();
    expectSharedUserKept();
  });

  // Task 7db754d2: a made user that no member runs as is reopened only for
  // a member that ran on it (its .members, else the id in its .made mark).
  // For another member, code the old member's agents left in the home
  // would start as the new member's uid. Refused before any change.
  const membersFile = () => readFileSync(etc(`${OS_USER}.members`), "utf8");
  function expectReopenRefused(result: ReturnType<typeof run>): void {
    expect(result.code).toBe(1);
    expect(result.stderr.length).toBeGreaterThan(0);
    // The enabling condition: the command reached the made user's branch
    // (it asked who runs as the user, and the user and its mark are there).
    expect(sent("info")).toEqual({ member: "Alice", osUser: OS_USER });
    expect(existsSync(join(root, "users", OS_USER))).toBe(true);
    for (const change of [
      "usermod",
      "loginctl",
      "systemctl",
      "install",
      "setpriv",
      "crontab",
      "useradd",
      "userdel",
    ])
      expect([change, called(change)]).toEqual([change, false]);
    expect(sent("prepare")).toBeNull();
    expect(sent("go-on")).toBeNull();
    expect(existsSync(share())).toBe(false);
    expect(readFileSync(etc(`${OS_USER}.made`), "utf8")).toBe(`${OTHER}\n`);
  }

  for (const extra of [[], ["--user", OS_USER], ["--existing-user", OS_USER]])
    it(`refuses to reopen a made user for a member that never ran on it, before any change${extra.length ? ` (${extra[0]})` : ""}`, () => {
      madeForOther([], OTHER, [OTHER, "u-second"]);
      rmSync(share(), { recursive: true });
      expectReopenRefused(run("enable", "Alice", ...extra));
      expect(membersFile()).toBe(`${OTHER}\nu-second\n`);
    });

  it("reopens a made user with no .members only for the member in its .made mark", () => {
    madeForOther([], OTHER, null);
    rmSync(share(), { recursive: true });
    expectReopenRefused(run("enable", "Alice"));
    expect(existsSync(etc(`${OS_USER}.members`))).toBe(false);

    rmSync(join(root, "log"));
    rmSync(join(root, "sent-info"));
    writeFileSync(etc(`${OS_USER}.made`), `${USER_ID}\n`);
    expect(run("enable", "Alice").code).toBe(0);
    expect(
      log().some((l) =>
        /^usermod .*(--expiredate|-e) '' isomux-alice$/.test(l),
      ),
    ).toBe(true);
    expect(sent("go-on")).toEqual({
      member: USER_ID,
      osUser: OS_USER,
      uid: 2001,
    });
  });

  // A join records the member only once go-on took it: a join the office
  // refuses leaves no trace, so a later reopen for that member is refused.
  it("adds a joining member to .members after go-on, and not when go-on refuses", () => {
    madeForOther(["Bob"]);
    answer("go-on", 200, {
      ok: false,
      ready: false,
      reason: "the runner did not connect",
    });
    expect(run("enable", "Alice").code).toBe(1);
    expect(membersFile()).toBe(`${OTHER}\n`);

    answer("go-on", 200, { ok: true, ready: true });
    expect(run("enable", "Alice").code).toBe(0);
    expect(membersFile()).toBe(`${OTHER}\n${USER_ID}\n`);
  });

  // The first member of a user made before .members is in its .made mark
  // only: a file with the joining member alone would refuse them later.
  it("starts .members with the .made mark's member when a join writes it first", () => {
    madeForOther(["Bob"], OTHER, null);
    expect(run("enable", "Alice").code).toBe(0);
    expect(membersFile()).toBe(`${OTHER}\n${USER_ID}\n`);
    expect(statSync(etc(`${OS_USER}.members`)).mode & 0o777).toBe(0o644);
  });

  it("lists a member once when its enable runs again", () => {
    madeForOther([], OTHER, [OTHER, USER_ID]);
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      role: "member",
      userName: OS_USER,
      osUser: { name: OS_USER, uid: 2001 },
      state: "isolated",
      onUser: [],
    });
    expect(run("enable", "Alice").code).toBe(0);
    expect(sent("go-on")).not.toBeNull();
    expect(membersFile()).toBe(`${OTHER}\n${USER_ID}\n`);
  });

  function sharedDisable(
    disableAnswer: object,
    onUser = ["Bob"],
    markId = OTHER,
    ran: string[] | null = [markId],
  ): void {
    madeForOther(onUser, markId, ran);
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      role: "member",
      userName: OS_USER,
      osUser: { name: OS_USER, uid: 2001 },
      state: "isolated",
      onUser,
    });
    answer("disable", 200, disableAnswer);
  }

  for (const extra of [[], ["--keep-files"]])
    it(`changes nothing on the user when other members still run as it${extra.length ? " (--keep-files)" : ""}`, () => {
      sharedDisable({
        ok: true,
        userStays: true,
        ...(extra.length ? { kept: true } : {}),
      });
      const result = run("disable", "Alice", ...extra);
      expect(result.code).toBe(0);
      expect(sent("disable")).toEqual({
        member: USER_ID,
        ...(extra.length ? { keepFiles: true } : {}),
      });
      expectSharedUserKept();
      expect(called("systemctl")).toBe(false);
    });

  // Task 7db754d2: a disable records the member as one that ran on the user
  // (users made before .members get it this way), whether the user stays
  // for other members or closes. The first member stays in it.
  for (const [label, onUser, answerBody] of [
    ["other members still run as it", ["Bob"], { ok: true, userStays: true }],
    ["it is the last member on it", [], { ok: true }],
  ] as const)
    for (const ran of [[OTHER], null])
      it(`adds the member to .members at a disable when ${label}${ran ? "" : " (no .members yet)"}`, () => {
        sharedDisable(answerBody, [...onUser], OTHER, ran);
        expect(run("disable", "Alice").code).toBe(0);
        expect(readFileSync(etc(`${OS_USER}.members`), "utf8")).toBe(
          `${OTHER}\n${USER_ID}\n`,
        );
        expect(readFileSync(etc(`${OS_USER}.made`), "utf8")).toBe(`${OTHER}\n`);
      });

  // The mark names Alice, so only the other members can refuse.
  it("refuses --delete-user before any change while other members run as the user", () => {
    sharedDisable({ ok: true, userStays: true }, ["Bob"], USER_ID);
    const result = run("disable", "Alice", "--delete-user");
    expect(result.code).toBe(1);
    expect(result.stderr.length).toBeGreaterThan(0);
    expect(sent("disable")).toBeNull();
    expectSharedUserKept(USER_ID);
    expect(called("systemctl")).toBe(false);
  });

  it("tears the user down at the disable of the last member on it, whoever's id the mark holds", () => {
    sharedDisable({ ok: true }, []);
    const result = run("disable", "Alice", "--delete-user");
    expect(result.code).toBe(0);
    expect(log()).toContain(`systemctl disable --now ${UNIT}`);
    expect(log()).toContain(`userdel --remove ${OS_USER}`);
    expect(existsSync(etc(`${OS_USER}.made`))).toBe(false);
    expect(existsSync(etc(`${OS_USER}.members`))).toBe(false);
  });

  // D1: one enable or disable per OS user at a time; a second refuses at
  // once, before any change (a go-on can run for hours).
  describe("while another enable or disable of the user runs", () => {
    let holder: ReturnType<typeof Bun.spawn> | null = null;
    afterEach(() => {
      holder?.kill();
      holder = null;
    });
    function hold(): void {
      const lock = etc(`${OS_USER}.lock`);
      // -o: the sleep does not hold the lock, so a kill of flock frees it.
      holder = Bun.spawn(["flock", "-o", lock, "sleep", "30"]);
      // Held once flock -n cannot take it.
      for (let i = 0; i < 200; i++) {
        if (spawnSync("flock", ["-n", lock, "true"]).status !== 0) return;
        spawnSync("sleep", ["0.01"]);
      }
      throw new Error("the lock was never held");
    }

    it("refuses an enable before any change, and a disable before it asks the office to disable", async () => {
      madeForOther(["Bob"]);
      hold();
      const enable = run("enable", "Alice");
      expect(enable.code).not.toBe(0);
      expect(enable.stderr.length).toBeGreaterThan(0);
      expect(sent("prepare")).toBeNull();
      expect(sent("go-on")).toBeNull();
      sharedDisable({ ok: true });
      const disable = run("disable", "Alice");
      expect(disable.code).not.toBe(0);
      expect(sent("disable")).toBeNull();
      expectSharedUserKept();
      expect(called("systemctl")).toBe(false);
      expect(called("install -d")).toBe(false);
      // The enabling condition: once it is free, the same enable joins.
      holder!.kill();
      await holder!.exited;
      holder = null;
      madeForOther(["Bob"]);
      expect(run("enable", "Alice").code).toBe(0);
    });
  });
});
