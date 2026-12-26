// The homes and the engine folders that the folder rules protect
// (agent-folder-rules.ts), for the office and for every member: an agent at
// the folder or web stop works in no home, and in no folder that holds an
// engine's settings or sits in one. The paths come from the functions a
// launch uses, on the env a launch gets, so the rule and the launch agree.
//
// A variable that names an engine folder adds it. The default folder stays,
// and so does a folder named by a variable that another one replaces: the
// member's programs outside Isomux still read them. So the same functions
// also run on an empty env and on the env below the variables.

import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { MEMBER_AGENT_DIR, type AgentHost } from "./agent-host.ts";
import { openCodeUserConfigDir } from "./backends/opencode/config-layers.ts";
import { buildEnvForUserId } from "./env-loader.ts";
import { passwdHome } from "./locked-member-apps.ts";
import { hostFor, NOT_READY_PATH } from "./member-hosts.ts";
import {
  memberOsUserIds,
  memberOsUserState,
  type MemberOsUserState,
} from "./member-os-users.ts";
import {
  agentsHomeIn,
  claudeConfigDirOf,
  codexUserHomeOf,
} from "./provider-skill-links.ts";
import { listUsers } from "./users.ts";

type Env = Record<string, string | undefined>;

// A failed passwd lookup is not repeated for this long: getent blocks the
// server, for seconds when the user directory is down.
const PASSWD_RETRY_MS = 30_000;

// The longest that one turn reuses the lists.
const REUSE_MS = 1_000;

export interface RuleHomes {
  // Absolute paths. An agent at the folder or web stop has none of them as
  // its folder.
  homes: string[];
  // Absolute paths. Its folder holds none of them and sits in none.
  engineHomes: string[];
  // False: the home or the env of a member (or of the office) is not known,
  // so the lists may lack a path.
  complete: boolean;
}

export interface RuleHomesDeps {
  // The home of OS user `name` with `uid` in passwd, or null.
  passwdHome: (name: string, uid: number) => string | null;
  // The ids of the members, those with only an OS user record included.
  memberIds: () => string[];
  // The env a launch for `userId` gets (null: the office's). Throws when it
  // cannot be built.
  envOf: (userId: string | null) => Env;
  hostOf: (userId: string | null) => AgentHost;
  osUserState: (userId: string) => MemberOsUserState;
  // The home of the server's own OS user.
  serverHome: () => string;
  now: () => number;
  log: (line: string) => void;
}

export interface RuleHomesReader {
  // Of the office and of every member.
  all(): RuleHomes;
  // Of the members that run as the same OS user as `userId`, or null when
  // `userId` has no OS user of their own.
  ofOsUserOf(userId: string | null | undefined): RuleHomes | null;
}

const LIVE: RuleHomesDeps = {
  passwdHome,
  memberIds: () => [
    ...new Set([...listUsers().map((user) => user.id), ...memberOsUserIds()]),
  ],
  envOf: (userId) => buildEnvForUserId(userId) ?? hostFor(userId).baseEnv(),
  hostOf: hostFor,
  osUserState: memberOsUserState,
  serverHome: homedir,
  now: Date.now,
  log: (line) => console.error(line),
};

// The engine folders that `env` names with the home `home`. For OpenCode
// both: its launch reads OPENCODE_CONFIG_DIR in place of XDG_CONFIG_HOME.
function engineFoldersIn(home: string, env: Env): string[] {
  return [
    claudeConfigDirOf(env, home),
    codexUserHomeOf(env, home),
    openCodeUserConfigDir({ ...env, HOME: home }),
    openCodeUserConfigDir({
      ...env,
      HOME: home,
      OPENCODE_CONFIG_DIR: undefined,
    }),
    join(
      env.XDG_DATA_HOME?.trim() || join(home, ".local", "share"),
      "opencode",
    ),
    agentsHomeIn(home),
  ];
}

