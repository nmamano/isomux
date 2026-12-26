// The root command isomux-member-user (deploy/isomux-member-user.sh) at a
// disable that keeps the files, for a member with apps (task 0b07e33e). The
// office names the app units that may still run on the member's OS user
// (appsMayRun); root stops them there and asks again with the names
// (appsStopped). The properties:
// - each named unit is stopped, disabled and removed before the office forgets
//   the record, and again after (a runner that connected in between starts
//   it again); no unit of another member is touched;
// - a stop that fails keeps the record, the user and its runner, exits 1 and
//   names the app, unless the command closes the user anyway;
// - what root starts as the user holds none of root's descriptors and no
//   terminal, and its output never reaches root's.
//
// As in isomux-member-user.test.ts every external command is a PATH shim that
// logs its argv. The user manager is $T/units/<unit> (its ActiveState). setpriv
// ends or changes nothing real: a kill is logged, and another command runs as
// the test user with the shims on its PATH.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { spawnSync } from "child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";

const COMMAND = join(import.meta.dir, "isomux-member-user.sh");
const USER_ID = "u-0123456789ab";
const OS_USER = "isomux-alice";
const UID = 2001;
const RUNNER = `isomux-member-runner@${OS_USER}.service`;
const unitOf = (app: string) => `isomux-app-${app}.service`;
// What the user's own processes can print to root.
const NOISE = "noise-of-the-user";

let root: string;

