import { afterEach, describe, expect, it } from "bun:test";
import {
  accessSync,
  constants,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";

const INSTALL_SH = new URL("./install.sh", import.meta.url).pathname;
const roots: string[] = [];

function produce(target = "v2026.9.3", failMove = false) {
  const root = mkdtempSync(join(tmpdir(), "isomux-update-outcome-"));
  roots.push(root);
  const privateDir = join(root, "private");
  const publicDir = join(root, "public");
  mkdirSync(privateDir, { mode: 0o700 });
  writeFileSync(
    join(privateDir, "status.json"),
    JSON.stringify({ target, message: 'root-only "detail"' }),
  );
  const artifact = join(publicDir, "outcome.json");
  const bin = join(root, "bin");
  mkdirSync(bin);
  if (failMove) {
    writeFileSync(join(bin, "mv"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  }
  // The updater runs as root with whatever umask it inherited. A strict one
  // here means the modes below can only come from the producer itself.
  const script = `
umask 077
eval "$(sed -n '/^write_update_outcome()/,/^}/p' "$INSTALL_SH")"
UPDATE_STATE_DIR="$PRIVATE_DIR"
UPDATE_OUTCOME_FILE="$ARTIFACT"
UPDATE_OUTCOME_MESSAGES=("Restored installer-managed firewall rule: 443/tcp." "Installer-managed hardening verification failed.")
log() { echo "LOG: $*"; }
write_update_outcome
`;
  const result = Bun.spawnSync(["bash", "-c", script], {
    env: {
      ...process.env,
      PATH: failMove ? `${bin}:${process.env.PATH}` : process.env.PATH,
      INSTALL_SH,
      PRIVATE_DIR: privateDir,
      ARTIFACT: artifact,
    },
  });
  return {
    artifact,
    privateDir,
    publicDir,
    code: result.exitCode,
    out: `${result.stdout}${result.stderr}`,
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

describe("deps-only update outcome producer", () => {
  it("writes target identity, UTC time, and sanitized fixed messages", () => {
    const result = produce();
    expect(result.code).toBe(0);
    const parsed = JSON.parse(readFileSync(result.artifact, "utf8"));
    expect(parsed.target).toBe("v2026.9.3");
    expect(parsed.at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(parsed.messages).toEqual([
      "Restored installer-managed firewall rule: 443/tcp.",
      "Installer-managed hardening verification failed.",
    ]);
    expect(readFileSync(result.artifact, "utf8")).not.toContain("root-only");
  });

  it("is traversable and readable by this non-root test process", () => {
    expect(process.getuid?.()).not.toBe(0);
    const result = produce();
    expect(statSync(result.publicDir).mode & 0o777).toBe(0o755);
    expect(statSync(result.artifact).mode & 0o777).toBe(0o644);
    accessSync(result.artifact, constants.R_OK);
  });

  it("publishes by rename and leaves no staged file", () => {
    const result = produce();
    expect(result.code).toBe(0);
    expect(readdirSync(result.publicDir)).toEqual(["outcome.json"]);
  });

  it("does not publish when the updater target cannot be identified", () => {
    const result = produce("main");
    expect(result.code).toBe(0);
    expect(() => readFileSync(result.artifact)).toThrow();
    expect(result.out).toMatch(/^LOG: warning: /m);
  });

  it("keeps the update successful when atomic publication fails", () => {
    const result = produce("v2026.9.3", true);
    expect(result.code).toBe(0);
    expect(() => readFileSync(result.artifact)).toThrow();
    expect(readdirSync(result.publicDir)).toEqual([]);
    expect(result.out).toMatch(/^LOG: warning: /m);
  });
});

// A note about an action the sync took (a firewall rule it restored) must
// reach the office even when the sync dies right after it, and must survive
// a retry for the same release, where the rule is already back (task
// 6c29eab5, finding F7 of formal/update). The whole installer is loaded minus
// its final `main "$@"`, so outcome_add, outcome_note, write_update_outcome
// and restore_recorded_firewall_rules are the real ones.
const DEFINITIONS = (() => {
  const source = readFileSync(INSTALL_SH, "utf8");
  return source.slice(0, source.lastIndexOf('\nmain "$@"'));
})();
const RULE = "2222/tcp";
const RULES_OPEN = `Status: active
Default: deny (incoming), allow (outgoing), disabled (routed)
80/tcp ALLOW IN Anywhere
443/tcp ALLOW IN Anywhere
`;

function office() {
  const root = mkdtempSync(join(tmpdir(), "isomux-update-outcome-"));
  roots.push(root);
  mkdirSync(join(root, "private"), { mode: 0o700 });
  mkdirSync(join(root, "bin"));
  writeFileSync(
    join(root, "bin", "ufw"),
    `#!/usr/bin/env bash
if [[ $* == 'status verbose' ]]; then cat "$ROOT/ufw-status"; fi
`,
    { mode: 0o755 },
  );
  writeFileSync(join(root, "firewall-ports"), `kind=install\n${RULE}\n`);
  return root;
}

// One sync of the release `target`. ruleMissing: ufw lacks the recorded rule,
// so the sync restores it. conditions: outcome_add lines after the firewall
// step. end: "write" runs the end-of-sync write, "kill" dies before it.
function sync(
  root: string,
  opts: {
    target: string;
    ruleMissing: boolean;
    conditions?: string[];
    end: "write" | "kill";
    depsOnly?: boolean;
  },
) {
  writeFileSync(
    join(root, "private", "status.json"),
    JSON.stringify({ target: opts.target }),
  );
  writeFileSync(
    join(root, "ufw-status"),
    opts.ruleMissing ? RULES_OPEN : `${RULES_OPEN}${RULE} ALLOW IN Anywhere\n`,
  );
  const conditions = (opts.conditions ?? [])
    .map((c) => `outcome_add ${JSON.stringify(c)}`)
    .join("\n");
  const script = `${DEFINITIONS}
trap - ERR
DRY_RUN=""
ISOMUX_DEPS_ONLY=${opts.depsOnly === false ? '""' : "1"}
UPDATE_STATE_DIR="$ROOT/private"
UPDATE_OUTCOME_FILE="$ROOT/public/outcome.json"
FIREWALL_PORTS_FILE="$ROOT/firewall-ports"
log() { echo "LOG: $*"; }
restore_recorded_firewall_rules
${conditions}
${opts.end === "write" ? "write_update_outcome" : "kill -KILL $$"}
`;
  writeFileSync(join(root, "run.sh"), script);
  const result = Bun.spawnSync(["bash", join(root, "run.sh")], {
    env: {
      ...process.env,
      PATH: `${join(root, "bin")}:${process.env.PATH}`,
      ROOT: root,
      TMPDIR: root,
    },
  });
  return { code: result.exitCode, out: `${result.stdout}${result.stderr}` };
}

function outcome(root: string): { target: string; messages: string[] } | null {
  const path = join(root, "public", "outcome.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
}

const ruleNotes = (messages: string[]) =>
  messages.filter((m) => m.includes(RULE));

describe("deps-only update outcome: the note of a restored firewall rule", () => {
  it("is on disk as soon as the rule is restored, before the sync ends", () => {
    const root = office();
    sync(root, { target: "v2026.9.3", ruleMissing: true, end: "kill" });
    const o = outcome(root);
    expect(o?.target).toBe("v2026.9.3");
    expect(ruleNotes(o?.messages ?? []).length).toBe(1);
  });

  it("stays through retries for the same release, while earlier conditions go", () => {
    const root = office();
    sync(root, {
      target: "v2026.9.3",
      ruleMissing: true,
      conditions: ["First run condition."],
      end: "write",
    });
    const first = outcome(root)!.messages;
    const notes = ruleNotes(first);
    expect(notes.length).toBe(1);
    expect(first).toContain("First run condition.");
    // The rule is back now; the retry has a condition of its own.
    sync(root, {
      target: "v2026.9.3",
      ruleMissing: false,
      conditions: ["Retry condition."],
      end: "write",
    });
    expect(outcome(root)!.messages).toEqual([...notes, "Retry condition."]);
    // And one more retry with nothing to say.
    sync(root, { target: "v2026.9.3", ruleMissing: false, end: "write" });
    expect(outcome(root)!.messages).toEqual(notes);
  });

  it("is not repeated when a retry restores the same rule again", () => {
    const root = office();
    sync(root, { target: "v2026.9.3", ruleMissing: true, end: "write" });
    const notes = ruleNotes(outcome(root)!.messages);
    sync(root, { target: "v2026.9.3", ruleMissing: true, end: "write" });
    expect(outcome(root)!.messages).toEqual(notes);
  });

  it("is dropped by a sync for another release", () => {
    const root = office();
    sync(root, { target: "v2026.9.3", ruleMissing: true, end: "write" });
    sync(root, {
      target: "v2026.9.4",
      ruleMissing: false,
      conditions: ["Next release condition."],
      end: "write",
    });
    expect(outcome(root)).toMatchObject({
      target: "v2026.9.4",
      messages: ["Next release condition."],
    });
  });

  it("replaces an outcome file it cannot read", () => {
    for (const earlier of [
      "{",
      JSON.stringify({ target: "v2026.9.3", messages: 5, kept: "x" }),
      JSON.stringify(["v2026.9.3"]),
    ]) {
      const root = office();
      mkdirSync(join(root, "public"));
      writeFileSync(join(root, "public", "outcome.json"), earlier);
      const r = sync(root, {
        target: "v2026.9.3",
        ruleMissing: false,
        conditions: ["Retry condition."],
        end: "write",
      });
      expect(r.code).toBe(0);
      expect(outcome(root)).toMatchObject({
        target: "v2026.9.3",
        messages: ["Retry condition."],
      });
    }
  });

  it("is not written by a full install", () => {
    const root = office();
    sync(root, {
      target: "v2026.9.3",
      ruleMissing: true,
      end: "kill",
      depsOnly: false,
    });
    expect(outcome(root)).toBe(null);
  });
});
