// Puts the memory limit on the agents only (task 61268af1). The office's unit
// gets two groups: "office" holds the server, "agents" holds everything else,
// with a limit below the unit's. The kernel then slows and ends the agents'
// processes when their memory is full, and the server never waits behind them.
//
// Only for a unit with a memory cap from deploy/oom-protect.sh, whose drop-in
// also delegates the unit's folder. Anywhere else, and after a step that
// failed, everything stays in one group, and memory-guard.ts works on that.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { readFile, writeFile } from "fs/promises";
import { AGENTS_GROUP, OFFICE_GROUP } from "./office-units.ts";
import { GUARD_FULL_READ_MS } from "./process-guard.ts";
import type { StopReapTarget } from "./stop-reap.ts";

// Set by the drop-in next to Delegate=: a user-level unit's folder is writable
// without the delegation, so a write proves nothing. Every child inherits it:
// what keeps a scratch office from a split is `target` (stop-reap.ts).
export const OFFICE_GROUPS_ENV = "ISOMUX_MEMORY_GROUPS";

// What the unit's limit leaves for the server.
export const SERVER_SHARE = 0.2;
export const SERVER_MOST_BYTES = 1536 * 2 ** 20;
// Reads of the unit's folder at the boot, until no process is left in it.
const EMPTY_ROUNDS = 20;
const CGROUP_ROOT = "/sys/fs/cgroup";
// $0 is the cgroup.procs of "agents". A move that fails is left to the tick.
// dash changes two things of the environment on the way: it drops a variable
// whose name is no identifier (x.y), and sets PWD to the real folder.
const START_THERE = '{ echo $$ >"$0"; } 2>/dev/null; exec "$@"';

// The cgroup files, by absolute path. Tests give their own.
export interface GroupFiles {
  mkdir(path: string): void;
  read(path: string): string;
  write(path: string, text: string): void;
  // Off the event loop: one move can take 300 ms, and a lower limit longer.
  readLater(path: string): Promise<string>;
  writeLater(path: string, text: string): Promise<void>;
}

export interface OfficeGroups {
  // The folder of "agents" under the cgroup root, as in /proc/<pid>/cgroup.
  agentsPath: string;
  // The argv that starts `argv` in "agents": a shell that moves itself there
  // and becomes the program, with the same pid. A move after the start comes
  // too late: an engine takes tens of MB and starts children in that time, and
  // what it took stays charged to the server's group. With no such program or
  // folder the argv stays as it is, and so does the error of the start.
  startThere(
    argv: string[],
    options: { env: Record<string, string | undefined>; cwd?: string },
  ): string[];
  // Each GUARD_TICK_MS: moves what is in "office" beside the server, such as a
  // terminal. Waits for nothing.
  tick(): void;
}

const LIMITS = ["memory.max", "memory.swap.max"] as const;
type Limit = (typeof LIMITS)[number];

const kernelFiles: GroupFiles = {
  mkdir: (path) => void mkdirSync(path, { recursive: true }),
  read: (path) => readFileSync(path, "utf8"),
  write: (path, text) => writeFileSync(path, text),
  readLater: (path) => readFile(path, "utf8"),
  writeLater: (path, text) => writeFile(path, text),
};

const pidsIn = (text: string): number[] =>
  text.split("\n").filter(Boolean).map(Number);

const codeOf = (error: unknown): string =>
  (error as { code?: string }).code ?? String(error);

// The limit of "agents" for the unit's: "max" or bytes, as the file has it.
function agentsLimit(name: Limit, unitText: string): string {
  const unit = unitText.trim();
  // The swap is the unit's: the memory guard reads how much is left here.
  if (unit === "max" || name === "memory.swap.max") return unit;
  const bytes = Number(unit);
  return String(
    Math.floor(bytes - Math.min(bytes * SERVER_SHARE, SERVER_MOST_BYTES)),
  );
}