const SHIMS: Record<string, string> = {
  id: `
if [[ $# == 1 && $1 == -u ]]; then echo 0; exit 0; fi
case "$1 $2" in
  "-u office") echo 1000 ;;
  "-u $OS_USER") cat "$T/uid" ;;
  "-g $OS_USER") echo 3001 ;;
  "-Gn $OS_USER") echo "$OS_USER" ;;
  *) exit 1 ;;
esac`,
  // With $T/other-account, Bob's account has Alice's uid.
  getent: `
if [[ $1 == passwd && -e $T/other-account && ( $2 == bob || $2 == "$(cat "$T/uid")" ) ]]; then
  echo "bob:x:$(cat "$T/uid"):3002::/home/bob:/bin/bash"; exit 0
fi
[[ $1 == passwd && $2 == "$OS_USER" && -d $T/home ]] || exit 2
echo "$OS_USER:x:$(cat "$T/uid"):3001::$T/home:/bin/bash"`,
  // The office. Its n-th answer to disable is $T/answers/disable.<n>. With
  // $T/comes-back, the member's runner starts these apps again at the second.
  curl: `
url=\${@: -1}; verb=\${url##*/}
body=; prev=
for a in "$@"; do [[ $prev == --data ]] && body=$a; prev=$a; done
awk '{print $6}' /proc/$$/stat > "$T/root-session"
readlink /proc/$$/fd/2 > "$T/root-stderr"
n=$(( $(cat "$T/count-$verb" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$T/count-$verb"
printf '%s\\n' "$body" > "$T/sent-$verb.$n"
if [[ $verb == disable && $n == 2 && -e $T/comes-back ]]; then
  for unit in $(cat "$T/comes-back"); do
    echo active > "$T/units/$unit"
    mkdir -p "$T/home/.config/systemd/user/default.target.wants"
    echo "[Service]" > "$T/home/.config/systemd/user/$unit"
    ln -sf "../$unit" "$T/home/.config/systemd/user/default.target.wants/$unit"
    [[ ! -e $T/then-stuck ]] || echo "$unit" >> "$T/stuck"
  done
fi
f=$T/answers/$verb.$n
[[ -e $f ]] || { echo "curl: (7) connection refused" >&2; exit 7; }
cat "$f"`,
  // The system manager only logs, but for the state of the user's manager.
  // The user manager: disable --now and stop end a unit that is not in
  // $T/stuck; one there takes the state that its test gives it.
  systemctl: `
if [[ $1 != --user ]]; then
  if [[ $1 == is-active ]]; then
    [[ -e $T/manager ]] && { echo active; exit 0; }
    echo inactive; exit 3
  fi
  exit 0
fi
shift
echo ${NOISE}; echo ${NOISE} >&2
[[ -e $T/manager ]] || exit 1
verb=$1; shift
unit=; value=
for a in "$@"; do
  case $a in --value) value=1 ;; *.service) unit=$a ;; esac
done
stuck() { [[ -e $T/stuck ]] && grep -qxF -- "$unit" "$T/stuck"; }
case $verb in
  disable | stop)
    if stuck; then
      [[ ! -e $T/stuck-state ]] || cat "$T/stuck-state" > "$T/units/$unit"
      exit 1
    fi
    [[ ! -e $T/units/$unit ]] || echo inactive > "$T/units/$unit"
    [[ $verb == stop ]] || rm -f "$T/home/.config/systemd/user/default.target.wants/$unit"
    ;;
  show | is-active)
    [[ -e $T/units/$unit ]] && state=$(cat "$T/units/$unit") || state=inactive
    [[ $state != unreadable ]] || exit 1
    [[ $verb == is-active || -n $value ]] && echo "$state" || echo "ActiveState=$state"
    ;;
esac
exit 0`,
  // Runs the command after the options as this user, and never a kill. An
  // env that clears the environment keeps what the shims need.
  setpriv: `
args=("$@")
while [[ $# -gt 0 && $1 == --* ]]; do shift; done
if [[ " $* " == *" kill "* ]]; then
  rm -f "$T/manager"; rm -f "$T"/units/*; exit 0
fi
readlink /proc/$$/fd/* > "$T/child-fds.$$" 2>/dev/null
readlink /proc/$$/fd/0 > "$T/child-stdin.$$"
awk '{print $6}' /proc/$$/stat > "$T/child-session.$$"
vars=(); clean=
if [[ \${1##*/} == env ]]; then
  shift
  while [[ $# -gt 0 ]]; do
    case $1 in -i | --ignore-environment) clean=1; shift ;; -*) shift ;; *=*) vars+=("$1"); shift ;; *) break ;; esac
  done
fi
[[ -n $clean ]] || mapfile -t vars < <(/usr/bin/env)
printf '%s\\n' "\${vars[@]}" > "$T/child-env.$$"
exec /usr/bin/env -i "\${vars[@]}" T="$T" OS_USER="$OS_USER" \\
  PATH="$T/bin:/usr/bin:/bin" "$@"`,
  // Gone at once: the user's processes and its manager.
  loginctl: `
[[ $1 != terminate-user ]] || rm -f "$T/manager"`,
  usermod: `:`,
  userdel: `rm -rf "$T/home"`,
  groupdel: `:`,
  pgrep: `[[ -e $T/processes ]] && echo 4242`,
  crontab: `:`,
  atq: `:`,
  sleep: `:`,
  sudo: `echo "User $OS_USER is not allowed to run sudo on box."`,
  // The container's helper.
  python3: `
if [[ $3 == made-id ]]; then echo ${USER_ID}; fi
if [[ $3 == stop ]]; then rm -f "$T"/units/*; fi
exit 0`,
};

const answer = (verb: string, n: number, status: number, body: object) =>
  writeFileSync(
    join(root, "answers", `${verb}.${n}`),
    `${JSON.stringify(body)}\n${status}`,
  );
const mayRun = (...apps: string[]) => ({
  ok: false,
  ready: false,
  reason: "the office cannot reach the runner",
  appsMayRun: apps.map((name) => ({ name, unit: unitOf(name) })),
});
const unitDir = () => join(root, "home", ".config", "systemd", "user");
const share = () => join(root, "share", OS_USER);
const etc = (name: string) => join(root, "etc", `${OS_USER}.${name}`);

