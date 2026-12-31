import { afterEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";

const SRC = readFileSync(
  new URL("./verify-hardening.sh", import.meta.url),
  "utf8",
);
const roots: string[] = [];

function fixture(options: {
  ufw?: string;
  sshd?: string;
  hardenExit?: number;
  mode?: string;
  /** No sshd run folder: nobody has connected over SSH since the boot. */
  noRunDir?: boolean;
}) {
  const root = mkdtempSync(join(tmpdir(), "isomux-verify-hardening-"));
  roots.push(root);
  const bin = join(root, "bin");
  mkdirSync(bin);
  // The copy under test, with sshd's run folder moved into the temp tree. A
  // folder that is already there has a mode of its own, to show it is kept.
  const runDir = join(root, "run-sshd");
  if (!options.noRunDir) {
    mkdirSync(runDir);
    chmodSync(runDir, 0o711);
  }
  const script = join(root, "verify-hardening.sh");
  const moved = SRC.replace("SSHD_RUN_DIR=/run/sshd", `SSHD_RUN_DIR=${runDir}`);
  expect(moved).toContain(`SSHD_RUN_DIR=${runDir}`);
  writeFileSync(script, moved);
  const calls = join(root, "calls");
  if (options.ufw !== undefined) {
    writeFileSync(
      join(bin, "ufw"),
      `#!/usr/bin/env bash
printf 'ufw %s\n' "$*" >> "$CALLS"
[[ $* == 'status verbose' ]] || exit 91
cat "$UFW_OUTPUT"
`,
    );
    chmodSync(join(bin, "ufw"), 0o755);
    writeFileSync(join(root, "ufw-output"), options.ufw);
  }
  if (options.sshd !== undefined) {
    writeFileSync(
      join(bin, "sshd"),
      `#!/usr/bin/env bash
printf 'sshd %s\n' "$*" >> "$CALLS"
[[ $* == '-T' ]] || exit 92
# As the real one does, before it reads any configuration.
[[ -d $RUN_DIR ]] || { echo "Missing privilege separation directory: $RUN_DIR" >&2; exit 255; }
cat "$SSHD_OUTPUT"
`,
    );
    chmodSync(join(bin, "sshd"), 0o755);
    writeFileSync(join(root, "sshd-output"), options.sshd);
  }
  const harden = join(root, "harden");
  writeFileSync(
    harden,
    `#!/usr/bin/env bash
printf 'harden %s\n' "$*" >> "$CALLS"
[[ $* == '--check' ]] || exit 93
exit ${options.hardenExit ?? 0}
`,
  );
  chmodSync(harden, 0o755);
  // A tight umask: the mode of a folder the script makes must not follow it.
  const result = Bun.spawnSync(
    [
      "bash",
      "-c",
      'umask 077; exec bash "$@"',
      "_",
      script,
      options.mode ?? "--check",
    ],
    {
      env: {
        ...process.env,
        PATH: `${bin}:/usr/bin:/bin`,
        CALLS: calls,
        RUN_DIR: runDir,
        UFW_OUTPUT: join(root, "ufw-output"),
        SSHD_OUTPUT: join(root, "sshd-output"),
        HARDEN_TOOL: harden,
      },
    },
  );
  return {
    code: result.exitCode,
    out: `${result.stdout.toString()}${result.stderr.toString()}`,
    calls: existsSync(calls) ? readFileSync(calls, "utf8") : "",
    runDirMode: existsSync(runDir)
      ? (statSync(runDir).mode & 0o7777).toString(8)
      : null,
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const GOOD_UFW = `Status: active
Logging: on (low)
Default: deny (incoming), allow (outgoing), disabled (routed)

To                         Action      From
--                         ------      ----
80/tcp                     ALLOW IN    Anywhere
443/tcp                    ALLOW IN    Anywhere
2222/tcp                   ALLOW IN    Anywhere
`;

describe("isomux-verify-hardening", () => {
  it("is quiet and not applicable when ufw is absent", () => {
    const result = fixture({ sshd: "port 2222\n", noRunDir: true });
    expect(result.code).toBe(10);
    expect(result.out).toBe("");
    expect(result.calls).toBe("");
    expect(result.runDirMode).toBeNull();
  });

  it("checks the live sshd port and delegates the SSH boundary", () => {
    const result = fixture({ ufw: GOOD_UFW, sshd: "port 2222\n" });
    expect(result.code).toBe(0);
    expect(result.calls).toContain("ufw status verbose");
    expect(result.calls).toContain("sshd -T");
    expect(result.calls).toContain("harden --check");
    expect(result.runDirMode).toBe("711");
  });

  // Ubuntu 24.04 starts sshd at the first connection, and systemd makes the
  // run folder then. Before that, sshd reports nothing (task 76b00158).
  it.each(["--check", "--check-firewall"])(
    "%s passes when nobody has connected over SSH since the boot",
    (mode) => {
      const result = fixture({
        ufw: GOOD_UFW,
        sshd: "port 2222\n",
        noRunDir: true,
        mode,
      });
      expect({ code: result.code, out: result.out }).toEqual({
        code: 0,
        out: expect.stringContaining("passed"),
      });
      // What systemd gives it (RuntimeDirectoryMode of ssh.service).
      expect(result.runDirMode).toBe("755");
    },
  );

  it("makes no sshd run folder on a box with no sshd", () => {
    const result = fixture({ ufw: GOOD_UFW, noRunDir: true });
    expect(result.code).toBe(0);
    expect(result.runDirMode).toBeNull();
  });

  it("reports an inactive firewall without changing it", () => {
    const result = fixture({
      ufw: GOOD_UFW.replace("Status: active", "Status: inactive"),
      sshd: "port 2222\n",
    });
    expect(result.code).toBe(1);
    expect(result.out).toContain("ufw is not active");
    expect(result.calls.split("\n").filter(Boolean)).toEqual([
      "ufw status verbose",
      "sshd -T",
      "harden --check",
    ]);
  });

  it("reports wrong defaults and missing required ports", () => {
    const result = fixture({
      ufw: GOOD_UFW.replace("deny (incoming)", "allow (incoming)").replace(
        "443/tcp                    ALLOW IN    Anywhere\n",
        "",
      ),
      sshd: "port 2022\n",
    });
    expect(result.code).toBe(1);
    expect(result.out).toContain("defaults are not deny incoming");
    expect(result.out).toContain("TCP port 443 is not allowed");
    expect(result.out).toContain("TCP port 2022 is not allowed");
  });

  it("reports a failed SSH boundary after the firewall passes", () => {
    const result = fixture({
      ufw: GOOD_UFW,
      sshd: "port 2222\n",
      hardenExit: 1,
    });
    expect(result.code).toBe(1);
    expect(result.calls).toContain("harden --check");
  });

  it("reports an SSH boundary it could not tell as not known", () => {
    const result = fixture({
      ufw: GOOD_UFW,
      sshd: "port 2222\n",
      hardenExit: 2,
    });
    expect(result.code).toBe(2);
  });

  // The installer runs this mode at its firewall step, before the service
  // account the SSH check needs exists.
  it.each([
    [GOOD_UFW, 0],
    [GOOD_UFW.replace("Status: active", "Status: inactive"), 1],
  ])(
    "checks only the firewall with --check-firewall (exit %#)",
    (ufw, code) => {
      const result = fixture({
        ufw,
        sshd: "port 2222\n",
        hardenExit: 1,
        mode: "--check-firewall",
      });
      expect(result.code).toBe(code);
      expect(result.calls).toContain("ufw status verbose");
      expect(result.calls).not.toContain("harden");
    },
  );
});