export function createRuleHomes(
  overrides: Partial<RuleHomesDeps> = {},
): RuleHomesReader {
  const deps = { ...LIVE, ...overrides };
  const foundHomes = new Map<string, string>();
  const failedAt = new Map<string, number>();
  // The reason each member was last logged for.
  const logged = new Map<string, string>();

  function homeInPasswd(name: string, uid: number): string | null {
    const key = `${name}:${uid}`;
    const found = foundHomes.get(key);
    if (found !== undefined) return found;
    const failed = failedAt.get(key);
    if (failed !== undefined && deps.now() - failed < PASSWD_RETRY_MS)
      return null;
    const home = deps.passwdHome(name, uid);
    if (home === null) failedAt.set(key, deps.now());
    else {
      foundHomes.set(key, home);
      failedAt.delete(key);
    }
    return home;
  }

  // The homes of `userId`'s launches before their env, and why none is known.
  function homesOf(userId: string | null): {
    homes: string[];
    agentRoots: string[];
    unknown: string | null;
  } {
    const state = userId === null ? null : deps.osUserState(userId);
    if (state?.kind === "broken")
      return {
        homes: [],
        agentRoots: [],
        unknown: "the record of their OS user cannot be read",
      };
    const host = deps.hostOf(userId);
    if (state?.kind !== "isolated")
      return {
        homes: [deps.serverHome(), host.home()],
        agentRoots: [host.agentRoot()],
        unknown: null,
      };
    // passwd beside the runner's own word: any process of the member's uid
    // can answer as the runner, and a launch uses what it says.
    const { name, uid } = state.osUser;
    const homes = [
      homeInPasswd(name, uid),
      host.home(),
      state.movedIn?.home ?? null,
    ].filter(
      (home): home is string =>
        home !== null && isAbsolute(home) && home !== NOT_READY_PATH,
    );
    return {
      homes,
      agentRoots: homes.map((home) => join(home, MEMBER_AGENT_DIR)),
      unknown:
        homes.length > 0
          ? null
          : `the home of their OS user ${name} is not known; if that OS user is gone, turn it off with isomux-member-user disable <member> --keep-files`,
    };
  }

  function read(userIds: readonly (string | null)[]): RuleHomes {
    const homes = new Set<string>();
    const engineHomes = new Set<string>();
    let complete = true;
    for (const userId of userIds) {
      const base = homesOf(userId);
      let unknown = base.unknown;
      let env: Env = {};
      try {
        env = deps.envOf(userId);
      } catch {
        // Not the error's text: it can hold a line of the env file.
        unknown ??= "their variables cannot be read";
      }
      const envs: Env[] = [{}, deps.hostOf(userId).baseEnv(), env];
      // In split mode the agents' host has another env than the server. Not
      // for a member: ofOsUserOf gives only their own folders.
      if (userId === null) envs.push(process.env);
      const own = [...base.homes];
      // The engines read HOME, which a variable can set.
      if (env.HOME && isAbsolute(env.HOME)) own.push(env.HOME);
      for (const home of own) homes.add(resolve(home));
      for (const path of [
        ...base.agentRoots,
        ...own.flatMap((home) =>
          envs.flatMap((from) => engineFoldersIn(home, from)),
        ),
      ]) {
        const folder = resolve(path);
        if (!folder.startsWith(NOT_READY_PATH)) engineHomes.add(folder);
      }
      const who = userId === null ? "the office" : `member ${userId}`;
      if (unknown === null) logged.delete(who);
      else {
        complete = false;
        if (logged.get(who) !== unknown)
          deps.log(
            `[folder-rules] no agent at Folder or Web starts because of ${who}: ${unknown}`,
          );
        logged.set(who, unknown);
      }
    }
    return { homes: [...homes], engineHomes: [...engineHomes], complete };
  }

  // The lists read the env files of every member, and a boot or a pack save
  // checks many agents in a row: one turn of the event loop reads them once.
  // A later turn reads again, since a variable or a record may have changed.
  let last: { at: number; lists: RuleHomes } | null = null;

  return {
    all() {
      const at = deps.now();
      if (last && last.at + REUSE_MS > at) return last.lists;
      const lists = read([null, ...deps.memberIds()]);
      last = { at, lists };
      setImmediate(() => (last = null));
      return lists;
    },
    ofOsUserOf(userId) {
      if (!userId) return null;
      const state = deps.osUserState(userId);
      if (state.kind === "none") return null;
      if (state.kind === "broken") return read([userId]);
      const { name, uid } = state.osUser;
      return read(
        deps.memberIds().filter((id) => {
          const other = deps.osUserState(id);
          return (
            other.kind === "isolated" &&
            other.osUser.name === name &&
            other.osUser.uid === uid
          );
        }),
      );
    },
  };
}
