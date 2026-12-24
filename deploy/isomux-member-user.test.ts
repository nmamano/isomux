// The root command isomux-member-user (deploy/isomux-member-user.sh,
// internal-docs/member-os-user-design.md 2.2-2.3; slice 1b-ii-a of task
// b94dfd25), run as a test user with every external command a PATH shim that
// logs its argv. The office is a curl shim that answers each admin.sock verb
// from a table. The properties: an owner, an isolated member and an existing
// OS user are refused before any change; a failure at any step after the
// first change undoes every change made so far, whatever the failing step
// (a refusal, a crash of the office, a failed start of the unit); disable
// deletes only a user that this command made, and asks the office before it
// stops anything; the command is installed root-owned by install.sh with the
// unit it starts.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { spawnSync } from "child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";

const REPO = join(import.meta.dir, "..");
const COMMAND = join(REPO, "deploy", "isomux-member-user.sh");
const UNIT_FILE = join(REPO, "deploy", "isomux-member-runner@.service");
const USER_ID = "u-0123456789ab";
const OS_USER = "isomux-alice";
const UNIT = `isomux-member-runner@${OS_USER}.service`;

let root: string;
// The user the id, sudo and getent shims answer for (OS_USER, or the
// existing user of the task e15a82e7 cases).
let shimOsUser = OS_USER;

// One shim per external command. Each logs "name argv..." to $T/log, and
// fails when $T/fail/<name> exists (its content, when there is one, must
// appear in the argv).
const SHIMS: Record<string, string> = {
  id: `
if [[ $# == 1 && $1 == -u ]]; then [[ -e $T/not-root ]] && echo 1000 || echo 0; exit 0; fi
# Task e15a82e7: a user with a passwd line in $T/passwd/<name>.
if [[ ($1 == -u || $1 == -g) && -n \${2:-} && -e $T/passwd/$2 ]]; then
  [[ $1 == -u ]] && cut -d: -f3 "$T/passwd/$2" || cut -d: -f4 "$T/passwd/$2"; exit 0
fi
case "$1 $2" in
  "-u office") echo 1000 ;;
  "-u $OS_USER") [[ -e $T/users/$OS_USER ]] && echo 2001 || exit 1 ;;
  "-g $OS_USER") echo 3001 ;;
  "-Gn $OS_USER") cat "$T/groups" 2>/dev/null || echo "$OS_USER" ;;
  *) exit 1 ;;
esac`,
  getent: `
# Task 41ecf13c: a group by gid or name. $T/group/<gid> holds its line (an
# empty file: no such group); else the private group of the passwd user
# whose uid is the gid, or of a user this command made (gid 3001).
if [[ $1 == group ]]; then
  [[ -n \${2:-} ]] || exit 2
  for f in "$T"/group/*; do
    [[ -e $f ]] || continue
    if [[ \${f##*/} == "$2" ]] || { [[ -s $f ]] && [[ $(cut -d: -f1 "$f") == "$2" ]]; }; then
      [[ -s $f ]] || exit 2
      cat "$f"; exit 0
    fi
  done
  for f in "$T"/passwd/*; do
    [[ -e $f ]] || continue
    IFS=: read -r n _ u _ <"$f"
    [[ $u == "$2" || $n == "$2" ]] && { echo "$n:x:$u:"; exit 0; }
  done
  [[ ($2 == 3001 || $2 == "$OS_USER") && -e $T/users/$OS_USER ]] && { echo "$OS_USER:x:3001:"; exit 0; }
  exit 2
fi
[[ $1 == passwd ]] || exit 2
# Task 41ecf13c: with no name, every user: root, the passwd lines, the users
# this command made.
if [[ -z \${2:-} ]]; then
  echo "root:x:0:0:root:/root:/bin/bash"
  for f in "$T"/passwd/*; do [[ -e $f ]] && cat "$f"; done
  for f in "$T"/users/*; do
    [[ -e $f && ! -e $T/passwd/\${f##*/} ]] && echo "\${f##*/}:x:2001:3001::$T/home/\${f##*/}:/bin/bash"
  done
  exit 0
fi
# Task e15a82e7: a user with a passwd line in $T/passwd/<name>.
[[ -e $T/passwd/$2 ]] && { cat "$T/passwd/$2"; exit 0; }
[[ -e $T/users/$2 ]] || exit 2
echo "$2:x:2001:3001::$T/home/$2:/bin/bash"`,
  useradd: `
name=\${@: -1}
mkdir -p "$T/users" "$T/home/$name"; touch "$T/users/$name"`,
  userdel: `
name=\${@: -1}
rm -rf "$T/users/$name" "$T/home/$name"`,
  usermod: `:`,
  install: `
# install -d [-o x] [-g y] [-m mode] path: a folder, the owner ignored.
mode=755
while [[ $# -gt 1 ]]; do case $1 in -m) mode=$2; shift 2 ;; -o|-g) shift 2 ;; -d) shift ;; *) shift ;; esac; done
mkdir -p "$1" && chmod "$mode" "$1"`,
  stat: `
# The share root is root's (a test user cannot make that).
path=\${@: -1}
# Task e15a82e7: $T/stat-owner lines "<path> <uid>" fake the owner (%u) of
# a path (a test user cannot chown).
owner=
[[ -e $T/stat-owner ]] && owner=$(awk -v p="\${path%/}" '$1 == p {print $2}' "$T/stat-owner")
if [[ $path == "$SHARE_ROOT" ]]; then printf '0 %s\\n' "$(command -p stat -c %a "$path")"
elif [[ -n $owner ]]; then
  args=("$@")
  for i in "\${!args[@]}"; do
    case \${args[i]} in
      -c|--format|--printf) args[i+1]=\${args[i+1]//%u/$owner} ;;
      -c*|--format=*|--printf=*) args[i]=\${args[i]//%u/$owner} ;;
    esac
  done
  command -p stat "\${args[@]}"
else command -p stat "$@"; fi`,
  loginctl: `:`,
  systemctl: `:`,
  pkill: `:`,
  // Task 41ecf13c: logged only; a test never signals a process.
  setpriv: `:`,
  pgrep: `exit 1`,
  crontab: `:`,
  // $T/atq: the queue's lines (the user is the last field).
  atq: `[[ -e $T/atq ]] && cat "$T/atq"; exit 0`,
  atrm: `:`,
  sudo: `echo "User $OS_USER is not allowed to run sudo on box."`,
  groupadd: `:`,
  groupdel: `:`,
  // Slice 5c-2: the go-on loop waits between its calls; the log counts them.
  sleep: `:`,
  // The container's helper (python3 -I <helper> <verb> ...): next-id prints
  // $T/next-id, or 1005.
  python3: `
[[ $3 == next-id ]] && { cat "$T/next-id" 2>/dev/null || echo 1005; }
# Task 12c796b2: made-id prints the id in the mark ($T/made-id, else the
# member of these tests).
if [[ $3 == made-id ]]; then [[ -e $T/made-id ]] && cat "$T/made-id" || echo u-0123456789ab; fi
# Task 7db754d2: ran-on answers whether the member is a line of $T/ran-on.
if [[ $3 == ran-on ]]; then [[ -e $T/ran-on ]] && grep -qxF -- "$5" "$T/ran-on"; exit; fi
exit 0`,
  // The office: the answer to each verb is $T/answers/<verb> (body, then a
  // line with the status); a verb with no file answers 500.
  curl: `
url=\${@: -1}; verb=\${url##*/}
body=; prev=
for a in "$@"; do [[ $prev == --data ]] && body=$a; prev=$a; done
printf '%s\\n' "$body" > "$T/sent-$verb"
# $T/signal: the owner stops the command (that signal to it) during go-on.
if [[ $verb == go-on && -e $T/signal ]]; then
  p=$PPID
  until tr '\\0' ' ' <"/proc/$p/cmdline" | grep -q isomux-member-user.sh; do
    p=$(awk '{print $4}' "/proc/$p/stat"); ((p > 1)) || exit 9
  done
  kill -"$(cat "$T/signal")" "$p"; exit 7
fi
f=$T/answers/$verb
# Slice 5c-2: $T/answers/<verb>.<n> answers the n-th call of the verb (the
# last one repeats).
n=$(( $(cat "$T/count-$verb" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$T/count-$verb"
if [[ -e $f.1 ]]; then
  while (( n > 1 )) && [[ ! -e $f.$n ]]; do n=$((n - 1)); done
  f=$f.$n
fi
[[ -e $f ]] || { echo "curl: (7) connection refused" >&2; exit 7; }
cat "$f"`,
};

function answer(verb: string, status: number, body: object): void {
  mkdirSync(join(root, "answers"), { recursive: true });
  writeFileSync(
    join(root, "answers", verb),
    `${JSON.stringify(body)}\n${status}`,
  );
}

function fail(name: string, match = ""): void {
  mkdirSync(join(root, "fail"), { recursive: true });
  writeFileSync(join(root, "fail", name), match);
}