// Null: no groups, because this is not the unit's own office, the unit has no
// cap of ours, or a step failed (one log line).
export function splitOfficeGroups(options: {
  env: Record<string, string | undefined>;
  target: StopReapTarget | null;
  files?: GroupFiles;
  now?: () => number;
  log?: (line: string) => void;
}): OfficeGroups | null {
  const { env, target, files = kernelFiles } = options;
  const now = options.now ?? (() => performance.now());
  const log = options.log ?? ((line: string) => console.warn(line));
  if (!target || env[OFFICE_GROUPS_ENV] !== "1") return null;

  const unit = target.dir;
  const office = `${unit}/${OFFICE_GROUP}`;
  const agents = `${unit}/${AGENTS_GROUP}`;
  // What the kernel took last.
  const written = new Map<Limit, string>();
  try {
    files.mkdir(office);
    files.mkdir(agents);
    // The kernel divides memory only between groups that hold all processes.
    for (let round = 0; ; round++) {
      const pids = pidsIn(files.read(`${unit}/cgroup.procs`));
      if (pids.length === 0) break;
      if (round === EMPTY_ROUNDS)
        throw new Error("its folder does not get empty");
      for (const pid of pids) {
        try {
          files.write(`${office}/cgroup.procs`, String(pid));
        } catch (error) {
          if (codeOf(error) !== "ESRCH") throw error;
        }
      }
    }
    files.write(`${unit}/cgroup.subtree_control`, "+memory");
    for (const name of LIMITS) {
      const limit = agentsLimit(name, files.read(`${unit}/${name}`));
      files.write(`${agents}/${name}`, limit);
      written.set(name, limit);
    }
  } catch (error) {
    log(
      `[memory-groups] the server shares its memory limit with the agents: the split of ${unit} failed: ${codeOf(error)}`,
    );
    return null;
  }

  // One line for a failure that goes on. Null: it works.
  const failures = new Map<string, string>();
  function note(what: string, error: unknown): void {
    const code = error === null ? null : codeOf(error);
    if (code === null) failures.delete(what);
    else if (failures.get(what) !== code) {
      failures.set(what, code);
      log(`[memory-groups] could not ${what}: ${code}`);
    }
  }

  // Those that did not move, told already.
  let refused = new Set<number>();
  async function movePass(): Promise<void> {
    const pids = pidsIn(await files.readLater(`${office}/cgroup.procs`)).filter(
      (pid) => !target!.keep.includes(pid),
    );
    const still = new Set<number>();
    for (const pid of pids) {
      try {
        await files.writeLater(`${agents}/cgroup.procs`, String(pid));
      } catch (error) {
        const code = codeOf(error);
        if (code === "ESRCH") continue;
        // The kernel can be short of memory itself: the next pass tries again.
        still.add(pid);
        if (!refused.has(pid))
          log(
            `[memory-groups] could not move process ${pid} to the agents' group: ${code}`,
          );
      }
    }
    refused = still;
  }

  const agentsProcs = `${agents}/cgroup.procs`;
  const MOVES = "read the processes of the server's group";
  let moving = false;
  async function moveOthers(): Promise<void> {
    moving = true;
    try {
      await movePass();
      note(MOVES, null);
    } catch (error) {
      note(MOVES, error);
    }
    moving = false;
  }

  // Without the drop-in, a reload makes systemd turn the controller off for the
  // groups. It does not turn it on again when the drop-in is back.
  const hasLimit = (name: Limit): Promise<boolean> =>
    files.readLater(`${agents}/${name}`).then(
      () => true,
      (error) => {
        if (codeOf(error) !== "ENOENT") throw error;
        return false;
      },
    );

  // Its own chain: a lower limit can take the kernel long.
  let fitting = false;
  let fittedAt = now();
  async function fitLimits(): Promise<void> {
    fitting = true;
    for (const name of LIMITS) {
      const what = `set ${name} of the agents`;
      try {
        const text = await files.readLater(`${unit}/${name}`);
        const limit = agentsLimit(name, text);
        const exists = await hasLimit(name);
        if (!exists && limit !== "max") {
          await files.writeLater(`${unit}/cgroup.subtree_control`, "+memory");
          written.clear();
        }
        // No file and no limit: as wanted.
        if (limit !== written.get(name) && (exists || limit !== "max")) {
          await files.writeLater(`${agents}/${name}`, limit);
          written.set(name, limit);
          log(`[memory-groups] ${name} of the agents is now ${limit}`);
        }
        note(what, null);
      } catch (error) {
        note(what, error);
      }
    }
    fitting = false;
  }

  return {
    agentsPath: agents.slice(CGROUP_ROOT.length),
    startThere(argv, { env: childEnv, cwd }) {
      const found = Bun.which(argv[0], { PATH: childEnv.PATH ?? "", cwd });
      if (!found || (cwd !== undefined && !existsSync(cwd))) return argv;
      return ["/bin/sh", "-c", START_THERE, agentsProcs, ...argv];
    },
    tick() {
      if (!moving) void moveOthers();
      const at = now();
      if (fitting || at - fittedAt < GUARD_FULL_READ_MS) return;
      fittedAt = at;
      void fitLimits();
    },
  };
}
