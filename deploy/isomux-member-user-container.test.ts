// isomux-member-user in the container image.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import {
  answer,
  called,
  expectOrder,
  fail,
  log,
  OS_USER,
  root,
  run,
  sent,
  setUpShims,
  share,
  tearDownShims,
  USER_ID,
} from "./isomux-member-user-fixture.ts";

beforeEach(setUpShims);
afterEach(tearDownShims);

// Inside the container (DEPLOYMENT_KIND=inside-container): no systemd, and
// every change under /var/data/members goes through the helper, which works
// on checked folder fds; the command itself never makes, chmods or removes a
// path there, because the office user can replace /var/data/members.
describe("in the container", () => {
  const HELPER_CALL = "python3 -I /helper";
  const HOME = `/var/data/members/home/${OS_USER}`;
  beforeEach(() => {
    writeFileSync(
      join(root, "update.conf"),
      `SERVICE_USER=office\nSTATE_ROOT=${root}/state\nSERVICE_KIND=system\nDEPLOYMENT_KIND=inside-container\n`,
    );
    // No systemd in the container.
    rmSync(join(root, "systemd"), { recursive: true });
  });

  // The calls that change the box or the office, in order.
  const changes = () =>
    log().filter((line) =>
      [
        "python3",
        "groupadd",
        "groupdel",
        "useradd",
        "userdel",
        "usermod",
        "curl",
        "systemctl",
        "loginctl",
        "install",
        "chmod",
        "rm",
        "pkill",
        "setpriv",
      ].some((name) => line.startsWith(`${name} `)),
    );
  const curl = (verb: string) =>
    expect.stringMatching(new RegExp(`^curl .*/member-user/${verb}$`));

  it("enables with ids above every record, the helper for the folders, and the loop for the unit", () => {
    writeFileSync(join(root, "next-id"), "1007\n");
    const result = run("enable", "Alice");
    expect(result.code).toBe(0);
    // Task 12c796b2: the second info, under the lock, asks who runs as
    // the user.
    expect(changes()).toEqual([
      curl("info"),
      curl("info"),
      `${HELPER_CALL} next-id`,
      `groupadd -g 1007 ${OS_USER}`,
      `useradd -M -u 1007 -g 1007 -d ${HOME} -s /bin/bash ${OS_USER}`,
      `${HELPER_CALL} add ${OS_USER} 1007 1007 ${USER_ID}`,
      curl("prepare"),
      `${HELPER_CALL} start ${OS_USER}`,
      curl("go-on"),
    ]);
    expect(sent("prepare")).toEqual({
      member: USER_ID,
      osUser: OS_USER,
      uid: 1007,
    });
    expect(sent("go-on")).toEqual({
      member: USER_ID,
      osUser: OS_USER,
      uid: 1007,
    });
    expect(existsSync(share())).toBe(false);
  });

  it("refuses before any change when the helper gives no number", () => {
    for (const setup of [
      () => fail("python3", "next-id"),
      () => writeFileSync(join(root, "next-id"), "1007; id\n"),
    ]) {
      rmSync(join(root, "log"), { force: true });
      rmSync(join(root, "fail"), { recursive: true, force: true });
      setup();
      expect(run("enable", "Alice").code).toBe(1);
      expect(changes()).toEqual([
        curl("info"),
        curl("info"),
        `${HELPER_CALL} next-id`,
      ]);
    }
  });

  // What each failing step leaves to undo, in the order of the undo: the
  // runner first, then the folders and the record, then the user and the
  // group. userdel never has --remove: the home goes through the helper.
  const undo = {
    loop: `${HELPER_CALL} stop ${OS_USER}`,
    record: `${HELPER_CALL} delete ${OS_USER} ${USER_ID}`,
    user: `userdel ${OS_USER}`,
    group: `groupdel ${OS_USER}`,
  };
  const all = [undo.loop, undo.record, undo.user, undo.group];
  const failures: [string, () => void, string[]][] = [
    ["groupadd fails", () => fail("groupadd"), []],
    ["useradd fails", () => fail("useradd"), [undo.group]],
    [
      "the helper cannot record the user",
      () => fail("python3", " add "),
      [undo.user, undo.group],
    ],
    [
      "the office cannot prepare",
      () => answer("prepare", 500, { ok: false, message: "no" }),
      [undo.record, undo.user, undo.group],
    ],
    ["the loop does not start", () => fail("python3", " start "), all],
    [
      "the user can become root",
      () => writeFileSync(join(root, "groups"), `${OS_USER} sudo\n`),
      all,
    ],
    [
      "the office does not take the user",
      () => answer("go-on", 200, { ok: true, ready: false, reason: "no" }),
      all,
    ],
  ];
  for (const [name, setup, expected] of failures)
    it(`undoes in reverse when ${name}`, () => {
      setup();
      expect(run("enable", "Alice").code).toBe(1);
      const undone = changes().filter((line) =>
        [
          `${HELPER_CALL} stop`,
          `${HELPER_CALL} delete`,
          "userdel",
          "groupdel",
        ].some((p) => line.startsWith(p)),
      );
      expect(undone).toEqual(expected);
    });

  // An enable that the office cut during go-on: nothing is undone, and a
  // rerun checks the helper's mark, then starts the loop and goes on, with
  // no new user and nothing to undo.
  it("keeps the user when the office does not answer go-on, and a rerun finishes it", () => {
    rmSync(join(root, "answers", "go-on"));
    expect(run("enable", "Alice").code).toBe(1);
    const undoes = (line: string) =>
      [
        `${HELPER_CALL} stop`,
        `${HELPER_CALL} delete`,
        "userdel",
        "groupdel",
      ].some((p) => line.startsWith(p));
    expect(changes().filter(undoes)).toEqual([]);

    answer("go-on", 200, { ok: true, ready: true });
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      role: "member",
      userName: OS_USER,
      osUser: { name: OS_USER, uid: 2001 },
    });
    rmSync(join(root, "log"));
    expect(run("enable", "Alice").code).toBe(0);
    expect(changes()).toEqual([
      curl("info"),
      curl("info"),
      `${HELPER_CALL} made-id ${OS_USER}`,
      curl("prepare"),
      `${HELPER_CALL} start ${OS_USER}`,
      curl("go-on"),
      // Task 7db754d2: the member ran on the user once go-on took them.
      `${HELPER_CALL} ran-add ${OS_USER} ${USER_ID}`,
    ]);
  });

  it("keeps the user when the office answers go-on that it keeps its record", () => {
    answer("go-on", 200, { ok: false, ready: false, kept: true, reason: "no" });
    expect(run("enable", "Alice").code).toBe(1);
    const undoes = (line: string) =>
      [
        `${HELPER_CALL} stop`,
        `${HELPER_CALL} delete`,
        "userdel",
        "groupdel",
      ].some((p) => line.startsWith(p));
    expect(changes().filter(undoes)).toEqual([]);
  });

  it("refuses a rerun before any change when the helper did not make the user", () => {
    rmSync(join(root, "answers", "go-on"));
    expect(run("enable", "Alice").code).toBe(1);
    answer("go-on", 200, { ok: true, ready: true });
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      role: "member",
      userName: OS_USER,
      osUser: { name: OS_USER, uid: 2001 },
    });
    fail("python3", "made-id");
    rmSync(join(root, "log"));
    expect(run("enable", "Alice").code).toBe(1);
    expect(changes()).toEqual([
      curl("info"),
      curl("info"),
      `${HELPER_CALL} made-id ${OS_USER}`,
    ]);
  });

  function isolatedHere() {
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      role: "member",
      userName: OS_USER,
      osUser: { name: OS_USER, uid: 1007 },
    });
  }

  // Task 41ecf13c: the account expires before the helper ends the user's
  // processes, as on a host install.
  // Task 7db754d2: the helper's ran-add records the member as one that ran
  // on the user; the order of the other steps is the property here.
  const RAN_ADD = `${HELPER_CALL} ran-add ${OS_USER} ${USER_ID}`;
  const withoutRanAdd = () => changes().filter((l) => l !== RAN_ADD);

  it("disable asks the office, expires the account, stops the loop, then keeps the record locked", () => {
    isolatedHere();
    expect(run("disable", "Alice").code).toBe(0);
    expect(changes()).toContain(RAN_ADD);
    expect(withoutRanAdd()).toEqual([
      curl("info"),
      curl("disable"),
      `usermod --lock --expiredate 1 ${OS_USER}`,
      `${HELPER_CALL} stop ${OS_USER}`,
      `${HELPER_CALL} lock ${OS_USER}`,
    ]);
  });

  it("disable --delete-user checks the mark first, expires the account, and removes the folders through the helper before the user", () => {
    isolatedHere();
    expect(run("disable", "Alice", "--delete-user").code).toBe(0);
    expect(withoutRanAdd()).toEqual([
      curl("info"),
      `${HELPER_CALL} made-id ${OS_USER}`,
      curl("disable"),
      `usermod --lock --expiredate 1 ${OS_USER}`,
      `${HELPER_CALL} stop ${OS_USER}`,
      `${HELPER_CALL} delete ${OS_USER} ${USER_ID}`,
      `userdel ${OS_USER}`,
      `groupdel ${OS_USER}`,
    ]);
  });

  // Task 0410d3d9, as on a host install.
  it("disable --delete-user keeps the record, locked, when a conversation stays in the home", () => {
    isolatedHere();
    answer("disable", 200, {
      ok: true,
      warnings: ["stays one"],
      conversationsStay: true,
    });
    expect(run("disable", "Alice", "--delete-user").code).toBe(0);
    expect(withoutRanAdd()).toEqual([
      curl("info"),
      `${HELPER_CALL} made-id ${OS_USER}`,
      curl("disable"),
      `usermod --lock --expiredate 1 ${OS_USER}`,
      `${HELPER_CALL} stop ${OS_USER}`,
      `${HELPER_CALL} lock ${OS_USER}`,
    ]);
  });

  it("disable --delete-user of a user it did not make changes nothing", () => {
    isolatedHere();
    fail("python3", "made-id");
    expect(run("disable", "Alice", "--delete-user").code).toBe(1);
    expect(withoutRanAdd()).toEqual([
      curl("info"),
      `${HELPER_CALL} made-id ${OS_USER}`,
    ]);
  });

  // Task 12c796b2: a user the helper made for another member. A join starts
  // no loop (the helper's start ends every process of the uid, the other
  // members' runner included); a reopen of a user no member runs as clears
  // the record's lock first; a disable of one of several changes nothing.
  // ran: the members the helper's ran-on answers yes for (task 7db754d2).
  function madeHereForOther(
    onUser: string[],
    osUser: object | null,
    ran: string[] = ["u-first", USER_ID],
  ): void {
    mkdirSync(join(root, "users"), { recursive: true });
    writeFileSync(join(root, "users", OS_USER), "");
    writeFileSync(join(root, "made-id"), "u-first\n");
    writeFileSync(join(root, "ran-on"), ran.map((id) => `${id}\n`).join(""));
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
  const makesOrEnds = (line: string) =>
    [
      `${HELPER_CALL} next-id`,
      `${HELPER_CALL} add`,
      `${HELPER_CALL} start`,
      `${HELPER_CALL} stop`,
      `${HELPER_CALL} delete`,
      `${HELPER_CALL} lock`,
      "groupadd",
      "groupdel",
      "useradd",
      "userdel",
      "usermod",
    ].some((p) => line.startsWith(p));

  it("joins a user the helper made for another member: no new user, no loop start, prepare and go-on, then records the member", () => {
    madeHereForOther(["Bob"], null, ["u-first"]);
    expect(run("enable", "Alice").code).toBe(0);
    expect(changes().filter(makesOrEnds)).toEqual([]);
    const body = { member: USER_ID, osUser: OS_USER, uid: 2001 };
    expect(sent("prepare")).toEqual(body);
    expect(sent("go-on")).toEqual(body);
    // Task 7db754d2: ran-add once go-on took the member.
    expectOrder([
      ["go-on", changes().findIndex((l) => /\/member-user\/go-on$/.test(l))],
      ["ran-add", changes().indexOf(RAN_ADD)],
    ]);
  });

  it("undoes nothing of a joined user, and records no member, when the office refuses go-on", () => {
    madeHereForOther(["Bob"], null, ["u-first"]);
    answer("go-on", 200, { ok: false, ready: false, reason: "no" });
    expect(run("enable", "Alice").code).toBe(1);
    expect(sent("go-on")).not.toBeNull();
    expect(changes().filter(makesOrEnds)).toEqual([]);
    expect(changes()).not.toContain(RAN_ADD);
  });

  // Task 7db754d2: only for a member that ran on the user (the helper's
  // ran-on), and refused before any change for another one.
  it("refuses to reopen a user the helper made for a member that never ran on it, before any change", () => {
    madeHereForOther([], null, ["u-first"]);
    const result = run("enable", "Alice");
    expect(result.code).toBe(1);
    expect(result.stderr.length).toBeGreaterThan(0);
    expect(changes()).toContain(`${HELPER_CALL} ran-on ${OS_USER} ${USER_ID}`);
    expect(
      changes().filter(
        (l) =>
          makesOrEnds(l) ||
          l.startsWith(`${HELPER_CALL} unlock`) ||
          l.startsWith(`${HELPER_CALL} ran-add`),
      ),
    ).toEqual([]);
    expect(sent("prepare")).toBeNull();
    expect(sent("go-on")).toBeNull();
  });

  it("reopens a user the helper made that no member runs as: unlock, then the loop, then go-on", () => {
    madeHereForOther([], null);
    expect(run("enable", "Alice").code).toBe(0);
    const unlock = changes().indexOf(`${HELPER_CALL} unlock ${OS_USER}`);
    const start = changes().indexOf(`${HELPER_CALL} start ${OS_USER}`);
    expect(unlock).toBeGreaterThan(-1);
    expect(start).toBeGreaterThan(unlock);
    expect(sent("go-on")).toEqual({
      member: USER_ID,
      osUser: OS_USER,
      uid: 2001,
    });
    expect(called("useradd")).toBe(false);
  });

  // Task 41ecf13c (G2): the root check before the record opens.
  it("refuses to reopen a user that can become root before its record opens or its loop starts", () => {
    madeHereForOther([], null);
    writeFileSync(join(root, "groups"), `${OS_USER} sudo\n`);
    expect(run("enable", "Alice").code).toBe(1);
    expect(called(`id -Gn ${OS_USER}`)).toBe(true);
    expect(
      changes().filter(
        (l) =>
          l.startsWith(`${HELPER_CALL} unlock`) ||
          l.startsWith(`${HELPER_CALL} start`),
      ),
    ).toEqual([]);
    expect(sent("prepare")).toBeNull();
    expect(sent("go-on")).toBeNull();
  });

  // The undo of a reopen locks the record before the helper ends the
  // user's processes.
  it("locks a reopened record again, then ends the user's processes, when the office refuses its go-on", () => {
    madeHereForOther([], null);
    answer("go-on", 200, { ok: false, ready: false, reason: "no" });
    expect(run("enable", "Alice").code).toBe(1);
    const calls = changes();
    expectOrder([
      ["lock", calls.lastIndexOf(`${HELPER_CALL} lock ${OS_USER}`)],
      ["stop", calls.lastIndexOf(`${HELPER_CALL} stop ${OS_USER}`)],
    ]);
  });

  it("disable of one of several members on the user stops nothing, keeps the record open and records the member", () => {
    madeHereForOther(["Bob"], { name: OS_USER, uid: 2001 });
    answer("disable", 200, { ok: true, userStays: true });
    expect(run("disable", "Alice").code).toBe(0);
    expect(sent("disable")).toEqual({ member: USER_ID });
    expect(changes().filter(makesOrEnds)).toEqual([]);
    expect(changes()).toContain(RAN_ADD);
  });

  it("the container conf of the host still points to docker exec", () => {
    writeFileSync(
      join(root, "update.conf"),
      `SERVICE_USER=office\nSTATE_ROOT=${root}/state\nSERVICE_KIND=system\nDEPLOYMENT_KIND=container\n`,
    );
    expect(run("enable", "Alice").code).toBe(1);
    expect(changes()).toEqual([]);
  });
});
