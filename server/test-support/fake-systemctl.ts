// A `systemctl --user` on PATH for tests of the app boot (task 5b6c710b): the
// office runs its real supervisor and its real host over it, so a test sees the
// time limits, the kill of a call that hangs, and the queued jobs. The test's
// units and the box's own user manager never meet: the program is this script,
// and XDG_CONFIG_HOME is a temp folder.
//
// What it models, each as systemd 255 does it:
// - a unit is read from disk when it is first needed, and again only at a
//   daemon-reload;
// - a process holds the environment of its start: the loaded unit's
//   Environment= lines and the EnvironmentFile= texts of that moment (held());
// - an app that ignores SIGTERM ends `slowStop` ms after its stop. With
//   --no-block the call returns at once and the unit is "deactivating"; a later
//   job takes the place of the queued one.
//
// A hang holds each call and ignores SIGTERM, until SIGKILL or resume().

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const SCRIPT = (root: string, units: string) => `#!/bin/bash
D='${root}'
U='${units}'
printf '%s\\n' "$*" >> "$D/log"
shift # --user
verb=$1
shift
if [[ -e $D/hang-on-$verb ]]; then : > "$D/hang"; fi
if [[ -e $D/hang ]]; then
  trap '' TERM
  # Two minutes at most: a test process that was killed leaves no loop.
  for ((i = 0; i < 2400; i++)); do [[ -e $D/hang ]] || break; sleep 0.05; done
  exit 1
fi
[[ -e $D/delay-$verb ]] && sleep "$(<"$D/delay-$verb")"
block=1
names=()
props=
value=
for arg in "$@"; do
  case $arg in
    --no-block) block= ;;
    --property=*) props=\${arg#--property=} ;;
    --value) value=1 ;;
    *) names+=("$arg") ;;
  esac
done
exec 9> "$D/lock"
flock 9
get() { local v=; [[ -e $D/u/$1/$2 ]] && v=$(<"$D/u/$1/$2"); printf '%s' "$v"; }
put() { printf '%s' "$3" > "$D/u/$1/$2"; }
active() { local a; a=$(get "$1" active); a=\${a%% *}; printf '%s' "\${a:-inactive}"; }
starts() { local a; a=$(get "$1" active); a=\${a##* }; printf '%s' "\${a:-0}"; }
mark() { # unit state starts: in one step, for a reader and for a call that is killed
  printf '%s %s' "$2" "$3" > "$D/u/$1/next-active"
  mv -f "$D/u/$1/next-active" "$D/u/$1/active"
}
load() {
  [[ -e $D/u/$1/loaded ]] && return 0
  [[ -e $U/$1 ]] || return 1
  mkdir -p "$D/u/$1"
  put "$1" loaded "$(<"$U/$1")"
}
begin() { # unit: a new process, with the environment of now
  local line held= file
  while IFS= read -r line; do
    case $line in
      Environment=*) held+=$line$'\\n' ;;
      EnvironmentFile=-*)
        file=\${line#EnvironmentFile=-}
        held+="file $file"$'\\n'
        [[ -e $file ]] && held+=$(<"$file")$'\\n' ;;
    esac
  done <<< "$(get "$1" loaded)"
  put "$1" held "$held"
  mark "$1" active "$(($(starts "$1") + 1))"
}
ended() { # unit: the old process is gone
  mark "$1" inactive "$(starts "$1")"
  rm -f "$D/u/$1/job"
  [[ $(get "$1" next) == start ]] && begin "$1"
  put "$1" next ''
}
stopping() { # unit next: ask the process to end
  put "$1" next "$2"
  case $(active "$1") in
    active)
      local slow job
      slow=$(get "$1" slow)
      if [[ -z $slow ]]; then ended "$1"; return; fi
      job=$RANDOM$RANDOM
      mark "$1" deactivating "$(starts "$1")"
      put "$1" job "$job"
      (
        exec 9>&-
        sleep "$slow"
        exec 9> "$D/lock"
        flock 9
        [[ $(get "$1" job) == "$job" ]] && ended "$1"
      ) > /dev/null 2>&1 < /dev/null & ;;
    deactivating) ;;
    *) ended "$1" ;;
  esac
}
settle() { # unit: a call with no --no-block waits for its job
  [[ $block ]] || return
  while [[ -e $D/u/$1/job ]]; do flock -u 9; sleep 0.02; flock 9; done
}
missing() { echo "Failed to $verb $1: Unit $1 not loaded." >&2; exit 5; }
case $verb in
  daemon-reload)
    for unit in "$D"/u/*/; do
      unit=$(basename "$unit")
      if [[ -e $U/$unit ]]; then put "$unit" loaded "$(<"$U/$unit")"; fi
    done ;;
  show)
    if [[ \${#names[@]} == 0 ]]; then echo Version=fake; exit 0; fi
    for unit in "\${names[@]}"; do
      if load "$unit"; then state=loaded; else state=not-found; fi
      fresh=yes
      [[ $state == not-found || $(get "$unit" loaded) == "$(<"$U/$unit")" ]] && fresh=no
      if [[ $value ]]; then echo "$fresh"; echo; continue; fi
      echo "Id=$unit"
      echo "LoadState=$state"
      echo "ActiveState=$(active "$unit")"
      echo SubState=x
      echo NRestarts=0
      echo
    done ;;
  start)
    load "\${names[0]}" || missing "\${names[0]}"
    case $(active "\${names[0]}") in
      active) ;;
      deactivating) put "\${names[0]}" next start; settle "\${names[0]}" ;;
      *) begin "\${names[0]}" ;;
    esac ;;
  restart)
    load "\${names[0]}" || missing "\${names[0]}"
    stopping "\${names[0]}" start
    settle "\${names[0]}" ;;
  stop)
    load "\${names[0]}" || missing "\${names[0]}"
    stopping "\${names[0]}" ''
    settle "\${names[0]}" ;;
  enable) mkdir -p "$D/enabled"; : > "$D/enabled/\${names[0]}" ;;
  disable) rm -f "$D/enabled/\${names[0]}" ;;
  is-enabled)
    for unit in "\${names[@]}"; do
      if [[ -e $D/enabled/$unit ]]; then echo enabled; else echo disabled; fi
    done ;;
esac
exit 0
`;

