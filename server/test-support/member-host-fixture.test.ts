// The isolated-member fixture leaves the member OS user record as it found
// it (task 25ea8a81). bun test runs every file in one process with one
// STATE_ROOT, so a record file the fixture made and left behind (as `{}`)
// changes what a later file sees: server/policy/schedules.test.ts needs no
// file there. The fixture removes the files it made once its last live
// member is disposed, in either dispose order, and keeps files that were
// there before it.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { officeAgentHost, type AgentHost } from "../agent-host.ts";
import { STATE_ROOT } from "../config.ts";
import {
  MEMBER_OS_UID_TIES_FILE,
  memberOsUserState,
  memberOsUsersPath,
  reloadMemberOsUsers,
} from "../member-os-users.ts";
import {
  connectMemberHost,
  forgetMemberHost,
  hostFor,
  memberHostConnected,
} from "../member-hosts.ts";
import { createMember, deleteUserById } from "../users.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";

const tiesPath = () => join(STATE_ROOT, MEMBER_OS_UID_TIES_FILE);
const usersFile = () => existsSync(memberOsUsersPath());
const tiesFile = () => existsSync(tiesPath());
const entries = () =>
  Object.keys(JSON.parse(readFileSync(memberOsUsersPath(), "utf8")));

// Identity as a boolean: a failing toBe on two hosts prints both.
const same = (a: AgentHost, b: AgentHost) => a === b;

const created: string[] = [];
const live: IsolatedMember[] = [];

function member(name: string): string {
  const made = createMember(`FixtureRecord${name}${created.length}`, {
    role: "member",
  });
  if (!made.ok) throw new Error(made.error);
  created.push(made.user.id);
  return made.user.id;
}

async function isolate(userId: string): Promise<IsolatedMember> {
  const iso = await isolateMember(userId);
  live.push(iso);
  return iso;
}

function dispose(iso: IsolatedMember): void {
  live.splice(live.indexOf(iso), 1);
  iso.dispose();
}

beforeEach(() => {
  rmSync(memberOsUsersPath(), { force: true });
  rmSync(tiesPath(), { force: true });
  reloadMemberOsUsers();
});

afterEach(() => {
  for (const iso of live.splice(0).reverse()) iso.dispose();
  for (const id of created.splice(0)) deleteUserById(id);
  rmSync(memberOsUsersPath(), { force: true });
  rmSync(tiesPath(), { force: true });
  reloadMemberOsUsers();
});

