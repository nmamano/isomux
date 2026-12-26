// The homes and engine folders the folder rules protect, for the office and
// for every member (folder-rule-homes.ts), on stand-in hosts, envs and passwd
// answers. What a rule does with the lists is in agent-folder-rules.test.ts;
// the real env files, the server's own env and passwd are in
// test-support/member-homes-folder.test.ts.

import { describe, expect, it } from "bun:test";
import { isAbsolute, join } from "path";
import type { AgentHost } from "./agent-host.ts";
import { createRuleHomes, type RuleHomesDeps } from "./folder-rule-homes.ts";
import { createNotReadyHost, NOT_READY_PATH } from "./member-hosts.ts";
import type { MemberOsUserState } from "./member-os-users.ts";

type Env = Record<string, string | undefined>;

const SERVER_HOME = "/srv/server-home";
const OFFICE_HOME = "/srv/office-home";
const OFFICE_SPACE = "/srv/office-space";
const ALICE_HOME = "/homes/alice";

// The default folder of each engine in `home`, and the skills folder that
// every engine reads.
const enginesIn = (home: string) => [
  join(home, ".claude"),
  join(home, ".codex"),
  join(home, ".config", "opencode"),
  join(home, ".agents"),
];

const hostAt = (
  home: string,
  agentRoot: string,
  member?: string,
  base: Env = {},
) =>
  ({
    kind: "runner",
    member,
    home: () => home,
    agentRoot: () => agentRoot,
    baseEnv: () => ({ HOME: home, ...base }),
  }) as unknown as AgentHost;

interface Member {
  // Absent: no OS user of their own.
  state?: MemberOsUserState;
  // Their home in passwd; absent: passwd has no such user.
  passwd?: string;
  // The home their connected runner names; absent: not connected.
  runner?: string;
  // The runner's own env, under the variables.
  base?: Env;
  env?: Env;
  envFails?: Error;
}

const isolated = (
  name: string,
  more: Partial<Extract<MemberOsUserState, { kind: "isolated" }>> = {},
): MemberOsUserState => ({
  kind: "isolated",
  osUser: { name, uid: 2001 },
  ...more,
});

// A reader over `members`, which a case may change between two reads. The
// env of a member is `env` over what a launch's env always has.
function readerOf(
  members: Record<string, Member>,
  officeEnv: Env = {},
  officeBase: Env = {},
) {
  const clock = { t: 1_000_000 };
  const lines: string[] = [];
  const passwdAsked: string[] = [];
  const hostOf = (id: string | null): AgentHost => {
    const member = id === null ? undefined : members[id];
    if (!id || !member?.state || member.state.kind === "none")
      return hostAt(OFFICE_HOME, OFFICE_SPACE, undefined, officeBase);
    return member.runner === undefined
      ? createNotReadyHost(id, "the member's OS user is not ready")
      : hostAt(
          member.runner,
          join(member.runner, ".isomux-agent"),
          id,
          member.base,
        );
  };
  const deps: RuleHomesDeps = {
    memberIds: () => Object.keys(members),
    osUserState: (id) => members[id]?.state ?? { kind: "none" },
    passwdHome: (name) => {
      passwdAsked.push(name);
      const found = Object.values(members).find(
        (m) => m.state?.kind === "isolated" && m.state.osUser.name === name,
      );
      return found?.passwd ?? null;
    },
    hostOf,
    envOf: (id) => {
      const member = id === null ? undefined : members[id];
      if (member?.envFails) throw member.envFails;
      const host = hostOf(id);
      return {
        ...host.baseEnv(),
        // As buildEnvForUserId sets it for a member with their own OS user.
        ...(host.member !== undefined
          ? { CODEX_HOME: join(host.agentRoot(), "codex-home") }
          : {}),
        ...officeEnv,
        ...member?.env,
      };
    },
    serverHome: () => SERVER_HOME,
    now: () => clock.t,
    log: (line) => void lines.push(line),
  };
  return { reader: createRuleHomes(deps), clock, lines, passwdAsked };
}