// An app of the user manager: its unit file, its enable link, and it runs.
function app(name: string): void {
  writeFileSync(join(unitDir(), unitOf(name)), "[Service]\n");
  symlinkSync(
    `../${unitOf(name)}`,
    join(unitDir(), "default.target.wants", unitOf(name)),
  );
  writeFileSync(join(root, "units", unitOf(name)), "active\n");
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "member-user-apps-"));
  for (const dir of [
    "bin",
    "answers",
    "units",
    "state",
    "systemd",
    "etc",
    `share/${OS_USER}`,
    "home/.config/systemd/user/default.target.wants",
  ])
    mkdirSync(join(root, dir), { recursive: true });
  for (const [name, body] of Object.entries(SHIMS)) {
    const path = join(root, "bin", name);
    writeFileSync(
      path,
      `#!/usr/bin/env bash
printf '%s' "${name}" >> "$T/log"; printf ' %q' "$@" >> "$T/log"; echo >> "$T/log"
${body}
`,
    );
    chmodSync(path, 0o755);
  }
  spawnSync("python3", [
    "-I",
    "-c",
    "import socket,sys; socket.socket(socket.AF_UNIX).bind(sys.argv[1])",
    join(root, "state", "admin.sock"),
  ]);
  conf("git");
  writeFileSync(join(root, "uid"), `${UID}\n`);
  writeFileSync(join(root, "manager"), "");
  writeFileSync(etc("env"), "ISOMUX_OFFICE_UID=1000\n");
  // Alice's two, and one of Bob, who runs as the same user where he does.
  for (const name of ["shop", "blog", "bobs"]) app(name);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const conf = (kind: string) =>
  writeFileSync(
    join(root, "update.conf"),
    `SERVICE_USER=office\nSTATE_ROOT=${root}/state\nSERVICE_KIND=system\nDEPLOYMENT_KIND=${kind}\n`,
  );

// How the user came to be, and who else runs as it. `closes`: this disable
// ends every process of the user and locks it.
const USERS = {
  "with another member on it": { mark: "made", onUser: ["Bob"], closes: false },
  "that a person had before": { mark: "adopted", onUser: [], closes: false },
  "with no mark": { mark: null, onUser: [], closes: false },
  "that the command made": { mark: "made", onUser: [], closes: true },
  "in the container": { mark: null, onUser: [], closes: true },
} as const;
type User = keyof typeof USERS;
const ALL = Object.keys(USERS) as User[];
const STAYS = ALL.filter((user) => !USERS[user].closes);
const CLOSES = ALL.filter((user) => USERS[user].closes);

function world(user: User): { userStays?: true } {
  const { mark, onUser } = USERS[user];
  if (mark) writeFileSync(etc(mark), `${USER_ID}\nlinger=1\n`);
  if (mark === "made") writeFileSync(etc("members"), `${USER_ID}\n`);
  if (user === "in the container") {
    conf("inside-container");
    rmSync(join(root, "systemd"), { recursive: true });
    rmSync(join(root, "manager"));
  }
  answer("info", 1, 200, {
    ok: true,
    userId: USER_ID,
    name: "Alice",
    role: "member",
    osUser: { name: OS_USER, uid: UID },
    state: "isolated",
    onUser,
  });
  return onUser.length > 0 ? { userStays: true } : {};
}

