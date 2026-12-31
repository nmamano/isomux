import type { Cases } from "../cases.ts";

export default {
  uses: ["companion"],
  clean: {
    task: { MAX_STEPS: 11, MEMBER_STARTS: 0, TASK: true },
    starts: { MEMBER_STARTS: 2, UPDATES: 0 },
    time: { MAX_STEPS: 11, MAX_CRASHES: 0, TASK: true, TIME_PASSES: true },
    spawn: {
      MAX_STEPS: 11,
      MEMBER_STARTS: 0,
      MAX_CRASHES: 0,
      TASK: true,
      SPAWN_FAILS: true,
      TIME_PASSES: true,
    },
    command: { MAX_STEPS: 10, UPDATES: 0, UNPAIR_COMMAND: true },
  },
  bugs: {
    // A second start does not look who runs.
    noLock: {
      in: "starts",
      breaks: "oneCompanion",
      edits: {
        "companion/lock.ts": [
          [
            "const release = lock(osPath);",
            "const release = lock(osPath) ?? (() => {});",
          ],
          [
            "  if (named()) {\n    if (tookOs)",
            "  if (named() && !tookOs) {\n    if (tookOs)",
          ],
        ],
      },
    },
    // The update looks for a stop before the icon is gone (F1 in formal/companion/README.md).
    stopLost: {
      in: "task",
      breaks: "stopWins",
      edits: {
        "companion/update.ts": [
          ["      await o.closeTray();\n", ""],
          [
            "      writeHandover(o.lockDir, process.pid);\n",
            "      await o.closeTray();\n      writeHandover(o.lockDir, process.pid);\n",
          ],
        ],
      },
    },
    // A stop leaves companion.pid, and the scheduled task takes it for a crash.
    stopLeavesPid: {
      in: "task",
      breaks: "stopWins",
      edits: {
        "companion/lock.ts": [["      removeOrEmpty(lockPath);\n", ""]],
      },
    },
    noPidWrite: {
      in: "starts",
      breaks: "pidNamesHolder",
      edits: {
        "companion/lock.ts": [
          [
            "writeFileSync(lockPath, String(process.pid));",
            "if (readPid(lockPath) === undefined) writeFileSync(lockPath, String(process.pid));",
          ],
        ],
      },
    },
    // --unpair does not look at the lock (F6).
    commandNoLock: {
      in: "command",
      breaks: "unpairAlone",
      edits: {
        "companion/shutdown.ts": [
          [
            "  if (!(await steps.takeLock())) {",
            '  if (!(await steps.takeLock()) && steps.platform !== "win32") {',
          ],
        ],
      },
    },
  },
  reached: {
    waited: { in: "task", when: "seen.waited && seen.updated" },
    stopInUpdate: {
      in: "task",
      when: 'seen.stopInUpdate && procs.length === 1 && procs[0].state === "ended" && disk.files[EXE] === "new"',
    },
    restarted: {
      in: "task",
      when: "seen.restarted && procs.some((one) => one.pid === 12 && one.connected)",
    },
    byTask: {
      in: "task",
      when: "seen.byTask && procs.some((one) => one.pid === 12 && one.connected)",
    },
    noStart: {
      in: "spawn",
      when: 'seen.noStart && seen.byTask && procs.some((one) => one.pid === 12 && one.build === "new" && one.connected)',
    },
    unpaired: { in: "command", when: "seen.unpaired" },
  },
} satisfies Cases;
