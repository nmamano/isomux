// server/restart-due.ts: whether a /proc/<pid>/maps text shows that the office
// runs a system file that was replaced on disk (a package upgrade, a new Bun),
// so a restart is due (task 64773f9d). The rule is needrestart's: a mapping of
// a file under /usr or /lib* that the kernel marks " (deleted)". Zero LLM.

import { describe, expect, it } from "bun:test";
import { readServerRestartDue, restartDueFromMaps } from "./restart-due.ts";

// One maps line: address range, perms, offset, device, inode, then the
// pathname column, padded the way the kernel pads it.
const line = (path = "", inode = 1835123) =>
  `7f1c2a000000-7f1c2a028000 r--p 00000000 08:01 ${inode}${path ? `                    ${path}` : ""}`;

const CLEAN = [
  line("/usr/local/lib/isomux/bun/1.4.4/bun"),
  line("/usr/lib/x86_64-linux-gnu/libc.so.6"),
  line("/usr/lib/x86_64-linux-gnu/libm.so.6"),
  line("/usr/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2"),
  line("[heap]", 0),
  line("", 0),
  line("[stack]", 0),
  line("[vvar]", 0),
  line("[vdso]", 0),
].join("\n");

const withLine = (extra: string) => `${CLEAN}\n${extra}\n`;

describe("restartDueFromMaps", () => {
  it("is not due when every mapped file is the one on disk", () => {
    expect(restartDueFromMaps(CLEAN)).toBe(false);
    expect(restartDueFromMaps("")).toBe(false);
  });

  it("is due when a replaced system library or binary is still mapped", () => {
    for (const path of [
      // A glibc upgrade on a merged-/usr Ubuntu.
      "/usr/lib/x86_64-linux-gnu/libc.so.6 (deleted)",
      // The same on a box without merged /usr.
      "/lib/x86_64-linux-gnu/libc.so.6 (deleted)",
      "/lib64/ld-linux-x86-64.so.2 (deleted)",
      "/lib32/libc.so.6 (deleted)",
      // A Bun the office still runs was replaced.
      "/usr/local/lib/isomux/bun/1.4.4/bun (deleted)",
      // The pathname column can hold spaces.
      "/usr/lib/a dir/libx.so.1 (deleted)",
    ]) {
      expect([path, restartDueFromMaps(withLine(line(path)))]).toEqual([
        path,
        true,
      ]);
    }
  });

  it("is not due for a deleted file that no package upgrade replaces", () => {
    for (const path of [
      // Bun's JIT and other anonymous files.
      "/memfd:bun-jit (deleted)",
      "/memfd: (deleted)",
      "/tmp/bun-node-abc/x.so (deleted)",
      "/dev/shm/sem.x (deleted)",
      "/home/isomux/.cache/foo.so (deleted)",
      "/var/lib/isomux/x.db (deleted)",
      // A prefix only by its letters, not a /usr or /lib folder.
      "/usrx/lib/libc.so.6 (deleted)",
      // " (deleted)" inside the name, not the kernel's mark at the end.
      "/usr/lib/foo (deleted).so",
    ]) {
      expect([path, restartDueFromMaps(withLine(line(path)))]).toEqual([
        path,
        false,
      ]);
    }
  });
});

// The file itself, there or not: server/test-support/server-restart-due.test.ts.
it("a path that cannot be read is no server restart, and no throw", () => {
  // ENOTDIR and ENAMETOOLONG: neither is the plain "no such file".
  for (const path of [
    `${import.meta.path}/reboot-required`,
    `/${"x".repeat(5000)}`,
  ])
    expect(readServerRestartDue(path)).toBe(false);
  expect(readServerRestartDue(import.meta.path)).toBe(true);
});