function disable(...flags: string[]) {
  const result = spawnSync(
    "bash",
    [COMMAND, "disable", "Alice", "--keep-files", ...flags],
    {
      encoding: "utf8",
      timeout: 20_000,
      // A pipe, as root's own stdin is never /dev/null.
      input: "typed by root\n",
      env: {
        PATH: `${root}/bin:/usr/bin:/bin`,
        T: root,
        OS_USER,
        ISOMUX_MEMBER_USER_CONF: join(root, "update.conf"),
        ISOMUX_MEMBER_USER_SHARE_ROOT: join(root, "share"),
        ISOMUX_MEMBER_USER_ETC: join(root, "etc"),
        ISOMUX_MEMBER_USER_SYSTEMD_DIR: join(root, "systemd"),
        ISOMUX_MEMBER_USER_HELPER: "/helper",
        ISOMUX_MEMBER_USER_LINGER_DIR: join(root, "linger"),
      },
    },
  );
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

const log = () =>
  readFileSync(join(root, "log"), "utf8").split("\n").filter(Boolean);
const called = (start: string) => log().some((line) => line.startsWith(start));
// The lines of the user's own manager, whatever ran them.
const userCalls = () =>
  log().filter((line) => line.startsWith("systemctl --user "));
const sentDisable = (n: number) => {
  const path = join(root, `sent-disable.${n}`);
  return existsSync(path)
    ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>)
    : null;
};
// [its state, or "gone"; its unit file; its enable link]
const there = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });
const seen = (name: string) => {
  const state = join(root, "units", unitOf(name));
  return [
    existsSync(state) ? readFileSync(state, "utf8").trim() : "gone",
    there(join(unitDir(), unitOf(name))),
    there(join(unitDir(), "default.target.wants", unitOf(name))),
  ];
};
const RUNS = ["active", true, true];
const expectStopped = (name: string) => {
  const [state, file, link] = seen(name);
  expect([name, state === "active", file, link]).toEqual([
    name,
    false,
    false,
    false,
  ]);
};
// The member's runner and the user as they were.
function expectNothingClosed(): void {
  for (const step of [
    `systemctl disable --now ${RUNNER}`,
    "loginctl",
    "usermod",
    "userdel",
    "crontab",
    "python3 -I /helper stop",
    "python3 -I /helper lock",
  ])
    expect([step, called(step)]).toEqual([step, false]);
  expect(log().filter((l) => /^setpriv .*\bkill\b/.test(l))).toEqual([]);
  expect([existsSync(share()), existsSync(etc("env"))]).toEqual([true, true]);
}