beforeEach(() => {
  shimOsUser = OS_USER;
  root = mkdtempSync(join(tmpdir(), "member-user-cmd-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  for (const [name, body] of Object.entries(SHIMS)) {
    const path = join(bin, name);
    writeFileSync(
      path,
      `#!/usr/bin/env bash
printf '%s' "${name}" >> "$T/log"; printf ' %q' "$@" >> "$T/log"; echo >> "$T/log"
if [[ -e $T/fail/${name} ]]; then m=$(cat "$T/fail/${name}"); [[ -z $m || " $* " == *"$m"* ]] && exit 1; fi
# $T/term-on/<name>: this call (its argv holds the content) sends TERM to
# the command, as a restart or a second Ctrl-C does.
if [[ -e $T/term-on/${name} ]] && [[ " $* " == *"$(cat "$T/term-on/${name}")"* ]]; then
  p=$PPID
  until tr '\\0' ' ' <"/proc/$p/cmdline" | grep -q isomux-member-user.sh; do
    p=$(awk '{print $4}' "/proc/$p/stat"); ((p > 1)) || exit 9
  done
  kill -TERM "$p"
fi
${body}
`,
    );
    chmodSync(path, 0o755);
  }
  for (const dir of ["state", "systemd", "etc"]) mkdirSync(join(root, dir));
  // admin.sock: a real socket file (the command checks -S).
  spawnSync("python3", [
    "-I",
    "-c",
    "import socket,sys; socket.socket(socket.AF_UNIX).bind(sys.argv[1])",
    join(root, "state", "admin.sock"),
  ]);
  writeFileSync(
    join(root, "update.conf"),
    `SERVICE_USER=office\nSTATE_ROOT=${root}/state\nSERVICE_KIND=system\nDEPLOYMENT_KIND=git\n`,
  );
  answer("info", 200, {
    ok: true,
    userId: USER_ID,
    name: "Alice",
    role: "member",
    userName: OS_USER,
    osUser: null,
    state: "none",
  });
  answer("prepare", 200, { ok: true, hash: "a".repeat(64) });
  answer("go-on", 200, { ok: true, ready: true });
  answer("disable", 200, { ok: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function run(...args: string[]) {
  const result = spawnSync("bash", [COMMAND, ...args], {
    encoding: "utf8",
    timeout: 20_000,
    env: {
      PATH: `${root}/bin:/usr/bin:/bin`,
      T: root,
      OS_USER: shimOsUser,
      SHARE_ROOT: `${root}/share`,
      ISOMUX_MEMBER_USER_CONF: join(root, "update.conf"),
      ISOMUX_MEMBER_USER_SHARE_ROOT: join(root, "share"),
      ISOMUX_MEMBER_USER_ETC: join(root, "etc"),
      ISOMUX_MEMBER_USER_SYSTEMD_DIR: join(root, "systemd"),
      ISOMUX_MEMBER_USER_HELPER: "/helper",
      // Slice 5c-2: useradd's defaults, where its home base is read.
      ISOMUX_MEMBER_USER_USERADD_DEFAULTS: join(root, "useradd-defaults"),
      // Task e15a82e7: the uid range of login users, and the linger marks
      // (a file per user that lingers).
      ISOMUX_MEMBER_USER_LOGIN_DEFS: join(root, "login.defs"),
      ISOMUX_MEMBER_USER_LINGER_DIR: join(root, "linger"),
    },
  });
  return { code: result.status, stderr: result.stderr, stdout: result.stdout };
}

// The logged calls, one string each.
const log = (): string[] =>
  existsSync(join(root, "log"))
    ? readFileSync(join(root, "log"), "utf8").split("\n").filter(Boolean)
    : [];
const called = (prefix: string) =>
  log().some((line) => line.startsWith(prefix));
const at = (prefix: string) =>
  log().findIndex((line) => line.startsWith(prefix));
const sent = (verb: string) =>
  existsSync(join(root, `sent-${verb}`))
    ? JSON.parse(readFileSync(join(root, `sent-${verb}`), "utf8"))
    : null;
const share = () => join(root, "share", OS_USER);
const etc = (name: string) => join(root, "etc", name);

// Task 41ecf13c: a logged call that ends every process of the uid at once,
// from a process of that uid: setpriv with the real and effective uid both
// set (--reuid; with --euid alone the real uid stays root's, and kill -1
// reaches root's processes), then kill with SIGKILL and -1. Only the form
// that procps runs (task 993e357e): it answers `-s KILL -- -1` with its
// usage text and signals nothing.
function isKillAllAs(line: string, uid: number): boolean {
  const argv = line.split(" ");
  const k = argv.indexOf("kill");
  if (argv[0] !== "setpriv" || k < 0) return false;
  const opts = argv.slice(1, k).join(" ");
  return (
    new RegExp(`(^| )--reuid(=| )${uid}( |$)`).test(opts) &&
    !/--(ruid|euid)\b/.test(opts) &&
    /^-(KILL|SIGKILL|9) -- -1$/.test(argv.slice(k + 1).join(" "))
  );
}
const killAllAt = (uid: number) =>
  log().findIndex((line) => isKillAllAs(line, uid));

// The steps, by their index in the log, ran in the order given; a missing
// step is named.
function expectOrder(steps: [string, number][]): void {
  expect(steps.filter(([, i]) => i < 0).map(([step]) => step)).toEqual([]);
  expect([...steps].sort((a, b) => a[1] - b[1]).map(([step]) => step)).toEqual(
    steps.map(([step]) => step),
  );
}

// Nothing of the enable is left: no user, no share, no marks, the unit and
// the linger undone when they were done.
function expectNothingLeft(): void {
  expect(existsSync(join(root, "users", OS_USER))).toBe(false);
  expect(existsSync(share())).toBe(false);
  expect(existsSync(etc(`${OS_USER}.made`))).toBe(false);
  expect(existsSync(etc(`${OS_USER}.members`))).toBe(false);
  expect(existsSync(etc(`${OS_USER}.env`))).toBe(false);
  // A unit whose enable was tried is disabled again, even when the start
  // failed: `enable --now` links the unit before it starts it, and a linked
  // unit of a removed user restarts every 5 s for good.
  if (called("systemctl enable"))
    expect(called("systemctl disable --now")).toBe(true);
  // A linger that was enabled is disabled again.
  if (
    called("loginctl enable-linger") &&
    !existsSync(join(root, "fail", "loginctl"))
  )
    expect(called("loginctl disable-linger")).toBe(true);
}

describe("enable", () => {
  it("makes the user, the share and the marks, has the office prepare, starts the unit, then asks the office to go on", () => {
    const result = run("enable", "Alice");
    expect(result.code).toBe(0);
    // The order: no change before the office has answered info; prepare
    // before the unit; the root check before go-on.
    for (const [a, b] of [
      ["getent passwd", "useradd"],
      ["useradd", "install -d"],
      ["install -d", "loginctl enable-linger"],
      ["loginctl enable-linger", "systemctl enable --now"],
      ["systemctl enable --now", "sudo -n -l -U"],
    ])
      expect([a, b, at(a) < at(b), at(a) >= 0]).toEqual([a, b, true, true]);
    expect(log()).toContain(
      `useradd --create-home --user-group --shell /bin/bash ${OS_USER}`,
    );
    expect(log()).toContain(`systemctl enable --now ${UNIT}`);
    expect(called("userdel")).toBe(false);
    // The office gets the uid of the user database and the member's id.
    expect(sent("prepare")).toEqual({
      member: USER_ID,
      osUser: OS_USER,
      uid: 2001,
    });
    expect(sent("go-on")).toEqual({
      member: USER_ID,
      osUser: OS_USER,
      uid: 2001,
    });
    // go-on moves the member's files: it waits above the office's worst
    // path (30 s + 3600 s + 2 x 1800 s); prepare keeps the short limit.
    const limit = (verb: string) =>
      Number(
        /--max-time (\d+)/.exec(
          log().find(
            (l) => l.startsWith("curl ") && l.endsWith(`/member-user/${verb}`),
          ) ?? "",
        )?.[1],
      );
    expect(limit("prepare")).toBe(120);
    expect(limit("go-on")).toBeGreaterThan(7230);
    expect(readFileSync(etc(`${OS_USER}.made`), "utf8").trim()).toBe(USER_ID);
    expect(statSync(etc(`${OS_USER}.made`)).mode & 0o777).toBe(0o600);
    // Task 7db754d2: the members that ran on the user; the office reads it.
    expect(readFileSync(etc(`${OS_USER}.members`), "utf8")).toBe(
      `${USER_ID}\n`,
    );
    expect(statSync(etc(`${OS_USER}.members`)).mode & 0o777).toBe(0o644);
    expect(readFileSync(etc(`${OS_USER}.env`), "utf8")).toBe(
      "ISOMUX_OFFICE_UID=1000\n",
    );
    expect(statSync(share()).mode & 0o7777).toBe(0o2750);
    expect(statSync(join(root, "home", OS_USER)).mode & 0o777).toBe(0o700);
  });

  // Task 3b5234dc: with no --user, the new user's name is the one the office
  // gives (info's userName: the member's own name, or the next free one),
  // with nothing added.
  it("makes the user that the office names when no --user is given", () => {
    shimOsUser = "alice2";
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      name: "Alice",
      role: "member",
      userName: "alice2",
      osUser: null,
      state: "none",
    });
    const result = run("enable", "Alice");
    expect([result.code, result.stderr]).toEqual([0, ""]);
    expect(log()).toContain(
      "useradd --create-home --user-group --shell /bin/bash alice2",
    );
    expect(sent("prepare")).toEqual({
      member: USER_ID,
      osUser: "alice2",
      uid: 2001,
    });
  });

  it("takes --user, and refuses a name that is not a user name", () => {
    expect(run("enable", "Alice", "--user", "isomux-x/../y").code).toBe(1);
    expect(called("useradd")).toBe(false);
  });

  const refusals: [string, () => void][] = [
    [
      "the member already runs as an OS user",
      () =>
        answer("info", 200, {
          ok: true,
          userId: USER_ID,
          role: "member",
          userName: OS_USER,
          osUser: { name: "isomux-old", uid: 2999 },
        }),
    ],
    [
      "the office does not know the member",
      () =>
        answer("info", 404, {
          ok: false,
          error: "no_member",
          message: "no such member",
        }),
    ],
    [
      "the office is not ready for it",
      () =>
        answer("info", 409, {
          ok: false,
          error: "not_ready",
          message: "not yet",
        }),
    ],
    [
      "the OS user exists",
      () => {
        mkdirSync(join(root, "users"), { recursive: true });
        writeFileSync(join(root, "users", OS_USER), "");
      },
    ],
    [
      "it does not run as root",
      () => writeFileSync(join(root, "not-root"), ""),
    ],
    [
      "the install is a container",
      () =>
        writeFileSync(
          join(root, "update.conf"),
          `SERVICE_USER=office\nSTATE_ROOT=${root}/state\nDEPLOYMENT_KIND=container\n`,
        ),
    ],
    [
      "the install is user-level",
      () =>
        writeFileSync(
          join(root, "update.conf"),
          `SERVICE_USER=office\nSTATE_ROOT=${root}/state\nSERVICE_KIND=user\n`,
        ),
    ],
    [
      "the box does not run systemd",
      () => rmSync(join(root, "systemd"), { recursive: true }),
    ],
  ];
  for (const [name, setup] of refusals)
    it(`refuses before any change when ${name}`, () => {
      setup();
      const existed = existsSync(join(root, "users", OS_USER));
      const result = run("enable", "Alice");
      expect(result.code).not.toBe(0);
      expect(result.stderr.length).toBeGreaterThan(0);
      for (const change of [
        "useradd",
        "userdel",
        "install -d",
        "loginctl",
        "systemctl",
      ])
        expect([change, called(change)]).toEqual([change, false]);
      expect(sent("prepare")).toBeNull();
      expect(existsSync(join(root, "users", OS_USER))).toBe(existed);
    });

  // A failure after the first change: every change so far is undone, in
  // reverse, and the command says so.
  const failures: [string, () => void][] = [
    ["useradd fails", () => fail("useradd")],
    [
      "the office refuses prepare",
      () =>
        answer("prepare", 500, {
          ok: false,
          error: "prepare_failed",
          message: "disk full",
        }),
    ],
    ["the linger cannot be enabled", () => fail("loginctl", "enable-linger")],
    ["the unit does not start", () => fail("systemctl", "enable")],
    [
      "the user is in a privileged group",
      () => writeFileSync(join(root, "groups"), `${OS_USER} sudo\n`),
    ],
    [
      "sudo lists a rule for the user",
      () => {
        writeFileSync(
          join(root, "bin", "sudo"),
          '#!/bin/sh\necho "User may run the following commands: (ALL) ALL"\n',
        );
        chmodSync(join(root, "bin", "sudo"), 0o755);
      },
    ],
    [
      "the office does not take the OS user",
      () =>
        answer("go-on", 200, {
          ok: false,
          ready: false,
          reason: "the runner did not connect",
        }),
    ],
    [
      "the office answers go-on with an error",
      () =>
        answer("go-on", 409, {
          ok: false,
          error: "already_isolated",
          message: "no",
        }),
    ],
    // The office goes away mid-enable (a restart): no answer at all.
    [
      "the office does not answer prepare",
      () => rmSync(join(root, "answers", "prepare")),
    ],
  ];
  // R2 (4c-iii): a stop signal during the undo (a restart sends TERM to
  // sudo and to the command, and sudo relays it) does not cut it short.
  it("finishes the undo when a stop signal comes during it", () => {
    fail("systemctl", "enable");
    mkdirSync(join(root, "term-on"), { recursive: true });
    writeFileSync(join(root, "term-on", "systemctl"), "disable --now");
    const result = run("enable", "Alice");
    expect(result.code).not.toBe(0);
    // The enabling condition: the signal came from the first undo step.
    expect(called("systemctl disable --now")).toBe(true);
    expect(called(`userdel --remove ${OS_USER}`)).toBe(true);
    expectNothingLeft();
  });

  for (const [name, setup] of failures)
    it(`undoes every change when ${name}`, () => {
      setup();
      const result = run("enable", "Alice");
      expect(result.code).toBe(1);
      expectNothingLeft();
      if (called("useradd") && !existsSync(join(root, "fail", "useradd")))
        expect(called(`userdel --remove ${OS_USER}`)).toBe(true);
      // The unit stops before the user's processes are ended and the user
      // is removed.
      if (called("systemctl disable"))
        expect(at("systemctl disable")).toBeLessThan(at("userdel"));
    });
});

// An enable that the office cut during go-on (a restart, or the owner
// stopped the command): the office may have recorded the user, so the
// command undoes nothing, and a rerun of the same enable finishes it with
// nothing to undo (design 2.2).
// Task 41ecf13c: the undo of a user this command made ends what is left of
// its processes as disable does: one kill -1 as the user, after the unit
// stops (Restart=always) and before userdel.
describe("the undo of a made user", () => {
  it("undoes a made user's processes with one kill as that user, between the unit's stop and userdel", () => {
    answer("go-on", 200, {
      ok: false,
      ready: false,
      reason: "the runner did not connect",
    });
    expect(run("enable", "Alice").code).toBe(1);
    expectOrder([
      ["unit-stop", at(`systemctl disable --now ${UNIT}`)],
      ["kill-all", killAllAt(2001)],
      ["userdel", at(`userdel --remove ${OS_USER}`)],
    ]);
    expect(called("pkill")).toBe(false);
    expectNothingLeft();
  });
});

describe("an enable that go-on did not finish", () => {
  // The office's record of the member, as info answers it after the cut.
  function recorded(over: { uid?: number; userName?: string } = {}) {
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      role: "member",
      userName: over.userName ?? OS_USER,
      osUser: { name: OS_USER, uid: over.uid ?? 2001 },
      state: "isolated",
    });
  }
  // Forget the first run's calls.
  function fresh(): void {
    rmSync(join(root, "log"), { force: true });
    for (const verb of ["info", "prepare", "go-on"])
      rmSync(join(root, `sent-${verb}`), { force: true });
  }
  function expectUserKept(): void {
    expect(existsSync(join(root, "users", OS_USER))).toBe(true);
    expect(readFileSync(etc(`${OS_USER}.made`), "utf8").trim()).toBe(USER_ID);
    expect(existsSync(share())).toBe(true);
    for (const undo of [
      "userdel",
      "systemctl disable",
      "loginctl disable-linger",
      "pkill",
      "setpriv",
    ])
      expect([undo, called(undo)]).toEqual([undo, false]);
  }
  const goOnAt = () =>
    log().findIndex(
      (l) => l.startsWith("curl ") && l.endsWith("/member-user/go-on"),
    );

  // Recorded: the office recorded the user before the cut (the member may
  // have a new name since: the record wins). Not recorded: the cut came
  // first.
  for (const [name, record] of [
    ["the office recorded the user", () => recorded({ userName: "renamed" })],
    ["the office did not record the user", () => {}],
  ] as const)
    it(`keeps the user when the office does not answer, and a rerun finishes when ${name}`, () => {
      rmSync(join(root, "answers", "go-on"));
      const cut = run("enable", "Alice");
      expect(cut.code).toBe(1);
      expect(cut.stderr.length).toBeGreaterThan(0);
      expect(sent("go-on")).not.toBeNull();
      expectUserKept();

      answer("go-on", 200, { ok: true, ready: true });
      record();
      fresh();
      const rerun = run("enable", "Alice");
      expect(rerun.code).toBe(0);
      expect(called("useradd")).toBe(false);
      expectUserKept();
      const body = { member: USER_ID, osUser: OS_USER, uid: 2001 };
      expect(sent("prepare")).toEqual(body);
      expect(sent("go-on")).toEqual(body);
      // The runner starts, and the root check runs, before go-on.
      for (const step of [
        "loginctl enable-linger",
        `systemctl enable --now ${UNIT}`,
        "sudo -n -l -U",
      ])
        expect([step, at(step) >= 0 && at(step) < goOnAt()]).toEqual([
          step,
          true,
        ]);
    });

  for (const [signal, code] of [
    ["INT", 130],
    ["TERM", 143],
  ] as const)
    it(`keeps the user when the owner stops the command with ${signal} during go-on`, () => {
      writeFileSync(join(root, "signal"), signal);
      const result = run("enable", "Alice");
      expect(result.code).toBe(code);
      expect(sent("go-on")).not.toBeNull();
      expectUserKept();
    });

  // F1: the office answers that it keeps its record (the files moved, or it
  // could not remove the record): the user and its home stay.
  it("keeps the user when the office answers go-on that it keeps its record", () => {
    answer("go-on", 200, {
      ok: false,
      ready: false,
      kept: true,
      reason: "the record still says the files move",
    });
    const result = run("enable", "Alice");
    expect(result.code).toBe(1);
    expect(result.stderr.length).toBeGreaterThan(0);
    expectUserKept();
  });

  it("undoes nothing when the office refuses the rerun's go-on", () => {
    rmSync(join(root, "answers", "go-on"));
    expect(run("enable", "Alice").code).toBe(1);
    answer("go-on", 200, { ok: false, ready: false, reason: "no runner" });
    recorded();
    fresh();
    const rerun = run("enable", "Alice");
    expect(rerun.code).toBe(1);
    expect(sent("go-on")).not.toBeNull();
    expectUserKept();
  });

  // The user that would be resumed is not one this command made for this
  // member as the office records it: no change, no call to the office past
  // info.
  const refusals: [string, () => void, string[]][] = [
    ["the office records another uid", () => recorded({ uid: 2999 }), []],
    [
      "the recorded user is no OS user here",
      () => {
        recorded();
        rmSync(join(root, "users", OS_USER));
      },
      [],
    ],
    [
      "this command did not make the user",
      () => {
        recorded();
        rmSync(etc(`${OS_USER}.made`));
      },
      [],
    ],
    [
      "--user names another user than the recorded one",
      () => recorded(),
      ["--user", "isomux-other"],
    ],
  ];
  for (const [name, setup, extra] of refusals)
    it(`refuses a rerun before any change when ${name}`, () => {
      rmSync(join(root, "answers", "go-on"));
      expect(run("enable", "Alice").code).toBe(1);
      answer("go-on", 200, { ok: true, ready: true });
      setup();
      fresh();
      const result = run("enable", "Alice", ...extra);
      expect(result.code).toBe(1);
      expect(result.stderr.length).toBeGreaterThan(0);
      for (const change of [
        "useradd",
        "userdel",
        "install -d",
        "loginctl",
        "systemctl",
      ])
        expect([change, called(change)]).toEqual([change, false]);
      expect(sent("prepare")).toBeNull();
      expect(sent("go-on")).toBeNull();
    });
});

// Slice 5c-2 (task 78733adf, E8, D1-D3): a member who came with an office
// move. The office records her with the old box's uid and no OS user here;
// enable makes the user as a fresh enable does, and go-on places her home as
// a job that the command asks after until it ends.
describe("a member who came with an office move", () => {
  function movedIn(): void {
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      name: "Alice",
      role: "member",
      userName: OS_USER,
      osUser: { name: OS_USER, uid: 1501 },
      state: "isolated",
      movedIn: true,
      oldHome: `${root}/home/${OS_USER}`,
    });
    writeFileSync(join(root, "useradd-defaults"), `HOME=${root}/home\n`);
  }
  function goOnAnswers(...bodies: object[]): void {
    rmSync(join(root, "answers", "go-on"), { force: true });
    bodies.forEach((body, i) => answer(`go-on.${i + 1}`, 200, body));
  }
  const goOnCalls = () =>
    log().filter(
      (l) => l.startsWith("curl ") && l.endsWith("/member-user/go-on"),
    ).length;

  it("makes her OS user as a fresh enable does, and asks go-on again while her home is placed, until it is ready", () => {
    movedIn();
    goOnAnswers(
      { ok: true, ready: false, running: true, placed: 1, total: 3 },
      { ok: true, ready: false, running: true, placed: 2, total: 3 },
      { ok: true, ready: true, warnings: [] },
    );
    const result = run("enable", "Alice");
    expect([result.code, result.stderr]).toEqual([0, ""]);
    expect(log()).toContain(
      `useradd --create-home --user-group --shell /bin/bash ${OS_USER}`,
    );
    expect(goOnCalls()).toBe(3);
    // It waits between two calls.
    expect(log().filter((l) => l.startsWith("sleep")).length).toBeGreaterThan(
      1,
    );
    expect(sent("go-on")).toEqual({
      member: USER_ID,
      osUser: OS_USER,
      uid: 2001,
    });
    expect(called("userdel")).toBe(false);
  });

  it("refuses before any change when her home's path exists here before the user does", () => {
    movedIn();
    mkdirSync(join(root, "home", OS_USER), { recursive: true });
    writeFileSync(join(root, "home", OS_USER, "someone.txt"), "here before");
    const result = run("enable", "Alice");
    expect(result.code).toBe(1);
    expect(result.stderr.length).toBeGreaterThan(0);
    expect(called("useradd")).toBe(false);
    expect(goOnCalls()).toBe(0);
    expect(
      readFileSync(join(root, "home", OS_USER, "someone.txt"), "utf8"),
    ).toBe("here before");
  });

  it("D1: undoes the user it made when go-on refuses without kept (her home here is not her old one)", () => {
    movedIn();
    goOnAnswers({
      ok: false,
      ready: false,
      reason: "her home here differs from her home on the old machine",
    });
    const result = run("enable", "Alice");
    expect(result.code).toBe(1);
    expect(called("useradd")).toBe(true);
    expectNothingLeft();
  });

  // Task 7db754d2: a user of her name that this command made here for
  // another member is not hers: her moved home would go next to what that
  // member's agents left, and their code would run as her uid.
  it("refuses before any change when a user of her name here was made for another member", () => {
    movedIn();
    mkdirSync(join(root, "users"), { recursive: true });
    writeFileSync(join(root, "users", OS_USER), "");
    mkdirSync(join(root, "home", OS_USER), { recursive: true });
    writeFileSync(etc(`${OS_USER}.made`), "u-first\n");
    writeFileSync(etc(`${OS_USER}.members`), "u-first\n");
    const result = run("enable", "Alice");
    expect(result.code).toBe(1);
    expect(result.stderr.length).toBeGreaterThan(0);
    for (const change of ["useradd", "loginctl", "systemctl", "usermod"])
      expect([change, called(change)]).toEqual([change, false]);
    expect(sent("prepare")).toBeNull();
    expect(goOnCalls()).toBe(0);
    expect(readFileSync(etc(`${OS_USER}.members`), "utf8")).toBe("u-first\n");
  });

  it("resumes her own user that a cut enable made here", () => {
    movedIn();
    mkdirSync(join(root, "users"), { recursive: true });
    writeFileSync(join(root, "users", OS_USER), "");
    mkdirSync(join(root, "home", OS_USER), { recursive: true });
    mkdirSync(share(), { recursive: true });
    writeFileSync(etc(`${OS_USER}.made`), `${USER_ID}\n`);
    writeFileSync(etc(`${OS_USER}.members`), `${USER_ID}\n`);
    expect(run("enable", "Alice").code).toBe(0);
    expect(called("useradd")).toBe(false);
    expect(sent("go-on")).toEqual({
      member: USER_ID,
      osUser: OS_USER,
      uid: 2001,
    });
  });

  it("keeps the user when the place fails after it started (kept), so the same enable resumes", () => {
    movedIn();
    goOnAnswers(
      { ok: true, ready: false, running: true, placed: 1, total: 3 },
      { ok: false, ready: false, kept: true, reason: "no room in her home" },
    );
    const result = run("enable", "Alice");
    expect(result.code).toBe(1);
    expect(result.stderr.length).toBeGreaterThan(0);
    expect(goOnCalls()).toBe(2);
    expect(existsSync(join(root, "users", OS_USER))).toBe(true);
    expect(readFileSync(etc(`${OS_USER}.made`), "utf8").trim()).toBe(USER_ID);
    expect(called("userdel")).toBe(false);
  });
});