// Of `wanted`, the ones that `have` lacks.
const missing = (have: readonly string[], wanted: readonly string[]) =>
  wanted.filter((path) => !have.includes(path));

describe("the office's homes and engine folders", () => {
  // MUTANT: only the agent user's home, or only the server's (split mode).
  it("are those of the server's user and of the user its agents run as, with the office agent space", () => {
    const { homes, engineHomes, complete } = readerOf({}).reader.all();
    expect(missing(homes, [SERVER_HOME, OFFICE_HOME])).toEqual([]);
    expect(
      missing(engineHomes, [
        ...enginesIn(SERVER_HOME),
        ...enginesIn(OFFICE_HOME),
        join(OFFICE_HOME, ".local", "share", "opencode"),
        OFFICE_SPACE,
      ]),
    ).toEqual([]);
    expect(complete).toBe(true);
  });
});

describe("a folder that a variable names", () => {
  const ROWS: [string, string, string][] = [
    ["CLAUDE_CONFIG_DIR", "/v/claude", "/v/claude"],
    ["CODEX_HOME", "/v/codex", "/v/codex"],
    ["OPENCODE_CONFIG_DIR", "/v/opencode", "/v/opencode"],
    ["XDG_CONFIG_HOME", "/v/xdg", "/v/xdg/opencode"],
  ];
  const OWNERS: [string, (env: Env) => ReturnType<typeof readerOf>, string][] =
    [
      ["the office", (env) => readerOf({}, env), OFFICE_HOME],
      [
        "a member on the office's OS user",
        (env) => readerOf({ bob: { env } }),
        OFFICE_HOME,
      ],
      [
        "a member with their own OS user",
        (env) =>
          readerOf({
            alice: {
              state: isolated("os-alice"),
              passwd: ALICE_HOME,
              runner: ALICE_HOME,
              env,
            },
          }),
        ALICE_HOME,
      ],
      [
        "a member whose runner is not connected",
        (env) =>
          readerOf({
            alice: { state: isolated("os-alice"), passwd: ALICE_HOME, env },
          }),
        ALICE_HOME,
      ],
    ];
  // MUTANT: the named folder in place of the default one, which a program of
  // the member outside Isomux still reads.
  it("is an engine folder beside the default ones, for each owner", () => {
    const wrong: string[] = [];
    for (const [owner, make, home] of OWNERS)
      for (const [name, value, folder] of ROWS) {
        const { engineHomes, complete } = make({ [name]: value }).reader.all();
        const lacks = missing(engineHomes, [folder, ...enginesIn(home)]);
        if (lacks.length > 0 || !complete)
          wrong.push(`${owner}, ${name}: ${lacks.join(" ")} ${complete}`);
      }
    expect(wrong).toEqual([]);
  });

  // An agent's env has one value per name, and an OpenCode launch reads one
  // of its two variables. Programs outside Isomux still read the folder that
  // lost, and the default one. MUTANT: only the env of a launch.
  it("stays an engine folder when another variable wins over it", () => {
    const LOST = {
      CLAUDE_CONFIG_DIR: "/lost/claude",
      CODEX_HOME: "/lost/codex",
      XDG_CONFIG_HOME: "/lost/xdg",
    };
    const WINS = {
      CLAUDE_CONFIG_DIR: "/v/claude",
      CODEX_HOME: "/v/codex",
      XDG_CONFIG_HOME: "/v/xdg",
      OPENCODE_CONFIG_DIR: "/v/opencode",
    };
    const want = [
      "/lost/claude",
      "/lost/codex",
      "/lost/xdg/opencode",
      "/v/claude",
      "/v/codex",
      "/v/xdg/opencode",
      "/v/opencode",
    ];
    const alice: Member = {
      state: isolated("os-alice"),
      passwd: ALICE_HOME,
      runner: ALICE_HOME,
      base: LOST,
      env: WINS,
    };
    expect({
      office: missing(readerOf({}, WINS, LOST).reader.all().engineHomes, [
        ...want,
        ...enginesIn(OFFICE_HOME),
      ]),
      member: missing(readerOf({ alice }).reader.all().engineHomes, [
        ...want,
        ...enginesIn(ALICE_HOME),
      ]),
    }).toEqual({ office: [], member: [] });
  });

  // In split mode the agents' host has another env than the server.
  it("is an engine folder when only the server's own env names it", () => {
    const before = process.env.CODEX_HOME;
    process.env.CODEX_HOME = "/server-env/codex";
    try {
      const { engineHomes } = readerOf({}).reader.all();
      expect(engineHomes).toContain("/server-env/codex");
    } finally {
      if (before === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = before;
    }
  });

  // MUTANT: the home of the host replaced by HOME, or HOME not read.
  it("is a home, with its engine folders, when the variable is HOME; the user's home stays one", () => {
    const { homes, engineHomes } = readerOf(
      {},
      { HOME: "/v/home" },
    ).reader.all();
    expect(missing(homes, ["/v/home", OFFICE_HOME, SERVER_HOME])).toEqual([]);
    expect(
      missing(engineHomes, [
        ...enginesIn("/v/home"),
        ...enginesIn(OFFICE_HOME),
      ]),
    ).toEqual([]);
  });

  it("is absolute also when the variable is not", () => {
    const { engineHomes, complete } = readerOf({
      bob: { env: { CLAUDE_CONFIG_DIR: "conf/claude" } },
    }).reader.all();
    expect(engineHomes.filter((path) => !isAbsolute(path))).toEqual([]);
    expect(engineHomes.some((path) => path.endsWith("/conf/claude"))).toBe(
      true,
    );
    expect(complete).toBe(true);
  });
});

describe("the home of a member with their own OS user", () => {
  // MUTANT: the runner's word alone (any process of the member's uid can
  // answer for the runner), or passwd alone (a launch uses the runner's).
  it("is the one in passwd and the one their runner names", () => {
    const { homes, engineHomes, complete } = readerOf({
      alice: {
        state: isolated("os-alice"),
        passwd: ALICE_HOME,
        runner: "/elsewhere/alice",
      },
    }).reader.all();
    expect(missing(homes, [ALICE_HOME, "/elsewhere/alice"])).toEqual([]);
    expect(
      missing(engineHomes, [
        ...enginesIn(ALICE_HOME),
        ...enginesIn("/elsewhere/alice"),
        join(ALICE_HOME, ".isomux-agent"),
        join("/elsewhere/alice", ".isomux-agent"),
      ]),
    ).toEqual([]);
    expect(complete).toBe(true);
  });

  // MUTANT: the paths of a host that is not ready taken as they are.
  it("comes from passwd while their runner is not connected", () => {
    const { homes, engineHomes, complete } = readerOf({
      alice: { state: isolated("os-alice"), passwd: ALICE_HOME },
    }).reader.all();
    expect(homes).toContain(ALICE_HOME);
    expect(
      missing(engineHomes, [
        ...enginesIn(ALICE_HOME),
        join(ALICE_HOME, ".isomux-agent"),
      ]),
    ).toEqual([]);
    expect(
      [...homes, ...engineHomes].filter((path) =>
        path.startsWith(NOT_READY_PATH),
      ),
    ).toEqual([]);
    expect(complete).toBe(true);
  });

  it("comes from the record for a member who came with an office move", () => {
    const moved = (home: string) =>
      readerOf({
        alice: { state: isolated("os-alice", { movedIn: { home } }) },
      }).reader.all();
    const known = moved(ALICE_HOME);
    expect(known.homes).toContain(ALICE_HOME);
    expect(missing(known.engineHomes, enginesIn(ALICE_HOME))).toEqual([]);
    expect(known.complete).toBe(true);
    // A record without a usable home: an empty path is the server's own
    // working folder, not a home.
    for (const home of ["", "alice"]) {
      const { homes, complete } = moved(home);
      expect({ home, complete }).toEqual({ home, complete: false });
      expect(homes).not.toContain(process.cwd());
      expect(homes.filter((path) => !isAbsolute(path))).toEqual([]);
    }
  });
});

describe("a member whose folders are not known", () => {
  const bob: Member = { env: { CODEX_HOME: "/v/bob" } };
  const CASES: [string, Member][] = [
    ["an OS user with no home in passwd", { state: isolated("os-alice") }],
    ["a broken record", { state: { kind: "broken", reason: "malformed" } }],
    [
      "an env that cannot be built",
      { envFails: new Error('parse error at line 1: "sk-canary"') },
    ],
  ];
  // MUTANT: the member left out and the lists called complete; or one that
  // hides the folders of the members after it.
  it("makes the lists incomplete, with the other members' folders in them", () => {
    for (const [label, alice] of CASES) {
      const { reader } = readerOf({ alice, bob });
      const { engineHomes, complete } = reader.all();
      expect({
        label,
        complete,
        bob: engineHomes.includes("/v/bob"),
        office: missing(engineHomes, enginesIn(OFFICE_HOME)),
      }).toEqual({ label, complete: false, bob: true, office: [] });
    }
  });

  // The log is where the owner finds which member stops the agents.
  it("is named in the log once, and no text of an env file is", () => {
    for (const [label, alice] of CASES) {
      const { reader, clock, lines } = readerOf({ alice, bob });
      for (let i = 0; i < 4; i++) {
        reader.all();
        clock.t += 61_000;
      }
      expect({
        label,
        named: lines.filter((line) => line.includes("alice")).length,
        others: lines.filter((line) => !line.includes("alice")),
        leaked: lines.filter((line) => line.includes("sk-canary")),
      }).toEqual({ label, named: 1, others: [], leaked: [] });
    }
  });

  // getent blocks the server for up to 5 s when a directory is down.
  it("is looked up in passwd again only after a pause, and a home that was found is kept", () => {
    const alice: Member = { state: isolated("os-alice") };
    const { reader, clock, passwdAsked } = readerOf({ alice });
    expect(reader.all().complete).toBe(false);
    clock.t += 5_000;
    expect(reader.all().complete).toBe(false);
    expect(passwdAsked).toHaveLength(1);
    alice.passwd = ALICE_HOME;
    clock.t += 61_000;
    expect(reader.all()).toMatchObject({ complete: true });
    expect(reader.all().homes).toContain(ALICE_HOME);
    const asked = passwdAsked.length;
    // The directory goes down: the home stays known.
    alice.passwd = undefined;
    clock.t += 61_000;
    const later = reader.all();
    expect([later.complete, later.homes.includes(ALICE_HOME)]).toEqual([
      true,
      true,
    ]);
    expect(asked).toBe(2);
  });
});

describe("the folders of one OS user", () => {
  // MUTANT: only the member asked about (two members can share an OS user),
  // or every member.
  it("are those of every member on it, and no other's", () => {
    const { reader } = readerOf({
      alice: {
        state: isolated("os-family"),
        passwd: "/homes/family",
        runner: "/homes/family",
        env: { CLAUDE_CONFIG_DIR: "/v/alice" },
      },
      ann: {
        state: isolated("os-family"),
        passwd: "/homes/family",
        runner: "/homes/family",
        env: { CLAUDE_CONFIG_DIR: "/v/ann" },
      },
      carol: {
        state: isolated("os-carol", {
          osUser: { name: "os-carol", uid: 2002 },
        }),
        passwd: "/homes/carol",
        runner: "/homes/carol",
        env: { CLAUDE_CONFIG_DIR: "/v/carol" },
      },
      bob: { env: { CLAUDE_CONFIG_DIR: "/v/bob" } },
    });
    const own = reader.ofOsUserOf("alice")!;
    expect(own.homes).toEqual(["/homes/family"]);
    expect(
      missing(own.engineHomes, [
        "/v/alice",
        "/v/ann",
        ...enginesIn("/homes/family"),
      ]),
    ).toEqual([]);
    expect(
      own.engineHomes.filter(
        (path) =>
          !path.startsWith("/homes/family/") &&
          path !== "/v/alice" &&
          path !== "/v/ann",
      ),
    ).toEqual([]);
    for (const id of ["bob", null, undefined])
      expect(reader.ofOsUserOf(id)).toBeNull();
  });
});