describe("the isolated-member fixture and the member OS user record", () => {
  // MUTANT: dispose without the removal (dies on the users file check).
  it("removes the record files it made when its member is disposed", async () => {
    expect([usersFile(), tiesFile()]).toEqual([false, false]);
    const alice = member("Alice");
    const iso = await isolate(alice);
    expect([usersFile(), tiesFile()]).toEqual([true, true]);
    expect(memberOsUserState(alice).kind).toBe("isolated");
    dispose(iso);
    expect([usersFile(), tiesFile()]).toEqual([false, false]);
    expect(memberOsUserState(alice).kind).toBe("none");
  });

  it("removes them after the last of two members, disposed last in first out", async () => {
    expect([usersFile(), tiesFile()]).toEqual([false, false]);
    const alice = member("Alice");
    const bob = member("Bob");
    const officeBefore = officeAgentHost();
    const isoAlice = await isolate(alice);
    const isoBob = await isolate(bob);
    expect(entries().sort()).toEqual([alice, bob].sort());
    dispose(isoBob);
    expect(entries()).toEqual([alice]);
    expect(tiesFile()).toBe(true);
    // Alice's fixture is whole: her runner and her office recorder.
    expect(same(hostFor(alice), isoAlice.member.host)).toBe(true);
    expect(same(officeAgentHost(), isoAlice.office.host)).toBe(true);
    dispose(isoAlice);
    expect([usersFile(), tiesFile()]).toEqual([false, false]);
    expect(same(officeAgentHost(), officeBefore)).toBe(true);
  });

  // The hosts follow the same count as the files (task 49f72b72): each
  // fixture once put back the office host it saw at its isolate, so Bob,
  // disposed last, put back Alice's recorder for the rest of the process, and
  // every later command run exited 1 with no output.
  // MUTANT: each fixture notes on its own whether the files were there
  // (dies on the users file check: Bob saw Alice's file).
  // MUTANT: each dispose puts back the office host it saw (dies on the last
  // office host check). MUTANT: each dispose resets every member host (dies
  // on hostFor(bob)). A dispose that leaves its member connected is
  // caught in test-state-guard.test.ts.
  it("removes them after the last of two members, disposed first in first out", async () => {
    expect([usersFile(), tiesFile()]).toEqual([false, false]);
    const alice = member("Alice");
    const bob = member("Bob");
    const officeBefore = officeAgentHost();
    const isoAlice = await isolate(alice);
    const isoBob = await isolate(bob);
    expect(entries().sort()).toEqual([alice, bob].sort());
    dispose(isoAlice);
    expect(entries()).toEqual([bob]);
    expect(tiesFile()).toBe(true);
    // Bob's fixture is whole: his runner and his office recorder.
    expect(same(hostFor(bob), isoBob.member.host)).toBe(true);
    expect(same(officeAgentHost(), isoBob.office.host)).toBe(true);
    dispose(isoBob);
    expect([usersFile(), tiesFile()]).toEqual([false, false]);
    expect(memberOsUserState(bob).kind).toBe("none");
    expect(same(officeAgentHost(), officeBefore)).toBe(true);
  });

  // A runner that connects again (after an exit) is the member's own, not the
  // last isolated member's. MUTANT: one connectRunner per isolate that
  // answers its own member's host (dies on hostFor(alice)).
  it("connects each member again to their own runner while two are live", async () => {
    const alice = member("Alice");
    const bob = member("Bob");
    const isoAlice = await isolate(alice);
    const isoBob = await isolate(bob);
    forgetMemberHost(alice);
    expect(memberHostConnected(alice)).toBe(false);
    expect(await connectMemberHost(alice)).toBe(true);
    expect(same(hostFor(alice), isoAlice.member.host)).toBe(true);
    expect(same(hostFor(bob), isoBob.member.host)).toBe(true);
  });

  // MUTANT: remove the users file whenever it holds no entry (dies on the
  // users file check).
  it("keeps a users file that was there before it", async () => {
    writeFileSync(memberOsUsersPath(), "{}\n");
    reloadMemberOsUsers();
    expect([usersFile(), tiesFile()]).toEqual([true, false]);
    const alice = member("Alice");
    const iso = await isolate(alice);
    expect(entries()).toEqual([alice]);
    dispose(iso);
    expect(usersFile()).toBe(true);
    expect(entries()).toEqual([]);
  });

  // MUTANT: remove the ties file whenever the users file goes (dies on the
  // ties file check: the users file the fixture made is gone).
  it("keeps a ties file that was there before it", async () => {
    writeFileSync(tiesPath(), JSON.stringify({ "99999": ["someone-else"] }));
    reloadMemberOsUsers();
    expect([usersFile(), tiesFile()]).toEqual([false, true]);
    const alice = member("Alice");
    const iso = await isolate(alice);
    expect(entries()).toEqual([alice]);
    dispose(iso);
    expect(usersFile()).toBe(false);
    expect(tiesFile()).toBe(true);
    const ties = JSON.parse(readFileSync(tiesPath(), "utf8")) as Record<
      string,
      unknown
    >;
    expect(ties["99999"]).toEqual(["someone-else"]);
  });

  // A record that fails (a users file that does not parse) undoes the
  // isolate, so the fixture's count of live members does not stay up and
  // every later dispose still cleans. MUTANT: the record outside the undo
  // (dies on the office host check; with only the office host put back, on
  // the users file check after the second dispose).
  it("cleans after a later member when an isolate failed to record", async () => {
    const office = officeAgentHost();
    writeFileSync(memberOsUsersPath(), "{ not json");
    reloadMemberOsUsers();
    const alice = member("Alice");
    let failed = false;
    try {
      await isolateMember(alice);
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
    expect(officeAgentHost()).toBe(office);
    rmSync(memberOsUsersPath(), { force: true });
    rmSync(tiesPath(), { force: true });
    reloadMemberOsUsers();
    expect([usersFile(), tiesFile()]).toEqual([false, false]);
    const iso = await isolate(member("Bob"));
    expect(usersFile()).toBe(true);
    dispose(iso);
    expect([usersFile(), tiesFile()]).toEqual([false, false]);
  });
});
