// The wrappers and shells the safety hook reads through (task e2daebfa):
// each program's option grammar, and what its options do to the command it
// runs. server/safety-policy-wrappers.ts parses with these tables.

/**
 * Shell keywords that stand in front of the command that runs. `function`
 * and `coproc` also take a name (commandCandidates).
 */
export const COMMAND_KEYWORDS = [
  "if",
  "while",
  "until",
  "do",
  "then",
  "else",
  "elif",
  "{",
  "}",
  "!",
];

/** The awk family: one program, one model. */
export const AWK_COMMANDS = ["awk", "gawk", "mawk", "nawk"];

/**
 * The program a command name runs (task 53447e7a): another name a program is
 * installed under reads as that program, so its checks apply. Any other name
 * is returned as it is.
 */
export function programName(name: string): string {
  const alias = PROGRAM_ALIASES.get(name);
  if (alias) return alias;
  const base = VERSIONED_NAME.exec(name)?.[1];
  if (
    base &&
    (VERSIONED_PROGRAMS.includes(base) || SHELL_COMMANDS.includes(base))
  )
    return base;
  if (name.startsWith("g") && GNU_PREFIXED.has(name.slice(1)))
    return name.slice(1);
  return name;
}

/** Distro names of a program: Debian (original-awk, ssed, nc.openbsd,
 *  nodejs, the -static shells) and the Rust sudo (sudo-rs, su-rs). */
const PROGRAM_ALIASES = new Map([
  ["original-awk", "awk"],
  ["ssed", "sed"],
  ["nc.openbsd", "nc"],
  ["nc.traditional", "nc"],
  ["nodejs", "node"],
  ["bash-static", "bash"],
  ["zsh-static", "zsh"],
  ["mksh-static", "mksh"],
  ["sudo-rs", "sudo"],
  ["su-rs", "su"],
]);

/** A name with a version, and maybe an arch, after it: perl5.38.2,
 *  perl5.38-x86_64-linux-gnu, gawk-5.1.0, zsh-5.9, ksh93, openssl3. */
const VERSIONED_NAME = /^([A-Za-z]+)-?\d+(?:\.\d+)*(?:-[A-Za-z0-9_]+)*$/;

/** The programs installed under a versioned name, besides the shells. Only
 *  these: a digit suffix on another name can be another program (killall5,
 *  run0). */
const VERSIONED_PROGRAMS = ["perl", "sed", "openssl", ...AWK_COMMANDS];

/** GNU programs macOS Homebrew installs with a g prefix (gsed, gcp,
 *  gtimeout): coreutils, findutils, grep, sed, tar, patch, time and which.
 *  A closed list: gzip is not zip, gdb is not db. */
const GNU_PREFIXED = new Set([
  // coreutils
  "[",
  "arch",
  "b2sum",
  "base32",
  "base64",
  "basename",
  "basenc",
  "cat",
  "chcon",
  "chgrp",
  "chmod",
  "chown",
  "chroot",
  "cksum",
  "comm",
  "cp",
  "csplit",
  "cut",
  "date",
  "dd",
  "df",
  "dir",
  "dircolors",
  "dirname",
  "du",
  "echo",
  "env",
  "expand",
  "expr",
  "factor",
  "false",
  "fmt",
  "fold",
  "groups",
  "head",
  "hostid",
  "hostname",
  "id",
  "install",
  "join",
  "kill",
  "link",
  "ln",
  "logname",
  "ls",
  "md5sum",
  "mkdir",
  "mkfifo",
  "mknod",
  "mktemp",
  "mv",
  "nice",
  "nl",
  "nohup",
  "nproc",
  "numfmt",
  "od",
  "paste",
  "pathchk",
  "pinky",
  "pr",
  "printenv",
  "printf",
  "ptx",
  "pwd",
  "readlink",
  "realpath",
  "rm",
  "rmdir",
  "runcon",
  "seq",
  "sha1sum",
  "sha224sum",
  "sha256sum",
  "sha384sum",
  "sha512sum",
  "shred",
  "shuf",
  "sleep",
  "sort",
  "split",
  "stat",
  "stdbuf",
  "stty",
  "sum",
  "sync",
  "tac",
  "tail",
  "tee",
  "test",
  "timeout",
  "touch",
  "tr",
  "true",
  "truncate",
  "tsort",
  "tty",
  "uname",
  "unexpand",
  "uniq",
  "unlink",
  "uptime",
  "users",
  "vdir",
  "wc",
  "who",
  "whoami",
  "yes",
  // findutils, grep, sed, tar, patch, time, which
  "find",
  "xargs",
  "locate",
  "updatedb",
  "grep",
  "egrep",
  "fgrep",
  "sed",
  "tar",
  "patch",
  "time",
  "which",
]);

