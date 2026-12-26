// The folder rule of the office user (server/office-folder-rule.ts,
// internal-docs/member-os-user-design.md 2.4 and 3.2): the verdict on a
// folder, from the record and the tie file as they are on disk. The owners
// of a path are a stand-in, since a test cannot chown. What each change does
// with a verdict is in the tests of that change (agent-host-move.test.ts for
// the move between hosts).
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATE_ROOT } from "./config.ts";
import {
  forgetMemberOsUser,
  MEMBER_OS_UID_TIES_FILE,
  memberOsUsersPath,
  recordMemberOsUser,
  reloadMemberOsUsers,
} from "./member-os-users.ts";
import {
  officeFolderTaken,
  officeFolderVerdict,
  setFolderOwnersForTest,
  type OfficeFolderVerdict,
} from "./office-folder-rule.ts";

const OFFICE_UID = 1000;
const ALICE_UID = 2001;
const BOB_UID = 2002;
const FOLDER = "/srv/work/repo";

const tiesPath = () => join(STATE_ROOT, MEMBER_OS_UID_TIES_FILE);

function clearRecords(): void {
  fs.rmSync(memberOsUsersPath(), { force: true });
  fs.rmSync(tiesPath(), { recursive: true, force: true });
  reloadMemberOsUsers();
}

afterEach(() => {
  setFolderOwnersForTest(null);
  clearRecords();
});

const on = (userId: string, uid: number) =>
  recordMemberOsUser(userId, { name: `os-${uid}`, uid });
const off = forgetMemberOsUser;

function owned(uids: number[], complete = true): void {
  setFolderOwnersForTest(() => ({ uids, complete }));
}

function writeRecord(entries: unknown): void {
  fs.writeFileSync(memberOsUsersPath(), JSON.stringify(entries));
  reloadMemberOsUsers();
}

interface Case {
  records: () => void;
  // The owners of the folder and of what is on the way to it.
  uids: number[];
  // Whose folder it is to become; null: an agent with no manager.
  user: string | null;
  // The walk stopped at a part that cannot be read.
  stops?: true;
  verdict: OfficeFolderVerdict;
}

// All verdicts at once, so a failure shows each row that is wrong.
function check(cases: Record<string, Case>): void {
  const got: Record<string, OfficeFolderVerdict> = {};
  const want: Record<string, OfficeFolderVerdict> = {};
  for (const [label, one] of Object.entries(cases)) {
    clearRecords();
    one.records();
    // From the disk, as after a restart.
    reloadMemberOsUsers();
    owned(one.uids, !one.stops);
    got[label] = officeFolderVerdict(FOLDER, one.user);
    want[label] = one.verdict;
  }
  expect(got).toEqual(want);
}

describe("whose OS users count", () => {
  it("every one that is or was another member's, and never the member's own", () => {
    const alice = () => on("u-alice", ALICE_UID);
    const aliceOff = () => {
      alice();
      off("u-alice");
    };
    const shared = () => {
      alice();
      on("u-bob", ALICE_UID);
    };
    check({
      "nobody has an OS user": {
        records: () => {},
        uids: [0, ALICE_UID],
        user: "u-zoe",
        verdict: "fits",
      },
      "root and the office own it": {
        records: alice,
        uids: [0, OFFICE_UID],
        user: "u-zoe",
        verdict: "fits",
      },
      "Alice's OS user owns it": {
        records: alice,
        uids: [0, OFFICE_UID, ALICE_UID],
        user: "u-zoe",
        verdict: "foreign",
      },
      "Alice's OS user owns only a part on the way": {
        records: alice,
        uids: [0, ALICE_UID, OFFICE_UID],
        user: "u-zoe",
        verdict: "foreign",
      },
      "an agent with no manager": {
        records: alice,
        uids: [0, ALICE_UID],
        user: null,
        verdict: "foreign",
      },
      "Alice's OS user is off": {
        records: aliceOff,
        uids: [0, ALICE_UID],
        user: "u-zoe",
        verdict: "foreign",
      },
      "Alice's own OS user, off now": {
        records: aliceOff,
        uids: [0, ALICE_UID],
        user: "u-alice",
        verdict: "fits",
      },
      "Bob was on Alice's OS user, and she still is": {
        records: () => {
          shared();
          off("u-bob");
        },
        uids: [0, ALICE_UID],
        user: "u-bob",
        verdict: "foreign",
      },
      "Alice and Bob were both on it": {
        records: () => {
          shared();
          off("u-alice");
          off("u-bob");
        },
        uids: [0, ALICE_UID],
        user: "u-bob",
        verdict: "foreign",
      },
      // The tie file is older than the record, as after a restore by hand.
      "Bob is on it, and the ties name only Alice": {
        records: () => {
          shared();
          off("u-alice");
          fs.writeFileSync(tiesPath(), JSON.stringify({ "2001": "u-alice" }));
        },
        uids: [0, ALICE_UID],
        user: "u-alice",
        verdict: "foreign",
      },
      // It is the uid of the machine she came from; here it can be anyone's.
      "the old uid of a member who came with an office move": {
        records: () =>
          writeRecord({
            "u-alice": {
              name: "os-alice",
              uid: ALICE_UID,
              movedIn: { home: "/home/os-alice" },
            },
          }),
        uids: [0, ALICE_UID],
        user: "u-zoe",
        verdict: "fits",
      },
    });
  });

  // A tie of another machine can name it; then not even the office's home
  // would fit.
  it("not the office's own user, whatever a tie says", () => {
    const uid = spyOn(process, "getuid").mockReturnValue(OFFICE_UID);
    try {
      check({
        "the office's folder": {
          records: () => on("u-alice", OFFICE_UID),
          uids: [0, OFFICE_UID],
          user: "u-zoe",
          verdict: "fits",
        },
        "and Bob's OS user still counts": {
          records: () => {
            on("u-alice", OFFICE_UID);
            on("u-bob", BOB_UID);
          },
          uids: [0, OFFICE_UID, BOB_UID],
          user: "u-zoe",
          verdict: "foreign",
        },
      });
    } finally {
      uid.mockRestore();
    }
  });
});

