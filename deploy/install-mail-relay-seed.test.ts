// deploy/install.sh seed_mail_relay (task 3be8a01f part 6b): a new Hosted
// box's staged mail relay key goes into the office's mail settings.
//
// What this freezes:
//   - no staged key: nothing happens;
//   - a staged key replaces no file or a relay-mode file with {mode: relay,
//     key}, 0600, in a 0700 mail dir; an smtp file, a mode-less file (the
//     owner's own account) or a file that does not parse stays as it is;
//   - the staged file is deleted on every branch, a malformed key included;
//   - the settings file is read and written only as the service user (root
//     never opens a path in a home the service user owns), and a
//     symlinked settings.json is never written through;
//   - the key is in no argv and in no output; DRY_RUN changes nothing.
//
// The step is extracted from the installer, its absolute paths rewritten into
// a temp root; runuser is a stub that marks what it runs as the service
// user's. Zero LLM.

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  chmodSync,
  existsSync,
  readFileSync,
  statSync,
  symlinkSync,
  lstatSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { spawnSync } from "child_process";

const SRC = readFileSync(new URL("./install.sh", import.meta.url), "utf8");

/** The FIRST definition of a multi-line function, through its closing brace. */
function extract(fn: string): string {
  const start = SRC.search(new RegExp(`^${fn}\\(\\) \\{$`, "m"));
  expect(start).toBeGreaterThanOrEqual(0);
  const end = SRC.indexOf("\n}\n", start);
  expect(end).toBeGreaterThan(start);
  return SRC.slice(start, end + 3);
}

/** The installer's top-level `NAME=value` line (the first one in the file). */
function constant(name: string): string {
  const m = SRC.match(new RegExp(`^${name}=.*$`, "m"));
  expect(m).not.toBeNull();
  return m![0];
}

function localize(text: string, from: string, to: string): string {
  expect(text).toContain(from);
  return text.replaceAll(from, to);
}

let base: string;
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "isomux-mail-relay-seed-test-"));
});
afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

const KEY = "imr_" + "s".repeat(20) + "-_" + "4".repeat(21);
const OLD_KEY = "imr_" + "o".repeat(43);
const SMTP_FILE = JSON.stringify({
  mode: "smtp",
  host: "smtp.example.com",
  port: 465,
  tls: "implicit",
  user: "o@example.com",
  password: "pw-zq7",
  from: "o@example.com",
  preset: null,
});
const MODELESS_FILE = JSON.stringify({
  host: "smtp.example.com",
  port: 465,
  tls: "implicit",
  user: "o@example.com",
  password: "pw-zq7",
  from: "o@example.com",
  preset: null,
});

/** A PATH stub: appends `[svc=<0|1>] name argv` to $CALLS, then execs the
 * real command. svc=1 marks a call made under runuser (the service user). */
function stub(bin: string, name: string, real: string) {
  const p = join(bin, name);
  writeFileSync(
    p,
    // One line per call: a newline inside an argument is logged as a space.
    `#!/usr/bin/env bash\nprintf 'svc=%s ${name} %s\\n' "\${AS_SERVICE:-0}" "\${*//$'\\n'/ }" >> "$CALLS"\nexec ${real} "$@"\n`,
  );
  chmodSync(p, 0o755);
}

interface Case {
  dir: string;
  staged: string;
  home: string;
  mailDir: string;
  settings: string;
  out: string;
  code: number;
  calls: string[];
  reachedEnd: boolean;
}