/** Interpreters whose `-c` argument is a command line, not an ordinary string */
export const SHELL_COMMANDS = [
  "bash",
  "sh",
  "zsh",
  "dash",
  "ksh",
  "ash",
  "mksh",
  "rbash",
  "posh",
  "yash",
  "fish",
  "csh",
  "tcsh",
];

/**
 * A program that runs another command (task e2daebfa): its options, and what
 * they do to the command it runs. The wrapped command is checked by every
 * check as if it ran alone.
 *
 * The option grammar has two jobs. A value option keeps its value out of
 * command position: `sudo -u nil pkill …` runs pkill, not nil. A known flag
 * keeps the unknown-option fallback (parseWrapper) from firing: without it,
 * `xargs -r grep -l killall` would also read `killall` as a command.
 * The same letter differs between programs (`-r` takes a value for sudo, not
 * for xargs), so each program has its own grammar. A long option may be any
 * prefix of its name (getopt.ts), except where `prefixes` is false.
 */
export type WrapperSpec = {
  /** Short option letters that take a value: the rest of the word, or the next word. */
  shortValue?: string;
  /** Short option letters that take no value. */
  shortFlag?: string;
  /** Short option letters whose value can only be attached (`-i{}`). */
  shortOptional?: string;
  /** Long option names that take a value: after `=`, or the next word. */
  longValue?: readonly string[];
  /** Long option names that take no value, or one only after `=`. */
  longFlag?: readonly string[];
  /** False for a program that reads only full long names. */
  prefixes?: false;
  /** Single-dash options of more than one letter, read as whole words
   *  before any cluster (screen -Logfile FILE, screen -ls). */
  whole?: { flag?: readonly string[]; value?: readonly string[] };
  /** `-5`: a number is an option (nice's old adjustment form). */
  numeric?: true;
  /** An option word the grammar does not know is an operand (faketime). */
  unknownIsOperand?: true;
  /** The operands before the command (timeout DURATION, flock FILE). */
  operands?: number;
  /** The program runs no command from its words (su, sg, script, watch). */
  runs?: false;
  /** Listed among the candidates as well: it has payloads or writes of its own. */
  report?: true;
  /** Options after which no command runs (taskset -p PID). */
  noCommand?: readonly string[];
  /** Options whose value is the directory the command runs in. */
  chdir?: readonly string[];
  /** Options that run the command in a user's home directory. */
  login?: readonly string[];
  /** Options whose value is a file the program itself writes. */
  writes?: readonly string[];
  /** Options whose value is a command line a shell runs. */
  payload?: readonly string[];
  /** Options whose value is a file the program reads into the command's
   *  words (xargs -a). */
  reads?: readonly string[];
};

export const SU_SPEC: WrapperSpec = {
  shortValue: "cgGsw",
  shortFlag: "flmphV",
  longValue: [
    "command",
    "session-command",
    "group",
    "supp-group",
    "shell",
    "whitelist-environment",
  ],
  longFlag: ["fast", "login", "preserve-environment", "pty", "help", "version"],
  runs: false,
  report: true,
  login: ["-l", "--login"],
  payload: ["-c", "--command", "--session-command"],
};

