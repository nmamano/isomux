// The new office's check of the members with their own OS user in an
// office move, and her moved home while it waits for the enable command
// (task 78733adf, slice 5c-2; server/office-move-members-in.ts). The
// properties: each member gets the one block that stops the enable command
// here (E1, D3), with the home that command would make; her moved home is
// removed whole even when it holds read-only folders (D4); the boot sweep
// removes only the homes of members who are no longer movedIn; the delete of an
// app of hers sets its data aside there and takes its unit, never through a
// link, and nothing in her home can make it fail (task 4b58a914).
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  CONTAINER_MEMBER_HOMES,
  memberHomesHere,
  movedHomeDir,
  predictedMemberHome,
  removeMovedHome,
  retireMovedApp,
  sweepMovedHomes,
  useraddHomeBase,
  type MembersHereDeps,
  type MemberToMove,
} from "./office-move-members-in.ts";
import type { MemberUserSupport } from "./member-os-user-view.ts";

const INSTALLER: MemberUserSupport = { ok: true, shape: "installer" };
const CONTAINER: MemberUserSupport = { ok: true, shape: "container" };
const DOCKER: MemberUserSupport = {
  ok: true,
  shape: "docker",
  container: "isomux",
};

const alice: MemberToMove = {
  userId: "u-alice",
  name: "Alice",
  osUser: "isomux-alice",
  home: "/home/isomux-alice",
};

function here(over: Partial<MembersHereDeps> = {}): MembersHereDeps {
  return {
    support: INSTALLER,
    passwd: () => null,
    exists: () => false,
    homeBase: () => "/home",
    ...over,
  };
}

describe("the home the enable command makes here", () => {
  it("reads HOME= of useradd's defaults, else /home", () => {
    expect(useraddHomeBase(null)).toBe("/home");
    expect(useraddHomeBase("")).toBe("/home");
    // Ubuntu ships the line commented out.
    expect(useraddHomeBase("# HOME=/srv/users\nSHELL=/bin/sh\n")).toBe("/home");
    expect(useraddHomeBase("SHELL=/bin/sh\nHOME=/srv/users\n")).toBe(
      "/srv/users",
    );
  });

  it("is under the home base on an installer box and on the data volume in a container", () => {
    expect(predictedMemberHome("isomux-alice", INSTALLER, "/srv/users")).toBe(
      "/srv/users/isomux-alice",
    );
    for (const shape of [CONTAINER, DOCKER])
      expect(predictedMemberHome("isomux-alice", shape, "/home")).toBe(
        `${CONTAINER_MEMBER_HOMES}/isomux-alice`,
      );
    expect(
      predictedMemberHome(
        "isomux-alice",
        { ok: false, reason: "not_linux" },
        "/home",
      ),
    ).toBeNull();
  });
});

describe("memberHomesHere (E1, D3)", () => {
  it("lets a member through when her home lands at the same path, with no user and no folder there", () => {
    const [result] = memberHomesHere([alice], here());
    expect(result).toMatchObject({
      userId: alice.userId,
      name: alice.name,
      osUser: alice.osUser,
      oldHome: alice.home,
      home: "/home/isomux-alice",
      block: null,
    });
  });

  it("blocks every member where this box cannot make member users", () => {
    const results = memberHomesHere(
      [alice, { ...alice, userId: "u-bob", osUser: "isomux-bob" }],
      here({ support: { ok: false, reason: "kubernetes" } }),
    );
    expect(results.map((r) => [r.userId, r.block, r.home])).toEqual([
      ["u-alice", "unsupported", null],
      ["u-bob", "unsupported", null],
    ]);
  });

  it("blocks a home that would land at another path, and names both paths", () => {
    // An installer box moving into a container.
    const [result] = memberHomesHere([alice], here({ support: CONTAINER }));
    expect(result.block).toBe("other_home");
    expect(result.home).toBe(`${CONTAINER_MEMBER_HOMES}/isomux-alice`);
    expect(result.oldHome).toBe(alice.home);
    // Another home base on this box.
    const [based] = memberHomesHere([alice], here({ homeBase: () => "/srv" }));
    expect([based.block, based.home]).toEqual([
      "other_home",
      "/srv/isomux-alice",
    ]);
  });

  it("blocks an OS user name that exists here, whatever its home", () => {
    const [result] = memberHomesHere(
      [alice],
      here({
        passwd: (name) =>
          name === "isomux-alice"
            ? { uid: 1234, home: "/home/isomux-alice" }
            : null,
      }),
    );
    expect(result.block).toBe("name_taken");
  });

  it("blocks a home path that exists before the user does, a link too", () => {
    const seen: string[] = [];
    const [result] = memberHomesHere(
      [alice],
      here({
        exists: (path) => {
          seen.push(path);
          return path === "/home/isomux-alice";
        },
      }),
    );
    expect(result.block).toBe("home_exists");
    expect(seen).toContain("/home/isomux-alice");
  });

  it("checks each member on her own, in the given order", () => {
    const bob = {
      userId: "u-bob",
      name: "Bob",
      osUser: "isomux-bob",
      home: "/home/isomux-bob",
    };
    const results = memberHomesHere(
      [bob, alice],
      here({
        passwd: (name) =>
          name === "isomux-bob"
            ? { uid: 1500, home: "/home/isomux-bob" }
            : null,
      }),
    );
    expect(results.map((r) => [r.userId, r.block])).toEqual([
      ["u-bob", "name_taken"],
      ["u-alice", null],
    ]);
  });
});

