import { describe, expect, it, spyOn } from "bun:test";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from "fs";
import { randomUUID } from "crypto";
import { dirname, join, resolve } from "path";
import { STATE_ROOT } from "../../config.ts";
import {
  CODEX_SAFETY_HOOK_PATH,
  configureCodexHooks,
  HOOK_SETUP_REFUSAL,
  ensureCodexSafetyHook,
  prepareCodexSafetyHookArtifact,
  _test,
} from "./safety-hook-install.ts";
import { SAFETY_WARNING } from "./safety-hook.ts";
import { JsonRpcLiteClient } from "./client.ts";
import { _test as trustProbeTest } from "./safety-hook-trust-probe.ts";
import { assertTestStatePath } from "../../test-support/temp-state.ts";
import { INTEL_MAC } from "../../test-support/platform.ts";

const defaultHome = join(STATE_ROOT, "codex-home");

// Prepare once while this module loads. Bun's hook cap must not compete with
// the trust probe's own deadline; all installation cases reuse this artifact.
await prepareCodexSafetyHookArtifact().catch((cause) => {
  throw new Error("Codex safety hook test preparation failed", { cause });
});

function sha256(path: string): string {
  return new Bun.CryptoHasher("sha256")
    .update(readFileSync(path))
    .digest("hex");
}

// Writes the golden copy as a new file renamed over the old one: a process
// that still holds the old file as its program text cannot block it.
function replaceGolden(content: string | Buffer, mode: number): void {
  const temporary = `${_test.goldenPath}.restore-${process.pid}-${randomUUID()}`;
  try {
    writeFileSync(temporary, content);
    chmodSync(temporary, mode);
    renameSync(temporary, _test.goldenPath);
  } finally {
    rmSync(temporary, { force: true });
  }
}

// The installed checker in its verified state, without a full preflight.
function installGolden(): void {
  mkdirSync(dirname(CODEX_SAFETY_HOOK_PATH), { recursive: true });
  copyFileSync(_test.goldenPath, CODEX_SAFETY_HOOK_PATH);
  chmodSync(CODEX_SAFETY_HOOK_PATH, 0o700);
}

// The artifact is a compiled binary of about 100 MB. On a slow CI runner,
// whole-file reads and writes in a fixture use most of a test's time limit
// (task e1db6b41), so fixtures change and check one byte in place.
function readByteAt(path: string, offset: number): number {
  const fd = openSync(path, "r");
  try {
    const byte = Buffer.alloc(1);
    readSync(fd, byte, 0, 1, offset);
    return byte[0];
  } finally {
    closeSync(fd);
  }
}

// A process that ran the file can still hold it as its program text for a
// moment after its exit is reported, and an open for writing then fails with
// ETXTBSY (task 5d1519f1). Wait for that to pass.
function openForWrite(path: string): number {
  const deadline = Date.now() + 1_000;
  for (;;) {
    try {
      return openSync(path, "r+");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ETXTBSY") throw err;
      if (Date.now() >= deadline) throw err;
      Bun.sleepSync(10);
    }
  }
}

function writeByteAt(path: string, offset: number, value: number): void {
  const fd = openForWrite(path);
  try {
    writeSync(fd, Buffer.of(value), 0, 1, offset);
  } finally {
    closeSync(fd);
  }
}

// Same size, same inode, different content.
function flipByteInPlace(path: string): { offset: number; original: number } {
  const offset = Math.floor(statSync(path).size / 2);
  const original = readByteAt(path, offset);
  writeByteAt(path, offset, original ^ 0xff);
  return { offset, original };
}

// A repair renames a new copy of the golden artifact over the hook. The
// preflight hashes the result itself; this checks that the copy came from
// the golden artifact and undid the flipped byte.
function expectRepairedFromGolden(inoBefore: number, offset: number): void {
  const installed = statSync(CODEX_SAFETY_HOOK_PATH);
  expect(installed.ino).not.toBe(inoBefore);
  expect(installed.size).toBe(statSync(_test.goldenPath).size);
  expect(readByteAt(CODEX_SAFETY_HOOK_PATH, offset)).toBe(
    readByteAt(_test.goldenPath, offset),
  );
}

const TRUSTED_HASH = "sha256:fixed-trusted-hash";
const configure = (home: string) =>
  configureCodexHooks(home, CODEX_SAFETY_HOOK_PATH, TRUSTED_HASH);

function userEntry(command: string) {
  return { matcher: "user-tool", hooks: [{ type: "command", command }] };
}

function isomuxEntry(command: string) {
  return { matcher: ".*", hooks: [{ type: "command", command }] };
}