describe("disable", () => {
  function isolated(made: string | null) {
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      role: "member",
      userName: OS_USER,
      osUser: { name: OS_USER, uid: 2001 },
    });
    mkdirSync(join(root, "users"), { recursive: true });
    writeFileSync(join(root, "users", OS_USER), "");
    mkdirSync(share(), { recursive: true });
    writeFileSync(etc(`${OS_USER}.env`), "ISOMUX_OFFICE_UID=1000\n");
    if (made !== null) writeFileSync(etc(`${OS_USER}.made`), `${made}\n`);
  }

  const officeDisableAt = () =>
    log().findIndex(
      (l) => l.startsWith("curl ") && l.endsWith("/member-user/disable"),
    );
  // Two jobs in the at queue: one of the user, one of another user.
  const queueJobs = () =>
    writeFileSync(
      join(root, "atq"),
      `7\tSat Dec  5 10:00:00 2026 a ${OS_USER}\n8\tSat Dec  5 10:00:00 2026 a bob\n`,
    );

  // Task 41ecf13c (H1, G3): the account expires before anything else, so no
  // cron or at job and no login starts for the user during the teardown;
  // one kill -1 as the user then ends every process with no fork in
  // between; only then go the crontab and the at jobs (a live process could
  // plant them again).
  it("asks the office first, expires the account, stops the unit and the session, ends every process of the uid at once as that uid, then removes its crontab and at jobs", () => {
    isolated(USER_ID);
    queueJobs();
    const result = run("disable", "Alice");
    expect(result.code).toBe(0);
    expect(sent("disable")).toEqual({ member: USER_ID });
    // The office stops using the host before the runner goes away.
    expect(log().filter((l) => l.startsWith("curl")).length).toBe(2);
    expectOrder([
      ["office", officeDisableAt()],
      ["expire", at(`usermod --lock --expiredate 1 ${OS_USER}`)],
      ["unit-stop", at(`systemctl disable --now ${UNIT}`)],
      ["terminate-user", at(`loginctl terminate-user ${OS_USER}`)],
      ["disable-linger", at(`loginctl disable-linger ${OS_USER}`)],
      ["kill-all", killAllAt(2001)],
      ["crontab-remove", at(`crontab -r -u ${OS_USER}`)],
      ["at-remove", at("atrm 7")],
    ]);
    // One kill of all, no kill loop.
    expect(log().filter((l) => l.startsWith("setpriv")).length).toBe(1);
    expect(called("pkill")).toBe(false);
    expect(called("atrm 8")).toBe(false);
    expect(called("userdel")).toBe(false);
    expect(existsSync(share())).toBe(false);
    expect(existsSync(etc(`${OS_USER}.env`))).toBe(false);
    expect(existsSync(join(root, "users", OS_USER))).toBe(true);
  });

  it("with --delete-user, expires the account and ends every process of the uid before userdel", () => {
    isolated(USER_ID);
    expect(run("disable", "Alice", "--delete-user").code).toBe(0);
    expectOrder([
      ["office", officeDisableAt()],
      ["expire", at(`usermod --lock --expiredate 1 ${OS_USER}`)],
      ["unit-stop", at(`systemctl disable --now ${UNIT}`)],
      ["kill-all", killAllAt(2001)],
      ["crontab-remove", at(`crontab -r -u ${OS_USER}`)],
      ["userdel", at(`userdel --remove ${OS_USER}`)],
    ]);
    expect(called("pkill")).toBe(false);
  });

  // Task 0410d3d9: the page's Run takes the lines with the command's prefix.
  const warned = (result: { stderr: string }, text: string) =>
    result.stderr
      .split("\n")
      .some((l) => l.startsWith("isomux-member-user: ") && l.includes(text));

  it("prints each warning of the office's answer as its own line, and goes on", () => {
    isolated(USER_ID);
    answer("disable", 200, { ok: true, warnings: ["stays one", "stays two"] });
    const result = run("disable", "Alice", "--delete-user");
    expect(result.code).toBe(0);
    for (const text of ["stays one", "stays two"])
      expect([text, warned(result, text)]).toEqual([text, true]);
    // Other files do not keep the user.
    expect(called(`userdel --remove ${OS_USER}`)).toBe(true);
  });

  it("prints them also when other members stay on the user", () => {
    isolated(USER_ID);
    answer("disable", 200, {
      ok: true,
      userStays: true,
      warnings: ["stays one"],
      conversationsStay: true,
    });
    const result = run("disable", "Alice");
    expect(result.code).toBe(0);
    expect(warned(result, "stays one")).toBe(true);
    expect(called("usermod")).toBe(false);
  });

  // MUTANT: --delete-user followed whatever the office answered (dies on
  // userdel): the conversation goes with the home.
  it("keeps the user and its home, locked, with --delete-user when a conversation stays in it, and says so", () => {
    isolated(USER_ID);
    answer("disable", 200, {
      ok: true,
      warnings: ["stays one"],
      conversationsStay: true,
    });
    const result = run("disable", "Alice", "--delete-user");
    expect(result.code).toBe(0);
    expect(called(`usermod --lock --expiredate 1 ${OS_USER}`)).toBe(true);
    expect(called(`systemctl disable --now ${UNIT}`)).toBe(true);
    expect(called("userdel")).toBe(false);
    expect(existsSync(join(root, "users", OS_USER))).toBe(true);
    // The mark stays, so a later disable can still delete the user.
    expect(existsSync(etc(`${OS_USER}.made`))).toBe(true);
    // One warning more than the office's: that the user is not deleted.
    const lines = result.stderr
      .split("\n")
      .filter((l) => l.startsWith("isomux-member-user: "));
    expect(lines).toHaveLength(2);
    expect(lines.some((l) => l.includes(OS_USER))).toBe(true);
  });

  // kill -1 as root ends every process of the box, and as the office's uid
  // the office: a user database that gives the user one of those uids gets
  // no signal at all.
  for (const [label, uid] of [
    ["root's", 0],
    ["the office's", 1000],
  ] as const)
    it(`signals nothing when the user's uid is ${label}`, () => {
      isolated(USER_ID);
      mkdirSync(join(root, "passwd"), { recursive: true });
      writeFileSync(
        join(root, "passwd", OS_USER),
        `${OS_USER}:x:${uid}:${uid}::${root}/home/${OS_USER}:/bin/bash\n`,
      );
      run("disable", "Alice");
      // The enabling condition: the teardown ran up to its kill step.
      expect(called(`loginctl disable-linger ${OS_USER}`)).toBe(true);
      expect(
        log().filter((l) => l.startsWith("setpriv") || l.startsWith("pkill")),
      ).toEqual([]);
    });

  // Slice 1c-ii-b: go-on and disable move files and wait for the office's
  // worst path; the other verbs keep the short limit.
  const limitOf = (verb: string) =>
    log()
      .filter(
        (l) => l.startsWith("curl ") && l.endsWith(`/member-user/${verb}`),
      )
      .map((l) => Number(/--max-time (\d+)/.exec(l)?.[1]));

  it("waits longer for disable than for info, and stops before the OS user when the office cannot move the files back", () => {
    isolated(USER_ID);
    answer("disable", 200, { ok: false, reason: "the runner is gone" });
    const result = run("disable", "Alice");
    expect(result.code).toBe(1);
    const [info] = limitOf("info");
    const [disable] = limitOf("disable");
    expect(info).toBe(120);
    // Above the office's worst path: 30 s + 3600 s + 2 x 1800 s.
    expect(disable).toBeGreaterThan(7230);
    for (const step of ["systemctl disable", "loginctl", "usermod --lock"])
      expect([step, called(step)]).toEqual([step, false]);
    expect(existsSync(share())).toBe(true);
  });

  it("asks the office to keep the files with --keep-files, and names the home they stay in", () => {
    isolated(USER_ID);
    answer("disable", 200, { ok: true, kept: true });
    const result = run("disable", "Alice", "--keep-files");
    expect(result.code).toBe(0);
    expect(sent("disable")).toEqual({ member: USER_ID, keepFiles: true });
    expect(result.stdout).toContain(OS_USER);
    expect(called(`usermod --lock`)).toBe(true);
  });

  // Task 29b5ba13: a member who came with an office move gives up her moved
  // home with its own flag; --keep-files never asks for that.
  it("asks the office to delete the moved home with --delete-moved-home, and sends no keepFiles", () => {
    isolated(USER_ID);
    answer("disable", 200, { ok: true, kept: true, movedHomeRemoved: true });
    const result = run("disable", "Alice", "--delete-moved-home");
    expect(result.code).toBe(0);
    expect(sent("disable")).toEqual({ member: USER_ID, deleteMovedHome: true });
  });

  it("does not take --delete-moved-home for enable, and asks the office nothing", () => {
    isolated(USER_ID);
    const result = run("enable", "Alice", "--delete-moved-home");
    expect(result.code).toBe(2);
    expect(log().filter((l) => l.startsWith("curl")).length).toBe(0);
  });

  it("deletes the user with --delete-user when this command made it for this member", () => {
    isolated(USER_ID);
    writeFileSync(etc(`${OS_USER}.members`), `${USER_ID}\n`);
    expect(run("disable", "Alice", "--delete-user").code).toBe(0);
    expect(log()).toContain(`userdel --remove ${OS_USER}`);
    expect(existsSync(etc(`${OS_USER}.made`))).toBe(false);
    expect(existsSync(etc(`${OS_USER}.members`))).toBe(false);
  });

  for (const [name, made] of [["it did not make the user", null]] as const)
    it(`refuses --delete-user before any change when ${name}`, () => {
      isolated(made);
      const result = run("disable", "Alice", "--delete-user");
      expect(result.code).toBe(1);
      expect(sent("disable")).toBeNull();
      for (const change of [
        "userdel",
        "usermod",
        "systemctl",
        "loginctl",
        "pkill",
        "setpriv",
        "crontab",
      ])
        expect([change, called(change)]).toEqual([change, false]);
      expect(existsSync(share())).toBe(true);
      // Task 7db754d2: no record of members for a user it did not make.
      expect(existsSync(etc(`${OS_USER}.members`))).toBe(false);
    });

  it("stops nothing when the office refuses", () => {
    isolated(USER_ID);
    answer("disable", 409, { ok: false, error: "not_ready", message: "no" });
    expect(run("disable", "Alice").code).toBe(1);
    expect(called("systemctl")).toBe(false);
    expect(existsSync(share())).toBe(true);
  });

  it("refuses a member with no OS user of their own", () => {
    expect(run("disable", "Alice").code).toBe(1);
    expect(sent("disable")).toBeNull();
  });
});