describe("records that the office cannot read", () => {
  // memberOsUidTies goes on with fewer uids; here a uid that is missing would
  // let a foreign folder pass.
  it("answer unchecked for every folder, never fits", () => {
    const ties = (text: string) => () => {
      on("u-alice", ALICE_UID);
      fs.writeFileSync(tiesPath(), text);
    };
    const bob = JSON.stringify("u-bob");
    const broken: Record<string, () => void> = {
      "a tie file that is no JSON": ties("{ not json"),
      "a tie file that is no object": ties("[]"),
      "a tie file that cannot be read": () => {
        on("u-alice", ALICE_UID);
        fs.rmSync(tiesPath());
        fs.mkdirSync(tiesPath());
      },
      "a tie row with no uid": ties(`{"2001":"u-alice","x":${bob}}`),
      "a tie row with no member": ties(`{"2001":"u-alice","2002":[]}`),
      "a tie row with a member that is no id": ties(
        `{"2001":"u-alice","2002":[${bob},7]}`,
      ),
      "a tie row with an empty id": ties(
        `{"2001":"u-alice","2002":[${bob},""]}`,
      ),
      "a record that is no JSON": () => {
        on("u-alice", ALICE_UID);
        fs.writeFileSync(memberOsUsersPath(), "{ not json");
      },
      "a malformed entry of another member": () => {
        on("u-alice", ALICE_UID);
        writeRecord({
          "u-alice": { name: "os-alice", uid: ALICE_UID },
          "u-bob": { name: "os-bob", uid: "2002" },
        });
      },
    };
    const cases: Record<string, Case> = {};
    for (const [label, records] of Object.entries(broken))
      for (const stops of [undefined, true] as const)
        cases[stops ? `${label}, a path that stops` : label] = {
          records,
          uids: [0, OFFICE_UID],
          user: "u-zoe",
          stops,
          verdict: "unchecked",
        };
    check(cases);
  });
});

describe("the walk over a path on the disk", () => {
  // Alice can open or make later what is under her folder. The lstat of the
  // real walk is a stand-in for the owner only.
  it("is foreign when a folder or link before the stop is, else unreadable", () => {
    on("u-alice", ALICE_UID);
    const root = fs.realpathSync(
      fs.mkdtempSync(join(tmpdir(), "office-folder-")),
    );
    const hers = join(root, "hers");
    fs.mkdirSync(hers);
    fs.symlinkSync("loop", join(root, "loop"));
    // Her link to a folder of the office: she can point it elsewhere later.
    const herLink = join(root, "her-link");
    fs.symlinkSync(".", herLink);
    const real = fs.lstatSync;
    const lstat = spyOn(fs, "lstatSync").mockImplementation(((
      path: string,
      ...rest: []
    ) =>
      Object.assign(real(path, ...rest), {
        uid: path === hers || path === herLink ? ALICE_UID : 0,
      })) as never);
    try {
      const verdicts = Object.fromEntries(
        [".", "gone/repo", "loop", "hers/gone/repo", "her-link"].map((path) => [
          path,
          officeFolderVerdict(join(root, path), "u-zoe"),
        ]),
      );
      expect(lstat).toHaveBeenCalled();
      expect(verdicts).toEqual({
        ".": "fits",
        "gone/repo": "unreadable",
        loop: "unreadable",
        "hers/gone/repo": "foreign",
        "her-link": "foreign",
      });
    } finally {
      lstat.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

// The question where the host does not change: only a folder that is not the
// office's to use is taken away, never one that just cannot be read.
describe("a folder that something may not keep", () => {
  it("is a foreign or an unchecked one, and none for a member on their own OS user", () => {
    on("u-alice", ALICE_UID);
    on("u-bob", BOB_UID);
    const taken = (uids: number[], complete: boolean, user: string | null) => {
      owned(uids, complete);
      return officeFolderTaken(FOLDER, user);
    };
    const all = () => ({
      foreign: taken([0, ALICE_UID], true, "u-zoe"),
      "foreign, then a stop": taken([0, ALICE_UID], false, null),
      "cannot be read": taken([0], false, "u-zoe"),
      "the office's": taken([0, OFFICE_UID], true, "u-zoe"),
      "Bob's agent, on his own OS user": taken([0, ALICE_UID], true, "u-bob"),
    });
    expect(all()).toEqual({
      foreign: "foreign",
      "foreign, then a stop": "foreign",
      "cannot be read": null,
      "the office's": null,
      "Bob's agent, on his own OS user": null,
    });
    fs.writeFileSync(tiesPath(), "{ not json");
    expect(all()).toEqual({
      foreign: "unchecked",
      "foreign, then a stop": "unchecked",
      "cannot be read": "unchecked",
      "the office's": "unchecked",
      "Bob's agent, on his own OS user": null,
    });
  });
});
