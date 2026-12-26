// The folder rules as pure functions (task 329974fe): the room folder a
// member with a pack keeps their Folder and Web agents in, the one share they
// allow (agents below Standard of one room, at that room's folder), and the
// office state no agent, schedule or app may work inside. The routes, the
// clamp and the session gate are in test-support/pack-room-folder.test.ts.

import { afterAll, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type { AgentAccess } from "../shared/agent-access.ts";
import {
  confinedFolderRefusal,
  folderOverlapRefusal,
  isFolderFailure,
  stateFolderRefusal,
  type FolderAnswer,
  type FolderRuleAgent,
  type FolderRuleMemberPaths,
  type FolderRuleState,
} from "./agent-folder-rules.ts";

const root = mkdtempSync(join(tmpdir(), "folder-rules-"));
afterAll(() => rmSync(root, { recursive: true }));

let n = 0;
function dir(...parts: string[]): string {
  const path = parts.length ? join(root, ...parts) : join(root, `d${n++}`);
  mkdirSync(path, { recursive: true });
  return path;
}

const stateRoot = dir("state");
const home = dir("home");

// A state whose rooms have the folders in `rooms` (absent: no folder).
function stateWith(
  agents: FolderRuleAgent[],
  rooms: Record<string, string>,
  workloads: { schedules?: string[]; apps?: string[] } = {},
): FolderRuleState {
  return {
    stateRoot,
    homes: [home],
    providerHomes: [],
    homesComplete: true,
    memberPathsOf: () => null,
    agents,
    roomCwd: (roomId) => rooms[roomId] ?? null,
    schedules: (workloads.schedules ?? []).map((cwd) => ({ name: "S", cwd })),
    apps: (workloads.apps ?? []).map((cwd) => ({ name: "A", cwd })),
  };
}

const agent = (
  id: string,
  roomId: string,
  cwd: string,
  access?: AgentAccess,
): FolderRuleAgent => ({ id, name: id, roomId, cwd, access });

const ANY_FOLDER = { roomFolderOnly: false, managerId: null };
const ROOM_ONLY = { roomFolderOnly: true, managerId: null };

describe("a member's Folder agent keeps its files in its room's folder", () => {
  it("passes the room folder itself and refuses every other folder", () => {
    const roomFolder = dir();
    const state = stateWith([], { r1: roomFolder });
    const me = { id: "me", name: "Me", roomId: "r1" };
    expect(confinedFolderRefusal(me, roomFolder, state, ROOM_ONLY)).toBeNull();
    const sub = join(roomFolder, "sub");
    mkdirSync(sub);
    for (const [label, inside] of [
      ["a subfolder", sub],
      ["a folder elsewhere", dir()],
    ] as const) {
      expect({
        label,
        refused: confinedFolderRefusal(me, inside, state, ROOM_ONLY) !== null,
      }).toEqual({ label, refused: true });
      // The enabling condition: without the rule the same folder passes.
      expect({
        label,
        refused: confinedFolderRefusal(me, inside, state, ANY_FOLDER) !== null,
      }).toEqual({ label, refused: false });
    }
  });

  it("refuses every folder in a room with no folder", () => {
    const folder = dir();
    const state = stateWith([], {});
    const me = { id: "me", name: "Me", roomId: "r1" };
    expect(confinedFolderRefusal(me, folder, state, ROOM_ONLY)).not.toBeNull();
    expect(confinedFolderRefusal(me, folder, state, ANY_FOLDER)).toBeNull();
  });

  it("judges by the path as written and by where it points", () => {
    const target = dir();
    const roomLink = join(dir(), "room-link");
    symlinkSync(target, roomLink);
    // The room's folder is a link: the link passes, its target does not
    // (same real path, other literal path).
    const linked = stateWith([], { r1: roomLink });
    const me = { id: "me", name: "Me", roomId: "r1" };
    expect(confinedFolderRefusal(me, roomLink, linked, ROOM_ONLY)).toBeNull();
    expect(confinedFolderRefusal(me, target, linked, ROOM_ONLY)).not.toBeNull();
    // A link to the room folder from elsewhere is refused too.
    const plain = dir();
    const other = join(dir(), "to-room");
    symlinkSync(plain, other);
    const state = stateWith([], { r1: plain });
    expect(confinedFolderRefusal(me, plain, state, ROOM_ONLY)).toBeNull();
    expect(confinedFolderRefusal(me, other, state, ROOM_ONLY)).not.toBeNull();
  });
});

describe("agents below Standard of one room share its folder", () => {
  it("a Folder agent joins the room folder where Folder, Web, Office and Chat agents of the room work", () => {
    for (const access of ["folder", "web", "office", "chat"] as const) {
      const roomFolder = dir();
      const state = stateWith([agent("o", "r1", roomFolder, access)], {
        r1: roomFolder,
      });
      const me = { id: "me", name: "Me", roomId: "r1" };
      expect({
        access,
        refusal: confinedFolderRefusal(me, roomFolder, state, ANY_FOLDER),
      }).toEqual({ access, refusal: null });
      // The same with the room-folder rule of a member with a pack.
      expect({
        access,
        refusal: confinedFolderRefusal(me, roomFolder, state, ROOM_ONLY),
      }).toEqual({ access, refusal: null });
    }
  });

  it("a full agent at the room folder still refuses it", () => {
    for (const access of ["standard", "privileged", undefined] as const) {
      const roomFolder = dir();
      const state = stateWith([agent("o", "r1", roomFolder, access)], {
        r1: roomFolder,
      });
      const me = { id: "me", name: "Me", roomId: "r1" };
      expect({
        access,
        refused:
          confinedFolderRefusal(me, roomFolder, state, ANY_FOLDER) !== null,
      }).toEqual({ access, refused: true });
    }
  });

  it("no share in another room with the same folder, in a subfolder, or at a folder that is not the room's", () => {
    const roomFolder = dir();
    const me = { id: "me", name: "Me", roomId: "r1" };
    // The control: the share holds in one room.
    expect(
      confinedFolderRefusal(
        me,
        roomFolder,
        stateWith([agent("o", "r1", roomFolder, "folder")], { r1: roomFolder }),
        ANY_FOLDER,
      ),
    ).toBeNull();
    // Another room with the same folder.
    expect(
      confinedFolderRefusal(
        me,
        roomFolder,
        stateWith([agent("o", "r2", roomFolder, "folder")], {
          r1: roomFolder,
          r2: roomFolder,
        }),
        ANY_FOLDER,
      ),
    ).not.toBeNull();
    // A subfolder of the room folder, where a room agent works.
    const sub = join(roomFolder, "sub");
    mkdirSync(sub);
    expect(
      confinedFolderRefusal(
        me,
        sub,
        stateWith([agent("o", "r1", roomFolder, "folder")], { r1: roomFolder }),
        ANY_FOLDER,
      ),
    ).not.toBeNull();
    // The room agent works in a subfolder and the new one at the room folder.
    expect(
      confinedFolderRefusal(
        me,
        roomFolder,
        stateWith([agent("o", "r1", sub, "folder")], { r1: roomFolder }),
        ANY_FOLDER,
      ),
    ).not.toBeNull();
    // Two agents of one room at one folder that is not the room's.
    const elsewhere = dir();
    expect(
      confinedFolderRefusal(
        me,
        elsewhere,
        stateWith([agent("o", "r1", elsewhere, "folder")], {
          r1: roomFolder,
        }),
        ANY_FOLDER,
      ),
    ).not.toBeNull();
  });

  it("an Office or Chat agent may work at the room folder of Folder agents; a full agent, a schedule or an app may not", () => {
    const roomFolder = dir();
    const state = stateWith([agent("o", "r1", roomFolder, "folder")], {
      r1: roomFolder,
    });
    const self = (access: AgentAccess, roomId = "r1") => ({
      id: "me",
      roomId,
      access,
    });
    for (const access of ["office", "chat"] as const)
      expect({
        access,
        refusal: folderOverlapRefusal(roomFolder, self(access), state),
      }).toEqual({ access, refusal: null });
    for (const access of ["standard", "privileged"] as const)
      expect({
        access,
        refused: folderOverlapRefusal(roomFolder, self(access), state) !== null,
      }).toEqual({ access, refused: true });
    // A schedule or an app.
    expect(folderOverlapRefusal(roomFolder, null, state)).not.toBeNull();
    // An Office agent of another room, or in a subfolder.
    expect(
      folderOverlapRefusal(roomFolder, self("office", "r2"), {
        ...state,
        roomCwd: (id) => (id === "r1" || id === "r2" ? roomFolder : null),
      }),
    ).not.toBeNull();
    const sub = join(roomFolder, "office-sub");
    mkdirSync(sub);
    expect(folderOverlapRefusal(sub, self("office"), state)).not.toBeNull();
  });
});

describe("no agent, schedule or app works inside the office state", () => {
  it("refuses the state and a folder inside it, also through a link; holding it passes", () => {
    const inside = dir("state", "inside");
    const link = join(dir(), "into-state");
    symlinkSync(inside, link);
    for (const [label, cwd, refused] of [
      ["the state", stateRoot, true],
      ["inside the state", inside, true],
      ["a link into the state", link, true],
      ["the folder that holds the state", root, false],
      ["a folder elsewhere", dir(), false],
    ] as const)
      expect({
        label,
        refused: stateFolderRefusal(cwd, stateRoot) !== null,
      }).toEqual({ label, refused });
  });
});

// Task 6f802809: the office state lives in the home folder by default
// (~/.isomux), so a Folder or Web agent at the home folder breaks both rules.
// The refusal names the one the member chose, the home folder.
describe("a Folder or Web agent at the home folder that holds the office state", () => {
  it("is refused for the home folder, not for the state", () => {
    const homeWithState = dir("home-with-state");
    const stateInHome = dir("home-with-state", ".isomux");
    const me = { id: "me", name: "Me", roomId: "r1" };
    const refusal = (home: string, state: string) =>
      confinedFolderRefusal(
        me,
        homeWithState,
        { ...stateWith([], {}), homes: [home], stateRoot: state },
        ANY_FOLDER,
      );
    // Each rule alone, to tell the two reasons apart without their copy.
    const homeOnly = refusal(homeWithState, stateRoot);
    const stateOnly = refusal(home, stateInHome);
    expect({
      homeOnly: homeOnly !== null,
      stateOnly: stateOnly !== null,
      distinct: homeOnly !== stateOnly,
    }).toEqual({ homeOnly: true, stateOnly: true, distinct: true });
    expect(refusal(homeWithState, stateInHome)).toBe(homeOnly);
  });
});

const kindOf = (answer: FolderAnswer) =>
  isFolderFailure(answer) ? "failure" : answer === null ? "pass" : "refusal";

// The homes and engine folders of every member are in the state's lists
// (folder-rule-homes.ts); here is what the rule does with them.
describe("a Folder agent and the homes and engine folders of the members", () => {
  const me = { id: "me", name: "Me", roomId: "r1" };
  const first = dir();
  const second = dir();
  const engine = join(second, "conf", "engine");
  mkdirSync(join(engine, "plugins"), { recursive: true });
  const project = join(second, "project");
  mkdirSync(project);
  const known: FolderRuleState = {
    ...stateWith([], {}),
    homes: [first, second],
    providerHomes: [join(first, ".claude"), engine],
  };

  // MUTANT: only the first home or engine folder counts.
  it("refuses each home, and an engine folder, one in it and one above it; a project in the home passes", () => {
    for (const [label, folder, answer] of [
      ["the first home", first, "refusal"],
      ["the second home", second, "refusal"],
      ["the engine folder", engine, "refusal"],
      ["a folder in it", join(engine, "plugins"), "refusal"],
      ["a folder above it", join(second, "conf"), "refusal"],
      ["a project in the home", project, "pass"],
    ] as const)
      expect({
        label,
        answer: kindOf(confinedFolderRefusal(me, folder, known, ANY_FOLDER)),
      }).toEqual({ label, answer });
  });

  // MUTANT: a list that may lack a path passes the folder; or it hides a
  // refusal that is certain, which moves an agent under a pack to Office.
  it("makes no choice while a list may lack a path, where it would pass; a certain refusal stays one", () => {
    const partial = { ...known, homesComplete: false };
    const answers = (state: FolderRuleState) =>
      [project, first, engine].map((folder) =>
        kindOf(confinedFolderRefusal(me, folder, state, ANY_FOLDER)),
      );
    expect(answers(known)).toEqual(["pass", "refusal", "refusal"]);
    expect(answers(partial)).toEqual(["failure", "refusal", "refusal"]);
    // The room folder rule of a member with a pack is certain too.
    expect(kindOf(confinedFolderRefusal(me, project, partial, ROOM_ONLY))).toBe(
      "refusal",
    );
    // Standard has no such rule: no list is read.
    expect(
      folderOverlapRefusal(
        first,
        { id: "me", roomId: "r1", access: "standard" },
        partial,
      ),
    ).toBeNull();
  });
});

// The home of a member with their own OS user: the office cannot look inside
// (here a folder with no permission), and the member's runner says where a
// path leads.
describe.skipIf(process.getuid?.() === 0)(
  "a folder the office cannot read, in a member's home",
  () => {
    const aliceHome = dir("closed-alice");
    const bobHome = dir("closed-bob");
    const readable = dir();
    const readableLink = join(dir(), "link");
    symlinkSync(readable, readableLink);
    chmodSync(aliceHome, 0);
    chmodSync(bobHome, 0);
    afterAll(() => {
      chmodSync(aliceHome, 0o700);
      chmodSync(bobHome, 0o700);
    });
    const claude = join(aliceHome, ".claude");
    const project = join(aliceHome, "project");
    const me = { id: "me", name: "Me", roomId: "r1" };
    const HERS = { roomFolderOnly: false, managerId: "alice" };
    const HIS = { roomFolderOnly: false, managerId: "bob" };
    const OFFICE = { roomFolderOnly: false, managerId: "morgan" };

    // Alice's runner answers from `leads` (any other path leads to itself),
    // or not at all; Bob's is silent; Morgan has no OS user.
    function closed(
      leads: Record<string, string> | null,
      agents: FolderRuleAgent[] = [],
      over: Partial<FolderRuleState> = {},
    ) {
      const asked: string[] = [];
      const alice: FolderRuleMemberPaths = {
        own: [aliceHome, claude],
        real: (paths) => {
          asked.push(...paths);
          return leads
            ? new Map([
                ...paths.map((path) => [path, path] as const),
                ...Object.entries(leads),
              ])
            : null;
        },
      };
      const state: FolderRuleState = {
        ...stateWith(agents, {}),
        homes: [home, aliceHome, bobHome],
        providerHomes: [claude, join(bobHome, ".claude")],
        memberPathsOf: (id) =>
          id === "alice"
            ? alice
            : id === "bob"
              ? { own: [bobHome], real: () => null }
              : null,
        ...over,
      };
      return { state, asked };
    }
    const answer = (
      folder: string,
      state: FolderRuleState,
      opts: { roomFolderOnly: boolean; managerId: string } = HERS,
    ) => kindOf(confinedFolderRefusal(me, folder, state, opts));

    // MUTANT: the runner is not asked, or only about the agent's folder.
    it("is judged by where the member's runner says that it and the engine folders lead", () => {
      const dotfiles = join(aliceHome, "dotfiles");
      expect({
        plain: answer(project, closed({}).state),
        toEngine: answer(project, closed({ [project]: claude }).state),
        intoEngine: answer(
          project,
          closed({ [project]: join(claude, "plugins") }).state,
        ),
        toHome: answer(project, closed({ [project]: aliceHome }).state),
        // The engine folder is a link into the agent's folder.
        engineLeadsIn: answer(
          dotfiles,
          closed({ [claude]: join(dotfiles, "claude") }).state,
        ),
      }).toEqual({
        plain: "pass",
        toEngine: "refusal",
        intoEngine: "refusal",
        toHome: "refusal",
        engineLeadsIn: "refusal",
      });
    });

    it("may not overlap another agent's folder that a link hides", () => {
      const other = agent("other", "r2", join(aliceHome, "work"), "standard");
      expect({
        apart: answer(project, closed({}, [other]).state),
        linked: answer(
          project,
          closed({ [other.cwd]: join(project, "sub") }, [other]).state,
        ),
      }).toEqual({ apart: "pass", linked: "refusal" });
    });

    // MUTANT: no answer read as "no link"; or a silent runner that stops
    // the agents of other managers.
    it("gets no choice when that runner is silent; a certain refusal and the agents of other managers do not wait for it", () => {
      const { state } = closed(null);
      expect({
        project: answer(project, state),
        engine: answer(claude, state),
        home: answer(aliceHome, state),
        otherManager: answer(dir(), state, OFFICE),
        bob: answer(join(bobHome, "project"), state, HIS),
      }).toEqual({
        project: "failure",
        engine: "refusal",
        home: "refusal",
        otherManager: "pass",
        bob: "failure",
      });
      // Bob's silent runner does not stop Alice's agent.
      expect(answer(project, closed({}).state)).toBe("pass");
    });

    // The member controls the runner. MUTANT: its answer goes over the
    // office's own, or counts for a path of another member.
    it("never takes the runner's word for a path the office can read, or for another member's", () => {
      const bobClaude = join(bobHome, ".claude");
      const elsewhere = dir();
      const lies = closed(
        {
          [readable]: elsewhere,
          [readableLink]: elsewhere,
          [bobClaude]: elsewhere,
        },
        [],
        { providerHomes: [claude, bobClaude, readable] },
      );
      expect({
        readable: answer(readable, lies.state),
        link: answer(readableLink, lies.state),
        bobs: answer(bobClaude, lies.state),
        inBobs: answer(join(bobClaude, "plugins"), lies.state),
      }).toEqual({
        readable: "refusal",
        link: "refusal",
        bobs: "refusal",
        inBobs: "refusal",
      });
    });

    // MUTANT: every path of the office goes to the member's runner.
    it("tells the runner only the agent's folder and paths that touch the member's own", () => {
      const hers = agent("hers", "r2", join(aliceHome, "work"), "standard");
      const his = agent("his", "r2", join(bobHome, "work"), "standard");
      const { state, asked } = closed({}, [hers, his], {
        schedules: [{ name: "S", cwd: join(bobHome, "sched") }],
        apps: [{ name: "A", cwd: join(bobHome, "app") }],
      });
      expect(answer(project, state)).toBe("pass");
      expect(asked).toContain(project);
      expect(asked).toContain(claude);
      expect(asked).toContain(hers.cwd);
      expect(asked.filter((path) => path.startsWith(bobHome))).toEqual([]);
    });
  },
);