// Task 12c796b2: several members on one OS user, and an owner on one. The
// root command adds a member to a user it made for another member (a join),
// reopens a made user that no member runs as any more, leaves a user that
// other members still run as when one of them is disabled, and runs one
// enable or disable per OS user at a time.
describe("several members on one OS user", () => {
  const OTHER = "u-first";
  // The user this command made for the first member on it, as a finished
  // enable left it.
  // ran: the lines of its .members file (task 7db754d2); null: none, as a
  // user made before that file.
  function madeForOther(
    onUser: string[],
    markId = OTHER,
    ran: string[] | null = [markId],
  ): void {
    if (ran !== null)
      writeFileSync(
        etc(`${OS_USER}.members`),
        ran.map((id) => `${id}\n`).join(""),
      );
    mkdirSync(join(root, "users"), { recursive: true });
    writeFileSync(join(root, "users", OS_USER), "");
    mkdirSync(join(root, "home", OS_USER), { recursive: true });
    mkdirSync(share(), { recursive: true });
    // The share root as root keeps it, whatever the test's umask.
    chmodSync(join(root, "share"), 0o755);
    chmodSync(share(), 0o2750);
    writeFileSync(etc(`${OS_USER}.made`), `${markId}\n`);
    writeFileSync(etc(`${OS_USER}.env`), "ISOMUX_OFFICE_UID=1000\n");
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      role: "member",
      userName: OS_USER,
      osUser: null,
      state: "none",
      onUser,
    });
  }
  // Nothing of the shared user was undone or ended.
  function expectSharedUserKept(markId = OTHER): void {
    expect(existsSync(join(root, "users", OS_USER))).toBe(true);
    expect(readFileSync(etc(`${OS_USER}.made`), "utf8")).toBe(`${markId}\n`);
    expect(existsSync(share())).toBe(true);
    expect(readFileSync(etc(`${OS_USER}.env`), "utf8")).toBe(
      "ISOMUX_OFFICE_UID=1000\n",
    );
    for (const step of [
      "useradd",
      "userdel",
      "usermod",
      "systemctl disable",
      "loginctl disable-linger",
      "loginctl terminate-user",
      "pkill",
      "setpriv",
      "crontab",
    ])
      expect([step, called(step)]).toEqual([step, false]);
  }

  it("makes an owner's OS user as a member's", () => {
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      role: "owner",
      userName: OS_USER,
      osUser: null,
      state: "none",
    });
    const result = run("enable", "Alice");
    expect(result.code).toBe(0);
    expect(log()).toContain(
      `useradd --create-home --user-group --shell /bin/bash ${OS_USER}`,
    );
    expect(sent("go-on")).toEqual({
      member: USER_ID,
      osUser: OS_USER,
      uid: 2001,
    });
  });

  for (const extra of [[], ["--user", OS_USER]])
    it(`joins a user it made for another member${extra.length ? " named by --user" : ""}: no new user, the mark as it was, prepare and go-on with its uid`, () => {
      madeForOther(["Bob"]);
      const result = run("enable", "Alice", ...extra);
      expect(result.code).toBe(0);
      const body = { member: USER_ID, osUser: OS_USER, uid: 2001 };
      expect(sent("prepare")).toEqual(body);
      expect(sent("go-on")).toEqual(body);
      expectSharedUserKept();
      // The root check still runs before go-on.
      expect(at("sudo -n -l -U")).toBeGreaterThan(-1);
    });

  // The page offers a made user among the existing users, and its command
  // says --existing-user: on a user with a .made mark that flag joins as
  // --user does.
  it("joins a user it made for another member when named by --existing-user", () => {
    madeForOther(["Bob"]);
    const result = run("enable", "Alice", "--existing-user", OS_USER);
    expect(result.code).toBe(0);
    expect(sent("go-on")).toEqual({
      member: USER_ID,
      osUser: OS_USER,
      uid: 2001,
    });
    expectSharedUserKept();
  });

  it("undoes nothing of the user when the office refuses the join's go-on", () => {
    madeForOther(["Bob"]);
    answer("go-on", 200, {
      ok: false,
      ready: false,
      reason: "the runner did not connect",
    });
    const result = run("enable", "Alice");
    expect(result.code).toBe(1);
    expect(sent("go-on")).not.toBeNull();
    expectSharedUserKept();
  });

  // D7: a made user whose last member was disabled without --delete-user:
  // its account expired at the disable, and its share went.
  it("reopens a made user that no member runs as: the expiry cleared, the share and the unit again, then go-on", () => {
    madeForOther([], OTHER, [OTHER, USER_ID]);
    rmSync(share(), { recursive: true });
    const result = run("enable", "Alice");
    expect(result.code).toBe(0);
    const reopen = log().findIndex((l) =>
      /^usermod .*(--expiredate|-e) '' isomux-alice$/.test(l),
    );
    expect(reopen).toBeGreaterThan(-1);
    expect(at(`systemctl enable --now ${UNIT}`)).toBeGreaterThan(reopen);
    expect(statSync(share()).mode & 0o7777).toBe(0o2750);
    expect(sent("go-on")).toEqual({
      member: USER_ID,
      osUser: OS_USER,
      uid: 2001,
    });
    expect(called("useradd")).toBe(false);
    expect(readFileSync(etc(`${OS_USER}.made`), "utf8")).toBe(`${OTHER}\n`);
  });

  it("expires a reopened user again, and keeps it, when the office refuses its go-on", () => {
    madeForOther([], OTHER, [OTHER, USER_ID]);
    rmSync(share(), { recursive: true });
    answer("go-on", 200, {
      ok: false,
      ready: false,
      reason: "the runner did not connect",
    });
    const result = run("enable", "Alice");
    expect(result.code).toBe(1);
    expect(
      log().some((l) =>
        /^usermod .*(--expiredate|-e) 1( |$).*isomux-alice$/.test(l),
      ),
    ).toBe(true);
    expect(called("userdel")).toBe(false);
    expect(existsSync(join(root, "users", OS_USER))).toBe(true);
    expect(existsSync(share())).toBe(false);
    expect(readFileSync(etc(`${OS_USER}.made`), "utf8")).toBe(`${OTHER}\n`);
    if (called("systemctl enable"))
      expect(called(`systemctl disable --now ${UNIT}`)).toBe(true);
  });

  // Task 41ecf13c (G2): a made user that became root-capable while no
  // member ran as it is refused before its account opens or the linger
  // starts its manager: code left in its home would start as a uid that
  // can become root.
  it("refuses to reopen a made user that can become root before its account opens or anything of it starts", () => {
    madeForOther([], OTHER, [OTHER, USER_ID]);
    rmSync(share(), { recursive: true });
    writeFileSync(join(root, "groups"), `${OS_USER} sudo\n`);
    expect(run("enable", "Alice").code).toBe(1);
    // The enabling condition: the command reached the reopen's check.
    expect(called(`id -Gn ${OS_USER}`)).toBe(true);
    expect(
      log().filter(
        (l) =>
          /^usermod .*(--expiredate|-e) ''/.test(l) ||
          l.startsWith("loginctl enable-linger") ||
          l.startsWith("systemctl enable"),
      ),
    ).toEqual([]);
    expect(sent("prepare")).toBeNull();
    expect(sent("go-on")).toBeNull();
    expect(existsSync(share())).toBe(false);
  });

  // The undo of a reopen ends what the open account let start (a login
  // with a planted key, a planted user unit): the account expires first,
  // then one kill -1 as the user, then its crontab and at jobs.
  it("expires a reopened user, then ends its processes as that user, then removes its crontab and at jobs, when the office refuses its go-on", () => {
    madeForOther([], OTHER, [OTHER, USER_ID]);
    rmSync(share(), { recursive: true });
    writeFileSync(
      join(root, "atq"),
      `7\tSat Dec  5 10:00:00 2026 a ${OS_USER}\n8\tSat Dec  5 10:00:00 2026 a bob\n`,
    );
    answer("go-on", 200, {
      ok: false,
      ready: false,
      reason: "the runner did not connect",
    });
    expect(run("enable", "Alice").code).toBe(1);
    expectOrder([
      [
        "expire",
        log().findIndex((l) =>
          /^usermod .*(--expiredate|-e) 1( |$).*isomux-alice$/.test(l),
        ),
      ],
      ["kill-all", killAllAt(2001)],
      ["crontab-remove", at(`crontab -r -u ${OS_USER}`)],
      ["at-remove", at("atrm 7")],
    ]);
    expect(called("atrm 8")).toBe(false);
    expect(called("pkill")).toBe(false);
    expect(called("userdel")).toBe(false);
  });

  // A join (resume) of a made user that became root-capable: refused before
  // the linger, the unit or prepare.
  it("refuses a join of a made user that can become root before the linger, the unit or prepare", () => {
    madeForOther(["Bob"]);
    writeFileSync(join(root, "groups"), `${OS_USER} sudo\n`);
    expect(run("enable", "Alice").code).toBe(1);
    expect(called(`id -Gn ${OS_USER}`)).toBe(true);
    expect(
      log().filter(
        (l) =>
          l.startsWith("loginctl enable-linger") ||
          l.startsWith("systemctl enable"),
      ),
    ).toEqual([]);
    expect(sent("prepare")).toBeNull();
    expect(sent("go-on")).toBeNull();
    expectSharedUserKept();
  });

  // Task 7db754d2: a made user that no member runs as is reopened only for
  // a member that ran on it (its .members, else the id in its .made mark).
  // For another member, code the old member's agents left in the home
  // would start as the new member's uid. Refused before any change.
  const membersFile = () => readFileSync(etc(`${OS_USER}.members`), "utf8");
  function expectReopenRefused(result: ReturnType<typeof run>): void {
    expect(result.code).toBe(1);
    expect(result.stderr.length).toBeGreaterThan(0);
    // The enabling condition: the command reached the made user's branch
    // (it asked who runs as the user, and the user and its mark are there).
    expect(sent("info")).toEqual({ member: "Alice", osUser: OS_USER });
    expect(existsSync(join(root, "users", OS_USER))).toBe(true);
    for (const change of [
      "usermod",
      "loginctl",
      "systemctl",
      "install",
      "setpriv",
      "crontab",
      "useradd",
      "userdel",
    ])
      expect([change, called(change)]).toEqual([change, false]);
    expect(sent("prepare")).toBeNull();
    expect(sent("go-on")).toBeNull();
    expect(existsSync(share())).toBe(false);
    expect(readFileSync(etc(`${OS_USER}.made`), "utf8")).toBe(`${OTHER}\n`);
  }

  for (const extra of [[], ["--user", OS_USER], ["--existing-user", OS_USER]])
    it(`refuses to reopen a made user for a member that never ran on it, before any change${extra.length ? ` (${extra[0]})` : ""}`, () => {
      madeForOther([], OTHER, [OTHER, "u-second"]);
      rmSync(share(), { recursive: true });
      expectReopenRefused(run("enable", "Alice", ...extra));
      expect(membersFile()).toBe(`${OTHER}\nu-second\n`);
    });

  it("reopens a made user with no .members only for the member in its .made mark", () => {
    madeForOther([], OTHER, null);
    rmSync(share(), { recursive: true });
    expectReopenRefused(run("enable", "Alice"));
    expect(existsSync(etc(`${OS_USER}.members`))).toBe(false);

    rmSync(join(root, "log"));
    rmSync(join(root, "sent-info"));
    writeFileSync(etc(`${OS_USER}.made`), `${USER_ID}\n`);
    expect(run("enable", "Alice").code).toBe(0);
    expect(
      log().some((l) =>
        /^usermod .*(--expiredate|-e) '' isomux-alice$/.test(l),
      ),
    ).toBe(true);
    expect(sent("go-on")).toEqual({
      member: USER_ID,
      osUser: OS_USER,
      uid: 2001,
    });
  });

  // A join records the member only once go-on took it: a join the office
  // refuses leaves no trace, so a later reopen for that member is refused.
  it("adds a joining member to .members after go-on, and not when go-on refuses", () => {
    madeForOther(["Bob"]);
    answer("go-on", 200, {
      ok: false,
      ready: false,
      reason: "the runner did not connect",
    });
    expect(run("enable", "Alice").code).toBe(1);
    expect(membersFile()).toBe(`${OTHER}\n`);

    answer("go-on", 200, { ok: true, ready: true });
    expect(run("enable", "Alice").code).toBe(0);
    expect(membersFile()).toBe(`${OTHER}\n${USER_ID}\n`);
  });

  // The first member of a user made before .members is in its .made mark
  // only: a file with the joining member alone would refuse them later.
  it("starts .members with the .made mark's member when a join writes it first", () => {
    madeForOther(["Bob"], OTHER, null);
    expect(run("enable", "Alice").code).toBe(0);
    expect(membersFile()).toBe(`${OTHER}\n${USER_ID}\n`);
    expect(statSync(etc(`${OS_USER}.members`)).mode & 0o777).toBe(0o644);
  });

  it("lists a member once when its enable runs again", () => {
    madeForOther([], OTHER, [OTHER, USER_ID]);
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      role: "member",
      userName: OS_USER,
      osUser: { name: OS_USER, uid: 2001 },
      state: "isolated",
      onUser: [],
    });
    expect(run("enable", "Alice").code).toBe(0);
    expect(sent("go-on")).not.toBeNull();
    expect(membersFile()).toBe(`${OTHER}\n${USER_ID}\n`);
  });

  function sharedDisable(
    disableAnswer: object,
    onUser = ["Bob"],
    markId = OTHER,
    ran: string[] | null = [markId],
  ): void {
    madeForOther(onUser, markId, ran);
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      role: "member",
      userName: OS_USER,
      osUser: { name: OS_USER, uid: 2001 },
      state: "isolated",
      onUser,
    });
    answer("disable", 200, disableAnswer);
  }

  for (const extra of [[], ["--keep-files"]])
    it(`changes nothing on the user when other members still run as it${extra.length ? " (--keep-files)" : ""}`, () => {
      sharedDisable({
        ok: true,
        userStays: true,
        ...(extra.length ? { kept: true } : {}),
      });
      const result = run("disable", "Alice", ...extra);
      expect(result.code).toBe(0);
      expect(sent("disable")).toEqual({
        member: USER_ID,
        ...(extra.length ? { keepFiles: true } : {}),
      });
      expectSharedUserKept();
      expect(called("systemctl")).toBe(false);
    });

  // Task 7db754d2: a disable records the member as one that ran on the user
  // (users made before .members get it this way), whether the user stays
  // for other members or closes. The first member stays in it.
  for (const [label, onUser, answerBody] of [
    ["other members still run as it", ["Bob"], { ok: true, userStays: true }],
    ["it is the last member on it", [], { ok: true }],
  ] as const)
    for (const ran of [[OTHER], null])
      it(`adds the member to .members at a disable when ${label}${ran ? "" : " (no .members yet)"}`, () => {
        sharedDisable(answerBody, [...onUser], OTHER, ran);
        expect(run("disable", "Alice").code).toBe(0);
        expect(readFileSync(etc(`${OS_USER}.members`), "utf8")).toBe(
          `${OTHER}\n${USER_ID}\n`,
        );
        expect(readFileSync(etc(`${OS_USER}.made`), "utf8")).toBe(`${OTHER}\n`);
      });

  // The mark names Alice, so only the other members can refuse.
  it("refuses --delete-user before any change while other members run as the user", () => {
    sharedDisable({ ok: true, userStays: true }, ["Bob"], USER_ID);
    const result = run("disable", "Alice", "--delete-user");
    expect(result.code).toBe(1);
    expect(result.stderr.length).toBeGreaterThan(0);
    expect(sent("disable")).toBeNull();
    expectSharedUserKept(USER_ID);
    expect(called("systemctl")).toBe(false);
  });

  it("tears the user down at the disable of the last member on it, whoever's id the mark holds", () => {
    sharedDisable({ ok: true }, []);
    const result = run("disable", "Alice", "--delete-user");
    expect(result.code).toBe(0);
    expect(log()).toContain(`systemctl disable --now ${UNIT}`);
    expect(log()).toContain(`userdel --remove ${OS_USER}`);
    expect(existsSync(etc(`${OS_USER}.made`))).toBe(false);
    expect(existsSync(etc(`${OS_USER}.members`))).toBe(false);
  });

  // D1: one enable or disable per OS user at a time; a second refuses at
  // once, before any change (a go-on can run for hours).
  describe("while another enable or disable of the user runs", () => {
    let holder: ReturnType<typeof Bun.spawn> | null = null;
    afterEach(() => {
      holder?.kill();
      holder = null;
    });
    function hold(): void {
      const lock = etc(`${OS_USER}.lock`);
      // -o: the sleep does not hold the lock, so a kill of flock frees it.
      holder = Bun.spawn(["flock", "-o", lock, "sleep", "30"]);
      // Held once flock -n cannot take it.
      for (let i = 0; i < 200; i++) {
        if (spawnSync("flock", ["-n", lock, "true"]).status !== 0) return;
        spawnSync("sleep", ["0.01"]);
      }
      throw new Error("the lock was never held");
    }

    it("refuses an enable before any change, and a disable before it asks the office to disable", async () => {
      madeForOther(["Bob"]);
      hold();
      const enable = run("enable", "Alice");
      expect(enable.code).not.toBe(0);
      expect(enable.stderr.length).toBeGreaterThan(0);
      expect(sent("prepare")).toBeNull();
      expect(sent("go-on")).toBeNull();
      sharedDisable({ ok: true });
      const disable = run("disable", "Alice");
      expect(disable.code).not.toBe(0);
      expect(sent("disable")).toBeNull();
      expectSharedUserKept();
      expect(called("systemctl")).toBe(false);
      expect(called("install -d")).toBe(false);
      // The enabling condition: once it is free, the same enable joins.
      holder!.kill();
      await holder!.exited;
      holder = null;
      madeForOther(["Bob"]);
      expect(run("enable", "Alice").code).toBe(0);
    });
  });
});

