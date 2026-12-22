// What the OpenCode supervisor tests read of a real server process, and the
// idle timer they drive by hand.
import { expect } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";

export async function childEnvironment(
  pid: number,
): Promise<Map<string, string>> {
  const entries = (await readFile(`/proc/${pid}/environ`))
    .toString()
    .split("\0");
  return new Map(
    entries.filter(Boolean).map((entry) => {
      const separator = entry.indexOf("=");
      return [entry.slice(0, separator), entry.slice(separator + 1)] as const;
    }),
  );
}

export async function expectChildEnvironment(
  pid: number,
  expected: Record<string, string | undefined>,
): Promise<void> {
  const actual = await childEnvironment(pid);
  for (const [name, value] of Object.entries(expected)) {
    expect(actual.get(name) === value, `child environment: ${name}`).toBe(true);
  }
}

export function manualIdleScheduler() {
  let callback: (() => void | Promise<void>) | null = null;
  return {
    scheduler: {
      setTimeout(next: () => void) {
        callback = next;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeout() {
        callback = null;
      },
    },
    isScheduled: () => callback !== null,
    async fire() {
      const scheduled = callback;
      callback = null;
      if (!scheduled) throw new Error("idle shutdown is not scheduled");
      await scheduled();
    },
  };
}

// A process runs while any of its threads does: its main thread can be a
// zombie while another thread still runs.
export function alive(pid: number): boolean {
  try {
    return readdirSync(`/proc/${pid}/task`).some((tid) => {
      try {
        const stat = readFileSync(`/proc/${pid}/task/${tid}/stat`, "utf8");
        const state = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0];
        return state !== "Z" && state !== "X";
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}