export interface FakeSystemctl {
  // Every call that came, in order: "--user restart --no-block <unit>".
  calls(): string[];
  // Holds every call from now on, or from the first call of `verb` on.
  hang(verb?: string): void;
  resume(): void;
  // Each call of `verb` takes this long.
  delay(verb: string, seconds: number): void;
  // The app ends this long after its stop.
  slowStop(unit: string, seconds: number): void;
  // What systemd says of the unit: active, inactive or deactivating.
  active(unit: string): string;
  // How often its process started.
  starts(unit: string): number;
  // The environment its process holds, and the one a start would give it now.
  held(unit: string): string;
  wanted(unit: string): string;
  // Its process started before its files had the lines with `text`.
  olderThan(unit: string, text: string): void;
  // The unit starts, as at a boot of the machine.
  start(unit: string): void;
  // A new machine: no unit, and nothing runs.
  wipe(): void;
  unitDir: string;
  dispose(): void;
}

export function installFakeSystemctl(): FakeSystemctl {
  const root = mkdtempSync(join(tmpdir(), "fake-systemctl-"));
  const config = join(root, "config");
  const unitDir = join(config, "systemd", "user");
  const bin = join(root, "bin");
  for (const dir of [unitDir, bin, join(root, "u")])
    mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, "log"), "");
  const program = join(bin, "systemctl");
  writeFileSync(program, SCRIPT(root, unitDir));
  chmodSync(program, 0o755);
  const before = {
    PATH: process.env.PATH,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  };
  process.env.PATH = `${bin}${delimiter}${before.PATH}`;
  process.env.XDG_CONFIG_HOME = config;
  const dispose = () => {
    for (const [key, value] of Object.entries(before))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    // A call that still hangs ends by itself.
    rmSync(join(root, "hang"), { force: true });
    rmSync(root, { recursive: true, force: true });
  };
  // The containment: the name reaches the script and not the real one.
  const run = (...args: string[]) =>
    spawnSync("systemctl", ["--user", ...args], { encoding: "utf8" });
  if (run("show", "--property=Version").stdout.trim() !== "Version=fake") {
    dispose();
    throw new Error("the fake systemctl is not the first one on PATH");
  }
  writeFileSync(join(root, "log"), "");
  const read = (unit: string, what: string): string => {
    const path = join(root, "u", unit, what);
    return existsSync(path) ? readFileSync(path, "utf8") : "";
  };
  return {
    unitDir,
    calls: () =>
      readFileSync(join(root, "log"), "utf8").split("\n").filter(Boolean),
    hang: (verb) =>
      writeFileSync(join(root, verb ? `hang-on-${verb}` : "hang"), ""),
    resume() {
      for (const entry of readdirSync(root))
        if (entry.startsWith("hang")) rmSync(join(root, entry));
    },
    delay: (verb, seconds) =>
      writeFileSync(join(root, `delay-${verb}`), String(seconds)),
    slowStop: (unit, seconds) =>
      writeFileSync(join(root, "u", unit, "slow"), String(seconds)),
    active: (unit) => read(unit, "active").split(" ")[0] || "inactive",
    starts: (unit) => Number(read(unit, "active").split(" ")[1] ?? 0),
    held: (unit) => read(unit, "held").trimEnd(),
    wanted(unit) {
      let out = "";
      for (const line of readFileSync(join(unitDir, unit), "utf8").split("\n"))
        if (line.startsWith("Environment=")) out += `${line}\n`;
        else if (line.startsWith("EnvironmentFile=-")) {
          const file = line.slice("EnvironmentFile=-".length);
          out += `file ${file}\n`;
          if (existsSync(file))
            out += `${readFileSync(file, "utf8").trimEnd()}\n`;
        }
      return out.trimEnd();
    },
    olderThan(unit, text) {
      const lines = read(unit, "held").split("\n");
      const old = lines.filter((line) => !line.includes(text));
      if (old.length === lines.length)
        throw new Error(`the process of ${unit} holds no line with ${text}`);
      writeFileSync(join(root, "u", unit, "held"), old.join("\n"));
    },
    start: (unit) => void run("start", unit),
    wipe() {
      for (const dir of [join(root, "u"), unitDir, join(root, "enabled")]) {
        rmSync(dir, { recursive: true, force: true });
        mkdirSync(dir, { recursive: true });
      }
    },
    dispose,
  };
}