describe("disable --keep-files of a member with apps", () => {
  // MUTANTS: the first refusal ends the command (dies on the code); root
  // stops after the second call only (dies on the order); without the second
  // stop (dies on shop, which came back); every app unit of the user (dies on
  // bobs).
  it.each(ALL)(
    "on a user %s: stops each app, asks again with their names, and stops what came back",
    (user) => {
      const stays = world(user);
      answer("disable", 1, 200, {
        ...mayRun("shop", "blog"),
        ...stays,
        warnings: ["the app shop was public and is private now"],
      });
      answer("disable", 2, 200, { ok: true, kept: true, ...stays });
      writeFileSync(join(root, "comes-back"), `${unitOf("shop")}\n`);
      const result = disable();
      expect([result.code, sentDisable(3)]).toEqual([0, null]);
      expect(sentDisable(1)).toEqual({ member: USER_ID, keepFiles: true });
      expect(sentDisable(2)).toEqual({
        member: USER_ID,
        keepFiles: true,
        appsStopped: ["shop", "blog"],
      });
      expect(result.stderr).toContain("shop was public and is private now");
      for (const name of ["shop", "blog"]) expectStopped(name);
      if (!USERS[user].closes) {
        expect(seen("bobs")).toEqual(RUNS);
        // Both stopped, and read as stopped, before the second call.
        const second = log().findLastIndex((l) =>
          l.endsWith("/member-user/disable"),
        );
        for (const name of ["shop", "blog"])
          expect(
            log()
              .slice(0, second)
              .filter((l) => l.startsWith("systemctl --user "))
              .some((l) => l.includes(unitOf(name))),
          ).toBe(true);
      }
      if (stays.userStays) expectNothingClosed();
    },
  );

  // MUTANTS: the state is not read (dies on the code); only "active" counts
  // as running (dies on deactivating, activating and unreadable).
  it.each([
    ...STAYS.map((user) => [user, "active"] as const),
    ...["deactivating", "activating", "unreadable"].map(
      (state) => ["that a person had before", state] as const,
    ),
  ])(
    "on a user %s: keeps the record when a stop leaves an app %s, and names it",
    (user, state) => {
      const stays = world(user);
      answer("disable", 1, 200, { ...mayRun("blog", "shop"), ...stays });
      answer("disable", 2, 200, { ok: true, kept: true, ...stays });
      writeFileSync(join(root, "stuck"), `${unitOf("shop")}\n`);
      writeFileSync(join(root, "stuck-state"), `${state}\n`);
      const result = disable();
      expect([result.code, sentDisable(2)]).toEqual([1, null]);
      // The app that runs, its unit, and the one that is stopped now.
      for (const name of [unitOf("shop"), "blog"])
        expect(result.stderr).toContain(name);
      expect(result.stderr).not.toContain("nothing was changed");
      expectStopped("blog");
      // Its unit is there, so systemd and the office can still stop it.
      expect(seen("shop").slice(0, 2)).toEqual([state, true]);
      expectNothingClosed();
    },
  );

  // The office's count of the other members comes with its answer, read while
  // the command holds the user's lock; info's is older. MUTANT: info decides
  // (dies: the command goes on and ends the processes of the other member).
  it("keeps the record when a member joined the user since the command asked who runs as it", () => {
    world("that the command made");
    answer("disable", 1, 200, { ...mayRun("shop"), userStays: true });
    answer("disable", 2, 200, { ok: true, kept: true, userStays: true });
    writeFileSync(join(root, "stuck"), `${unitOf("shop")}\n`);
    expect([disable().code, sentDisable(2)]).toEqual([1, null]);
    expectNothingClosed();
  });

  // --keep-files is the way out of a user that does not work, so a closing
  // disable goes on: every process of the user ends. The unit file must go
  // all the same: a later enable that opens the user again would start it.
  // MUTANTS: the failure ends the command; the files stay.
  it("closes a user that it made also when a stop fails, and leaves no unit in its home", () => {
    world("that the command made");
    answer("disable", 1, 200, mayRun("shop", "blog"));
    answer("disable", 2, 200, { ok: true, kept: true });
    writeFileSync(join(root, "stuck"), `${unitOf("shop")}\n`);
    expect(disable().code).toBe(0);
    expect(sentDisable(2)).toMatchObject({ appsStopped: ["shop", "blog"] });
    expect(log().filter((l) => /^setpriv .*\bkill\b/.test(l))).toHaveLength(1);
    expect(called("usermod --lock")).toBe(true);
    for (const name of ["shop", "blog"]) expectStopped(name);
  });

  it.each(CLOSES)(
    "on a user %s: exits 1 and names the app when its unit file stays, after it closed the user",
    (user) => {
      world(user);
      answer("disable", 1, 200, mayRun("shop"));
      answer("disable", 2, 200, { ok: true, kept: true });
      // A folder in its place: rm -f does not remove it.
      rmSync(join(unitDir(), unitOf("shop")));
      mkdirSync(join(unitDir(), unitOf("shop"), "x"), { recursive: true });
      const result = disable();
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("shop");
      expect(called("usermod --lock")).toBe(true);
      expect(
        user === "in the container"
          ? called("python3 -I /helper lock")
          : !existsSync(share()),
      ).toBe(true);
    },
  );

  it("deletes the user with --delete-user, and its apps with the home", () => {
    world("that the command made");
    answer("disable", 1, 200, mayRun("shop"));
    answer("disable", 2, 200, { ok: true, kept: true });
    expect(disable("--delete-user").code).toBe(0);
    expect([
      called("userdel --remove"),
      existsSync(join(root, "home")),
    ]).toEqual([true, false]);
  });

  // The record is gone by then: only this message tells the owner. MUTANTS:
  // the second stop's failure ignored (dies on the code); the command ends
  // there (dies on the runner and the share, which nothing would remove).
  it.each(STAYS)(
    "on a user %s: exits 1 and names an app that came back and does not stop, after the rest of the disable",
    (user) => {
      const stays = world(user);
      answer("disable", 1, 200, { ...mayRun("shop", "blog"), ...stays });
      answer("disable", 2, 200, { ok: true, kept: true, ...stays });
      writeFileSync(join(root, "comes-back"), `${unitOf("shop")}\n`);
      writeFileSync(join(root, "then-stuck"), "");
      const result = disable();
      expect([result.code, sentDisable(2) !== null]).toEqual([1, true]);
      expect(result.stderr).toContain(unitOf("shop"));
      expect(seen("shop").slice(0, 2)).toEqual(["active", true]);
      if (stays.userStays) expectNothingClosed();
      else
        expect([
          called(`systemctl disable --now ${RUNNER}`),
          existsSync(share()),
          existsSync(etc("env")),
        ]).toEqual([true, false, false]);
    },
  );

  // MUTANT: the second answer's apps are not read (dies on shop: the command
  // ends with the reason only, and no word on what root stopped).
  it("stops there, with the office's reason, when an app may run again at the second call", () => {
    world("that a person had before");
    answer("disable", 1, 200, mayRun("shop"));
    answer("disable", 2, 200, {
      ...mayRun("shop", "blog"),
      reason: "blog moves into its sandbox",
    });
    const result = disable();
    expect([result.code, sentDisable(3)]).toEqual([1, null]);
    expect(result.stderr).toContain("blog moves into its sandbox");
    expect(result.stderr).toContain("shop");
    expect(result.stderr).not.toContain("nothing was changed");
    expectNothingClosed();
  });

  // The names come from the office's file of apps, and each one becomes a word
  // of a command and a path in the home. MUTANT: no check of the name.
  it.each([
    "isomux-member-runner@bob.service",
    "ssh.service",
    "../../../.bashrc",
    "isomux-app-../../x.service",
    "isomux-app-shop.service --all",
    "--isomux-app-shop.service",
    "isomux-app-shop.service\nssh.service",
    "",
  ])("does not touch the unit %j, which is no app's", (unit) => {
    world("that a person had before");
    answer("disable", 1, 200, {
      ...mayRun(),
      appsMayRun: [{ name: "shop", unit }],
    });
    answer("disable", 2, 200, { ok: true, kept: true });
    const result = disable();
    expect([result.code, sentDisable(2)]).toEqual([1, null]);
    expect(result.stderr).toContain("shop");
    expect(userCalls().filter((l) => !l.includes("daemon-reload"))).toEqual([]);
    expect(readdirSync(unitDir()).toSorted()).toEqual(
      [
        "default.target.wants",
        ...["blog", "bobs", "shop"].map(unitOf),
      ].toSorted(),
    );
    expectNothingClosed();
  });

  // Another office's state root gives its units a digest (office-units.ts).
  it("stops an app of an office with a state root of its own", () => {
    const name = `test-.${"ab12".repeat(16)}-shop`;
    app(name);
    world("that a person had before");
    answer("disable", 1, 200, {
      ...mayRun(),
      appsMayRun: [{ name: "shop", unit: unitOf(name) }],
    });
    answer("disable", 2, 200, { ok: true, kept: true });
    expect(disable().code).toBe(0);
    expectStopped(name);
    expect(seen("shop")).toEqual(RUNS);
  });

  // No manager: nothing runs, and a file that stays would start with the next
  // one.
  it("removes the units of a user whose manager is down", () => {
    world("that a person had before");
    rmSync(join(root, "manager"));
    for (const name of ["shop", "blog", "bobs"])
      writeFileSync(join(root, "units", unitOf(name)), "inactive\n");
    answer("disable", 1, 200, mayRun("shop", "blog"));
    answer("disable", 2, 200, { ok: true, kept: true });
    expect(disable().code).toBe(0);
    for (const name of ["shop", "blog"]) expectStopped(name);
    expect(seen("bobs")).toEqual(["inactive", true, true]);
  });

  // A machine restored from a backup: the record is there, the user is not, and
  // enable sends the owner to this command. MUTANTS: a user that is not there
  // counts as an app that may run (dies on the first and the last row: the
  // disable never ends); the uid's processes are not read (dies on the second).
  it.each([
    { what: "no process", files: [], ends: true },
    { what: "processes and no account", files: ["processes"], ends: false },
    {
      what: "the account and the processes of another user",
      files: ["processes", "other-account"],
      ends: true,
    },
  ])(
    "on a machine without the user, whose uid has $what: ends = $ends",
    ({ files, ends }) => {
      world("with no mark");
      rmSync(join(root, "home"), { recursive: true });
      rmSync(join(root, "manager"));
      for (const file of files) writeFileSync(join(root, file), "");
      answer("disable", 1, 200, mayRun("shop"));
      answer("disable", 2, 200, { ok: true, kept: true });
      const result = disable();
      expect([result.code, sentDisable(2) !== null]).toEqual([
        ends ? 0 : 1,
        ends,
      ]);
      if (!ends) expect(result.stderr).toContain(unitOf("shop"));
      expect(called("setpriv")).toBe(false);
    },
  );

  // MUTANT: no uid check, as kill_all_of has it (root would run systemctl
  // and rm as root in a member's home, or stop the office's own apps).
  it.each([
    ["root", "0"],
    ["the office", "1000"],
    ["no number", "x"],
  ])("runs nothing as the user when its uid is of %s", (_whose, uid) => {
    world("that a person had before");
    writeFileSync(join(root, "uid"), `${uid}\n`);
    answer("disable", 1, 200, mayRun("shop"));
    answer("disable", 2, 200, { ok: true, kept: true });
    expect([disable().code, sentDisable(2)]).toEqual([1, null]);
    expect(called("setpriv")).toBe(false);
    expect(seen("shop")).toEqual(RUNS);
  });

  // Every process of the user can read and take the descriptors of a process
  // of its uid. MUTANTS: fd 9 left open (the user can hold the lock of its
  // disable for good); no setsid, or root's stdin (it can type into root's
  // terminal); the output passed on.
  it("gives what it starts as the user no descriptor of root's, no terminal and only the user's environment", () => {
    world("that a person had before");
    answer("disable", 1, 200, mayRun("shop"));
    answer("disable", 2, 200, { ok: true, kept: true });
    const result = disable();
    expect(result.code).toBe(0);
    const text = (path: string) => readFileSync(join(root, path), "utf8");
    const children = (kind: string) =>
      readdirSync(root)
        .filter((name) => name.startsWith(`child-${kind}.`))
        .map((name) => text(name).trim());
    expect(children("session").length).toBeGreaterThan(0);
    expect(children("session")).not.toContain(text("root-session").trim());
    expect(new Set(children("stdin"))).toEqual(new Set(["/dev/null"]));
    const held = children("fds").flatMap((list) => list.split("\n"));
    expect(held.filter((path) => path.endsWith(".lock"))).toEqual([]);
    expect(held).not.toContain(text("root-stderr").trim());
    expect(result.stdout + result.stderr).not.toContain(NOISE);
    for (const env of children("env")) {
      const vars = Object.fromEntries(
        env.split("\n").map((line) => line.split(/=(.*)/s).slice(0, 2)),
      ) as Record<string, string>;
      expect(vars).toMatchObject({
        HOME: join(root, "home"),
        XDG_RUNTIME_DIR: `/run/user/${UID}`,
      });
      expect(vars).not.toHaveProperty("ISOMUX_MEMBER_USER_CONF");
    }
    // As the user, real uid and group too.
    for (const line of log().filter((l) => l.startsWith("setpriv ")))
      expect(line).toMatch(
        new RegExp(`--reuid[= ]${UID}\\b.*--regid[= ]3001\\b.*--clear-groups`),
      );
  });

  // The record names no OS user, so root can act on none: the owner has to
  // repair it, and only the office knows what is wrong with it.
  it("prints what is wrong with a broken record, and changes nothing", () => {
    world("that a person had before");
    answer("info", 1, 200, {
      ok: true,
      userId: USER_ID,
      name: "Alice",
      osUser: null,
      state: "broken",
      reason: "the entry of u-0123456789ab is malformed",
      onUser: [],
    });
    const result = disable();
    expect([result.code, sentDisable(1)]).toEqual([1, null]);
    expect(result.stderr).toContain("the entry of u-0123456789ab is malformed");
    expect(seen("shop")).toEqual(RUNS);
  });

  // What an office from before the field answers.
  it("stops with the office's reason when it names no app", () => {
    world("with another member on it");
    answer("disable", 1, 200, {
      ok: false,
      ready: false,
      reason: "cannot stop the member's agents",
    });
    const result = disable();
    expect([result.code, sentDisable(2)]).toEqual([1, null]);
    expect(result.stderr).toContain("cannot stop the member's agents");
    expect(userCalls()).toEqual([]);
    expectNothingClosed();
  });
});
