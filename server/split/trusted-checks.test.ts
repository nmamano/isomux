import { describe, expect, it } from "bun:test";
import { execFileSync, spawnSync } from "child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { tmpdir, userInfo } from "os";
import { dirname, join } from "path";
import {
  ACL_GROUP,
  ACL_GROUP_OBJ,
  ACL_MASK,
  ACL_OTHER,
  ACL_USER,
  ACL_USER_OBJ,
  parseAclXattr,
  readAcl,
  type AclEntry,
} from "./acl.ts";
import {
  agentAccess,
  describeFailure,
  describeFailures,
  runTrustedChecks,
  type CheckFailure,
  type AgentIdentity,
  type FileFacts,
  type FsProbe,
} from "./trusted-checks.ts";

const SERVER = 900;
const AGENT: AgentIdentity = { uid: 1000, gid: 1000, groups: [1000, 1500] };

const acl = (...entries: [number, number, number?][]): AclEntry[] =>
  entries.map(([tag, perm, id = 0]) => ({ tag, perm, id }));

describe("agentAccess", () => {
  const facts = { uid: SERVER, gid: SERVER, mode: 0o750 };

  it("follows owner, group and other bits without an ACL", () => {
    expect(agentAccess({ ...facts, uid: 1000, mode: 0o700 }, null, AGENT)).toBe(
      7,
    );
    expect(agentAccess({ ...facts, gid: 1500, mode: 0o770 }, null, AGENT)).toBe(
      7,
    );
    expect(agentAccess({ ...facts, mode: 0o752 }, null, AGENT)).toBe(2);
    expect(agentAccess(facts, null, AGENT)).toBe(0);
  });

  it("gives a named user entry, limited by the mask", () => {
    const entries = acl(
      [ACL_USER_OBJ, 7],
      [ACL_USER, 6, 1000],
      [ACL_GROUP_OBJ, 5],
      [ACL_MASK, 4],
      [ACL_OTHER, 0],
    );
    expect(agentAccess(facts, entries, AGENT)).toBe(4);
    entries[3].perm = 7;
    expect(agentAccess(facts, entries, AGENT)).toBe(6);
  });

  it("unites the matching group entries and ignores other once a group matched", () => {
    const entries = acl(
      [ACL_USER_OBJ, 7],
      [ACL_GROUP_OBJ, 0],
      [ACL_GROUP, 2, 1500],
      [ACL_MASK, 7],
      [ACL_OTHER, 7],
    );
    expect(agentAccess(facts, entries, AGENT)).toBe(2);
    entries[2].id = 4242;
    expect(agentAccess(facts, entries, AGENT)).toBe(7);
  });
});