export const WRAPPERS: Record<string, WrapperSpec> = {
  sudo: {
    shortValue: "ugUpChrtDRTc",
    shortFlag: "nkKbBEHilPSsvAeV",
    longValue: [
      "user",
      "group",
      "other-user",
      "prompt",
      "close-from",
      "host",
      "role",
      "type",
      "chdir",
      "chroot",
      "command-timeout",
      "class",
    ],
    longFlag: [
      "non-interactive",
      "reset-timestamp",
      "remove-timestamp",
      "background",
      "preserve-env",
      "set-home",
      "login",
      "list",
      "preserve-groups",
      "stdin",
      "shell",
      "validate",
      "askpass",
      "bell",
      "edit",
      "help",
      "version",
    ],
    chdir: ["-D", "--chdir"],
    login: ["-i", "--login"],
  },
  doas: { shortValue: "uC", shortFlag: "nsL" },
  run0: {
    shortValue: "ugD",
    longValue: [
      "user",
      "group",
      "nice",
      "chdir",
      "setenv",
      "unit",
      "property",
      "description",
      "slice",
      "machine",
    ],
    longFlag: [
      "slice-inherit",
      "no-ask-password",
      "background",
      "pty",
      "pipe",
      "help",
      "version",
    ],
    chdir: ["-D", "--chdir"],
  },
  pkexec: {
    longValue: ["user"],
    longFlag: ["keep-cwd", "disable-internal-agent", "help", "version"],
    prefixes: false,
  },
  env: {
    shortValue: "uCS",
    shortFlag: "i0v",
    longValue: ["unset", "chdir", "split-string"],
    longFlag: [
      "ignore-environment",
      "null",
      "debug",
      "default-signal",
      "ignore-signal",
      "block-signal",
      "list-signal-handling",
      "help",
      "version",
    ],
    chdir: ["-C", "--chdir"],
    payload: ["-S", "--split-string"],
    report: true,
  },
  // GNU time: `time -o FILE` writes FILE. The bash keyword takes -p only.
  time: {
    shortValue: "of",
    shortFlag: "vpaqV",
    longValue: ["output", "format"],
    longFlag: ["verbose", "portability", "append", "quiet", "help", "version"],
    report: true,
    writes: ["-o", "--output"],
  },
  xargs: {
    shortValue: "InPdasLE",
    shortFlag: "r0tpxo",
    // -i, -e and -l take a value only attached (`-i{}`).
    shortOptional: "iel",
    longValue: [
      "arg-file",
      "delimiter",
      "max-args",
      "max-procs",
      "max-chars",
      "process-slot-var",
    ],
    report: true,
    reads: ["-a", "--arg-file"],
    longFlag: [
      "no-run-if-empty",
      "null",
      "verbose",
      "interactive",
      "exit",
      "open-tty",
      "show-limits",
      "max-lines",
      "replace",
      "eof",
      "help",
      "version",
    ],
  },
  nohup: {},
  builtin: {},
  command: { shortFlag: "pvV", prefixes: false },
  exec: { shortValue: "a", shortFlag: "cl", prefixes: false },
  timeout: {
    shortValue: "sk",
    shortFlag: "v",
    longValue: ["signal", "kill-after"],
    longFlag: ["foreground", "preserve-status", "verbose", "help", "version"],
    operands: 1,
  },
  nice: {
    shortValue: "n",
    longValue: ["adjustment"],
    longFlag: ["help", "version"],
    numeric: true,
  },
  ionice: {
    shortValue: "cnpPu",
    shortFlag: "tVh",
    longValue: ["class", "classdata", "pid", "pgid", "uid"],
    longFlag: ["ignore", "help", "version"],
    noCommand: ["-p", "--pid", "-P", "--pgid", "-u", "--uid"],
  },
  stdbuf: {
    shortValue: "ioe",
    longValue: ["input", "output", "error"],
    longFlag: ["help", "version"],
  },
  setsid: {
    shortFlag: "cfwhV",
    longFlag: ["ctty", "fork", "wait", "help", "version"],
  },
  // flock FILE CMD, flock FILE -c LINE, flock FD. It creates FILE.
  flock: {
    shortValue: "wEc",
    shortFlag: "sexunoFhV",
    longValue: ["timeout", "conflict-exit-code", "command"],
    longFlag: [
      "shared",
      "exclusive",
      "unlock",
      "nonblock",
      "close",
      "no-fork",
      "verbose",
      "help",
      "version",
    ],
    operands: 1,
    report: true,
    payload: ["-c", "--command"],
  },
  taskset: {
    shortFlag: "apcVh",
    longFlag: ["all-tasks", "pid", "cpu-list", "help", "version"],
    operands: 1,
    noCommand: ["-p", "--pid"],
  },
  chrt: {
    shortValue: "TPD",
    shortFlag: "abdfiopRrvmhV",
    longValue: ["sched-runtime", "sched-period", "sched-deadline"],
    longFlag: [
      "all-tasks",
      "batch",
      "deadline",
      "fifo",
      "idle",
      "max",
      "other",
      "pid",
      "reset-on-fork",
      "rr",
      "verbose",
      "help",
      "version",
    ],
    operands: 1,
    noCommand: ["-p", "--pid", "-m", "--max"],
  },
  nsenter: {
    shortValue: "tSGW",
    shortFlag: "eFZahV",
    shortOptional: "muinpCTUrw",
    longValue: ["target", "setuid", "setgid", "wdns"],
    longFlag: [
      "all",
      "mount",
      "uts",
      "ipc",
      "net",
      "pid",
      "cgroup",
      "time",
      "user",
      "root",
      "wd",
      "env",
      "no-fork",
      "preserve-credentials",
      "follow-context",
      "help",
      "version",
    ],
    chdir: ["-w", "--wd"],
  },
  unshare: {
    shortValue: "wRSG",
    shortFlag: "muinpUCTfrchV",
    longValue: [
      "wd",
      "root",
      "setuid",
      "setgid",
      "propagation",
      "setgroups",
      "map-user",
      "map-group",
      "map-users",
      "map-groups",
      "monotonic",
      "boottime",
    ],
    longFlag: [
      "mount",
      "uts",
      "ipc",
      "net",
      "pid",
      "user",
      "cgroup",
      "time",
      "fork",
      "map-root-user",
      "map-current-user",
      "map-auto",
      "kill-child",
      "mount-proc",
      "keep-caps",
      "help",
      "version",
    ],
    chdir: ["-w", "--wd"],
  },
  prlimit: {
    shortValue: "po",
    shortFlag: "hV",
    shortOptional: "cdefilmnqrstuvxy",
    longValue: ["pid", "output"],
    longFlag: [
      "as",
      "core",
      "cpu",
      "data",
      "fsize",
      "locks",
      "memlock",
      "msgqueue",
      "nice",
      "nofile",
      "nproc",
      "rss",
      "rtprio",
      "rttime",
      "sigpending",
      "stack",
      "noheadings",
      "raw",
      "verbose",
      "help",
      "version",
    ],
    noCommand: ["-p", "--pid"],
  },
  su: SU_SPEC,
  // runuser -u USER CMD runs CMD; without -u it is su.
  runuser: {
    ...SU_SPEC,
    shortValue: "cgGswu",
    longValue: [...(SU_SPEC.longValue ?? []), "user"],
  },
  // sg [-] [GROUP [-c] LINE]
  sg: { runs: false, report: true, prefixes: false },
  script: {
    shortValue: "cEIOBTm",
    shortFlag: "aefqhV",
    shortOptional: "t",
    longValue: [
      "command",
      "echo",
      "log-in",
      "log-out",
      "log-io",
      "log-timing",
      "logging-format",
      "output-limit",
    ],
    longFlag: [
      "append",
      "return",
      "flush",
      "force",
      "quiet",
      "timing",
      "help",
      "version",
    ],
    runs: false,
    report: true,
    payload: ["-c", "--command"],
    writes: [
      "-I",
      "--log-in",
      "-O",
      "--log-out",
      "-B",
      "--log-io",
      "-T",
      "--log-timing",
    ],
  },
  // watch runs its words, joined, through sh -c.
  watch: {
    shortValue: "nq",
    shortFlag: "bcegprtwvxh",
    shortOptional: "d",
    longValue: ["interval"],
    longFlag: [
      "beep",
      "color",
      "no-color",
      "differences",
      "errexit",
      "chgexit",
      "equexit",
      "exec",
      "no-rerun",
      "no-title",
      "no-wrap",
      "precise",
      "help",
      "version",
    ],
    runs: false,
    report: true,
  },
  setpriv: {
    shortFlag: "dhV",
    longValue: [
      "reuid",
      "regid",
      "ruid",
      "euid",
      "rgid",
      "egid",
      "groups",
      "inh-caps",
      "ambient-caps",
      "bounding-set",
      "securebits",
      "pdeathsig",
      "selinux-label",
      "apparmor-profile",
    ],
    longFlag: [
      "dump",
      "nnp",
      "no-new-privs",
      "keep-groups",
      "clear-groups",
      "init-groups",
      "reset-env",
      "help",
      "version",
    ],
  },
  numactl: {
    shortValue: "iNmpCPw",
    shortFlag: "labsHV",
    longValue: [
      "interleave",
      "cpunodebind",
      "membind",
      "preferred",
      "physcpubind",
      "preferred-many",
      "weighted-interleave",
    ],
    longFlag: ["localalloc", "all", "balancing", "show", "hardware"],
  },
  // chroot NEWROOT CMD runs CMD in NEWROOT's /.
  chroot: {
    longValue: ["userspec", "groups"],
    longFlag: ["skip-chdir", "help", "version"],
    operands: 1,
  },
  strace: {
    shortValue: "abeEIoOpPsSuUX",
    shortFlag: "cCdDfFhiknqrtTvVwxyYzZ",
    longValue: [
      "output",
      "string-limit",
      "attach",
      "trace-path",
      "user",
      "env",
      "columns",
      "summary-columns",
      "summary-sort-by",
      "detach-on",
      "argv0",
      "stack-trace-frame-limit",
      "syscall-limit",
      "summary-syscall-overhead",
      "trace",
      "signal",
      "status",
      "inject",
      "fault",
    ],
    longFlag: [
      "follow-forks",
      "output-separately",
      "output-append-mode",
      "summary",
      "summary-only",
      "summary-wall-clock",
      "daemonize",
      "relative-timestamps",
      "absolute-timestamps",
      "syscall-times",
      "instruction-pointer",
      "stack-trace",
      "no-abbrev",
      "debug",
      "help",
      "version",
    ],
    report: true,
    writes: ["-o", "--output"],
  },
  ltrace: {
    shortValue: "aADeFlnopsuwx",
    shortFlag: "bcCfhiLrStTV",
    longValue: ["output", "align", "indent", "library"],
    longFlag: ["demangle", "help", "version"],
    report: true,
    writes: ["-o", "--output"],
  },
  // valgrind's options are all --name=value.
  valgrind: {
    shortFlag: "qvh",
    longValue: ["log-file", "xml-file", "tool"],
    longFlag: ["help", "version", "quiet", "verbose", "trace-children"],
    prefixes: false,
    report: true,
    writes: ["--log-file", "--xml-file"],
  },
  fakeroot: {
    shortValue: "lsib",
    shortFlag: "uhv",
    longValue: ["lib", "faked", "fd-base"],
    longFlag: ["unknown-is-real", "help", "version"],
    report: true,
    writes: ["-s"],
  },
  // faketime [-m] [-f] TIMESTAMP CMD. Its own loop, not getopt: a word it
  // does not know is the timestamp, also one with a dash (`-1d`).
  faketime: {
    shortFlag: "mfhv",
    shortValue: "p",
    longValue: ["date-prog"],
    longFlag: ["exclude-monotonic", "disable-shm", "help", "version"],
    operands: 1,
    prefixes: false,
    unknownIsOperand: true,
  },
  firejail: { prefixes: false },
  sshpass: { shortValue: "pfdP", shortFlag: "vhV", shortOptional: "e" },
  chronic: { shortFlag: "ev" },
  // moreutils (task 024ad5ad): ifne and zrun run the command words that
  // follow; lckdo holds LOCKFILE (a write) while it runs them; pee and
  // mispipe run each operand as a shell line.
  ifne: { shortFlag: "n", prefixes: false },
  zrun: { prefixes: false },
  lckdo: {
    shortFlag: "qw",
    shortValue: "W",
    operands: 1,
    report: true,
    prefixes: false,
  },
  pee: {
    longFlag: [
      "ignore-sigpipe",
      "no-ignore-sigpipe",
      "ignore-write-errors",
      "no-ignore-write-errors",
    ],
    prefixes: false,
    runs: false,
    report: true,
  },
  mispipe: { prefixes: false, runs: false, report: true },
  unbuffer: { shortFlag: "p", prefixes: false },
  eatmydata: {},
  nocache: { shortValue: "nD", prefixes: false },
  torsocks: {
    shortValue: "upaP",
    shortFlag: "idqh",
    longValue: ["user", "pass", "address", "port"],
    longFlag: ["isolate", "quiet", "help", "version", "shell"],
  },
  proxychains: { shortValue: "f", shortFlag: "q", prefixes: false },
  proxychains4: { shortValue: "f", shortFlag: "q", prefixes: false },
  "systemd-run": {
    shortValue: "puEHMs",
    shortFlag: "dtPqrGShV",
    longValue: [
      "property",
      "unit",
      "setenv",
      "host",
      "machine",
      "slice",
      "description",
      "nice",
      "uid",
      "gid",
      "working-directory",
      "service-type",
      "on-active",
      "on-boot",
      "on-startup",
      "on-unit-active",
      "on-unit-inactive",
      "on-calendar",
      "on-clock-change",
      "on-timezone-change",
      "timer-property",
      "path-property",
      "socket-property",
      "expand-environment",
      "json",
    ],
    longFlag: [
      "user",
      "system",
      "scope",
      "same-dir",
      "pty",
      "pipe",
      "quiet",
      "remain-after-exit",
      "collect",
      "shell",
      "wait",
      "no-block",
      "no-ask-password",
      "send-sighup",
      "slice-inherit",
      "help",
      "version",
    ],
    chdir: ["--working-directory"],
  },
  // dbus-run-session [--config-file=F] [--dbus-daemon=BINARY] [--] CMD
  // (task 00dfd2b1, with the runners below).
  "dbus-run-session": {
    longValue: ["config-file", "dbus-daemon"],
    longFlag: ["help", "version"],
    prefixes: false,
  },
  "dbus-launch": {
    longValue: ["autolaunch", "config-file"],
    longFlag: [
      "version",
      "help",
      "sh-syntax",
      "csh-syntax",
      "auto-syntax",
      "binary-syntax",
      "close-stderr",
      "exit-with-session",
    ],
    prefixes: false,
  },
  // screen [options] [CMD]: -X sends the rest as a screen command, which
  // commandPayloads reads (screen's exec and screen commands run a
  // command, so the walk reads the rest as one too). -ls, -list and -wipe
  // only list sessions.
  screen: {
    shortValue: "cehpsStT",
    shortFlag: "46aAdDfiLlmOqrRUvwxX",
    whole: {
      flag: ["-ls", "-list", "-wipe", "-fn", "-fa", "-ln", "-version"],
      value: ["-Logfile"],
    },
    prefixes: false,
    report: true,
    noCommand: ["-ls", "-list", "-wipe", "-version", "-v"],
    writes: ["-Logfile"],
  },
  // entr [-acdnprsz] CMD: with -s, CMD is a line a shell runs
  // (commandPayloads), and /_ is each file of its stdin list.
  entr: { shortFlag: "acdnprsz", prefixes: false, report: true },
  "systemd-inhibit": {
    longValue: ["what", "who", "why", "mode"],
    longFlag: [
      "list",
      "no-pager",
      "no-legend",
      "no-ask-password",
      "help",
      "version",
    ],
    noCommand: ["--list"],
  },
  "xvfb-run": {
    shortValue: "efnpsw",
    shortFlag: "adhl",
    longValue: [
      "error-file",
      "auth-file",
      "server-num",
      "xauth-protocol",
      "server-args",
      "wait",
    ],
    longFlag: ["auto-servernum", "auto-display", "help", "listen-tcp"],
    writes: ["-e", "-f", "--error-file", "--auth-file"],
  },
  "ssh-agent": {
    shortValue: "aEOPt",
    shortFlag: "csDdk",
    prefixes: false,
    noCommand: ["-k"],
  },
  // dtach -c|-A|-n|-N SOCKET [-Ez] [-e CHAR] [-r METHOD] CMD; -a and -p
  // attach to a session.
  dtach: {
    shortValue: "cAnNaper",
    shortFlag: "Ez",
    prefixes: false,
    noCommand: ["-a", "-p"],
  },
  abduco: {
    shortValue: "cnAae",
    shortFlag: "flpqrv",
    prefixes: false,
    noCommand: ["-a"],
  },
  // busybox APPLET: the next word is the command. toybox and uutils
  // coreutils are multicall programs too.
  busybox: { prefixes: false },
  toybox: { prefixes: false },
  coreutils: { prefixes: false },
};