describe("her moved home in the state", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "move-members-in-"));
  });
  afterEach(() => {
    // A failed run can leave read-only folders behind.
    for (const d of [join(root, "move-members")])
      if (existsSync(d))
        for (const p of readdirSync(d, { recursive: true }) as string[])
          try {
            chmodSync(join(d, p), 0o700);
          } catch {
            // A link or a file.
          }
    rmSync(root, { recursive: true, force: true });
  });

  it("waits in <state>/move-members/<userId>/home", () => {
    expect(movedHomeDir(root, "u-alice")).toBe(
      join(root, "move-members", "u-alice", "home"),
    );
  });

  // D4: the stage keeps her modes, so a folder she made read-only is
  // read-only in the office's copy too.
  it("removes her moved home whole, with read-only folders at the top and nested, and never follows a link", () => {
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep"), "x");
    const home = movedHomeDir(root, "u-alice");
    mkdirSync(join(home, "ro", "deeper"), { recursive: true });
    writeFileSync(join(home, "ro", "deeper", "f"), "x");
    writeFileSync(join(home, "ro", "f"), "x");
    symlinkSync(outside, join(home, "ro", "link"));
    chmodSync(join(home, "ro", "deeper"), 0o555);
    chmodSync(join(home, "ro"), 0o555);
    chmodSync(home, 0o500);
    removeMovedHome(root, "u-alice");
    expect(existsSync(join(root, "move-members", "u-alice"))).toBe(false);
    expect(existsSync(join(outside, "keep"))).toBe(true);
  });

  it("removes nothing of another member", () => {
    mkdirSync(movedHomeDir(root, "u-alice"), { recursive: true });
    mkdirSync(movedHomeDir(root, "u-bob"), { recursive: true });
    removeMovedHome(root, "u-alice");
    expect(readdirSync(join(root, "move-members"))).toEqual(["u-bob"]);
  });

  it("at boot, removes the homes of members who are not movedIn and keeps the others", () => {
    for (const id of ["u-alice", "u-bob", "u-carol"])
      mkdirSync(movedHomeDir(root, id), { recursive: true });
    chmodSync(movedHomeDir(root, "u-bob"), 0o555);
    const removed = sweepMovedHomes(root, (id) => id === "u-alice");
    expect(removed.sort()).toEqual(["u-bob", "u-carol"]);
    expect(readdirSync(join(root, "move-members"))).toEqual(["u-alice"]);
  });

  it("at boot, does nothing with no move-members folder", () => {
    expect(sweepMovedHomes(root, () => false)).toEqual([]);
  });

  describe("the delete of an app of hers", () => {
    const UNIT = "isomux-app-shop.service";
    const OTHER = "isomux-app-board.service";
    // Two apps, as her home has them after the move.
    function moved() {
      const home = movedHomeDir(root, "u-alice");
      const data = join(home, ".isomux-agent", "apps", "data");
      const units = join(home, ".config", "systemd", "user");
      const wants = join(units, "default.target.wants");
      mkdirSync(wants, { recursive: true });
      for (const [name, unit] of [
        ["shop", UNIT],
        ["board", OTHER],
      ]) {
        mkdirSync(join(data, name!), { recursive: true });
        writeFileSync(join(data, name!, "db"), name!);
        writeFileSync(join(units, unit!), "[Unit]");
        symlinkSync(
          join("/home/isomux-alice/.config/systemd/user", unit!),
          join(wants, unit!),
        );
      }
      return { home, data, units, wants };
    }
    const shopGoes = (at = 7) =>
      retireMovedApp(root, "u-alice", "shop", UNIT, at);
    const mode = (path: string) => lstatSync(path).mode & 0o777;

    // MUTANTS: the data deleted; the unit or its link left (her user manager
    // then tries the app at each boot); a second delete of the same name in one
    // millisecond writes over the first one's data.
    it("sets its data aside and takes its unit, and leaves her other app", () => {
      const h = moved();
      shopGoes();
      expect(
        readFileSync(join(h.data, ".retired", "shop-7", "db"), "utf8"),
      ).toBe("shop");
      mkdirSync(join(h.data, "shop"));
      writeFileSync(join(h.data, "shop", "db"), "second");
      shopGoes();
      expect(readdirSync(h.data).sort()).toEqual([".retired", "board"]);
      expect(
        readdirSync(join(h.data, ".retired"))
          .map((name) =>
            readFileSync(join(h.data, ".retired", name, "db"), "utf8"),
          )
          .sort(),
      ).toEqual(["second", "shop"]);
      expect(readdirSync(h.units).sort()).toEqual([
        "default.target.wants",
        OTHER,
      ]);
      expect(readdirSync(h.wants)).toEqual([OTHER]);
    });

    // MUTANTS: no write bit given (the delete throws, for good), also to the
    // app's folder itself, which a rename to another parent needs; a mode not
    // put back (her home lands with other modes).
    it("works in read-only folders, and they keep their modes", () => {
      const h = moved();
      const dirs = [h.data, h.wants, h.units];
      for (const dir of [join(h.data, "shop"), ...dirs]) chmodSync(dir, 0o555);
      shopGoes();
      const aside = join(h.data, ".retired", "shop-7");
      expect([aside, ...dirs].map(mode)).toEqual([0o555, 0o555, 0o555, 0o555]);
      expect([
        existsSync(join(h.data, "shop")),
        existsSync(join(h.data, ".retired", "shop-7", "db")),
        existsSync(join(h.units, UNIT)),
        readdirSync(h.wants),
      ]).toEqual([false, true, false, [OTHER]]);
    });

    // Her home is her data: a link in it can name any folder of the office.
    // MUTANTS: each of these parents followed (dies on what is outside).
    it.each([
      ["data", ["shop/db"]],
      [".retired", []],
      ["units", [UNIT]],
      ["wants", [UNIT]],
    ] as const)(
      "does not follow a link at %s, and does not fail",
      (which, files) => {
        const h = moved();
        const outside = join(root, "outside");
        for (const file of files) {
          mkdirSync(join(outside, file, ".."), { recursive: true });
          writeFileSync(join(outside, file), "keep");
        }
        mkdirSync(outside, { recursive: true });
        const link = {
          data: h.data,
          ".retired": join(h.data, ".retired"),
          units: h.units,
          wants: h.wants,
        }[which];
        rmSync(link, { recursive: true, force: true });
        symlinkSync(outside, link);
        const before = readdirSync(outside, { recursive: true }).sort();
        shopGoes();
        expect(readdirSync(outside, { recursive: true }).sort()).toEqual(
          before,
        );
        expect(readlinkSync(link)).toBe(outside);
        // A link at the data keeps nothing back of the unit, and the reverse.
        if (which === "data" || which === ".retired")
          expect(existsSync(join(h.units, UNIT))).toBe(false);
        else expect(existsSync(join(h.data, "shop"))).toBe(false);
        // Its data is not lost.
        if (which === ".retired")
          expect(existsSync(join(h.data, "shop", "db"))).toBe(true);
      },
    );

    // MUTANT: a check that follows the link finds nothing there and leaves it.
    it("sets a data folder that is a link aside as a link", () => {
      const h = moved();
      rmSync(join(h.data, "shop"), { recursive: true });
      symlinkSync("/mnt/old-disk/shop", join(h.data, "shop"));
      shopGoes();
      expect(readdirSync(h.data).sort()).toEqual([".retired", "board"]);
      expect(readlinkSync(join(h.data, ".retired", "shop-7"))).toBe(
        "/mnt/old-disk/shop",
      );
    });

    // A copy of an office brings no home.
    it("does nothing with no moved home, or none of the app in it", () => {
      shopGoes();
      expect(existsSync(join(root, "move-members"))).toBe(false);
      const home = movedHomeDir(root, "u-alice");
      mkdirSync(home, { recursive: true });
      shopGoes();
      expect(readdirSync(home)).toEqual([]);
    });
  });
});
