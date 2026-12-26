// Test support for the tests of the root command isomux-member-user
// (deploy/isomux-member-user.sh): the command runs as a test user with every
// external command a PATH shim that logs its argv, and a curl shim answers each
// admin.sock verb of the office from a table.
import { expect } from "bun:test";
import { spawnSync } from "child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";

export const REPO = join(import.meta.dir, "..");
export const COMMAND = join(REPO, "deploy", "isomux-member-user.sh");
export const UNIT_FILE = join(REPO, "deploy", "isomux-member-runner@.service");
export const USER_ID = "u-0123456789ab";
export const OS_USER = "isomux-alice";
export const UNIT = `isomux-member-runner@${OS_USER}.service`;

export let root: string;
// The user the id, sudo and getent shims answer for (OS_USER, or the
// existing user of the task e15a82e7 cases).
let shimOsUser = OS_USER;
export function setShimOsUser(name: string): void {
  shimOsUser = name;
}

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

export function answer(verb: string, status: number, body: object): void {
  mkdirSync(join(root, "answers"), { recursive: true });
  writeFileSync(
    join(root, "answers", verb),
    `${JSON.stringify(body)}\n${status}`,
  );
}

export function fail(name: string, match = ""): void {
  mkdirSync(join(root, "fail"), { recursive: true });
  writeFileSync(join(root, "fail", name), match);
}

// Each file of these tests runs the two around every test.
export function setUpShims(): void {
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
}

export function tearDownShims(): void {
  rmSync(root, { recursive: true, force: true });
}

export function run(...args: string[]) {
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
export const log = (): string[] =>
  existsSync(join(root, "log"))
    ? readFileSync(join(root, "log"), "utf8").split("\n").filter(Boolean)
    : [];
export const called = (prefix: string) =>
  log().some((line) => line.startsWith(prefix));
export const at = (prefix: string) =>
  log().findIndex((line) => line.startsWith(prefix));
export const sent = (verb: string) =>
  existsSync(join(root, `sent-${verb}`))
    ? JSON.parse(readFileSync(join(root, `sent-${verb}`), "utf8"))
    : null;
export const share = () => join(root, "share", OS_USER);
export const etc = (name: string) => join(root, "etc", name);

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
export const killAllAt = (uid: number) =>
  log().findIndex((line) => isKillAllAs(line, uid));

// The steps, by their index in the log, ran in the order given; a missing
// step is named.
export function expectOrder(steps: [string, number][]): void {
  expect(steps.filter(([, i]) => i < 0).map(([step]) => step)).toEqual([]);
  expect([...steps].sort((a, b) => a[1] - b[1]).map(([step]) => step)).toEqual(
    steps.map(([step]) => step),
  );
}

// Nothing of the enable is left: no user, no share, no marks, the unit and
// the linger undone when they were done.
export function expectNothingLeft(): void {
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