// A shell's options: `-c`'s value is the payload, which commandPayloads reads.
// Taking it as a value here keeps it out of command position. bash reads
// only full long names. This reading only adds command candidates;
// shellInvocation (safety-policy-payloads.ts) decides which word is code
// and which words are data.
export const SHELL_SPEC: WrapperSpec = {
  shortValue: "coO",
  shortFlag: "lisexuvnrabefhkmptBCEHPT",
  longValue: ["rcfile", "init-file"],
  longFlag: [
    "login",
    "norc",
    "noprofile",
    "posix",
    "noediting",
    "restricted",
    "verbose",
    "debugger",
    "dump-strings",
    "dump-po-strings",
    "pretty-print",
    "help",
    "version",
  ],
  prefixes: false,
};

/**
 * The names a spec gives a role (writes, payload, chdir, login, reads,
 * noCommand) that its own grammar does not hold. Such a name never matches
 * an option the parse reads, so the role would never apply.
 */
export function wrapperSpecErrors(
  specs: Readonly<Record<string, WrapperSpec>>,
): string[] {
  const errors: string[] = [];
  for (const [program, spec] of Object.entries(specs)) {
    const known = (name: string) =>
      name.startsWith("--")
        ? [...(spec.longValue ?? []), ...(spec.longFlag ?? [])].includes(
            name.slice(2),
          )
        : [...(spec.whole?.flag ?? []), ...(spec.whole?.value ?? [])].includes(
            name,
          ) ||
          (name.length === 2 &&
            [spec.shortValue, spec.shortFlag, spec.shortOptional].some((set) =>
              set?.includes(name[1]),
            ));
    for (const role of [
      "writes",
      "payload",
      "chdir",
      "login",
      "reads",
      "noCommand",
    ] as const)
      for (const name of spec[role] ?? [])
        if (!known(name)) errors.push(`${program} ${role} ${name}`);
  }
  return errors;
}

const SPEC_ERRORS = wrapperSpecErrors(WRAPPERS);
if (SPEC_ERRORS.length)
  throw new Error(
    `Wrapper spec names an unknown option: ${SPEC_ERRORS.join(", ")}`,
  );