// Inside the container (DEPLOYMENT_KIND=inside-container): no systemd, and
// every change under /var/data/members goes through the helper, which works
// on checked folder fds; the command itself never makes, chmods or removes a
// path there, because the office user can replace /var/data/members.
describe("in the container", () => {
  const HELPER_CALL = "python3 -I /helper";
  const HOME = `/var/data/members/home/${OS_USER}`;
  beforeEach(() => {
    writeFileSync(
      join(root, "update.conf"),
      `SERVICE_USER=office\nSTATE_ROOT=${root}/state\nSERVICE_KIND=system\nDEPLOYMENT_KIND=inside-container\n`,
    );
    // No systemd in the container.
    rmSync(join(root, "systemd"), { recursive: true });
  });

  // The calls that change the box or the office, in order.
  const changes = () =>
    log().filter((line) =>
      [
        "python3",
        "groupadd",
        "groupdel",
        "useradd",
        "userdel",
        "usermod",
        "curl",
        "systemctl",
        "loginctl",
        "install",
        "chmod",
        "rm",
        "pkill",
        "setpriv",
      ].some((name) => line.startsWith(`${name} `)),
    );
  const curl = (verb: string) =>
    expect.stringMatching(new RegExp(`^curl .*/member-user/${verb}$`));

  it("enables with ids above every record, the helper for the folders, and the loop for the unit", () => {
    writeFileSync(join(root, "next-id"), "1007\n");
    const result = run("enable", "Alice");
    expect(result.code).toBe(0);
    // Task 12c796b2: the second info, under the lock, asks who runs as
    // the user.
    expect(changes()).toEqual([
      curl("info"),
      curl("info"),
      `${HELPER_CALL} next-id`,
      `groupadd -g 1007 ${OS_USER}`,
      `useradd -M -u 1007 -g 1007 -d ${HOME} -s /bin/bash ${OS_USER}`,
      `${HELPER_CALL} add ${OS_USER} 1007 1007 ${USER_ID}`,
      curl("prepare"),
      `${HELPER_CALL} start ${OS_USER}`,
      curl("go-on"),
    ]);
    expect(sent("prepare")).toEqual({
      member: USER_ID,
      osUser: OS_USER,
      uid: 1007,
    });
    expect(sent("go-on")).toEqual({
      member: USER_ID,
      osUser: OS_USER,
      uid: 1007,
    });
    expect(existsSync(share())).toBe(false);
  });

  it("refuses before any change when the helper gives no number", () => {
    for (const setup of [
      () => fail("python3", "next-id"),
      () => writeFileSync(join(root, "next-id"), "1007; id\n"),
    ]) {
      rmSync(join(root, "log"), { force: true });
      rmSync(join(root, "fail"), { recursive: true, force: true });
      setup();
      expect(run("enable", "Alice").code).toBe(1);
      expect(changes()).toEqual([
        curl("info"),
        curl("info"),
        `${HELPER_CALL} next-id`,
      ]);
    }
  });

  // What each failing step leaves to undo, in the order of the undo: the
  // runner first, then the folders and the record, then the user and the
  // group. userdel never has --remove: the home goes through the helper.
  const undo = {
    loop: `${HELPER_CALL} stop ${OS_USER}`,
    record: `${HELPER_CALL} delete ${OS_USER} ${USER_ID}`,
    user: `userdel ${OS_USER}`,
    group: `groupdel ${OS_USER}`,
  };
  const all = [undo.loop, undo.record, undo.user, undo.group];
  const failures: [string, () => void, string[]][] = [
    ["groupadd fails", () => fail("groupadd"), []],
    ["useradd fails", () => fail("useradd"), [undo.group]],
    [
      "the helper cannot record the user",
      () => fail("python3", " add "),
      [undo.user, undo.group],
    ],
    [
      "the office cannot prepare",
      () => answer("prepare", 500, { ok: false, message: "no" }),
      [undo.record, undo.user, undo.group],
    ],
    ["the loop does not start", () => fail("python3", " start "), all],
    [
      "the user can become root",
      () => writeFileSync(join(root, "groups"), `${OS_USER} sudo\n`),
      all,
    ],
    [
      "the office does not take the user",
      () => answer("go-on", 200, { ok: true, ready: false, reason: "no" }),
      all,
    ],
  ];
  for (const [name, setup, expected] of failures)
    it(`undoes in reverse when ${name}`, () => {
      setup();
      expect(run("enable", "Alice").code).toBe(1);
      const undone = changes().filter((line) =>
        [
          `${HELPER_CALL} stop`,
          `${HELPER_CALL} delete`,
          "userdel",
          "groupdel",
        ].some((p) => line.startsWith(p)),
      );
      expect(undone).toEqual(expected);
    });

  // An enable that the office cut during go-on: nothing is undone, and a
  // rerun checks the helper's mark, then starts the loop and goes on, with
  // no new user and nothing to undo.
  it("keeps the user when the office does not answer go-on, and a rerun finishes it", () => {
    rmSync(join(root, "answers", "go-on"));
    expect(run("enable", "Alice").code).toBe(1);
    const undoes = (line: string) =>
      [
        `${HELPER_CALL} stop`,
        `${HELPER_CALL} delete`,
        "userdel",
        "groupdel",
      ].some((p) => line.startsWith(p));
    expect(changes().filter(undoes)).toEqual([]);

    answer("go-on", 200, { ok: true, ready: true });
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      role: "member",
      userName: OS_USER,
      osUser: { name: OS_USER, uid: 2001 },
    });
    rmSync(join(root, "log"));
    expect(run("enable", "Alice").code).toBe(0);
    expect(changes()).toEqual([
      curl("info"),
      curl("info"),
      `${HELPER_CALL} made-id ${OS_USER}`,
      curl("prepare"),
      `${HELPER_CALL} start ${OS_USER}`,
      curl("go-on"),
      // Task 7db754d2: the member ran on the user once go-on took them.
      `${HELPER_CALL} ran-add ${OS_USER} ${USER_ID}`,
    ]);
  });

  it("keeps the user when the office answers go-on that it keeps its record", () => {
    answer("go-on", 200, { ok: false, ready: false, kept: true, reason: "no" });
    expect(run("enable", "Alice").code).toBe(1);
    const undoes = (line: string) =>
      [
        `${HELPER_CALL} stop`,
        `${HELPER_CALL} delete`,
        "userdel",
        "groupdel",
      ].some((p) => line.startsWith(p));
    expect(changes().filter(undoes)).toEqual([]);
  });

  it("refuses a rerun before any change when the helper did not make the user", () => {
    rmSync(join(root, "answers", "go-on"));
    expect(run("enable", "Alice").code).toBe(1);
    answer("go-on", 200, { ok: true, ready: true });
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      role: "member",
      userName: OS_USER,
      osUser: { name: OS_USER, uid: 2001 },
    });
    fail("python3", "made-id");
    rmSync(join(root, "log"));
    expect(run("enable", "Alice").code).toBe(1);
    expect(changes()).toEqual([
      curl("info"),
      curl("info"),
      `${HELPER_CALL} made-id ${OS_USER}`,
    ]);
  });

  function isolatedHere() {
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      role: "member",
      userName: OS_USER,
      osUser: { name: OS_USER, uid: 1007 },
    });
  }

  // Task 41ecf13c: the account expires before the helper ends the user's
  // processes, as on a host install.
  // Task 7db754d2: the helper's ran-add records the member as one that ran
  // on the user; the order of the other steps is the property here.
  const RAN_ADD = `${HELPER_CALL} ran-add ${OS_USER} ${USER_ID}`;
  const withoutRanAdd = () => changes().filter((l) => l !== RAN_ADD);

  it("disable asks the office, expires the account, stops the loop, then keeps the record locked", () => {
    isolatedHere();
    expect(run("disable", "Alice").code).toBe(0);
    expect(changes()).toContain(RAN_ADD);
    expect(withoutRanAdd()).toEqual([
      curl("info"),
      curl("disable"),
      `usermod --lock --expiredate 1 ${OS_USER}`,
      `${HELPER_CALL} stop ${OS_USER}`,
      `${HELPER_CALL} lock ${OS_USER}`,
    ]);
  });

  it("disable --delete-user checks the mark first, expires the account, and removes the folders through the helper before the user", () => {
    isolatedHere();
    expect(run("disable", "Alice", "--delete-user").code).toBe(0);
    expect(withoutRanAdd()).toEqual([
      curl("info"),
      `${HELPER_CALL} made-id ${OS_USER}`,
      curl("disable"),
      `usermod --lock --expiredate 1 ${OS_USER}`,
      `${HELPER_CALL} stop ${OS_USER}`,
      `${HELPER_CALL} delete ${OS_USER} ${USER_ID}`,
      `userdel ${OS_USER}`,
      `groupdel ${OS_USER}`,
    ]);
  });

  // Task 0410d3d9, as on a host install.
  it("disable --delete-user keeps the record, locked, when a conversation stays in the home", () => {
    isolatedHere();
    answer("disable", 200, {
      ok: true,
      warnings: ["stays one"],
      conversationsStay: true,
    });
    expect(run("disable", "Alice", "--delete-user").code).toBe(0);
    expect(withoutRanAdd()).toEqual([
      curl("info"),
      `${HELPER_CALL} made-id ${OS_USER}`,
      curl("disable"),
      `usermod --lock --expiredate 1 ${OS_USER}`,
      `${HELPER_CALL} stop ${OS_USER}`,
      `${HELPER_CALL} lock ${OS_USER}`,
    ]);
  });

  it("disable --delete-user of a user it did not make changes nothing", () => {
    isolatedHere();
    fail("python3", "made-id");
    expect(run("disable", "Alice", "--delete-user").code).toBe(1);
    expect(withoutRanAdd()).toEqual([
      curl("info"),
      `${HELPER_CALL} made-id ${OS_USER}`,
    ]);
  });

  // Task 12c796b2: a user the helper made for another member. A join starts
  // no loop (the helper's start ends every process of the uid, the other
  // members' runner included); a reopen of a user no member runs as clears
  // the record's lock first; a disable of one of several changes nothing.
  // ran: the members the helper's ran-on answers yes for (task 7db754d2).
  function madeHereForOther(
    onUser: string[],
    osUser: object | null,
    ran: string[] = ["u-first", USER_ID],
  ): void {
    mkdirSync(join(root, "users"), { recursive: true });
    writeFileSync(join(root, "users", OS_USER), "");
    writeFileSync(join(root, "made-id"), "u-first\n");
    writeFileSync(join(root, "ran-on"), ran.map((id) => `${id}\n`).join(""));
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      role: "member",
      userName: OS_USER,
      osUser,
      state: osUser ? "isolated" : "none",
      onUser,
    });
  }
  const makesOrEnds = (line: string) =>
    [
      `${HELPER_CALL} next-id`,
      `${HELPER_CALL} add`,
      `${HELPER_CALL} start`,
      `${HELPER_CALL} stop`,
      `${HELPER_CALL} delete`,
      `${HELPER_CALL} lock`,
      "groupadd",
      "groupdel",
      "useradd",
      "userdel",
      "usermod",
    ].some((p) => line.startsWith(p));

  it("joins a user the helper made for another member: no new user, no loop start, prepare and go-on, then records the member", () => {
    madeHereForOther(["Bob"], null, ["u-first"]);
    expect(run("enable", "Alice").code).toBe(0);
    expect(changes().filter(makesOrEnds)).toEqual([]);
    const body = { member: USER_ID, osUser: OS_USER, uid: 2001 };
    expect(sent("prepare")).toEqual(body);
    expect(sent("go-on")).toEqual(body);
    // Task 7db754d2: ran-add once go-on took the member.
    expectOrder([
      ["go-on", changes().findIndex((l) => /\/member-user\/go-on$/.test(l))],
      ["ran-add", changes().indexOf(RAN_ADD)],
    ]);
  });

  it("undoes nothing of a joined user, and records no member, when the office refuses go-on", () => {
    madeHereForOther(["Bob"], null, ["u-first"]);
    answer("go-on", 200, { ok: false, ready: false, reason: "no" });
    expect(run("enable", "Alice").code).toBe(1);
    expect(sent("go-on")).not.toBeNull();
    expect(changes().filter(makesOrEnds)).toEqual([]);
    expect(changes()).not.toContain(RAN_ADD);
  });

  // Task 7db754d2: only for a member that ran on the user (the helper's
  // ran-on), and refused before any change for another one.
  it("refuses to reopen a user the helper made for a member that never ran on it, before any change", () => {
    madeHereForOther([], null, ["u-first"]);
    const result = run("enable", "Alice");
    expect(result.code).toBe(1);
    expect(result.stderr.length).toBeGreaterThan(0);
    expect(changes()).toContain(`${HELPER_CALL} ran-on ${OS_USER} ${USER_ID}`);
    expect(
      changes().filter(
        (l) =>
          makesOrEnds(l) ||
          l.startsWith(`${HELPER_CALL} unlock`) ||
          l.startsWith(`${HELPER_CALL} ran-add`),
      ),
    ).toEqual([]);
    expect(sent("prepare")).toBeNull();
    expect(sent("go-on")).toBeNull();
  });

  it("reopens a user the helper made that no member runs as: unlock, then the loop, then go-on", () => {
    madeHereForOther([], null);
    expect(run("enable", "Alice").code).toBe(0);
    const unlock = changes().indexOf(`${HELPER_CALL} unlock ${OS_USER}`);
    const start = changes().indexOf(`${HELPER_CALL} start ${OS_USER}`);
    expect(unlock).toBeGreaterThan(-1);
    expect(start).toBeGreaterThan(unlock);
    expect(sent("go-on")).toEqual({
      member: USER_ID,
      osUser: OS_USER,
      uid: 2001,
    });
    expect(called("useradd")).toBe(false);
  });

  // Task 41ecf13c (G2): the root check before the record opens.
  it("refuses to reopen a user that can become root before its record opens or its loop starts", () => {
    madeHereForOther([], null);
    writeFileSync(join(root, "groups"), `${OS_USER} sudo\n`);
    expect(run("enable", "Alice").code).toBe(1);
    expect(called(`id -Gn ${OS_USER}`)).toBe(true);
    expect(
      changes().filter(
        (l) =>
          l.startsWith(`${HELPER_CALL} unlock`) ||
          l.startsWith(`${HELPER_CALL} start`),
      ),
    ).toEqual([]);
    expect(sent("prepare")).toBeNull();
    expect(sent("go-on")).toBeNull();
  });

  // The undo of a reopen locks the record before the helper ends the
  // user's processes.
  it("locks a reopened record again, then ends the user's processes, when the office refuses its go-on", () => {
    madeHereForOther([], null);
    answer("go-on", 200, { ok: false, ready: false, reason: "no" });
    expect(run("enable", "Alice").code).toBe(1);
    const calls = changes();
    expectOrder([
      ["lock", calls.lastIndexOf(`${HELPER_CALL} lock ${OS_USER}`)],
      ["stop", calls.lastIndexOf(`${HELPER_CALL} stop ${OS_USER}`)],
    ]);
  });

  it("disable of one of several members on the user stops nothing, keeps the record open and records the member", () => {
    madeHereForOther(["Bob"], { name: OS_USER, uid: 2001 });
    answer("disable", 200, { ok: true, userStays: true });
    expect(run("disable", "Alice").code).toBe(0);
    expect(sent("disable")).toEqual({ member: USER_ID });
    expect(changes().filter(makesOrEnds)).toEqual([]);
    expect(changes()).toContain(RAN_ADD);
  });

  it("the container conf of the host still points to docker exec", () => {
    writeFileSync(
      join(root, "update.conf"),
      `SERVICE_USER=office\nSTATE_ROOT=${root}/state\nSERVICE_KIND=system\nDEPLOYMENT_KIND=container\n`,
    );
    expect(run("enable", "Alice").code).toBe(1);
    expect(changes()).toEqual([]);
  });
});

