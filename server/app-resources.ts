// The memory and CPU an app may use: what this server has, and the check of
// the values an agent states when it registers or changes an app.
//
// Both values are ceilings, not reserved shares, so nothing adds them up over
// the apps: each one is checked only against the whole server.

import { readFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";

const MIB = 1024 * 1024;
// One percent of a core, the smallest CPUQuota systemd takes as a whole percent.
const MIN_CPUS = 0.01;

export interface AppResources {
  // MiB.
  memoryMb: number;
  // CPU cores; fractions are allowed.
  cpus: number;
}

// Where the server's totals come from. Tests inject it.
export interface ServerResourceReaders {
  totalMemoryBytes(): number;
  cpuCount(): number;
  // A file under /sys/fs/cgroup, or null when it is not there.
  readCgroupRoot(file: "memory.max" | "cpu.max"): string | null;
}

export const hostResourceReaders: ServerResourceReaders = {
  totalMemoryBytes: totalmem,
  cpuCount: () => cpus().length,
  readCgroupRoot(file) {
    try {
      return readFileSync(`/sys/fs/cgroup/${file}`, "utf8");
    } catch {
      return null;
    }
  },
};

// The memory limit of an app without a stated one never goes below this.
export const MIN_DEFAULT_MEMORY_MB = 512;

// What this server has: the host's totals, lowered by the limits of the
// container it runs in. Those two files exist at the cgroup root only inside
// a container.
export function serverResources(
  readers: ServerResourceReaders = hostResourceReaders,
): AppResources {
  let bytes = readers.totalMemoryBytes();
  let cores = readers.cpuCount();
  // "max" is no limit; a file of another shape is ignored.
  const memory = /^(\d+)$/.exec(
    readers.readCgroupRoot("memory.max")?.trim() ?? "",
  );
  if (memory) bytes = Math.min(bytes, Number(memory[1]));
  const cpu = /^(\d+) ([1-9]\d*)$/.exec(
    readers.readCgroupRoot("cpu.max")?.trim() ?? "",
  );
  if (cpu) cores = Math.min(cores, Number(cpu[1]) / Number(cpu[2]));
  return { memoryMb: Math.floor(bytes / MIB), cpus: cores };
}

// Why these values are refused, or null. `required`: both must be there (a
// registration); else only the ones sent are checked (a change).
export function checkAppResources(
  input: { memoryMb?: unknown; cpus?: unknown },
  server: AppResources,
  options: { required: boolean },
): string | null {
  const { memoryMb, cpus: cores } = input;
  const memoryOk =
    memoryMb === undefined
      ? !options.required
      : Number.isSafeInteger(memoryMb) &&
        (memoryMb as number) >= 1 &&
        (memoryMb as number) <= server.memoryMb;
  const cpusOk =
    cores === undefined
      ? !options.required
      : typeof cores === "number" && cores >= MIN_CPUS && cores <= server.cpus;
  if (memoryOk && cpusOk) return null;
  return (
    "state the most memory and CPU the app may use: memoryMb, a whole number " +
    `from 1 to ${server.memoryMb}, and cpus, a number from ${MIN_CPUS} to ` +
    `${server.cpus} (all that this server has). Allow for the app's heaviest ` +
    "step: too little makes it slow"
  );
}

// The memory limit of an app registered before apps stated one.
export function defaultMemoryMb(server: AppResources): number {
  return Math.max(MIN_DEFAULT_MEMORY_MB, Math.floor(server.memoryMb / 2));
}