function run(opts: {
  staged?: string | null;
  settings?: string | null;
  mailDirMode?: number;
  symlinkTo?: string;
  dryRun?: boolean;
}): Case {
  const dir = mkdtempSync(join(base, "case-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const callsFile = join(dir, "calls");
  writeFileSync(callsFile, "");
  const etc = join(dir, "etc", "isomux");
  mkdirSync(join(etc, "renewal"), { recursive: true, mode: 0o700 });
  const staged = join(etc, "renewal", "mail-relay.key");
  if (opts.staged !== null)
    writeFileSync(staged, `${opts.staged ?? KEY}\n`, { mode: 0o600 });
  const home = join(dir, "home", "isomux");
  const mailDir = join(home, ".isomux", "mail");
  const settings = join(mailDir, "settings.json");
  mkdirSync(join(home, ".isomux"), { recursive: true });
  if (opts.settings != null || opts.symlinkTo || opts.mailDirMode) {
    mkdirSync(mailDir, { mode: opts.mailDirMode ?? 0o700 });
    chmodSync(mailDir, opts.mailDirMode ?? 0o700);
  }
  if (opts.symlinkTo) symlinkSync(opts.symlinkTo, settings);
  else if (opts.settings != null)
    writeFileSync(settings, opts.settings, { mode: 0o600 });

  // runuser drops `-u <user> --` and runs the rest marked as the service
  // user's; every command that may touch the settings is recorded.
  const runuser = join(bin, "runuser");
  writeFileSync(
    runuser,
    `#!/usr/bin/env bash
printf 'svc=%s runuser %s\n' "\${AS_SERVICE:-0}" "\${*//$'\n'/ }" >> "$CALLS"
[[ $1 == -u ]] && shift 2
[[ $1 == -- ]] && shift
export AS_SERVICE=1
exec "$@"
`,
  );
  chmodSync(runuser, 0o755);
  for (const [name, real] of [
    ["jq", "/usr/bin/jq"],
    ["mv", "/usr/bin/mv"],
    ["mkdir", "/usr/bin/mkdir"],
    ["chmod", "/usr/bin/chmod"],
    ["cat", "/usr/bin/cat"],
    ["rm", "/usr/bin/rm"],
    ["mktemp", "/usr/bin/mktemp"],
    ["install", "/usr/bin/install"],
    ["cp", "/usr/bin/cp"],
    ["tee", "/usr/bin/tee"],
  ] as const)
    stub(bin, name, real);

  const fn = extract("seed_mail_relay");
  const constLine = localize(
    constant("MAIL_RELAY_STAGED_KEY"),
    "/etc/isomux",
    etc,
  );
  const script = `
set -Eeuo pipefail
trap 'echo "ERR-TRAP: $BASH_COMMAND" >&2' ERR
DRY_RUN="${opts.dryRun ? "1" : ""}"
SERVICE_USER=isomux
SERVICE_HOME="${home}"
step() { echo "step $1" >> "$CALLS"; }
log() { echo "LOG: $*"; }
die() { echo "die $*" >> "$CALLS"; exit 1; }
${extract("as_service_user")}
${constLine}
${fn}
seed_mail_relay
echo "REACHED-END"
`;
  const res = spawnSync("bash", ["-c", script], {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      CALLS: callsFile,
    },
    encoding: "utf8",
  });
  const out = `${res.stdout}${res.stderr}`;
  return {
    dir,
    staged,
    home,
    mailDir,
    settings,
    out,
    code: res.status ?? -1,
    calls: readFileSync(callsFile, "utf8").split("\n").filter(Boolean),
    reachedEnd: out.split("\n").includes("REACHED-END"),
  };
}

const read = (p: string) => JSON.parse(readFileSync(p, "utf8"));

/** No key in the output or any recorded argv. */
function keyNowhere(c: Case, key = KEY) {
  expect(c.out).not.toContain(key.slice(4));
  expect(c.calls.join("\n")).not.toContain(key.slice(4));
}

/** Every recorded call that names the settings file or the mail dir ran as
 * the service user. */
function settingsOnlyAsService(c: Case) {
  const touching = c.calls.filter(
    (l) =>
      !l.includes(" runuser ") &&
      (l.includes("settings.json") || l.includes("/.isomux/mail")),
  );
  expect(touching.filter((l) => !l.startsWith("svc=1 "))).toEqual([]);
}

describe("install.sh seed_mail_relay", () => {
  it("with no staged key it does nothing", () => {
    const c = run({ staged: null });
    expect(c.code).toBe(0);
    expect(c.reachedEnd).toBe(true);
    expect(existsSync(c.settings)).toBe(false);
    expect(c.calls.filter((l) => l.includes(" runuser "))).toEqual([]);
  });

  it("with no settings file it writes the relay file, 0600 in a 0700 dir, as the service user, and deletes the staged key", () => {
    const c = run({});
    expect(c.code).toBe(0);
    expect(c.reachedEnd).toBe(true);
    expect(read(c.settings)).toEqual({ mode: "relay", key: KEY });
    expect(statSync(c.settings).mode & 0o777).toBe(0o600);
    expect(statSync(c.mailDir).mode & 0o777).toBe(0o700);
    expect(existsSync(c.staged)).toBe(false);
    // The enabling condition of the next check: the write ran under runuser.
    expect(c.calls.some((l) => l.includes(" runuser "))).toBe(true);
    settingsOnlyAsService(c);
    keyNowhere(c);
  });

  it("replaces a relay-mode file, and tightens a 0755 mail dir", () => {
    const c = run({
      settings: JSON.stringify({ mode: "relay", key: OLD_KEY }),
      mailDirMode: 0o755,
    });
    expect(c.code).toBe(0);
    expect(read(c.settings)).toEqual({ mode: "relay", key: KEY });
    expect(statSync(c.settings).mode & 0o777).toBe(0o600);
    expect(statSync(c.mailDir).mode & 0o777).toBe(0o700);
    expect(existsSync(c.staged)).toBe(false);
    settingsOnlyAsService(c);
    keyNowhere(c);
  });

  for (const [name, content] of [
    ["an smtp file", SMTP_FILE],
    ["a file with no mode (an smtp account from before part 6)", MODELESS_FILE],
    ["a file that does not parse", "{nope"],
  ] as const)
    it(`keeps ${name} as it is, and deletes the staged key`, () => {
      const c = run({ settings: content });
      expect(c.code).toBe(0);
      expect(c.reachedEnd).toBe(true);
      expect(readFileSync(c.settings, "utf8")).toBe(content);
      expect(existsSync(c.staged)).toBe(false);
      settingsOnlyAsService(c);
      keyNowhere(c);
    });

  for (const [name, bad] of [
    ["too short", KEY.slice(0, 30)],
    ["the wrong prefix", KEY.replace("imr_", "imx_")],
    ["a space inside", `${KEY.slice(0, 10)} ${KEY.slice(11)}`],
    ["two lines", `${KEY}\n${KEY}`],
  ] as const)
    it(`a malformed key (${name}) writes nothing and is deleted`, () => {
      const c = run({ staged: bad });
      expect(c.code).toBe(0);
      expect(c.reachedEnd).toBe(true);
      expect(existsSync(c.settings)).toBe(false);
      expect(existsSync(c.staged)).toBe(false);
      keyNowhere(c, bad.split("\n")[0]);
    });

  it("a symlinked settings.json is never written through, and root never opens it", () => {
    const outside = join(
      base,
      `outside-${Math.random().toString(36).slice(2)}.json`,
    );
    const before = JSON.stringify({ mode: "relay", key: OLD_KEY });
    writeFileSync(outside, before, { mode: 0o644 });
    const c = run({ symlinkTo: outside });
    expect(c.code).toBe(0);
    expect(c.reachedEnd).toBe(true);
    expect(readFileSync(outside, "utf8")).toBe(before);
    expect(existsSync(c.staged)).toBe(false);
    // Either the link was replaced by the office's own file, or kept as is.
    const st = lstatSync(c.settings);
    if (!st.isSymbolicLink())
      expect(read(c.settings)).toEqual({ mode: "relay", key: KEY });
    settingsOnlyAsService(c);
    keyNowhere(c);
  });

  it("DRY_RUN writes nothing, keeps the staged key, and prints no key", () => {
    const c = run({ dryRun: true });
    expect(c.code).toBe(0);
    expect(c.reachedEnd).toBe(true);
    expect(existsSync(c.settings)).toBe(false);
    expect(existsSync(c.staged)).toBe(true);
    keyNowhere(c);
  });
});