describe("the runner unit", () => {
  const text = readFileSync(UNIT_FILE, "utf8");
  const value = (key: string) =>
    text
      .split("\n")
      .filter((line) => line.startsWith(`${key}=`))
      .map((line) => line.slice(key.length + 1));

  it("runs the share's runtime as the member, with paths from the instance name only", () => {
    expect(value("User")).toEqual(["%i"]);
    const [exec] = value("ExecStart");
    const argv = exec.split(" ");
    // systemd does not expand a variable in the executable position.
    expect(argv[0]).toBe("/var/lib/isomux-share/%i/runtime/current/bun");
    expect(argv[1]).toBe("/var/lib/isomux-share/%i/runtime/current/runner.js");
    expect(argv.slice(2)).toEqual([
      "runner",
      "--socket",
      "/run/isomux-runner-%i/runner.sock",
      "--server-uid",
      "${ISOMUX_OFFICE_UID}",
      "--socket-mode",
      "0666",
    ]);
    expect(value("RuntimeDirectory")).toEqual(["isomux-runner-%i"]);
    expect(value("RuntimeDirectoryMode")).toEqual(["0711"]);
    expect(value("EnvironmentFile")).toEqual([
      "/etc/isomux/member-runner/%i.env",
    ]);
  });

  // Task 82adfb7c: systemd's default, "stop", ends every agent of the member
  // when the kernel kills one build for its memory.
  it("goes on after an out-of-memory kill of one process", () => {
    expect(value("OOMPolicy")).toEqual(["continue"]);
  });

  it("keeps restarting without a start limit, with no new privileges and a private /tmp", () => {
    expect(value("Restart")).toEqual(["always"]);
    expect(Number(value("RestartSec")[0])).toBeGreaterThan(0);
    expect(value("StartLimitIntervalSec")).toEqual(["0"]);
    expect(text.indexOf("StartLimitIntervalSec")).toBeLessThan(
      text.indexOf("[Service]"),
    );
    expect(value("NoNewPrivileges")).toEqual(["yes"]);
    expect(value("PrivateTmp")).toEqual(["yes"]);
  });
});

