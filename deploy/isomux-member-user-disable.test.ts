// isomux-member-user disable: it deletes only a user that this command made,
// and asks the office before it stops anything.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "fs";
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

describe("disable", () => {
  function isolated(made: string | null) {
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      role: "member",
      userName: OS_USER,
      osUser: { name: OS_USER, uid: 2001 },
    });
    mkdirSync(join(root, "users"), { recursive: true });
    writeFileSync(join(root, "users", OS_USER), "");
    mkdirSync(share(), { recursive: true });
    writeFileSync(etc(`${OS_USER}.env`), "ISOMUX_OFFICE_UID=1000\n");
    if (made !== null) writeFileSync(etc(`${OS_USER}.made`), `${made}\n`);
  }

  const officeDisableAt = () =>
    log().findIndex(
      (l) => l.startsWith("curl ") && l.endsWith("/member-user/disable"),
    );
  // Two jobs in the at queue: one of the user, one of another user.
  const queueJobs = () =>
    writeFileSync(
      join(root, "atq"),
      `7\tSat Dec  5 10:00:00 2026 a ${OS_USER}\n8\tSat Dec  5 10:00:00 2026 a bob\n`,
    );

  // Task 41ecf13c (H1, G3): the account expires before anything else, so no
  // cron or at job and no login starts for the user during the teardown;
  // one kill -1 as the user then ends every process with no fork in
  // between; only then go the crontab and the at jobs (a live process could
  // plant them again).
  it("asks the office first, expires the account, stops the unit and the session, ends every process of the uid at once as that uid, then removes its crontab and at jobs", () => {
    isolated(USER_ID);
    queueJobs();
    const result = run("disable", "Alice");
    expect(result.code).toBe(0);
    expect(sent("disable")).toEqual({ member: USER_ID });
    // The office stops using the host before the runner goes away.
    expect(log().filter((l) => l.startsWith("curl")).length).toBe(2);
    expectOrder([
      ["office", officeDisableAt()],
      ["expire", at(`usermod --lock --expiredate 1 ${OS_USER}`)],
      ["unit-stop", at(`systemctl disable --now ${UNIT}`)],
      ["terminate-user", at(`loginctl terminate-user ${OS_USER}`)],
      ["disable-linger", at(`loginctl disable-linger ${OS_USER}`)],
      ["kill-all", killAllAt(2001)],
      ["crontab-remove", at(`crontab -r -u ${OS_USER}`)],
      ["at-remove", at("atrm 7")],
    ]);
    // One kill of all, no kill loop.
    expect(log().filter((l) => l.startsWith("setpriv")).length).toBe(1);
    expect(called("pkill")).toBe(false);
    expect(called("atrm 8")).toBe(false);
    expect(called("userdel")).toBe(false);
    expect(existsSync(share())).toBe(false);
    expect(existsSync(etc(`${OS_USER}.env`))).toBe(false);
    expect(existsSync(join(root, "users", OS_USER))).toBe(true);
  });

  it("with --delete-user, expires the account and ends every process of the uid before userdel", () => {
    isolated(USER_ID);
    expect(run("disable", "Alice", "--delete-user").code).toBe(0);
    expectOrder([
      ["office", officeDisableAt()],
      ["expire", at(`usermod --lock --expiredate 1 ${OS_USER}`)],
      ["unit-stop", at(`systemctl disable --now ${UNIT}`)],
      ["kill-all", killAllAt(2001)],
      ["crontab-remove", at(`crontab -r -u ${OS_USER}`)],
      ["userdel", at(`userdel --remove ${OS_USER}`)],
    ]);
    expect(called("pkill")).toBe(false);
  });

  // Task 0410d3d9: the page's Run takes the lines with the command's prefix.
  const warned = (result: { stderr: string }, text: string) =>
    result.stderr
      .split("\n")
      .some((l) => l.startsWith("isomux-member-user: ") && l.includes(text));

  it("prints each warning of the office's answer as its own line, and goes on", () => {
    isolated(USER_ID);
    answer("disable", 200, { ok: true, warnings: ["stays one", "stays two"] });
    const result = run("disable", "Alice", "--delete-user");
    expect(result.code).toBe(0);
    for (const text of ["stays one", "stays two"])
      expect([text, warned(result, text)]).toEqual([text, true]);
    // Other files do not keep the user.
    expect(called(`userdel --remove ${OS_USER}`)).toBe(true);
  });

  it("prints them also when other members stay on the user", () => {
    isolated(USER_ID);
    answer("disable", 200, {
      ok: true,
      userStays: true,
      warnings: ["stays one"],
      conversationsStay: true,
    });
    const result = run("disable", "Alice");
    expect(result.code).toBe(0);
    expect(warned(result, "stays one")).toBe(true);
    expect(called("usermod")).toBe(false);
  });

  // MUTANT: --delete-user followed whatever the office answered (dies on
  // userdel): the conversation goes with the home.
  it("keeps the user and its home, locked, with --delete-user when a conversation stays in it, and says so", () => {
    isolated(USER_ID);
    answer("disable", 200, {
      ok: true,
      warnings: ["stays one"],
      conversationsStay: true,
    });
    const result = run("disable", "Alice", "--delete-user");
    expect(result.code).toBe(0);
    expect(called(`usermod --lock --expiredate 1 ${OS_USER}`)).toBe(true);
    expect(called(`systemctl disable --now ${UNIT}`)).toBe(true);
    expect(called("userdel")).toBe(false);
    expect(existsSync(join(root, "users", OS_USER))).toBe(true);
    // The mark stays, so a later disable can still delete the user.
    expect(existsSync(etc(`${OS_USER}.made`))).toBe(true);
    // One warning more than the office's: that the user is not deleted.
    const lines = result.stderr
      .split("\n")
      .filter((l) => l.startsWith("isomux-member-user: "));
    expect(lines).toHaveLength(2);
    expect(lines.some((l) => l.includes(OS_USER))).toBe(true);
  });

  // kill -1 as root ends every process of the box, and as the office's uid
  // the office: a user database that gives the user one of those uids gets
  // no signal at all.
  for (const [label, uid] of [
    ["root's", 0],
    ["the office's", 1000],
  ] as const)
    it(`signals nothing when the user's uid is ${label}`, () => {
      isolated(USER_ID);
      mkdirSync(join(root, "passwd"), { recursive: true });
      writeFileSync(
        join(root, "passwd", OS_USER),
        `${OS_USER}:x:${uid}:${uid}::${root}/home/${OS_USER}:/bin/bash\n`,
      );
      run("disable", "Alice");
      // The enabling condition: the teardown ran up to its kill step.
      expect(called(`loginctl disable-linger ${OS_USER}`)).toBe(true);
      expect(
        log().filter((l) => l.startsWith("setpriv") || l.startsWith("pkill")),
      ).toEqual([]);
    });

  // Slice 1c-ii-b: go-on and disable move files and wait for the office's
  // worst path; the other verbs keep the short limit.
  const limitOf = (verb: string) =>
    log()
      .filter(
        (l) => l.startsWith("curl ") && l.endsWith(`/member-user/${verb}`),
      )
      .map((l) => Number(/--max-time (\d+)/.exec(l)?.[1]));

  it("waits longer for disable than for info, and stops before the OS user when the office cannot move the files back", () => {
    isolated(USER_ID);
    answer("disable", 200, { ok: false, reason: "the runner is gone" });
    const result = run("disable", "Alice");
    expect(result.code).toBe(1);
    const [info] = limitOf("info");
    const [disable] = limitOf("disable");
    expect(info).toBe(120);
    // Above the office's worst path: 30 s + 3600 s + 2 x 1800 s.
    expect(disable).toBeGreaterThan(7230);
    for (const step of ["systemctl disable", "loginctl", "usermod --lock"])
      expect([step, called(step)]).toEqual([step, false]);
    expect(existsSync(share())).toBe(true);
  });

  it("asks the office to keep the files with --keep-files, and names the home they stay in", () => {
    isolated(USER_ID);
    answer("disable", 200, { ok: true, kept: true });
    const result = run("disable", "Alice", "--keep-files");
    expect(result.code).toBe(0);
    expect(sent("disable")).toEqual({ member: USER_ID, keepFiles: true });
    expect(result.stdout).toContain(OS_USER);
    expect(called(`usermod --lock`)).toBe(true);
  });

  // Task 29b5ba13: a member who came with an office move gives up her moved
  // home with its own flag; --keep-files never asks for that.
  it("asks the office to delete the moved home with --delete-moved-home, and sends no keepFiles", () => {
    isolated(USER_ID);
    answer("disable", 200, { ok: true, kept: true, movedHomeRemoved: true });
    const result = run("disable", "Alice", "--delete-moved-home");
    expect(result.code).toBe(0);
    expect(sent("disable")).toEqual({ member: USER_ID, deleteMovedHome: true });
  });

  it("does not take --delete-moved-home for enable, and asks the office nothing", () => {
    isolated(USER_ID);
    const result = run("enable", "Alice", "--delete-moved-home");
    expect(result.code).toBe(2);
    expect(log().filter((l) => l.startsWith("curl")).length).toBe(0);
  });

  it("deletes the user with --delete-user when this command made it for this member", () => {
    isolated(USER_ID);
    writeFileSync(etc(`${OS_USER}.members`), `${USER_ID}\n`);
    expect(run("disable", "Alice", "--delete-user").code).toBe(0);
    expect(log()).toContain(`userdel --remove ${OS_USER}`);
    expect(existsSync(etc(`${OS_USER}.made`))).toBe(false);
    expect(existsSync(etc(`${OS_USER}.members`))).toBe(false);
  });

  for (const [name, made] of [["it did not make the user", null]] as const)
    it(`refuses --delete-user before any change when ${name}`, () => {
      isolated(made);
      const result = run("disable", "Alice", "--delete-user");
      expect(result.code).toBe(1);
      expect(sent("disable")).toBeNull();
      for (const change of [
        "userdel",
        "usermod",
        "systemctl",
        "loginctl",
        "pkill",
        "setpriv",
        "crontab",
      ])
        expect([change, called(change)]).toEqual([change, false]);
      expect(existsSync(share())).toBe(true);
      // Task 7db754d2: no record of members for a user it did not make.
      expect(existsSync(etc(`${OS_USER}.members`))).toBe(false);
    });

  it("stops nothing when the office refuses", () => {
    isolated(USER_ID);
    answer("disable", 409, { ok: false, error: "not_ready", message: "no" });
    expect(run("disable", "Alice").code).toBe(1);
    expect(called("systemctl")).toBe(false);
    expect(existsSync(share())).toBe(true);
  });

  it("refuses a member with no OS user of their own", () => {
    expect(run("disable", "Alice").code).toBe(1);
    expect(sent("disable")).toBeNull();
  });
});
