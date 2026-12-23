// What the OpenCode supervisor tests read of a real server process, and the
// idle timer they drive by hand.
import { expect } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";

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

// A --preload for the stop helper (start-server.ts) that proves what is alive
// when the helper clears the server record, with no timer in the test process.
// The helper itself appends the tools still alive to clears at each clear, one
// JSON array per line. A SIGKILL to anything but the server lands 300 ms late,
// as for a process that takes time to end, so a stop that does not wait for
// the tools always clears the record while they live.
// The preload patches node:fs/promises before the helper imports it, so it
// must import nothing that does.
export async function writeStopPreload(
  file: string,
  watch: { server: number; tools: number[]; clears: string },
): Promise<void> {
  await writeFile(
    file,
    `const fs = require("node:fs");
const fsp = require("node:fs/promises");
const { server, tools, clears } = ${JSON.stringify(watch)};
const running = (pid) => {
  try {
    const stat = fs.readFileSync("/proc/" + pid + "/stat", "utf8");
    return !/^[ZX]/.test(stat.slice(stat.lastIndexOf(")") + 2));
  } catch {
    return false;
  }
};
const kill = process.kill.bind(process);
process.kill = (pid, signal) => {
  if (signal !== "SIGKILL" || Math.abs(pid) === server) return kill(pid, signal);
  setTimeout(() => {
    try {
      kill(pid, signal);
    } catch {}
  }, 300);
  return true;
};
const write = fsp.writeFile;
fsp.writeFile = (path, data, ...rest) => {
  if (path === process.env.OPENCODE_SERVER_RECORD && data === "")
    fs.appendFileSync(clears, JSON.stringify(tools.filter(running)) + "\\n");
  return write(path, data, ...rest);
};
`,
  );
}