describe("install.sh", () => {
  it("installs the command and the unit from its embedded copies, root's (it runs as root), 0755 and 0644", () => {
    const out = join(root, "out");
    const script = `
set -euo pipefail
DRY_RUN=
MEMBER_USER_PATH=/usr/local/sbin/isomux-member-user
MEMBER_RUNNER_UNIT=/etc/systemd/system/isomux-member-runner@.service
write_file() { mkdir -p "$(dirname "${out}$1")"; cat > "${out}$1"; echo "$1 $2" >> "${out}/modes"; }
systemctl() { echo "systemctl $*" >> "${out}/modes"; }
eval "$(awk '/^install_member_user_command[(][)]/{f=1} f{print} f&&/^ISOMUX_MEMBER_RUNNER_UNIT$/{u=1} u&&/^}$/{exit}' "${REPO}/deploy/install.sh")"
install_member_user_command
`;
    mkdirSync(out);
    const result = spawnSync("bash", ["-c", script], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(
      readFileSync(join(out, "modes"), "utf8").split("\n").filter(Boolean),
    ).toEqual([
      "/usr/local/sbin/isomux-member-user 755",
      "/etc/systemd/system/isomux-member-runner@.service 644",
      "systemctl daemon-reload",
    ]);
    expect(
      readFileSync(join(out, "usr/local/sbin/isomux-member-user"), "utf8"),
    ).toBe(readFileSync(COMMAND, "utf8"));
    expect(
      readFileSync(
        join(out, "etc/systemd/system/isomux-member-runner@.service"),
        "utf8",
      ),
    ).toBe(text());
  });
  const text = () => readFileSync(UNIT_FILE, "utf8");
});

// Task e15a82e7: enable --existing-user runs the member's agents as a
// person's existing OS user. Root adds only Isomux's parts (the share, the
// env file, the linger, the unit and a root-owned .adopted mark). It never
// makes, changes, locks or deletes the user or its home, and never ends the
// user's processes: they include the person's own sessions. disable removes
// only Isomux's parts, and puts the linger back as it was before the enable.
describe("an existing OS user", () => {
  const PERSON = "alice";
  const PERSON_UID = 2002;
  const PERSON_UNIT = `isomux-member-runner@${PERSON}.service`;
  const home = () => join(root, "people", PERSON);
  const mark = () => etc(`${PERSON}.adopted`);
  const personShare = () => join(root, "share", PERSON);

  function passwd(name: string, line: string): void {
    mkdirSync(join(root, "passwd"), { recursive: true });
    writeFileSync(join(root, "passwd", name), `${line}\n`);
  }
  // Task 41ecf13c: the group entry of a gid ("" for no such group).
  function group(gid: number, line: string): void {
    mkdirSync(join(root, "group"), { recursive: true });
    writeFileSync(join(root, "group", String(gid)), line ? `${line}\n` : "");
  }
  // One line per path: a second call for a path replaces its line.
  function owner(path: string, uid: number): void {
    const file = join(root, "stat-owner");
    const old = existsSync(file) ? readFileSync(file, "utf8") : "";
    const kept = old
      .split("\n")
      .filter((l) => l && !l.startsWith(`${path} `))
      .map((l) => `${l}\n`)
      .join("");
    writeFileSync(file, `${kept}${path} ${uid}\n`);
  }
  // The person: a passwd line, a home of their own (0750, with a file of
  // theirs in it). Each field can be changed for one case.
  function person(
    over: { uid?: number; gid?: number; home?: string; shell?: string } = {},
  ): void {
    const uid = over.uid ?? PERSON_UID;
    passwd(
      PERSON,
      `${PERSON}:x:${uid}:${over.gid ?? uid}:Alice:${over.home ?? home()}:${over.shell ?? "/bin/bash"}`,
    );
    owner(home(), uid);
    owner(join(home(), ".isomux-agent"), uid);
  }
  function lingers(): void {
    mkdirSync(join(root, "linger"), { recursive: true });
    writeFileSync(join(root, "linger", PERSON), "");
  }
  function memberInfo(osUser: { name: string; uid: number } | null): void {
    answer("info", 200, {
      ok: true,
      userId: USER_ID,
      role: "member",
      userName: OS_USER,
      osUser,
      ...(osUser ? { state: "isolated" } : { state: "none" }),
    });
  }
  // Forget the calls of an earlier run.
  function fresh(): void {
    rmSync(join(root, "log"), { force: true });
    for (const verb of ["info", "prepare", "go-on", "disable"])
      rmSync(join(root, `sent-${verb}`), { force: true });
  }
  const adopt = (...extra: string[]) =>
    run("enable", "Alice", "--existing-user", PERSON, ...extra);

  beforeEach(() => {
    shimOsUser = PERSON;
    mkdirSync(home(), { recursive: true });
    chmodSync(home(), 0o750);
    writeFileSync(join(home(), "notes.txt"), "the person's own file\n");
    mkdirSync(join(root, "office-home"));
    passwd("office", `office:x:1000:1000::${root}/office-home:/bin/bash`);
    person();
  });

  // The person's account and home are as they were.
  function expectPersonUntouched(): void {
    for (const change of ["useradd", "userdel", "usermod", "pkill", "setpriv"])
      expect([change, called(change)]).toEqual([change, false]);
    expect(called("loginctl terminate-user")).toBe(false);
    expect(called("crontab -r")).toBe(false);
    expect(existsSync(join(root, "passwd", PERSON))).toBe(true);
    expect(statSync(home()).mode & 0o777).toBe(0o750);
    expect(readFileSync(join(home(), "notes.txt"), "utf8")).toBe(
      "the person's own file\n",
    );
  }
  // None of Isomux's parts are left.
  function expectNoIsomuxParts(): void {
    expect(existsSync(personShare())).toBe(false);
    expect(existsSync(etc(`${PERSON}.env`))).toBe(false);
    expect(existsSync(mark())).toBe(false);
    expect(existsSync(etc(`${PERSON}.made`))).toBe(false);
  }
  const goOnAt = () =>
    log().findIndex(
      (l) => l.startsWith("curl ") && l.endsWith("/member-user/go-on"),
    );

  it("adds the share, the mark, the linger and the unit, has the office prepare, and tells go-on the user is adopted", () => {
    const result = adopt();
    expect(result.code).toBe(0);
    expectPersonUntouched();
    expect(readFileSync(mark(), "utf8").split("\n")[0]).toBe(USER_ID);
    expect(statSync(mark()).mode & 0o777).toBe(0o600);
    expect(existsSync(etc(`${PERSON}.made`))).toBe(false);
    expect(statSync(personShare()).mode & 0o7777).toBe(0o2750);
    expect(readFileSync(etc(`${PERSON}.env`), "utf8")).toBe(
      "ISOMUX_OFFICE_UID=1000\n",
    );
    expect(log()).toContain(`loginctl enable-linger ${PERSON}`);
    expect(log()).toContain(`systemctl enable --now ${PERSON_UNIT}`);
    expect(sent("prepare")).toEqual({
      member: USER_ID,
      osUser: PERSON,
      uid: PERSON_UID,
    });
    expect(sent("go-on")).toEqual({
      member: USER_ID,
      osUser: PERSON,
      uid: PERSON_UID,
      adopted: true,
    });
    // The root check runs before go-on, after the unit.
    expect(at("sudo -n -l -U")).toBeGreaterThan(at("systemctl enable --now"));
    expect(at("sudo -n -l -U")).toBeLessThan(goOnAt());
  });

  it("reads the uid range of login users from login.defs", () => {
    writeFileSync(
      join(root, "login.defs"),
      "# a comment\nUID_MIN\t\t\t  500\nUID_MAX\t\t\t60000\n",
    );
    person({ uid: 600 });
    expect(adopt().code).toBe(0);
    expect(sent("go-on")?.uid).toBe(600);
  });

  it("takes an agent space that an earlier enable left: a 0700 folder of the user", () => {
    mkdirSync(join(home(), ".isomux-agent"), { mode: 0o700 });
    chmodSync(join(home(), ".isomux-agent"), 0o700);
    expect(adopt().code).toBe(0);
  });

  it("does not take --user and --existing-user together", () => {
    const result = run(
      "enable",
      "Alice",
      "--user",
      "isomux-x",
      "--existing-user",
      PERSON,
    );
    expect(result.code).toBe(2);
    expect(log().filter((l) => l.startsWith("curl")).length).toBe(0);
  });

  // Each case changes one property of the person, the member or the box.
  const refusals: [string, () => void, string?][] = [
    // Task 41ecf13c (G1): the share takes the user's primary group, so the
    // group must be the user's own.
    [
      "another user has the user's primary group as theirs",
      () => passwd("bob", `bob:x:2003:${PERSON_UID}::/home/bob:/bin/bash`),
    ],
    [
      "the group entry of the user's primary group lists another user",
      () => group(PERSON_UID, `${PERSON}:x:${PERSON_UID}:${PERSON},carol`),
    ],
    [
      "the office's user has the user's primary group as its own",
      () =>
        passwd(
          "office",
          `office:x:1000:${PERSON_UID}::${root}/office-home:/bin/bash`,
        ),
    ],
    [
      "the user's primary group is a common group of another name",
      () => {
        person({ gid: 100 });
        group(100, "users:x:100:");
      },
    ],
    ["the user's primary group cannot be read", () => group(PERSON_UID, "")],
    ["the user does not exist", () => {}, "carol"],
    ["the name is not a user name", () => {}, "alice/../x"],
    ["the uid is 0", () => person({ uid: 0 })],
    ["the uid is the office's", () => person({ uid: 1000 })],
    [
      "the user is the office's user",
      () => owner(join(root, "office-home"), 1000),
      "office",
    ],
    ["the uid is below the login range", () => person({ uid: 999 })],
    ["the uid is above the login range", () => person({ uid: 60001 })],
    [
      "login.defs puts the uid below the login range",
      () => writeFileSync(join(root, "login.defs"), "UID_MIN 3000\n"),
    ],
    ["the shell is nologin", () => person({ shell: "/usr/sbin/nologin" })],
    ["the shell is false", () => person({ shell: "/bin/false" })],
    [
      "another uid owns the home",
      () => {
        writeFileSync(join(root, "stat-owner"), "");
        owner(home(), 2999);
      },
    ],
    [
      "the home is a link",
      () => {
        const link = join(root, "people", "link");
        symlinkSync(home(), link);
        person({ home: link });
        owner(link, PERSON_UID);
      },
    ],
    [
      "the home does not exist",
      () => person({ home: join(root, "people", "gone") }),
    ],
    ["the home is /", () => person({ home: "/" })],
    [
      "the home is not normalised",
      () => {
        // The same folder, owned by the user: only the path's form differs.
        const odd = `${root}/people/../people/${PERSON}`;
        person({ home: odd });
        owner(odd, PERSON_UID);
      },
    ],
    [
      "the home is in the office's state root",
      () => {
        const inState = join(root, "state", PERSON);
        mkdirSync(inState);
        person({ home: inState });
        owner(inState, PERSON_UID);
      },
    ],
    [
      "the home is the office's home",
      () => {
        person({ home: join(root, "office-home") });
        owner(join(root, "office-home"), PERSON_UID);
      },
    ],
    [
      "the home holds the office's home",
      () => {
        const officeHome = join(home(), "office");
        mkdirSync(officeHome);
        passwd("office", `office:x:1000:1000::${officeHome}:/bin/bash`);
      },
    ],
    [
      "the agent space is open to others",
      () => mkdirSync(join(home(), ".isomux-agent"), { mode: 0o755 }),
    ],
    [
      "the agent space is a link",
      () => {
        mkdirSync(join(root, "elsewhere"), { mode: 0o700 });
        symlinkSync(join(root, "elsewhere"), join(home(), ".isomux-agent"));
      },
    ],
    [
      "another uid owns the agent space",
      () => {
        mkdirSync(join(home(), ".isomux-agent"), { mode: 0o700 });
        writeFileSync(join(root, "stat-owner"), "");
        owner(home(), PERSON_UID);
        owner(join(home(), ".isomux-agent"), 2999);
      },
    ],
    [
      "the member already runs as another OS user",
      () => memberInfo({ name: "isomux-old", uid: 2999 }),
    ],
    [
      "the install is the container's",
      () => {
        writeFileSync(
          join(root, "update.conf"),
          `SERVICE_USER=office\nSTATE_ROOT=${root}/state\nSERVICE_KIND=system\nDEPLOYMENT_KIND=inside-container\n`,
        );
        rmSync(join(root, "systemd"), { recursive: true });
      },
    ],
  ];
  for (const [name, setup, user] of refusals)
    it(`refuses before any change when ${name}`, () => {
      setup();
      const result = run("enable", "Alice", "--existing-user", user ?? PERSON);
      expect(result.code).not.toBe(0);
      expect(result.stderr.length).toBeGreaterThan(0);
      for (const change of [
        "useradd",
        "userdel",
        "usermod",
        "groupadd",
        "install -d",
        "loginctl",
        "systemctl",
        "pkill",
        "setpriv",
        "python3",
      ])
        expect([change, called(change)]).toEqual([change, false]);
      expect(sent("prepare")).toBeNull();
      expect(sent("go-on")).toBeNull();
      expect(existsSync(personShare())).toBe(false);
      expect(existsSync(etc(`${PERSON}.env`))).toBe(false);
      expect(statSync(home()).mode & 0o777).toBe(0o750);
    });

  // A failure after the first change: Isomux's parts go, the person's
  // account, home and processes stay, and the linger is as it was.
  const failures: [string, () => void][] = [
    [
      "the office refuses prepare",
      () =>
        answer("prepare", 500, {
          ok: false,
          error: "prepare_failed",
          message: "disk full",
        }),
    ],
    ["the unit does not start", () => fail("systemctl", "enable")],
    [
      "the office does not take the OS user",
      () =>
        answer("go-on", 200, {
          ok: false,
          ready: false,
          reason: "the runner did not connect",
        }),
    ],
  ];
  for (const [name, setup] of failures)
    for (const lingered of [false, true])
      it(`undoes only its own parts when ${name}, with the linger ${lingered ? "on" : "off"} before`, () => {
        setup();
        if (lingered) lingers();
        const result = adopt();
        expect(result.code).toBe(1);
        expectPersonUntouched();
        expectNoIsomuxParts();
        if (called("systemctl enable"))
          expect(log()).toContain(`systemctl disable --now ${PERSON_UNIT}`);
        // The linger was enabled before each of these failures.
        expect(log()).toContain(`loginctl enable-linger ${PERSON}`);
        expect(log().includes(`loginctl disable-linger ${PERSON}`)).toBe(
          !lingered,
        );
      });

  // Nil, 2026-11-17: a person's user that can become root is accepted, and
  // the page warns. go-on hears rootCapable; a user the command makes is
  // still refused (the enable cases above).
  const rootWays: [string, () => void][] = [
    [
      "in a privileged group",
      () => writeFileSync(join(root, "groups"), `${PERSON} sudo\n`),
    ],
    [
      "with a sudo rule",
      () => {
        // A logging shim, as the others are.
        writeFileSync(
          join(root, "bin", "sudo"),
          `#!/usr/bin/env bash\nprintf '%s' sudo >> "$T/log"; printf ' %q' "$@" >> "$T/log"; echo >> "$T/log"\necho "User may run the following commands: (ALL) ALL"\n`,
        );
        chmodSync(join(root, "bin", "sudo"), 0o755);
      },
    ],
  ];
  for (const [name, setup] of rootWays)
    it(`takes a user that can become root (${name}) and tells go-on`, () => {
      setup();
      const result = adopt();
      expect(result.code).toBe(0);
      expectPersonUntouched();
      expect(sent("go-on")).toEqual({
        member: USER_ID,
        osUser: PERSON,
        uid: PERSON_UID,
        adopted: true,
        rootCapable: true,
      });
      // The root check still ran, before go-on.
      expect(at("sudo -n -l -U")).toBeGreaterThan(-1);
      expect(at("sudo -n -l -U")).toBeLessThan(goOnAt());
    });

  describe("disable", () => {
    // A finished adopt, then the office's record of it.
    function adopted(lingered: boolean): void {
      if (lingered) lingers();
      expect(adopt().code).toBe(0);
      expect(existsSync(mark())).toBe(true);
      memberInfo({ name: PERSON, uid: PERSON_UID });
      fresh();
    }

    for (const lingered of [false, true])
      it(`removes only Isomux's parts and puts the linger back ${lingered ? "on" : "off"}`, () => {
        adopted(lingered);
        const result = run("disable", "Alice");
        expect(result.code).toBe(0);
        expect(sent("disable")).toEqual({ member: USER_ID });
        expect(log()).toContain(`systemctl disable --now ${PERSON_UNIT}`);
        expectPersonUntouched();
        expectNoIsomuxParts();
        expect(called("atrm")).toBe(false);
        expect(log().includes(`loginctl disable-linger ${PERSON}`)).toBe(
          !lingered,
        );
      });

    // The mark is the only thing on the box that says the user is a
    // person's own. When it is gone (a wiped /etc/isomux, a restore), disable
    // must still never end, lock or delete the user: only a user with this
    // member's .made mark gets those steps.
    it("never ends, locks or deletes the user when the mark is gone", () => {
      adopted(false);
      rmSync(mark());
      const result = run("disable", "Alice");
      expect(sent("disable")).toEqual({ member: USER_ID });
      expect(log()).toContain(`systemctl disable --now ${PERSON_UNIT}`);
      expect(result.code).toBe(0);
      expectPersonUntouched();
      expect(called("atrm")).toBe(false);
      expect(existsSync(personShare())).toBe(false);
      expect(existsSync(etc(`${PERSON}.env`))).toBe(false);
    });

    it("refuses --delete-user before any change", () => {
      adopted(false);
      const result = run("disable", "Alice", "--delete-user");
      expect(result.code).toBe(1);
      expect(result.stderr.length).toBeGreaterThan(0);
      expect(sent("disable")).toBeNull();
      for (const change of ["systemctl", "loginctl", "userdel", "usermod"])
        expect([change, called(change)]).toEqual([change, false]);
      expectPersonUntouched();
      expect(existsSync(personShare())).toBe(true);
      expect(existsSync(mark())).toBe(true);
    });
  });

  // Task 12c796b2: a person's user that another member's enable adopted.
  // The next member joins it as adopted, whatever the flag: the mark, the
  // linger, the share and the unit are the first member's, and stay.
  describe("that other members run as", () => {
    function adoptedForOther(onUser: string[], osUser: object | null): void {
      writeFileSync(mark(), "u-first\nlinger=0\n");
      mkdirSync(personShare(), { recursive: true });
      chmodSync(join(root, "share"), 0o755);
      chmodSync(personShare(), 0o2750);
      writeFileSync(etc(`${PERSON}.env`), "ISOMUX_OFFICE_UID=1000\n");
      answer("info", 200, {
        ok: true,
        userId: USER_ID,
        role: "member",
        userName: OS_USER,
        osUser,
        state: osUser ? "isolated" : "none",
        onUser,
      });
    }
    function expectAdoptKept(): void {
      expectPersonUntouched();
      expect(readFileSync(mark(), "utf8")).toBe("u-first\nlinger=0\n");
      expect(existsSync(personShare())).toBe(true);
      expect(existsSync(etc(`${PERSON}.env`))).toBe(true);
      for (const step of ["systemctl disable", "loginctl disable-linger"])
        expect([step, called(step)]).toEqual([step, false]);
    }

    for (const flag of ["--existing-user", "--user"])
      it(`joins it with ${flag}, and tells go-on the user is adopted`, () => {
        adoptedForOther(["Bob"], null);
        const result = run("enable", "Alice", flag, PERSON);
        expect(result.code).toBe(0);
        expect(sent("go-on")).toEqual({
          member: USER_ID,
          osUser: PERSON,
          uid: PERSON_UID,
          adopted: true,
        });
        expectAdoptKept();
      });

    it("undoes nothing when the office refuses the join's go-on", () => {
      adoptedForOther(["Bob"], null);
      answer("go-on", 200, {
        ok: false,
        ready: false,
        reason: "the runner did not connect",
      });
      const result = adopt();
      expect(result.code).toBe(1);
      expect(sent("go-on")).not.toBeNull();
      expectAdoptKept();
    });

    it("disable of one of them changes nothing on the user", () => {
      adoptedForOther(["Bob"], { name: PERSON, uid: PERSON_UID });
      answer("disable", 200, { ok: true, userStays: true });
      const result = run("disable", "Alice");
      expect(result.code).toBe(0);
      expect(sent("disable")).toEqual({ member: USER_ID });
      expectAdoptKept();
      expect(called("systemctl")).toBe(false);
    });
  });

  // Task 41ecf13c: the refusal names the group and the other users in it.
  it("names the other users in the user's primary group when it refuses", () => {
    group(PERSON_UID, `${PERSON}:x:${PERSON_UID}:carol`);
    passwd("bob", `bob:x:2003:${PERSON_UID}::/home/bob:/bin/bash`);
    const result = adopt();
    expect(result.code).toBe(1);
    for (const name of ["bob", "carol"])
      expect([name, result.stderr.includes(name)]).toEqual([name, true]);
    expect(existsSync(mark())).toBe(false);
  });

  it("names a primary group of another name when it refuses", () => {
    person({ gid: 100 });
    group(100, "users:x:100:");
    const result = adopt();
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("users");
    expect(existsSync(mark())).toBe(false);
  });

  it("takes a user whose primary group lists only itself and root, and has root as another user of it", () => {
    group(PERSON_UID, `${PERSON}:x:${PERSON_UID}:root,${PERSON}`);
    passwd("root", `root:x:0:${PERSON_UID}:root:/root:/bin/bash`);
    expect(adopt().code).toBe(0);
    expect(sent("go-on")).not.toBeNull();
  });

  describe("an adopt that go-on did not finish", () => {
    function cut(): void {
      rmSync(join(root, "answers", "go-on"));
      expect(adopt().code).toBe(1);
      expect(sent("go-on")).not.toBeNull();
      // Kept for the rerun: the office may hold the record.
      expect(existsSync(mark())).toBe(true);
      expect(existsSync(personShare())).toBe(true);
      expect(called("systemctl disable")).toBe(false);
      expect(called("loginctl disable-linger")).toBe(false);
      expectPersonUntouched();
      answer("go-on", 200, { ok: true, ready: true });
      memberInfo({ name: PERSON, uid: PERSON_UID });
      fresh();
    }

    for (const extra of [[], ["--existing-user", PERSON]])
      it(`finishes on a rerun of enable${extra.length ? " --existing-user" : ""}, and tells go-on the user is adopted`, () => {
        cut();
        const result = run("enable", "Alice", ...extra);
        expect(result.code).toBe(0);
        expectPersonUntouched();
        const body = { member: USER_ID, osUser: PERSON, uid: PERSON_UID };
        expect(sent("prepare")).toEqual(body);
        expect(sent("go-on")).toEqual({ ...body, adopted: true });
        for (const step of [
          `systemctl enable --now ${PERSON_UNIT}`,
          "sudo -n -l -U",
        ])
          expect([step, at(step) >= 0 && at(step) < goOnAt()]).toEqual([
            step,
            true,
          ]);
      });

    // Task 41ecf13c: a group shared since the first run is refused before
    // the rerun starts anything (check_existing_user runs first).
    it("refuses a rerun when another user joined the user's primary group since, before the linger or the unit", () => {
      cut();
      group(PERSON_UID, `${PERSON}:x:${PERSON_UID}:carol`);
      const result = run("enable", "Alice");
      expect(result.code).toBe(1);
      expect(
        log().filter(
          (l) =>
            l.startsWith("loginctl enable-linger") ||
            l.startsWith("systemctl enable"),
        ),
      ).toEqual([]);
      expect(sent("go-on")).toBeNull();
    });

    // RESUME_STEPS: the root check before the linger and the unit.
    it("reads the root check of a rerun before the linger and the unit", () => {
      cut();
      writeFileSync(join(root, "groups"), `${PERSON} sudo\n`);
      expect(run("enable", "Alice").code).toBe(0);
      expectOrder([
        ["root-check", at("sudo -n -l -U")],
        ["linger", at(`loginctl enable-linger ${PERSON}`)],
        ["unit-start", at(`systemctl enable --now ${PERSON_UNIT}`)],
      ]);
    });

    it("finishes the rerun of a user that can become root, and tells go-on so", () => {
      cut();
      writeFileSync(join(root, "groups"), `${PERSON} sudo\n`);
      const result = run("enable", "Alice");
      expect(result.code).toBe(0);
      expect(sent("go-on")).toEqual({
        member: USER_ID,
        osUser: PERSON,
        uid: PERSON_UID,
        adopted: true,
        rootCapable: true,
      });
    });

    // Task 12c796b2: the mark names the first member on the user; any
    // member's rerun on a marked user finishes as adopted.
    it("finishes a rerun when the mark names another member, and leaves the mark as it was", () => {
      cut();
      writeFileSync(mark(), "u-another\nlinger=0\n");
      const result = run("enable", "Alice");
      expect(result.code).toBe(0);
      expect(sent("go-on")).toEqual({
        member: USER_ID,
        osUser: PERSON,
        uid: PERSON_UID,
        adopted: true,
      });
      expect(readFileSync(mark(), "utf8")).toBe("u-another\nlinger=0\n");
      expectPersonUntouched();
    });
  });
});
