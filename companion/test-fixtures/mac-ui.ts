// The Mac windows on Linux: a UiRunner that records the command and the
// environment the companion asks for (osascript, which only a Mac has), and
// starts a stand-in child in its place through a real runner, so the window
// is still the runner's own process and the protocol still runs. Also the
// checks every Mac window command passes.
import { expect } from "bun:test";
import { createUiRunner, type UiRunner } from "../ui-runner";

export const OSASCRIPT = "/usr/bin/osascript";

export interface Asked {
  cmd: string[];
  env: Record<string, string>;
}

export function macRunner(standIn: string[]): {
  runner: UiRunner;
  asked: Asked[];
} {
  const real = createUiRunner();
  const asked: Asked[] = [];
  return {
    asked,
    runner: {
      spawn(cmd, options = {}) {
        asked.push({ cmd, env: { ...options.env } });
        return real.spawn(standIn, options);
      },
      owns: (pid) => real.owns(pid),
      killAll: () => real.killAll(),
    },
  };
}

// The command is /usr/bin/osascript running `script` as fixed text (-e), in
// JavaScript for Automation when jxa is true. A JXA script must parse as
// JavaScript (a syntax error would otherwise only show on a Mac). Every value the
// companion passes in the environment is read by the script by its name, and
// no value reaches the command line.
export function expectMacWindow(
  asked: Asked,
  script: string,
  options: { jxa: boolean; reads?: string[] },
): void {
  expect(asked.cmd[0]).toBe(OSASCRIPT);
  expect(asked.cmd.at(-2)).toBe("-e");
  expect(asked.cmd.at(-1)).toBe(script);
  expect(script.trim()).not.toBe("");
  const jxa =
    asked.cmd.indexOf("-l") >= 0 &&
    asked.cmd[asked.cmd.indexOf("-l") + 1] === "JavaScript";
  expect(jxa).toBe(options.jxa);
  // Throws on a syntax error; runs nothing.
  if (options.jxa) new Bun.Transpiler({ loader: "js" }).transformSync(script);
  for (const name of [...Object.keys(asked.env), ...(options.reads ?? [])])
    expect(script).toContain(name);
  const args = asked.cmd.slice(0, -1).join("\n");
  for (const value of Object.values(asked.env))
    if (value) expect(args).not.toContain(value);
}