describe("parseAclXattr", () => {
  it("reads a version-2 ACL and refuses anything else", () => {
    const data = Buffer.alloc(12);
    data.writeUInt32LE(2, 0);
    data.writeUInt16LE(ACL_USER, 4);
    data.writeUInt16LE(6, 6);
    data.writeUInt32LE(1000, 8);
    expect(parseAclXattr(data)).toEqual([{ tag: ACL_USER, perm: 6, id: 1000 }]);
    expect(() => parseAclXattr(data.subarray(0, 10))).toThrow();
    data.writeUInt32LE(3, 0);
    expect(() => parseAclXattr(data)).toThrow();
  });

  const hasSetfacl = spawnSync("setfacl", ["--version"]).status === 0;
  it.skipIf(!hasSetfacl)("reads a real ACL and reports none", () => {
    const dir = mkdtempSync(join(tmpdir(), "split-acl-"));
    try {
      const file = join(dir, "f");
      writeFileSync(file, "x");
      expect(readAcl(file, "access")).toBeNull();
      execFileSync("setfacl", ["-m", `u:${userInfo().uid}:r`, file]);
      expect(readAcl(file, "access")).toContainEqual({
        tag: ACL_USER,
        perm: 4,
        id: userInfo().uid,
      });
      expect(readAcl(dir, "default")).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// A fake file system: path -> facts, with optional ACLs and symlink targets.
interface FakeEntry extends FileFacts {
  target?: string;
  access?: AclEntry[];
  default?: AclEntry[];
}

const dir = (uid: number, gid: number, mode: number): FakeEntry => ({
  uid,
  gid,
  mode,
  kind: "dir",
});
const file = (uid: number, gid: number, mode: number): FakeEntry => ({
  uid,
  gid,
  mode,
  kind: "file",
});

function cleanTree(): Map<string, FakeEntry> {
  return new Map<string, FakeEntry>([
    ["/", dir(0, 0, 0o755)],
    ["/srv", dir(0, 0, 0o755)],
    ["/srv/server", dir(SERVER, SERVER, 0o711)],
    ["/srv/server/.isomux", dir(SERVER, SERVER, 0o700)],
    ["/srv/server/share", dir(SERVER, 1000, 0o2750)],
    ["/srv/server/share/files", dir(SERVER, 1000, 0o2750)],
    ["/srv/server/share/files/a.png", file(SERVER, 1000, 0o640)],
    ["/srv/server/share/authority", dir(SERVER, 1000, 0o2750)],
    [
      "/srv/server/share/authority/authority.sock",
      { uid: SERVER, gid: 1000, mode: 0o660, kind: "socket" },
    ],
    ["/opt", dir(0, 0, 0o755)],
    ["/opt/code", dir(0, 0, 0o755)],
    ["/opt/code/package.json", file(0, 0, 0o644)],
    ["/opt/code/server", dir(0, 0, 0o755)],
    ["/opt/code/server/a.ts", file(0, 0, 0o644)],
    ["/opt/code/server/deep", dir(0, 0, 0o755)],
    ["/opt/code/server/deep/b.ts", file(0, 0, 0o644)],
  ]);
}

const fsError = (code: string, path: string) =>
  Object.assign(new Error(`${code} ${path}`), { code });

function probe(tree: Map<string, FakeEntry>): FsProbe {
  const get = (path: string) => {
    const entry = tree.get(path);
    if (!entry) throw fsError("ENOENT", path);
    return entry;
  };
  return {
    lstat: (path) => get(path),
    readlink: (path) => {
      const entry = get(path);
      if (entry.kind !== "symlink") throw new Error(`EINVAL ${path}`);
      return entry.target!;
    },
    readdir: (path) =>
      [...tree.keys()]
        .filter(
          (key) =>
            key !== path &&
            key.startsWith(path === "/" ? "/" : `${path}/`) &&
            !key.slice(path.length + 1).includes("/"),
        )
        .map((key) => key.slice(key.lastIndexOf("/") + 1)),
    acl: (path, kind) =>
      (kind === "access" ? get(path).access : get(path).default) ?? null,
  };
}

function check(tree: Map<string, FakeEntry>, codeDepth = 2) {
  return runTrustedChecks({
    serverUid: SERVER,
    serverGid: SERVER,
    agent: AGENT,
    stateRoot: "/srv/server/.isomux",
    shareRoot: "/srv/server/share",
    codeRoot: "/opt/code",
    codeDepth,
    fs: probe(tree),
  }).map((f) => `${f.check} ${f.path ?? ""}`.trim());
}

describe("runTrustedChecks", () => {
  it("passes a correct split", () => {
    expect(check(cleanTree(), Infinity)).toEqual([]);
  });

  it("refuses identities that are no split", () => {
    const run = (agent: AgentIdentity, serverGid = SERVER) =>
      runTrustedChecks({
        serverUid: SERVER,
        serverGid,
        agent,
        stateRoot: "/srv/server/.isomux",
        shareRoot: "/srv/server/share",
        codeRoot: "/opt/code",
        codeDepth: 2,
        fs: probe(cleanTree()),
      }).map((f) => f.check);
    expect(run({ uid: 0, gid: 0, groups: [0] })).toContain("agent-not-root");
    expect(run({ uid: SERVER, gid: 1000, groups: [] })).toContain(
      "agent-not-server",
    );
    expect(run({ ...AGENT, groups: [1000, SERVER] })).toEqual([
      "server-group-private",
    ]);
  });

  it("names each broken private entry", () => {
    const cases: [string, (tree: Map<string, FakeEntry>) => void, string][] = [
      [
        "state readable",
        (t) => (t.get("/srv/server/.isomux")!.mode = 0o755),
        "state-root-closed /srv/server/.isomux",
      ],
      [
        "code owned by the agent",
        (t) => (t.get("/opt/code/package.json")!.uid = 1000),
        "private-owner /opt/code/package.json",
      ],
      [
        "ancestor writable by the agent's group",
        (t) => Object.assign(t.get("/srv")!, { gid: 1500, mode: 0o775 }),
        "private-agent-write /srv",
      ],
      [
        "named write grant",
        (t) =>
          (t.get("/opt/code/server/a.ts")!.access = acl(
            [ACL_USER_OBJ, 6],
            [ACL_USER, 6, 1000],
            [ACL_GROUP_OBJ, 4],
            [ACL_MASK, 6],
            [ACL_OTHER, 4],
          )),
        "private-agent-write /opt/code/server/a.ts",
      ],
      [
        "default ACL that gives new files to the agent",
        (t) =>
          (t.get("/opt/code/server")!.default = acl(
            [ACL_USER_OBJ, 7],
            [ACL_USER, 7, 1000],
            [ACL_GROUP_OBJ, 5],
            [ACL_MASK, 7],
            [ACL_OTHER, 5],
          )),
        "private-agent-write /opt/code/server",
      ],
    ];
    for (const [, breakIt, expected] of cases) {
      const tree = cleanTree();
      breakIt(tree);
      expect(check(tree)).toContain(expected);
    }
  });

  it("accepts a read-only named grant, also in a default ACL", () => {
    const tree = cleanTree();
    const readOnly = acl(
      [ACL_USER_OBJ, 7],
      [ACL_USER, 7, 1000],
      [ACL_GROUP_OBJ, 5],
      [ACL_MASK, 5],
      [ACL_OTHER, 5],
    );
    tree.get("/opt/code/server")!.access = readOnly;
    tree.get("/opt/code/server")!.default = readOnly;
    expect(check(tree)).toEqual([]);
  });

  it("judges a symlink by its target and the target's ancestors", () => {
    const tree = cleanTree();
    tree.set("/tmp", dir(0, 0, 0o1777));
    tree.set("/tmp/agent", file(1000, 1000, 0o644));
    tree.set("/opt/code/LICENSE", {
      ...file(0, 0, 0o777),
      kind: "symlink",
      target: "/tmp/agent",
    });
    expect(check(tree)).toEqual([
      "private-agent-write /tmp",
      "private-owner /tmp/agent",
      "private-agent-write /tmp/agent",
    ]);
    tree.set("/opt/code/LICENSE", {
      ...file(0, 0, 0o777),
      kind: "symlink",
      target: "/opt/code/package.json",
    });
    expect(check(tree)).toEqual([]);
  });

  const link = (target: string, uid = 0): FakeEntry => ({
    uid,
    gid: uid,
    mode: 0o777,
    kind: "symlink",
    target,
  });

  it("walks a linked directory at its target, with the remaining depth", () => {
    const tree = cleanTree();
    tree.set("/opt/target", dir(0, 0, 0o755));
    tree.set("/opt/target/writable.js", file(0, 0, 0o666));
    tree.set("/opt/code/linked", link("/opt/target"));
    expect(check(tree, 2)).toEqual([
      "private-agent-write /opt/target/writable.js",
    ]);
    // One level less: the link is still resolved, its contents are not walked.
    expect(check(tree, 1)).toEqual([]);
  });

  it("checks every link and directory on the way to a target", () => {
    const tree = cleanTree();
    tree.set("/opt/hop", dir(1000, 1000, 0o755));
    tree.set("/opt/hop/next", link("/opt/code/package.json", 1000));
    tree.set("/opt/code/via-hop", link("/opt/hop/next"));
    expect(check(tree)).toEqual([
      "private-owner /opt/hop",
      "private-agent-write /opt/hop",
      "private-owner /opt/hop/next",
    ]);
    // A relative target resolves against the link's directory.
    const relative = cleanTree();
    relative.set("/opt/code/rel", link("../hop/x"));
    relative.set("/opt/hop", dir(0, 0, 0o777));
    relative.set("/opt/hop/x", file(0, 0, 0o644));
    expect(check(relative)).toEqual(["private-agent-write /opt/hop"]);
  });

  it("applies .. in a link target after the link before it", () => {
    // /opt/code/rel -> ../outside/hop/../safe.js, where hop -> /opt/agent/deeper:
    // the kernel reads /opt/agent/safe.js, not /opt/outside/safe.js.
    const tree = cleanTree();
    tree.set("/opt/outside", dir(0, 0, 0o755));
    tree.set("/opt/outside/safe.js", file(0, 0, 0o644));
    tree.set("/opt/outside/hop", link("/opt/agent/deeper"));
    tree.set("/opt/agent", dir(1000, 1000, 0o755));
    tree.set("/opt/agent/deeper", dir(1000, 1000, 0o755));
    tree.set("/opt/agent/safe.js", file(1000, 1000, 0o644));
    tree.set("/opt/code/rel", link("../outside/hop/../safe.js"));
    expect(check(tree)).toEqual([
      "private-owner /opt/agent",
      "private-agent-write /opt/agent",
      "private-owner /opt/agent/deeper",
      "private-agent-write /opt/agent/deeper",
      "private-owner /opt/agent/safe.js",
      "private-agent-write /opt/agent/safe.js",
    ]);
  });

  it("resolves a relative target the way the kernel does", () => {
    const root = mkdtempSync(join(tmpdir(), "split-links-"));
    try {
      // The agent user (uid 4242) must reach the tree by name: the checks
      // count only entries it can reach (task 39ec1276).
      chmodSync(root, 0o755);
      for (let up = root; up !== "/"; up = dirname(up))
        expect([up, statSync(up).mode & 0o001]).toEqual([up, 0o001]);
      const at = (name: string) => join(root, name);
      for (const d of ["outside", "agent", "agent/deeper", "code", "state"])
        mkdirSync(at(d), { mode: 0o755 });
      chmodSync(at("state"), 0o700);
      chmodSync(at("agent"), 0o777);
      writeFileSync(at("outside/safe.js"), "safe");
      writeFileSync(at("agent/safe.js"), "agent-controlled");
      symlinkSync(at("agent/deeper"), at("outside/hop"));
      symlinkSync("../outside/hop/../safe.js", at("code/rel"));
      // What the kernel resolves and reads through the link.
      expect(realpathSync(at("code/rel"))).toBe(at("agent/safe.js"));
      expect(readFileSync(at("code/rel"), "utf8")).toBe("agent-controlled");
      const failures = runTrustedChecks({
        serverUid: process.getuid!(),
        serverGid: process.getgid!(),
        agent: { uid: 4242, gid: 4242, groups: [4242] },
        stateRoot: at("state"),
        shareRoot: at("state"),
        codeRoot: at("code"),
        codeDepth: 2,
      })
        .filter((f) => f.path?.startsWith(root))
        .map((f) => `${f.check} ${f.path}`);
      // The agent can write the directory the link really ends in.
      expect(failures).toContain(`private-agent-write ${at("agent")}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("names a link cycle instead of looping", () => {
    const tree = cleanTree();
    tree.set("/opt/code/a", link("/opt/code/b"));
    tree.set("/opt/code/b", link("/opt/code/a"));
    expect(check(tree)).toContain("missing /opt/code/a");
    const loop = cleanTree();
    loop.set("/opt/code/server/up", link("/opt/code"));
    expect(check(loop, Infinity)).toEqual([]);
  });

  it("walks the code tree only to the given depth", () => {
    const tree = cleanTree();
    tree.get("/opt/code/server/deep/b.ts")!.mode = 0o666;
    expect(check(tree, 2)).toEqual([]);
    expect(check(tree, Infinity)).toEqual([
      "private-agent-write /opt/code/server/deep/b.ts",
    ]);
  });

  it("names each broken share entry", () => {
    const cases: [(tree: Map<string, FakeEntry>) => void, string][] = [
      [
        (t) => (t.get("/srv/server/share/files")!.mode = 0o750),
        "share-setgid /srv/server/share/files",
      ],
      [
        (t) => (t.get("/srv/server/share/files/a.png")!.uid = 1000),
        "share-owner /srv/server/share/files/a.png",
      ],
      [
        (t) => (t.get("/srv/server/share/files/a.png")!.gid = SERVER),
        "share-group /srv/server/share/files/a.png",
      ],
      [
        (t) => (t.get("/srv/server/share/files")!.mode = 0o2770),
        "share-agent-write /srv/server/share/files",
      ],
      [
        (t) =>
          t.set("/srv/server/share/files/x.sock", {
            uid: SERVER,
            gid: 1000,
            mode: 0o660,
            kind: "socket",
          }),
        "share-entry-type /srv/server/share/files/x.sock",
      ],
      [
        (t) =>
          (t.get("/srv/server/share/authority/authority.sock")!.mode = 0o666),
        "share-agent-write /srv/server/share/authority/authority.sock",
      ],
    ];
    for (const [breakIt, expected] of cases) {
      const tree = cleanTree();
      breakIt(tree);
      expect(check(tree)).toContain(expected);
    }
  });

  it("judges a share symlink by its target", () => {
    const tree = cleanTree();
    const link = (target: string): FakeEntry => ({
      uid: SERVER,
      gid: 1000,
      mode: 0o777,
      kind: "symlink",
      target,
    });
    tree.set(
      "/srv/server/share/files/same.png",
      link("/srv/server/share/files/a.png"),
    );
    expect(check(tree)).toEqual([]);
    tree.set("/var", dir(0, 0, 0o755));
    tree.set("/var/agent.png", file(1000, 1000, 0o644));
    tree.set("/srv/server/share/files/out.png", link("/var/agent.png"));
    expect(check(tree)).toEqual([
      "private-owner /var/agent.png",
      "private-agent-write /var/agent.png",
    ]);
  });

  it("fails closed when an ACL cannot be read", () => {
    const fs = probe(cleanTree());
    const failures = runTrustedChecks({
      serverUid: SERVER,
      serverGid: SERVER,
      agent: AGENT,
      stateRoot: "/srv/server/.isomux",
      shareRoot: "/srv/server/share",
      codeRoot: "/opt/code",
      codeDepth: 2,
      fs: {
        ...fs,
        acl: (path, kind) => {
          if (path === "/opt/code/package.json") throw new Error("EIO");
          return fs.acl(path, kind);
        },
      },
    }).map((f) => f.check);
    expect(failures).toContain("acl-unreadable");
  });
});

// Task 39ec1276: the write and owner checks count only entries the agent can
// reach by name, that is with search on every directory on the real path.
describe("reach", () => {
  // /opt/code/closed is the office's 0750 directory the agent is not in;
  // below it, everything is the agent's to write.
  function tree(closedMode = 0o750): Map<string, FakeEntry> {
    const t = cleanTree();
    t.set("/opt/code/closed", dir(SERVER, SERVER, closedMode));
    t.set("/opt/code/closed/w.js", file(SERVER, SERVER, 0o666));
    t.set("/opt/code/closed/mine.js", file(1000, 1000, 0o444));
    t.set("/opt/code/closed/sub", dir(SERVER, SERVER, 0o777));
    t.set("/opt/code/closed/sub/x.js", file(SERVER, SERVER, 0o666));
    return t;
  }
  const BELOW = [
    "private-agent-write /opt/code/closed/w.js",
    "private-owner /opt/code/closed/mine.js",
    "private-agent-write /opt/code/closed/sub",
    "private-agent-write /opt/code/closed/sub/x.js",
  ];
  const sorted = (list: string[]) => [...list].sort();
  const named = (failures: CheckFailure[]) =>
    failures.map((f) => `${f.check} ${f.path ?? ""}`.trim());
  function run(
    t: Map<string, FakeEntry>,
    over: { codeRoot?: string; fs?: Partial<FsProbe> } = {},
  ): CheckFailure[] {
    return runTrustedChecks({
      serverUid: SERVER,
      serverGid: SERVER,
      agent: AGENT,
      stateRoot: "/srv/server/.isomux",
      shareRoot: "/srv/server/share",
      codeRoot: over.codeRoot ?? "/opt/code",
      codeDepth: Infinity,
      fs: { ...probe(t), ...over.fs },
    });
  }

  it("skips the entries below a directory the agent cannot search", () => {
    expect(named(run(tree()))).toEqual([]);
  });

  it("checks them when the directory gives search by other bits, group or owner", () => {
    // Each flip gives the agent search on /opt/code/closed by one property.
    const flips: [string, (t: Map<string, FakeEntry>) => void][] = [
      ["other x", (t) => (t.get("/opt/code/closed")!.mode = 0o751)],
      ["other rx", (t) => (t.get("/opt/code/closed")!.mode = 0o755)],
      [
        "an agent group",
        (t) => (t.get("/opt/code/closed")!.gid = AGENT.groups[1]),
      ],
    ];
    for (const [label, flip] of flips) {
      const t = tree();
      flip(t);
      expect([label, sorted(named(run(t)))]).toEqual([label, sorted(BELOW)]);
    }
    // The agent owns the directory: it is reached, and itself a failure.
    const owned = tree(0o700);
    owned.get("/opt/code/closed")!.uid = 1000;
    expect(sorted(named(run(owned)))).toEqual(
      sorted([
        "private-owner /opt/code/closed",
        "private-agent-write /opt/code/closed",
        ...BELOW,
      ]),
    );
  });

  it("still checks the unsearchable directory itself, which its parent reaches", () => {
    // 0752: other may write the directory but not search it.
    expect(named(run(tree(0o752)))).toEqual([
      "private-agent-write /opt/code/closed",
    ]);
  });

  it("reads search from the access ACL, limited by the mask", () => {
    const grant = (maskPerm: number) =>
      acl(
        [ACL_USER_OBJ, 7],
        [ACL_USER, 5, AGENT.uid],
        [ACL_GROUP_OBJ, 5],
        [ACL_MASK, maskPerm],
        [ACL_OTHER, 0],
      );
    const reached = tree();
    reached.get("/opt/code/closed")!.access = grant(5);
    expect(sorted(named(run(reached)))).toEqual(sorted(BELOW));
    const masked = tree();
    masked.get("/opt/code/closed")!.access = grant(4);
    expect(named(run(masked))).toEqual([]);
    // A group entry for one of the agent's groups also gives search.
    const group = tree();
    group.get("/opt/code/closed")!.access = acl(
      [ACL_USER_OBJ, 7],
      [ACL_GROUP_OBJ, 5],
      [ACL_GROUP, 1, AGENT.groups[1]],
      [ACL_MASK, 5],
      [ACL_OTHER, 0],
    );
    expect(sorted(named(run(group)))).toEqual(sorted(BELOW));
  });

  it("judges reach on the real path of a link's target, not on the link", () => {
    // A link the agent reaches, to a target below the closed directory: the
    // kernel needs search on the target's path too.
    const t = tree();
    t.set("/opt/code/to-sub", {
      ...file(0, 0, 0o777),
      kind: "symlink",
      target: "/opt/code/closed/sub",
    });
    t.set("/opt/code/to-file", {
      ...file(0, 0, 0o777),
      kind: "symlink",
      target: "/opt/code/closed/w.js",
    });
    expect(named(run(t))).toEqual([]);
    t.get("/opt/code/closed")!.mode = 0o751;
    expect(sorted(named(run(t)))).toEqual(sorted(BELOW));
  });

  it("checks a reachable target that the requested path reaches through a closed directory", () => {
    // The code root is named through the closed home, but its real path is
    // reachable: the entries there count.
    const t = tree();
    t.set("/home", dir(0, 0, 0o755));
    t.set("/home/office", dir(SERVER, SERVER, 0o750));
    t.set("/home/office/code", {
      ...file(SERVER, SERVER, 0o777),
      kind: "symlink",
      target: "/opt/code/server",
    });
    t.get("/opt/code/server/a.ts")!.mode = 0o666;
    expect(named(run(t, { codeRoot: "/home/office/code" }))).toEqual([
      "private-agent-write /opt/code/server/a.ts",
    ]);
  });

  it("reads no directory below one the agent cannot search", () => {
    const read: string[] = [];
    const t = tree();
    const base = probe(t);
    const fs = {
      readdir: (path: string) => {
        read.push(path);
        return base.readdir(path);
      },
    };
    expect(named(run(t, { fs }))).toEqual([]);
    // The enabling condition: the walk read the code tree around it.
    expect(read).toContain("/opt/code");
    expect(read.filter((p) => p.startsWith("/opt/code/closed"))).toEqual([]);
    read.length = 0;
    t.get("/opt/code/closed")!.mode = 0o751;
    run(t, { fs });
    expect(read).toContain("/opt/code/closed/sub");
  });

  it("fails closed when the ACL of a directory on the way cannot be read", () => {
    const t = tree();
    const base = probe(t);
    const failures = named(
      run(t, {
        fs: {
          acl: (path, kind) => {
            if (path === "/opt/code/closed") throw new Error("EIO");
            return base.acl(path, kind);
          },
        },
      }),
    );
    // Named once, and the directory counts as searchable.
    expect(
      failures.filter((f) => f === "acl-unreadable /opt/code/closed").length,
    ).toBe(1);
    expect(sorted(failures)).toEqual(
      sorted([
        "acl-unreadable /opt/code/closed",
        "private-agent-write /opt/code/closed",
        ...BELOW,
      ]),
    );
  });

  it("keeps the state root closed when the agent cannot reach it", () => {
    const t = cleanTree();
    t.get("/srv/server")!.mode = 0o750;
    t.get("/srv/server/.isomux")!.mode = 0o755;
    expect(named(run(t))).toContain("state-root-closed /srv/server/.isomux");
  });
});

// Task 69bff5c8: `bun install` of an older release leaves the command link of a
// package that lost its command. Such a link must not stop the runners.
describe("a link in node_modules/.bin that ends at a missing name", () => {
  const link = (target: string, uid = 0): FakeEntry => ({
    uid,
    gid: uid,
    mode: 0o777,
    kind: "symlink",
    target,
  });
  const BIN = "/opt/code/node_modules/.bin";
  function tree(links: Record<string, FakeEntry> = {}) {
    const t = cleanTree();
    for (const d of [
      "/opt/code/node_modules",
      BIN,
      "/opt/code/node_modules/tool",
      "/opt/code/node_modules/tool/node_modules",
      "/opt/code/node_modules/tool/node_modules/.bin",
    ])
      t.set(d, dir(0, 0, 0o755));
    for (const [path, entry] of Object.entries(links)) t.set(path, entry);
    return t;
  }

  it("is no failure, and the walk goes on", () => {
    const links = {
      [`${BIN}/tool`]: link("../tool/dist/cli.js"),
      [`${BIN}/chain`]: link("tool"),
      "/opt/code/node_modules/tool/node_modules/.bin/inner":
        link("../inner/cli.js"),
    };
    expect(check(tree(links), Infinity)).toEqual([]);
    // The links were read, and an entry after them is still judged.
    const t = tree({ ...links, [`${BIN}/writable`]: file(0, 0, 0o666) });
    expect(check(t, Infinity)).toEqual([`private-agent-write ${BIN}/writable`]);
  });

  it("is a failure for a link anywhere else", () => {
    const missing = "missing /opt/code/node_modules/tool/dist";
    const target = "/opt/code/node_modules/tool/dist/cli.js";
    const cases: Record<string, FakeEntry>[] = [
      { "/opt/code/server/tool": link(target) },
      { "/opt/code/node_modules/tool/main.js": link(target) },
      {
        "/opt/code/.bin": dir(0, 0, 0o755),
        "/opt/code/.bin/tool": link(target),
      },
      { [`${BIN}/sub`]: dir(0, 0, 0o755), [`${BIN}/sub/tool`]: link(target) },
      // Through a link in .bin that is itself no failure.
      {
        [`${BIN}/tool`]: link(target),
        "/opt/code/server/via": link(`${BIN}/tool`),
      },
    ];
    for (const links of cases)
      expect([Object.keys(links), check(tree(links), Infinity)]).toEqual([
        Object.keys(links),
        [missing],
      ]);
  });

  it("still names what lets the agent make the missing name appear", () => {
    const cases: [Record<string, FakeEntry>, string][] = [
      [
        { "/tmp": dir(0, 0, 0o1777), [`${BIN}/tool`]: link("/tmp/cli.js") },
        "private-agent-write /tmp",
      ],
      [
        {
          "/opt/mine": dir(1000, 1000, 0o555),
          [`${BIN}/tool`]: link("/opt/mine/cli.js"),
        },
        "private-owner /opt/mine",
      ],
      [
        {
          "/opt/hop": link("/opt/code/node_modules/tool/cli.js", 1000),
          [`${BIN}/tool`]: link("/opt/hop"),
        },
        "private-owner /opt/hop",
      ],
      [
        { [`${BIN}/tool`]: link("../tool/cli.js", 1000) },
        `private-owner ${BIN}/tool`,
      ],
    ];
    for (const [links, expected] of cases)
      expect(check(tree(links), Infinity)).toContain(expected);
    // The agent can write .bin itself, so it can replace the link.
    const t = tree({ [`${BIN}/tool`]: link("../tool/cli.js") });
    t.get(BIN)!.mode = 0o777;
    expect(check(t, Infinity)).toEqual([`private-agent-write ${BIN}`]);
  });

  it("does not excuse a cycle or an entry that cannot be read", () => {
    const cycle = tree({ [`${BIN}/a`]: link("b"), [`${BIN}/b`]: link("a") });
    expect(check(cycle, Infinity)).toContain(`missing ${BIN}/a`);

    // The target is outside the code tree: only the link leads to it.
    const t = tree({
      "/opt/cli.js": file(0, 0, 0o755),
      [`${BIN}/tool`]: link("/opt/cli.js"),
    });
    const run = (over: (base: FsProbe) => Partial<FsProbe>) => {
      const base = probe(t);
      return runTrustedChecks({
        serverUid: SERVER,
        serverGid: SERVER,
        agent: AGENT,
        stateRoot: "/srv/server/.isomux",
        shareRoot: "/srv/server/share",
        codeRoot: "/opt/code",
        codeDepth: Infinity,
        fs: { ...base, ...over(base) },
      }).map((f) => `${f.check} ${f.path ?? ""}`.trim());
    };
    expect(run(() => ({}))).toEqual([]);
    // The last case is the entry in .bin itself, not what a link ends at.
    for (const [code, broken] of [
      ["EACCES", "/opt/cli.js"],
      ["ENOENT", `${BIN}/tool`],
    ])
      expect(
        run((base) => ({
          lstat: (path) => {
            if (path === broken) throw fsError(code, path);
            return base.lstat(path);
          },
        })),
      ).toEqual([`missing ${broken}`]);
    expect(
      run((base) => ({
        readlink: (path) => {
          if (path === `${BIN}/tool`) throw fsError("EIO", path);
          return base.readlink(path);
        },
      })),
    ).toEqual([`missing ${BIN}/tool`]);
  });

  it("is known by the errors of the real file system", () => {
    const root = mkdtempSync(join(tmpdir(), "split-bin-"));
    try {
      const at = (name: string) => join(root, name);
      chmodSync(root, 0o755);
      for (const d of [
        "state",
        "code",
        "code/node_modules",
        "code/node_modules/.bin",
      ])
        mkdirSync(at(d), { mode: 0o755 });
      chmodSync(at("state"), 0o700);
      writeFileSync(at("code/node_modules/file.js"), "x");
      const run = () =>
        runTrustedChecks({
          serverUid: process.getuid!(),
          serverGid: process.getgid!(),
          agent: { uid: 4242, gid: 4242, groups: [4242] },
          stateRoot: at("state"),
          shareRoot: at("state"),
          codeRoot: at("code"),
          codeDepth: Infinity,
        })
          .filter((f) => f.path?.startsWith(at("code")))
          .map((f) => `${f.check} ${f.path}`);
      // ENOENT, then ENOTDIR.
      symlinkSync("../gone/cli.js", at("code/node_modules/.bin/gone"));
      symlinkSync("../file.js/cli.js", at("code/node_modules/.bin/below-file"));
      expect(run()).toEqual([]);
      // The same targets from outside .bin: the walk does reach them.
      symlinkSync("./gone/cli.js", at("code/node_modules/gone-link"));
      symlinkSync("./file.js/cli.js", at("code/node_modules/file-link"));
      expect(run().sort()).toEqual([
        `missing ${at("code/node_modules/file.js/cli.js")}`,
        `missing ${at("code/node_modules/gone")}`,
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("describeFailures", () => {
  const list = (n: number): CheckFailure[] =>
    Array.from({ length: n }, (_, i) => ({
      check: "private-agent-write" as const,
      path: `/opt/code/f${i}.js`,
      detail: "the agent user can write it",
    }));

  it("describes every failure when there are at most five", () => {
    for (const n of [1, 5]) {
      const failures = list(n);
      expect(describeFailures(failures)).toBe(
        failures.map(describeFailure).join("; "),
      );
    }
  });

  it("describes the first five, then counts the rest", () => {
    const failures = list(14358);
    const text = describeFailures(failures);
    const head = failures.slice(0, 5).map(describeFailure).join("; ");
    expect(text.startsWith(head)).toBe(true);
    const tail = text.slice(head.length);
    expect(tail).toContain(String(14358 - 5));
    expect(tail).not.toContain("/opt/code/f5.js");
    expect(tail.length).toBeLessThan(40);
  });

  it("takes another limit", () => {
    const failures = list(3);
    const text = describeFailures(failures, 1);
    expect(text.startsWith(describeFailure(failures[0]))).toBe(true);
    expect(text).not.toContain("/opt/code/f1.js");
    expect(text.slice(describeFailure(failures[0]).length)).toContain("2");
  });
});