describe("Codex safety hook installation", () => {
  it("bounds a non-settling boot trust measurement", async () => {
    const never = new Promise<never>(() => {});
    const observed = await Promise.race([
      trustProbeTest.withTrustProbeDeadline(never, 5).then(
        () => "unexpected resolution",
        (err) => (err as Error).message,
      ),
      Bun.sleep(50).then(() => "outer test deadline expired"),
    ]);
    expect(observed).toBe("Codex hook trust probe exceeded 5ms");
  });

  // The one ensure-level wiring proof of the merge; the merge cases below
  // drive configureCodexHooks, the agent-space entry, directly.
  it("appends PreToolUse, preserves user trust, and is byte-idempotent on the next spawn", async () => {
    mkdirSync(defaultHome, { recursive: true });
    const hooksPath = join(defaultHome, "hooks.json");
    const user = {
      matcher: "user-tool",
      hooks: [
        { type: "command", command: "/tmp/user-hook" },
        { type: "command", command: "/tmp/second-user-hook" },
      ],
    };
    const userHash = "sha256:user-trusted-hash";
    const secondUserHash = "sha256:second-user-trusted-hash";
    writeFileSync(
      hooksPath,
      `${JSON.stringify(
        {
          hooks: {
            PreToolUse: [user],
            PostToolUse: [userEntry("/tmp/post-hook")],
          },
        },
        null,
        2,
      )}\n`,
    );
    const userTrust = [
      'model = "gpt-5.3-codex"',
      "[mcp_servers.example]",
      'command = "/tmp/mcp"',
      `[hooks.state.${JSON.stringify(`${hooksPath}:pre_tool_use:0:0`)}]`,
      "enabled = true",
      `trusted_hash = ${JSON.stringify(userHash)}`,
      `[hooks.state.${JSON.stringify(`${hooksPath}:pre_tool_use:0:1`)}]`,
      "enabled = true",
      `trusted_hash = ${JSON.stringify(secondUserHash)}`,
      "",
    ].join("\n");
    writeFileSync(join(defaultHome, "config.toml"), userTrust);

    const first = await ensureCodexSafetyHook(defaultHome);
    expect(first.refusal).toBeUndefined();
    expect(first.hookIdentity).toEqual({
      sourcePath: hooksPath,
      displayOrder: 2,
    });
    const hooksAfterFirst = readFileSync(hooksPath, "utf8");
    const configAfterFirst = readFileSync(
      join(defaultHome, "config.toml"),
      "utf8",
    );
    const parsedHooks = JSON.parse(hooksAfterFirst);
    expect(parsedHooks.hooks.PreToolUse[0]).toEqual(user);
    expect(parsedHooks.hooks.PreToolUse[1].hooks[0]).toEqual({
      type: "command",
      command: CODEX_SAFETY_HOOK_PATH,
    });
    expect(parsedHooks.hooks.PermissionRequest).toBeUndefined();
    expect(parsedHooks.hooks.PostToolUse).toEqual([
      userEntry("/tmp/post-hook"),
    ]);
    const parsedConfig = Bun.TOML.parse(configAfterFirst) as any;
    const preservedUser =
      parsedConfig.hooks.state[`${hooksPath}:pre_tool_use:0:0`];
    expect(preservedUser).toEqual({ enabled: true, trusted_hash: userHash });
    const preservedSecondUser =
      parsedConfig.hooks.state[`${hooksPath}:pre_tool_use:0:1`];
    expect(preservedSecondUser).toEqual({
      enabled: true,
      trusted_hash: secondUserHash,
    });
    expect(configAfterFirst).toContain(
      'model = "gpt-5.3-codex"\n[mcp_servers.example]\ncommand = "/tmp/mcp"',
    );

    const next = await ensureCodexSafetyHook(defaultHome);
    expect(next.refusal).toBeUndefined();
    expect(next.hookIdentity).not.toBeNull();
    expect(readFileSync(hooksPath, "utf8")).toBe(hooksAfterFirst);
    expect(readFileSync(join(defaultHome, "config.toml"), "utf8")).toBe(
      configAfterFirst,
    );
  });

  // Strict (task 00f25e1e): an office-host hook setup failure refuses the
  // start the same way a member's does, and Codex never spawns. The control
  // start on a good home after it proves the spawn marker and that start()
  // resolves to the identity.
  it("an office-host preflight failure refuses JsonRpcLiteClient.start() before Codex spawns", async () => {
    const dir = join(STATE_ROOT, "client-preflight");
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const marker = join(dir, "spawned");
    const bin = join(dir, "codex.sh");
    writeFileSync(bin, `#!/bin/sh\ntouch '${marker}'\nexec sleep 600\n`);
    chmodSync(bin, 0o755);
    const clientFor = (home: string) =>
      new JsonRpcLiteClient({
        codexBin: bin,
        args: [],
        cwd: dir,
        env: { ...process.env, CODEX_HOME: home },
      });

    // A file where the Codex home should be: the hooks.json merge fails.
    const invalidHome = join(dir, "not-a-directory");
    writeFileSync(invalidHome, "x");
    const client = clientFor(invalidHome);
    try {
      // Twice: a refused start must not leave the client half started.
      for (let attempt = 0; attempt < 2; attempt++) {
        const message = await client.start().then(
          () => "started",
          (err) => (err as Error).message,
        );
        expect(message).toBe(HOOK_SETUP_REFUSAL);
      }
      expect(client.pid()).toBeUndefined();
      await Bun.sleep(100);
      expect(existsSync(marker)).toBe(false);
    } finally {
      await client.close();
    }

    const goodHome = join(dir, "good-home");
    const control = clientFor(goodHome);
    try {
      const identity = await control.start();
      expect(identity?.sourcePath).toBe(join(goodHome, "hooks.json"));
      expect(control.pid()).toBeDefined();
      const deadline = Date.now() + 2_000;
      while (!existsSync(marker) && Date.now() < deadline) await Bun.sleep(20);
      expect(existsSync(marker)).toBe(true);
    } finally {
      await control.close();
    }
  }, 30_000);

  // Strict (task 00f25e1e): a repair that cannot write the hook refuses.
  // A non-empty directory squats the install path, so the rename fails.
  it("refuses when the repair cannot write the installed hook", async () => {
    assertTestStatePath(CODEX_SAFETY_HOOK_PATH);
    rmSync(CODEX_SAFETY_HOOK_PATH, { recursive: true, force: true });
    mkdirSync(CODEX_SAFETY_HOOK_PATH, { recursive: true });
    writeFileSync(join(CODEX_SAFETY_HOOK_PATH, "squatter"), "x");
    const errors = spyOn(console, "error");
    let lines: string[];
    let result: Awaited<ReturnType<typeof ensureCodexSafetyHook>>;
    try {
      result = await ensureCodexSafetyHook(defaultHome);
    } finally {
      lines = errors.mock.calls.map((call) => call.join(" "));
      errors.mockRestore();
      rmSync(CODEX_SAFETY_HOOK_PATH, { recursive: true, force: true });
    }
    expect(result.refusal).toBe(HOOK_SETUP_REFUSAL);
    expect(result.hookIdentity).toBeNull();
    // The cause and the refusal in one line, never "ran unchecked".
    expect(
      lines.filter(
        (line) =>
          line.includes("repair write failed") &&
          line.includes(HOOK_SETUP_REFUSAL),
      ).length,
    ).toBe(1);
    expect(lines.filter((line) => line.includes(SAFETY_WARNING)).length).toBe(
      0,
    );
    // The next start repairs: a refusal is not sticky once the cause is gone.
    const next = await ensureCodexSafetyHook(defaultHome);
    expect(next.refusal).toBeUndefined();
    expect(next.hookIdentity).not.toBeNull();
  }, 30_000);

  it("repairs a same-size, same-mtime content swap without rebuilding the golden artifact", async () => {
    installGolden();
    const fixedTime = new Date(Math.floor(Date.now() / 1000) * 1000);
    utimesSync(CODEX_SAFETY_HOOK_PATH, fixedTime, fixedTime);
    const installedBefore = statSync(CODEX_SAFETY_HOOK_PATH);
    const goldenBefore = statSync(_test.goldenPath);
    const { offset } = flipByteInPlace(CODEX_SAFETY_HOOK_PATH);
    utimesSync(
      CODEX_SAFETY_HOOK_PATH,
      installedBefore.atime,
      installedBefore.mtime,
    );
    const swapped = statSync(CODEX_SAFETY_HOOK_PATH);
    expect(swapped.size).toBe(installedBefore.size);
    expect(swapped.mtimeMs).toBe(installedBefore.mtimeMs);

    const result = await ensureCodexSafetyHook(defaultHome);
    expect(result.refusal).toBeUndefined();
    expect(result.hookIdentity).not.toBeNull();
    expectRepairedFromGolden(installedBefore.ino, offset);
    const goldenAfter = statSync(_test.goldenPath);
    expect(goldenAfter.ino).toBe(goldenBefore.ino);
    expect(goldenAfter.mtimeMs).toBe(goldenBefore.mtimeMs);
  });

  it("concurrent repairs in one process all keep the safety check", async () => {
    installGolden();
    const inoBefore = statSync(CODEX_SAFETY_HOOK_PATH).ino;
    const { offset } = flipByteInPlace(CODEX_SAFETY_HOOK_PATH);

    // Two callers are enough to collide on a shared temporary file.
    const results = await Promise.all(
      Array.from({ length: 2 }, () => ensureCodexSafetyHook(defaultHome)),
    );
    for (const result of results) {
      expect(result.refusal).toBeUndefined();
      expect(result.hookIdentity).not.toBeNull();
    }
    expectRepairedFromGolden(inoBefore, offset);
  }, 30_000);

  // Intel macOS gap (Nil, 2026-11-08; task 7cf318ac): the rebuild timed out at 5 s there.
  it.skipIf(INTEL_MAC)(
    "repairs a stale boot artifact by rebuilding it",
    async () => {
      replaceGolden("#!/bin/sh\nprintf '%s\\n' stale-source-stamp\n", 0o700);
      const staleSize = statSync(_test.goldenPath).size;
      _test.resetPreparation();
      await prepareCodexSafetyHookArtifact();
      expect(statSync(_test.goldenPath).size).not.toBe(staleSize);
    },
  );

  // A red run must not leave the golden missing for the cases after it.
  async function restoreGolden(): Promise<void> {
    if (existsSync(_test.goldenPath)) return;
    _test.resetPreparation();
    await prepareCodexSafetyHookArtifact();
  }

  // The golden artifact lives in STATE_ROOT, which an operator or a test
  // server can empty while the process runs (task 99e20870). A cached
  // preparation must not point at a file that is gone.
  // Intel macOS gap (Nil, 2026-11-08; task 99e20870): it rebuilds the golden
  // the same way as the stale-artifact case.
  it.skipIf(INTEL_MAC)(
    "re-prepares a deleted golden once for concurrent preflights and installs the hook from it",
    async () => {
      assertTestStatePath(_test.goldenPath);
      rmSync(_test.goldenPath);
      assertTestStatePath(CODEX_SAFETY_HOOK_PATH);
      rmSync(CODEX_SAFETY_HOOK_PATH);
      expect(existsSync(_test.goldenPath)).toBe(false);

      const errors = spyOn(console, "error");
      let results: Awaited<ReturnType<typeof ensureCodexSafetyHook>>[];
      // mockRestore also clears the recorded calls: copy them first.
      let errorCalls: unknown[][];
      try {
        results = await Promise.all(
          Array.from({ length: 2 }, () => ensureCodexSafetyHook(defaultHome)),
        );
      } finally {
        errorCalls = [...errors.mock.calls];
        errors.mockRestore();
      }
      try {
        for (const result of results)
          expect(result).toEqual({
            hookIdentity: {
              sourcePath: join(defaultHome, "hooks.json"),
              displayOrder: 2,
            },
          });
        expect(sha256(CODEX_SAFETY_HOOK_PATH)).toBe(sha256(_test.goldenPath));
        // One rebuild logs the golden path once; a rebuild per caller logs it
        // once per caller.
        const goldenLines = errorCalls.filter((args) =>
          String(args[0]).includes(_test.goldenPath),
        );
        expect(goldenLines).toHaveLength(1);
      } finally {
        await restoreGolden();
      }
    },
    30_000,
  );

  it("refuses on a changed golden artifact instead of preparing it again", async () => {
    // A missing hook takes the same repair path as a changed one.
    assertTestStatePath(CODEX_SAFETY_HOOK_PATH);
    rmSync(CODEX_SAFETY_HOOK_PATH, { force: true });
    assertTestStatePath(_test.goldenPath);
    const { offset, original } = flipByteInPlace(_test.goldenPath);
    const changed = statSync(_test.goldenPath);
    try {
      const result = await ensureCodexSafetyHook(defaultHome);
      expect(result.refusal).toBe(HOOK_SETUP_REFUSAL);
      expect(result.hookIdentity).toBeNull();
      // Nothing installed from the changed copy, and the copy is neither
      // rebuilt nor written.
      expect(existsSync(CODEX_SAFETY_HOOK_PATH)).toBe(false);
      const after = statSync(_test.goldenPath);
      expect(after.ino).toBe(changed.ino);
      expect(after.mtimeMs).toBe(changed.mtimeMs);
      expect(after.ctimeMs).toBe(changed.ctimeMs);
      expect(readByteAt(_test.goldenPath, offset)).toBe(original ^ 0xff);
    } finally {
      // A rebuilt golden is a new file: writing the old byte into it would
      // break it for the cases after this one.
      const now = statSync(_test.goldenPath, { throwIfNoEntry: false });
      if (now?.ino === changed.ino)
        writeByteAt(_test.goldenPath, offset, original);
    }
  });

  it("installs and trusts the same hook in a fresh per-user CODEX_HOME", () => {
    const override = join(STATE_ROOT, "users/test-user/codex-home");
    const result = configure(override);
    expect(result.hookIdentity?.sourcePath).toBe(join(override, "hooks.json"));
    const hooks = JSON.parse(
      readFileSync(join(override, "hooks.json"), "utf8"),
    );
    expect(hooks.hooks.PreToolUse).toHaveLength(1);
  });

  it("keeps a trusted user hook enabled when it is before an existing Isomux group", () => {
    const home = join(STATE_ROOT, "users/prepended-user/codex-home");
    mkdirSync(home, { recursive: true });
    const hooksPath = join(home, "hooks.json");
    const user = userEntry("/tmp/prepended-user-hook");
    const owned = {
      matcher: ".*",
      hooks: [{ type: "command", command: CODEX_SAFETY_HOOK_PATH }],
    };
    writeFileSync(
      hooksPath,
      `${JSON.stringify({ hooks: { PreToolUse: [user, owned] } }, null, 2)}\n`,
    );
    const userHash = "sha256:prepended-user-trusted-hash";
    const ownedHash = "sha256:old-isomux-trust-hash";
    const userKey = `${hooksPath}:pre_tool_use:0:0`;
    const ownedKey = `${hooksPath}:pre_tool_use:1:0`;
    const userBlock = [
      `[hooks.state.${JSON.stringify(userKey)}]`,
      "enabled = true",
      `trusted_hash = ${JSON.stringify(userHash)}`,
    ].join("\n");
    // The Isomux sentinel is deliberately detached. Ownership must come from
    // the live key -> current matcher -> command relationship, not the comment.
    writeFileSync(
      join(home, "config.toml"),
      [
        _test.trustSentinel,
        userBlock,
        `[hooks.state.${JSON.stringify(ownedKey)}]`,
        "enabled = true",
        `trusted_hash = ${JSON.stringify(ownedHash)}`,
        "",
      ].join("\n"),
    );

    const result = configure(home);
    expect(result).toEqual({
      hookIdentity: { sourcePath: hooksPath, displayOrder: 1 },
    });
    const configText = readFileSync(join(home, "config.toml"), "utf8");
    const config = Bun.TOML.parse(configText) as {
      hooks: {
        state: Record<string, { enabled: boolean; trusted_hash: string }>;
      };
    };
    expect(config.hooks.state[userKey]).toEqual({
      enabled: true,
      trusted_hash: userHash,
    });
    expect(config.hooks.state[ownedKey]).toEqual({
      enabled: true,
      trusted_hash: TRUSTED_HASH,
    });
    expect(
      configText.match(
        new RegExp(ownedKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"),
      ),
    ).toHaveLength(1);
  });

  it("converges live-shaped foreign Isomux matchers and trust without changing user hooks", () => {
    const home = join(STATE_ROOT, "users/live-shaped/codex-home");
    mkdirSync(home, { recursive: true });
    const hooksPath = join(home, "hooks.json");
    const user = userEntry("/tmp/user-hook-before-isomux");
    const foreignEntries = Array.from({ length: 11 }, (_, index) =>
      isomuxEntry(
        index === 0
          ? CODEX_SAFETY_HOOK_PATH
          : `/tmp/stale-state-${index}/bin/isomux-codex-safety-hook`,
      ),
    );
    writeFileSync(
      hooksPath,
      `${JSON.stringify(
        { hooks: { PreToolUse: [user, ...foreignEntries] } },
        null,
        2,
      )}\n`,
    );
    const userKey = `${hooksPath}:pre_tool_use:0:0`;
    const userBlock = [
      `[hooks.state.${JSON.stringify(userKey)}]`,
      "enabled = true",
      'trusted_hash = "sha256:user-live-shaped"',
    ].join("\n");
    const ownedBlocks = foreignEntries.map((_, offset) => {
      const index = offset + 1;
      const lines = [
        `[hooks.state.${JSON.stringify(`${hooksPath}:pre_tool_use:${index}:0`)}]`,
        "enabled = true",
        `trusted_hash = "sha256:stale-${index}"`,
      ];
      return offset < 6
        ? [_test.trustSentinel, ...lines].join("\n")
        : lines.join("\n");
    });
    writeFileSync(
      join(home, "config.toml"),
      [userBlock, ...ownedBlocks, ""].join("\n"),
    );

    expect(configure(home).hookIdentity).not.toBeNull();

    const hooks = JSON.parse(readFileSync(hooksPath, "utf8"));
    expect(hooks.hooks.PreToolUse).toEqual([
      user,
      isomuxEntry(CODEX_SAFETY_HOOK_PATH),
    ]);
    const configText = readFileSync(join(home, "config.toml"), "utf8");
    const config = Bun.TOML.parse(configText) as {
      hooks: {
        state: Record<string, { enabled: boolean; trusted_hash: string }>;
      };
    };
    expect(config.hooks.state[userKey]).toEqual({
      enabled: true,
      trusted_hash: "sha256:user-live-shaped",
    });
    expect(Object.keys(config.hooks.state)).toEqual([
      userKey,
      `${hooksPath}:pre_tool_use:1:0`,
    ]);
    expect(
      configText.match(/# isomux-managed-codex-safety-hook/g),
    ).toHaveLength(1);
  });

  it("renames every trust key when duplicate Isomux groups shift a user matcher", () => {
    const home = join(STATE_ROOT, "users/trailing-user/codex-home");
    mkdirSync(home, { recursive: true });
    const hooksPath = join(home, "hooks.json");
    const user = {
      matcher: "user-tool",
      hooks: [
        { type: "command", command: "/tmp/user-hook-after-isomux" },
        { type: "command", command: "/tmp/second-user-hook-after-isomux" },
      ],
    };
    const beforeUser = isomuxEntry(
      "/tmp/old-state/bin/isomux-codex-safety-hook",
    );
    const duplicateBeforeUser = isomuxEntry(
      "/tmp/second-state/bin/isomux-codex-safety-hook",
    );
    const removable = isomuxEntry(
      "/tmp/third-state/bin/isomux-codex-safety-hook",
    );
    writeFileSync(
      hooksPath,
      `${JSON.stringify(
        {
          hooks: {
            PreToolUse: [beforeUser, duplicateBeforeUser, user, removable],
          },
        },
        null,
        2,
      )}\n`,
    );
    const oldUserKey = `${hooksPath}:pre_tool_use:2:0`;
    const oldSecondUserKey = `${hooksPath}:pre_tool_use:2:1`;
    const userBody = [
      "enabled = true",
      'trusted_hash = "sha256:old-user"',
      "# keep-user-body-byte-identical",
    ].join("\n");
    const blocks = [0, 1, 3].map((index) =>
      [
        `[hooks.state.${JSON.stringify(`${hooksPath}:pre_tool_use:${index}:0`)}]`,
        "enabled = true",
        `trusted_hash = "sha256:old-${index}"`,
      ].join("\n"),
    );
    const staleRemovedSubIndex = `${hooksPath}:pre_tool_use:1:1`;
    blocks.splice(
      2,
      0,
      [
        `[hooks.state.${JSON.stringify(staleRemovedSubIndex)}]`,
        "enabled = true",
        'trusted_hash = "sha256:stale-removed-sub-index"',
      ].join("\n"),
    );
    blocks.splice(
      2,
      0,
      `[hooks.state.${JSON.stringify(oldUserKey)}]\n${userBody}`,
      [
        `[hooks.state.${JSON.stringify(oldSecondUserKey)}]`,
        "enabled = true",
        'trusted_hash = "sha256:old-second-user"',
      ].join("\n"),
    );
    writeFileSync(join(home, "config.toml"), `${blocks.join("\n")}\n`);

    expect(configure(home).hookIdentity).not.toBeNull();

    const hooks = JSON.parse(readFileSync(hooksPath, "utf8"));
    expect(hooks.hooks.PreToolUse).toEqual([
      isomuxEntry(CODEX_SAFETY_HOOK_PATH),
      user,
    ]);
    const configText = readFileSync(join(home, "config.toml"), "utf8");
    const config = Bun.TOML.parse(configText) as {
      hooks: {
        state: Record<string, { enabled: boolean; trusted_hash: string }>;
      };
    };
    const newUserKey = `${hooksPath}:pre_tool_use:1:0`;
    const newSecondUserKey = `${hooksPath}:pre_tool_use:1:1`;
    expect(config.hooks.state[newUserKey]).toEqual({
      enabled: true,
      trusted_hash: "sha256:old-user",
    });
    expect(config.hooks.state[newSecondUserKey]).toEqual({
      enabled: true,
      trusted_hash: "sha256:old-second-user",
    });
    expect(config.hooks.state[oldUserKey]).toBeUndefined();
    expect(config.hooks.state[oldSecondUserKey]).toBeUndefined();
    expect(config.hooks.state[`${hooksPath}:pre_tool_use:3:0`]).toBeUndefined();
    expect(Object.keys(config.hooks.state).sort()).toEqual(
      [`${hooksPath}:pre_tool_use:0:0`, newUserKey, newSecondUserKey].sort(),
    );
    expect(configText).toContain(
      `[hooks.state.${JSON.stringify(newUserKey)}]\n${userBody}`,
    );
  });

  it("the runner entry returns no identity when hooks.json cannot be merged, and does not decide the outcome", () => {
    const badHome = join(STATE_ROOT, "bad-codex-home");
    mkdirSync(badHome, { recursive: true });
    writeFileSync(join(badHome, "hooks.json"), "not json");
    const errors = spyOn(console, "error");
    let lines: string[];
    let result: ReturnType<typeof configure>;
    try {
      result = configure(badHome);
    } finally {
      lines = errors.mock.calls.map((call) => call.join(" "));
      errors.mockRestore();
    }
    expect(result).toEqual({ hookIdentity: null });
    // The merge runs in agent space and does not know the outcome: the
    // preflight that called it refuses on this reply (task 5beaa7a5). It
    // logs the failure only, neither the refusal nor a warning.
    expect(lines.length).toBeGreaterThan(0);
    expect(
      lines.filter(
        (line) =>
          line.includes(SAFETY_WARNING) || line.includes(HOOK_SETUP_REFUSAL),
      ).length,
    ).toBe(0);
  });

  // The office preflight decides the outcome (refuse), so it logs it, once,
  // and never says the call ran unchecked.
  it("refuses and logs the refusal once when the office preflight cannot merge hooks.json", async () => {
    const badHome = join(STATE_ROOT, "bad-codex-home-office");
    mkdirSync(badHome, { recursive: true });
    writeFileSync(join(badHome, "hooks.json"), "not json");
    const errors = spyOn(console, "error");
    let lines: string[];
    let result: Awaited<ReturnType<typeof ensureCodexSafetyHook>>;
    try {
      result = await ensureCodexSafetyHook(badHome);
    } finally {
      lines = errors.mock.calls.map((call) => call.join(" "));
      errors.mockRestore();
    }
    expect(result.refusal).toBe(HOOK_SETUP_REFUSAL);
    expect(result.hookIdentity).toBeNull();
    expect(
      lines.filter((line) => line.includes(HOOK_SETUP_REFUSAL)).length,
    ).toBe(1);
    expect(lines.filter((line) => line.includes(SAFETY_WARNING)).length).toBe(
      0,
    );
  });

  // Only the boot trust probe, the opt-in live probe and the live tests'
  // sign-in renew (no turn runs on it) may skip the preflight, by name: a
  // suffix rule would also exempt any future probe.
  it("keeps the test/probe preflight escape hatch out of production callers", () => {
    const root = resolve(import.meta.dir, "../..");
    const allowed = [
      "backends/codex/safety-hook-trust-probe.ts",
      "backends/codex/hook-live-probe.ts",
      "test-support/live-codex-signin.ts",
    ];
    const productionFiles = readdirSync(root, { recursive: true })
      .map(String)
      .filter((path) => path.endsWith(".ts") && !path.endsWith(".test.ts"));
    expect(productionFiles).toEqual(expect.arrayContaining(allowed));
    const setters = productionFiles.filter((relative) =>
      /skipSafetyPreflightForTestProbe\s*:\s*(?!false\b)/.test(
        readFileSync(resolve(root, relative), "utf8"),
      ),
    );
    expect(setters.sort()).toEqual([...allowed].sort());
  });
});

// Only the office server may write the hook, its golden copy or the artifact
// (task 43d82751). Any other process that starts Codex against the same state
// root compares only and refuses on a mismatch.
describe("Codex safety hook in a process other than the office server", () => {
  // Names, inodes, sizes and times of every file in both bin directories:
  // a rebuild, a repair, a leftover temporary file or any write or chmod
  // changes it. ctime cannot be set back from user space, so a write that
  // restores the mtime still shows.
  function binSnapshot(): string[] {
    const dirs = [
      ...new Set([dirname(_test.goldenPath), dirname(CODEX_SAFETY_HOOK_PATH)]),
    ];
    return dirs.flatMap((dir) =>
      readdirSync(dir)
        .sort()
        .map((name) => {
          const path = join(dir, name);
          const stat = statSync(path);
          return `${path} ${stat.ino} ${stat.size} ${stat.mtimeMs} ${stat.ctimeMs}`;
        }),
    );
  }

  // A script process never prepared: no cached artifact, not the writer.
  async function asOtherProcess<T>(run: () => Promise<T>): Promise<T> {
    _test.resetPreparation();
    _test.setHookWriter(false);
    try {
      expect(_test.isHookWriter()).toBe(false);
      return await run();
    } finally {
      _test.setHookWriter(true);
    }
  }

  function expectRefusal(result: { refusal?: string }): string {
    expect(typeof result.refusal).toBe("string");
    const refusal = result.refusal as string;
    expect(refusal.trim().length).toBeGreaterThan(0);
    expect(refusal).not.toContain("\n");
    return refusal;
  }

  async function withGoldenRestored(run: () => Promise<void>): Promise<void> {
    const golden = readFileSync(_test.goldenPath);
    const mode = statSync(_test.goldenPath).mode & 0o7777;
    try {
      await run();
    } finally {
      replaceGolden(golden, mode);
      _test.resetPreparation();
      await prepareCodexSafetyHookArtifact();
    }
  }

  function tamperInstalled(): { ino: number; offset: number } {
    installGolden();
    const ino = statSync(CODEX_SAFETY_HOOK_PATH).ino;
    return { ino, offset: flipByteInPlace(CODEX_SAFETY_HOOK_PATH).offset };
  }

  it("refuses on a changed installed hook and writes nothing", async () => {
    await withGoldenRestored(async () => {
      tamperInstalled();
      const before = binSnapshot();
      const result = await asOtherProcess(() =>
        ensureCodexSafetyHook(defaultHome),
      );
      expectRefusal(result);
      expect(binSnapshot()).toEqual(before);
    });
  }, 30_000);

  it("refuses on a golden copy built from another source and writes nothing", async () => {
    await withGoldenRestored(async () => {
      // The installed hook matches the golden copy, so only the golden
      // copy's source stamp can tell this checkout from the installed hook.
      replaceGolden("#!/bin/sh\nprintf '%s\\n' another-source-stamp\n", 0o700);
      installGolden();
      expect(sha256(CODEX_SAFETY_HOOK_PATH)).toBe(sha256(_test.goldenPath));
      const before = binSnapshot();
      const result = await asOtherProcess(() =>
        ensureCodexSafetyHook(defaultHome),
      );
      expectRefusal(result);
      expect(binSnapshot()).toEqual(before);
    });
  }, 30_000);

  it("starts Codex when the installed hook matches this checkout", async () => {
    await withGoldenRestored(async () => {
      installGolden();
      const before = binSnapshot();
      const result = await asOtherProcess(() =>
        ensureCodexSafetyHook(defaultHome),
      );
      expect(result.refusal).toBeUndefined();
      expect(result.hookIdentity?.sourcePath).toBe(
        join(defaultHome, "hooks.json"),
      );
      expect(binSnapshot()).toEqual(before);
    });
  }, 30_000);

  // Strict (task 00f25e1e): when this process cannot read the artifact it
  // refuses with the setup refusal, not the stale-hook one. The golden copy
  // is made execute-only: its stamp still runs, its hash read fails.
  it("refuses with the setup refusal when the artifact cannot be read", async () => {
    await withGoldenRestored(async () => {
      installGolden();
      const control = await asOtherProcess(() =>
        ensureCodexSafetyHook(defaultHome),
      );
      expect(control.refusal).toBeUndefined();
      expect(control.hookIdentity).not.toBeNull();
      chmodSync(_test.goldenPath, 0o100);
      const before = binSnapshot();
      const result = await asOtherProcess(() =>
        ensureCodexSafetyHook(defaultHome),
      );
      expect(result.refusal).toBe(HOOK_SETUP_REFUSAL);
      expect(result.hookIdentity).toBeNull();
      expect(binSnapshot()).toEqual(before);
    });
  }, 30_000);

  it("the office server still repairs a changed installed hook", async () => {
    const { ino, offset } = tamperInstalled();
    expect(_test.isHookWriter()).toBe(true);
    const result = await ensureCodexSafetyHook(defaultHome);
    expect(result.refusal).toBeUndefined();
    expect(result.refusal).toBeUndefined();
    expect(result.hookIdentity).not.toBeNull();
    expectRepairedFromGolden(ino, offset);
  }, 30_000);

  it("a refusal stops JsonRpcLiteClient.start() before Codex spawns", async () => {
    await withGoldenRestored(async () => {
      const dir = join(STATE_ROOT, "client-refusal");
      mkdirSync(dir, { recursive: true });
      const marker = join(dir, "spawned");
      rmSync(marker, { force: true });
      const bin = join(dir, "codex.sh");
      writeFileSync(bin, `#!/bin/sh\ntouch '${marker}'\nexec sleep 600\n`);
      chmodSync(bin, 0o755);
      tamperInstalled();
      await asOtherProcess(async () => {
        const refusal = expectRefusal(await ensureCodexSafetyHook(defaultHome));
        const client = new JsonRpcLiteClient({
          codexBin: bin,
          args: [],
          cwd: dir,
          env: { ...process.env, CODEX_HOME: defaultHome },
        });
        try {
          // Twice: a refused start must not leave the client half started.
          for (let attempt = 0; attempt < 2; attempt++) {
            const message = await client.start().then(
              () => "started",
              (err) => (err as Error).message,
            );
            expect(message).toBe(refusal);
          }
          expect(client.pid()).toBeUndefined();
          await Bun.sleep(100);
          expect(existsSync(marker)).toBe(false);
        } finally {
          await client.close();
        }
      });
    });
  }, 30_000);

  // A production caller of the preparation would make that process a writer.
  it("only the office server boot prepares the artifact", () => {
    const root = resolve(import.meta.dir, "../..");
    const callers = readdirSync(root, { recursive: true })
      .map(String)
      .filter((path) => path.endsWith(".ts") && !path.endsWith(".test.ts"))
      .filter((relative) =>
        /prepareCodexSafetyHookArtifact\s*\(/.test(
          readFileSync(resolve(root, relative), "utf8"),
        ),
      );
    expect(callers.sort()).toEqual(
      ["backends/codex/safety-hook-install.ts", "isomux-office.ts"].sort(),
    );
  });
});

// Every Codex start hashes the installed hook, a binary of about 100 MB. One
// hash used to run as a single block, and every request waited behind it
// (task d3131a4c).
describe("hashing a file", () => {
  // Four whole 1 MiB reads and a partial one.
  async function withFile(run: (path: string) => Promise<void>) {
    const dir = join(STATE_ROOT, "hash-file");
    assertTestStatePath(dir);
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "data.bin");
    const bytes = Buffer.alloc(4 * 1024 * 1024 + 4097);
    for (let i = 0; i < bytes.length; i++)
      bytes[i] = (i * 7 + (i >>> 13)) & 0xff;
    writeFileSync(path, bytes);
    try {
      await run(path);
    } finally {
      rmSync(path, { force: true });
    }
  }

  it("gives the hash of the whole file", async () => {
    await withFile(async (path) => {
      expect(await _test.sha256File(path)).toBe(sha256(path));
    });
  });

  it("lets the event loop run between the chunks it hashes", async () => {
    await withFile(async (path) => {
      const events: string[] = [];
      const proto = Bun.CryptoHasher.prototype;
      const update = proto.update;
      proto.update = function (
        this: Bun.CryptoHasher,
        ...args: Parameters<typeof update>
      ) {
        events.push("update");
        return update.apply(this, args);
      } as typeof update;
      let running = true;
      const turn = () => {
        if (!running) return;
        events.push("turn");
        setImmediate(turn);
      };
      setImmediate(turn);
      try {
        await _test.sha256File(path);
      } finally {
        running = false;
        proto.update = update;
      }

      // Loop turns between each two consecutive updates.
      const turnsBetween: number[] = [];
      let count: number | null = null;
      for (const event of events) {
        if (event === "turn") {
          if (count !== null) count++;
        } else {
          if (count !== null) turnsBetween.push(count);
          count = 0;
        }
      }
      expect(turnsBetween.length).toBeGreaterThanOrEqual(1);
      expect(turnsBetween).not.toContain(0);
    });
  });
});
