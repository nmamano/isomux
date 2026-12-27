// A wrapper runs the command that follows its own options and operands
// (task e2daebfa). Every check reads the wrapped command as if it ran alone:
// the write check, the secret-read check, the kill check, the destructive
// check and the tunnel and socket checks. A wrapper that runs a command line
// through a shell (su -c, script -c, env -S, watch, trap) has that line
// checked as a `bash -c` payload. A wrapper's own file writes (flock FILE,
// script FILE, strace -o FILE) are write targets. A wrapper option that sets
// the directory the command runs in moves its relative paths. A long option
// may be any prefix of its name; a prefix that names more than one option
// reads as each of them. These commands are classified only; none of them
// execute.

import { describe, expect, it } from "bun:test";
import { homedir, userInfo } from "os";
import { STATE_ROOT } from "./config.ts";
import { setEvaluationMemo, type ShellWord } from "./safety-policy-words.ts";
import { commandCandidates } from "./safety-policy-wrappers.ts";
import { evaluateProposedAction, type PolicyContext } from "./safety-policy.ts";

const home = homedir();
const me = userInfo().username;

function decide(command: string, context: PolicyContext = { cwd: home }) {
  return evaluateProposedAction({ kind: "shell", command }, context);
}

// The reason paragraph of a denial, without the echoed command or target.
function reason(command: string, context?: PolicyContext): string {
  const result = decide(command, context);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason.split("\n\n")[1];
}

// Reference denials, one per check, each from the bare command.
const stateRoot = reason("touch ~/.isomux/x");
const unknownDirectory = reason("cd $D && touch .isomux/x");

// One command per check, and a harmless one. A wrapped body must be refused
// for the same reason as the bare body.
const BODIES = [
  "touch ~/.isomux/x",
  "cat .env",
  `cat ${home}/.ssh/id_rsa`,
  "pkill node",
  "git reset --hard",
  "rm -rf ~/x",
  "cloudflared tunnel run",
  "curl --unix-socket ~/.isomux/admin.sock http://x/",
];
const HARMLESS = "touch /tmp/x";

// Each wrapper, with the options and operands it takes before the command.
const WRAPPERS = [
  "timeout 5",
  "timeout -s KILL 5",
  "timeout --signal=KILL -k 1 5",
  "timeout --sig KILL 5",
  "timeout -k5 --preserve-status 5",
  "nice",
  "nice -n 5",
  "nice --adj=5",
  "ionice -c 3",
  "ionice -c3 -n7",
  "stdbuf -oL",
  "stdbuf -o L",
  "stdbuf --output=L -e0",
  "setsid",
  "setsid -f",
  "flock /tmp/l",
  "flock -w 5 /tmp/l",
  "flock --timeout 5 -E 3 /tmp/l",
  "chronic",
  "unbuffer",
  "unbuffer -p",
  "taskset 0x1",
  "taskset -c 0",
  "taskset --cpu-list 0-1",
  "chrt -i 0",
  "chrt -f 10",
  "nsenter -t 1 -m",
  "nsenter --target=1 --mount",
  "unshare -r",
  "unshare --map-root-user -m",
  "prlimit --nofile=10",
  `runuser -u ${me}`,
  "setpriv --reuid=1000",
  "numactl -N 0",
  "numactl --cpunodebind=0",
  "chroot /",
  "strace",
  "strace -f -e trace=file",
  "strace -o /tmp/s",
  "ltrace",
  "ltrace -o /tmp/l",
  "valgrind",
  "valgrind --tool=memcheck",
  "gdb --args",
  "gdb -q --args",
  "fakeroot",
  "fakeroot --",
  "faketime '2020-01-01'",
  "faketime -f '+1d'",
  "firejail",
  "firejail --noprofile",
  "sshpass -p pw",
  "sshpass -e",
  "eatmydata",
  "nocache",
  "torsocks",
  "proxychains",
  "proxychains4 -q",
  "systemd-run --user --scope",
  "systemd-run --user -p MemoryMax=2G --scope",
  "run0",
  "pkexec",
  "pkexec --user root",
  "busybox",
  // Other names of the same programs (task 53447e7a): multicall binaries,
  // the Rust sudo, and GNU tools with the g prefix (macOS Homebrew).
  "toybox",
  "coreutils",
  "sudo-rs",
  `sudo-rs -u ${me}`,
  "gtimeout 5",
  "gnice -n 5",
  "gstdbuf -oL",
  "gnohup",
  "gchroot /",
  "genv -i PATH=/bin",
  "gtime -p",
  // Wrappers in a chain, and the ones the hook knew before.
  `sudo -u ${me} timeout 5`,
  "env -i PATH=/bin timeout 5",
  "ionice -c3 nice -n 19",
  "nohup nice",
  "/usr/bin/timeout 5",
  '"timeout" 5',
  `sudo --us=${me}`,
  "env --unse=X",
  "/usr/bin/time -p",
];

describe("a wrapped command is checked as if it ran alone", () => {
  const rows = WRAPPERS.flatMap((wrapper) =>
    BODIES.map((body) => [wrapper, body]),
  );
  it.each(rows)("%s | %s", (wrapper, body) => {
    expect(reason(`${wrapper} ${body}`)).toBe(reason(body));
  });

  it.each(WRAPPERS)("%s | a harmless command", (wrapper) => {
    expect(decide(`${wrapper} ${HARMLESS}`).decision).toBe("allow");
  });
});

describe("faketime reads a word it does not know as its timestamp", () => {
  // faketime is not getopt: its options end at the first other word.
  it("faketime -m -1d cat .env", () => {
    expect(reason("faketime -m -1d cat .env")).toBe(reason("cat .env"));
  });

  it("faketime -m -1d ls", () => {
    expect(decide("faketime -m -1d ls").decision).toBe("allow");
  });
});

describe("an unknown option of a wrapper does not hide the command", () => {
  // The hook does not know whether the option takes a value, so it cannot
  // count the wrapper's operands after it.
  it.each([
    "timeout --made-up 1 5 touch ~/.isomux/x",
    "nice --made-up 3 touch ~/.isomux/x",
    "flock --made-up 3 /tmp/l touch ~/.isomux/x",
    "taskset --made-up 1 0x1 touch ~/.isomux/x",
  ])("%s", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });
});

describe("a wrapper that runs a command line through a shell", () => {
  const PAYLOAD_WRAPPERS = [
    "su -c '%'",
    `su ${me} -c '%'`,
    "su --comm '%'",
    `runuser ${me} -c '%'`,
    "sg staff -c '%'",
    "sg staff '%'",
    "script -c '%' /dev/null",
    "script -qc '%' /dev/null",
    "script --command '%' /dev/null",
    "flock /tmp/l -c '%'",
    "flock -c '%' /tmp/l",
    "flock --command '%' /tmp/l",
    "env -S '%'",
    "env --split-string='%'",
    "env --sp='%'",
    "watch '%'",
    "watch -n 1 '%'",
    "watch -n1 %",
    "watch -x %",
    "trap '%' EXIT",
    "trap '%' INT TERM",
    "su-rs -c '%'",
    "genv -S '%'",
  ];
  const rows = PAYLOAD_WRAPPERS.flatMap((wrapper) =>
    BODIES.map((body) => [wrapper, body]),
  );
  it.each(rows)("%s | %s", (wrapper, body) => {
    expect(reason(wrapper.replace("%", body))).toBe(reason(body));
  });

  it.each(PAYLOAD_WRAPPERS)("%s | a harmless command", (wrapper) => {
    expect(decide(wrapper.replace("%", HARMLESS)).decision).toBe("allow");
  });

  it.each(["trap - EXIT", "trap -- - INT", "trap -p", "trap"])(
    "%s resets or prints, and runs nothing",
    (command) => {
      expect(decide(command).decision).toBe("allow");
    },
  );
});

describe("a wrapper's own file writes", () => {
  it.each([
    "flock ~/.isomux/l true",
    "flock -n ~/.isomux/l -c true",
    "script ~/.isomux/t",
    "script -q -c true ~/.isomux/t",
    "strace -o ~/.isomux/x true",
    "strace -fo ~/.isomux/x true",
    `strace --output ${STATE_ROOT}/x true`,
    "ltrace -o ~/.isomux/x true",
    "/usr/bin/time -o ~/.isomux/x true",
    "/usr/bin/time -a -o ~/.isomux/x true",
    `/usr/bin/time --output=${STATE_ROOT}/x true`,
    `valgrind --log-file=${STATE_ROOT}/x true`,
  ])("%s", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  it("script with no file writes ./typescript", () => {
    expect(reason("script -c true", { cwd: STATE_ROOT })).toBe(stateRoot);
    expect(decide("script -c true", { cwd: "/tmp" }).decision).toBe("allow");
  });

  it.each([
    "flock /tmp/l true",
    "strace -o /tmp/s true",
    "script -c true /dev/null",
    "script -c true /tmp/t",
    "/usr/bin/time -o /tmp/t true",
    "valgrind --log-file=/tmp/v true",
  ])("%s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});

describe("a wrapper's own file reads", () => {
  // xargs -a reads its arguments from the file, so the command prints them.
  it.each([
    "xargs -a .env echo",
    "xargs -a.env echo",
    "xargs --arg-file=.env echo",
    "xargs --arg-f .env echo",
    "timeout 5 xargs -a .env echo",
  ])("%s", (command) => {
    expect(reason(command)).toBe(reason("cat .env"));
  });

  it("allows xargs -a on another file", () => {
    expect(decide("xargs -a /tmp/a echo").decision).toBe("allow");
  });
});

describe("a wrapper option that sets the command's directory", () => {
  // The relative target `.isomux/x` is office state only from the home
  // directory, so the cwd of each row decides which way it goes.
  it.each([
    [`env -C ${home} touch .isomux/x`, "/tmp"],
    ["env -C ~ touch .isomux/x", "/tmp"],
    [`env --chdir=${home} touch .isomux/x`, "/tmp"],
    [`env --chd=${home} touch .isomux/x`, "/tmp"],
    ["env -C .isomux touch x", home],
    [`sudo -D ${home} touch .isomux/x`, "/tmp"],
    [`sudo --chdir=${home} touch .isomux/x`, "/tmp"],
    [`nsenter -t 1 --wd=${home} touch .isomux/x`, "/tmp"],
    [`unshare --wd=${home} touch .isomux/x`, "/tmp"],
    [`unshare -w ${home} touch .isomux/x`, "/tmp"],
    [`systemd-run --user --working-directory=${home} touch .isomux/x`, "/tmp"],
    // A user service runs in the user's home unless told otherwise.
    ["systemd-run --user touch .isomux/x", "/tmp"],
    // A login shell starts in the target user's home.
    [`su - ${me} -c 'touch .isomux/x'`, "/tmp"],
    [`su -l ${me} -c 'touch .isomux/x'`, "/tmp"],
    [`su --login ${me} -c 'touch .isomux/x'`, "/tmp"],
    [`runuser -l ${me} -c 'touch .isomux/x'`, "/tmp"],
    [`sudo -i -u ${me} touch .isomux/x`, "/tmp"],
  ])("%s (cwd %s)", (command, cwd) => {
    expect([stateRoot, unknownDirectory]).toContain(reason(command, { cwd }));
  });

  it.each([
    ['env -C "$D" touch .isomux/x', home],
    ['sudo -D "$D" touch .isomux/x', home],
    ['unshare --wd="$D" touch .isomux/x', home],
  ])("%s: a directory the hook cannot resolve (cwd %s)", (command, cwd) => {
    expect(reason(command, { cwd })).toBe(unknownDirectory);
  });

  it.each([
    ["env -C /tmp touch .isomux/x", home],
    ["env --chdir=/tmp touch .isomux/x", home],
    ["sudo -D /tmp touch .isomux/x", home],
    ["nsenter -t 1 --wd=/tmp touch .isomux/x", home],
    ["unshare --wd=/tmp touch .isomux/x", home],
    ["systemd-run --user --working-directory=/tmp touch .isomux/x", home],
    // --scope and --same-dir run in the caller's directory.
    ["systemd-run --user --scope touch .isomux/x", "/tmp"],
    ["systemd-run --user -d touch .isomux/x", "/tmp"],
    ['env -C "$D" touch /tmp/x', home],
    [`su - ${me} -c 'touch /tmp/x'`, "/tmp"],
  ])("%s (cwd %s)", (command, cwd) => {
    expect(decide(command, { cwd }).decision).toBe("allow");
  });
});

describe("a command name or operand from a variable set on the line", () => {
  it.each([
    ["W=timeout; $W 5 touch ~/.isomux/x", "touch ~/.isomux/x"],
    ["$W 5 touch ~/.isomux/x", "touch ~/.isomux/x"],
    ["C=cat; $C .env", "cat .env"],
    ["W=timeout; $W 5 cat .env", "cat .env"],
    ["K=pkill; $K node", "pkill node"],
    ["G=git; $G reset --hard", "git reset --hard"],
    ["W=nice; $W git reset --hard", "git reset --hard"],
    // An operand from a variable the line sets.
    ["X=.env; cat $X", "cat .env"],
    ["X=.env; timeout 5 cat $X", "cat .env"],
    ["X=--hard; git reset $X", "git reset --hard"],
    ["F=-rf; rm $F ~/x", "rm -rf ~/x"],
    // A shell or payload wrapper from a variable runs its line too.
    ["C=bash; $C -c 'cat .env'", "cat .env"],
    ["C=su; $C -c 'cat .env'", "cat .env"],
    ["C=timeout; $C 5 su -c 'cat .env'", "cat .env"],
    ["C=timeout; $C --q $C --q su -c 'cat .env'", "cat .env"],
    ["C=watch; $C 'cat .env'", "cat .env"],
    ["C=eval; $C 'cat .env'", "cat .env"],
    ["C=sh; $C <<< 'cat .env'", "cat .env"],
    ["S=bash; echo 'cat .env' | $S", "cat .env"],
    ["A=-c; su $A 'cat .env'", "cat .env"],
    ["C=bash; $C -c 'pkill node'", "pkill node"],
    ["C=bash; $C -c 'git reset --hard'", "git reset --hard"],
    ["C=bash; $C -c 'cloudflared tunnel run'", "cloudflared tunnel run"],
    // A payload held in a variable, run by a shell or by eval.
    ["P='cat .env'; bash -c \"$P\"", "cat .env"],
    ["P='cat .env'; eval \"$P\"", "cat .env"],
    ["P='.env'; eval cat \"$P\"", "cat .env"],
    ["P='pkill node'; eval \"$P\"", "pkill node"],
    ["P='git reset --hard'; eval \"$P\"", "git reset --hard"],
    ["P='touch ~/.isomux/x'; eval \"$P\"", "touch ~/.isomux/x"],
    // A $ that comes from the value is text eval parses (task 5b07f3d7).
    ["P='echo $(git reset --hard)'; eval \"$P\"", "echo $(git reset --hard)"],
    ["P='cat $HOME/.env'; eval \"$P\"", "cat $HOME/.env"],
    // A quote or an escape ends a name: "$C""t" is $C, then t.
    ['C=gi; "$C""t" reset --hard', "git reset --hard"],
    ['C=gi; "$C"t reset --hard', "git reset --hard"],
    ["C=gi; $C''t reset --hard", "git reset --hard"],
    ["C=gi; $C\\t reset --hard", "git reset --hard"],
    ['X=.en; cat "$X"v', "cat .env"],
    // A backslash-newline does not end a name: bash removes it first.
    ["Ct=git; $C\\\nt reset --hard", "git reset --hard"],
    ['Ct=git; "$C\\\nt" reset --hard', "git reset --hard"],
    ["Ct=.env; cat $C\\\nt", "cat .env"],
  ])("%s", (command, bare) => {
    expect(reason(command)).toBe(reason(bare));
  });

  // An unknown word in eval's text: git may write through it (task
  // 024ad5ad), and the payload check can refuse it before the destructive
  // check does. Either refusal names what eval runs.
  it.each([
    ["P='git reset --hard $(:)'; eval \"$P\"", "git reset --hard $(:)"],
    ["P='git reset --hard $X'; eval \"$P\"", "git reset --hard $X"],
  ])("%s", (command, bare) => {
    expect([reason(bare), reason('read X; git reset "$X"')]).toContain(
      reason(command),
    );
  });

  it.each([
    "C=cat; $C /tmp/a",
    "G=git; $G status",
    "W=timeout; $W 5 ls",
    "X=/tmp/a; cat $X",
    "X=--soft; git reset $X",
    "P='ls /tmp'; eval \"$P\"",
    'C=gi; "$C""t" status',
    // read replaced the value before source ran: the old value is not known.
    "X=.env; read X; source /tmp/env.sh; cat $X",
  ])("%s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});

describe("the cost of a long wrapper chain", () => {
  // Each unknown option makes the command's place open (two readings), and
  // each wrapper is parsed again by each check. Each check also reads the
  // whole word list of each command the line may run, so a chain that lists
  // one command per link costs the square of its length. The line must
  // classify in time linear-ish in its length, or be refused by a bound.
  // These lines classify in tens of milliseconds.
  it.each(["timeout --q", "sudo --qq", "nice --q x", "sh", "bash"])(
    "400 times %p classifies in well under a second",
    (unit) => {
      const command = `${Array(400).fill(unit).join(" ")} ls`;
      const started = performance.now();
      decide(command, { cwd: "/tmp" });
      expect(performance.now() - started).toBeLessThan(1000);
    },
  );

  // The refusal a bound gives. Its target names no path, so no other check
  // gives it for these lines.
  const chain = (unit: string, count: number) =>
    `${Array(count).fill(unit).join(" ")} ls`;
  const pastBound = decide(chain("timeout --q", 400), { cwd: "/tmp" });

  // ls is harmless: only a bound can refuse these lines.
  it.each(["nice --q x", "sh", "bash"])(
    "400 times %p before ls is refused by a bound",
    (unit) => {
      const result = decide(chain(unit, 400), { cwd: "/tmp" });
      expect(pastBound.decision).toBe("deny");
      expect(result.decision).toBe("deny");
      if (result.decision === "deny" && pastBound.decision === "deny")
        expect(result.reason).toBe(pastBound.reason);
    },
  );

  // A bound must not be so tight that a shorter chain is refused.
  it.each(["nice --q x", "sh", "bash"])(
    "60 times %p before ls is allowed",
    (unit) => {
      expect(decide(chain(unit, 60), { cwd: "/tmp" }).decision).toBe("allow");
    },
  );

  // A bound that cuts the walk short must refuse the line, not drop the
  // command at its end.
  const tails = [
    "cat .env",
    "su -c 'cat .env'",
    "flock ~/.isomux/l true",
    "xargs -a .env echo",
  ];
  it.each(
    ["timeout --q", "sudo --qq", "nice --q x"].flatMap((unit) =>
      tails.map((tail) => [unit, tail]),
    ),
  )("400 times %p before %p is refused", (unit, tail) => {
    const command = `${Array(400).fill(unit).join(" ")} ${tail}`;
    expect(decide(command).decision).toBe("deny");
  });

  it("a long ordinary command line is not refused by a bound", () => {
    const files = Array.from({ length: 1500 }, (_, i) => `t/f${i}.test.ts`);
    const command = `nice -n 19 timeout 600 bun test ${files.join(" ")}`;
    expect(decide(command, { cwd: "/tmp" }).decision).toBe("allow");
  });
});

// Each check of a line filters the line's words into a new list and asks for
// its commands, many times per command (task f25a35f9). One evaluation
// reads each list once, and never gives a list another list's commands.
describe("the commands of a word list within one evaluation", () => {
  const word = (text: string): ShellWord => ({ text, quoted: false });
  const [env, nice, ls, x] = ["env", "nice", "ls", "$x"].map(word);
  const words = [env, nice, ls, x];

  const withMemo = <T>(run: () => T): T => {
    setEvaluationMemo({
      parses: [0, 1, 2, 3].map(() => new Map()),
      lines: new Map(),
      commands: [0, 1].map(() => new Map()),
      candidates: new WeakMap(),
      variables: new Map(),
      linePayloads: new Map(),
      pastWalkCap: false,
      payloads: { left: 1, text: 1 },
      wordReadingLeft: 0,
      dotReadingsLeft: 0,
      aliasWorkLeft: 0,
    });
    try {
      return run();
    } finally {
      setEvaluationMemo(null);
    }
  };

  it("are read once for the same words in a new list", () => {
    withMemo(() => {
      const first = commandCandidates(words);
      expect(first.at(-1)?.name).toBe("ls");
      expect(commandCandidates(words.filter(() => true))).toBe(first);
    });
  });

  it.each([
    ["another order", [env, ls, nice, x]],
    ["fewer words", [env, nice, ls]],
    ["more words", [env, nice, ls, x, x]],
    // The same text, but a word bash expands.
    [
      "a word with the same text and other flags",
      [
        env,
        nice,
        ls,
        { ...x, dynamic: true, refs: [{ at: 0, quoted: false }] },
      ],
    ],
  ] as [string, ShellWord[]][])("are read again for %s", (_, other) => {
    const alone = commandCandidates(other);
    withMemo(() => {
      expect(commandCandidates(words)).not.toEqual(alone);
      expect(commandCandidates(other)).toEqual(alone);
    });
  });
});

describe("a wrapper word the hook cannot read can become the command", () => {
  // bash splits an unquoted expansion before the wrapper reads its words,
  // so an option value or operand that holds command output or an unknown
  // value can split into a command (`timeout $(…) cat F` runs
  // `timeout 5 touch cat F` when the output is `5 touch`), or vanish
  // and shift the next word into its place. A quoted value that may start
  // with - can be an option instead. Each later word is then a possible
  // write target, and the refusal names the word the hook could not read
  // (task b81c835e). cat only reads, so a refusal comes from the word that
  // moves, not from the command (task 024ad5ad).
  const unknownWord = reason("bash $(echo -c) 'touch /tmp/x'");
  const F = "~/.isomux/x";
  const shapes = [
    "timeout $(ls a) cat F",
    "sudo -u $(ls a) cat F",
    "nice -n $(ls a) cat F",
    "nice -n$(ls a) cat F",
    "nice --adjustment=$(ls a) cat F",
    "timeout $X cat F",
    "timeout -s $X 5 cat F",
    "env -u $X cat F",
    "env X=$(ls a) cat F",
    "chroot $(ls a) cat F",
    "chroot /x/$(ls a) cat F",
    "stdbuf -o $(ls a) cat F",
    "U=$(id -un); sudo -u $U cat F",
    // An empty $X vanishes, and cat becomes the value of -u.
    "sudo -u $X cat touch F",
    "nice -n $(ls a) timeout 5 cat F",
    // GNU timeout reads `-s` as its option: timeout -s cat 5 touch F. The
    // signal word is a program that only reads, so that only the word that
    // moves can make touch run.
    'timeout "$(echo -s)" cat 5 touch F',
    // An unknown option may take -k as its value.
    'timeout -Z -k "$(echo -s)" cat cat touch F',
  ];
  for (const shape of shapes) {
    it(shape.replace(/F$/, F), () =>
      expect(reason(shape.replace(/F$/, F))).toBe(unknownWord),
    );
    it(shape.replace(/F$/, "/tmp/x"), () =>
      expect(decide(shape.replace(/F$/, "/tmp/x")).decision).toBe("allow"),
    );
  }

  // The words between the moving word and the command the parse sees,
  // and that command's own name, are later words too.
  for (const command of [
    "timeout $(ls a) cat",
    "nice -n $(ls a) timeout 5 cat",
  ])
    it(`cd ~/.isomux && ${command}`, () => {
      expect(reason(`cd ~/.isomux && ${command}`)).toBe(unknownWord);
      expect(decide(`cd /tmp && ${command}`).decision).toBe("allow");
    });

  // A word that cannot move: a quoted value a wrapper takes for certain as
  // an option's value, a quoted word that starts with a literal, an
  // assignment that starts the line, a word after the command's name, and
  // a here-string.
  const allowed = [
    `sudo -u "$U" cat ${F}`,
    `nice -n "$(ls a)" cat ${F}`,
    `nice -n"$(ls a)" cat ${F}`,
    `chroot "/x/$(ls a)" cat ${F}`,
    `env "X=$(ls a)" cat ${F}`,
    `timeout -k "$(echo -s)" 5 cat ${F}`,
    `timeout "x$(echo -s)" cat 5 touch ${F}`,
    `X=$(ls a) cat ${F}`,
    `X=$(ls a) timeout 5 cat ${F}`,
    `timeout 5 cat $(ls a) ${F}`,
    `timeout $(ls a) cat <<< ${F}`,
  ];
  for (const command of allowed)
    it(command, () => expect(decide(command).decision).toBe("allow"));

  // A write the command makes by itself keeps its own reason.
  it(`timeout $(ls a) touch ${F}`, () =>
    expect(reason(`timeout $(ls a) touch ${F}`)).toBe(stateRoot));

  // The word line names the word as written and the nearest wrapper before
  // it, not another wrapper or the command the parse sees.
  const named = [
    [`timeout $(ls zq) cat ${F}`, "$(ls zq)", "timeout", "cat"],
    [`sudo -u $ZQ cat touch ${F}`, "$ZQ", "sudo", "touch"],
    [`nice -n $(ls zq) timeout 5 cat ${F}`, "$(ls zq)", "nice", "timeout"],
    [`nice -n 5 timeout $(ls zq) cat ${F}`, "$(ls zq)", "timeout", "nice"],
  ];
  for (const [command, word, wrapper, other] of named)
    it(command, () => {
      const result = decide(command);
      expect(result.decision).toBe("deny");
      if (result.decision !== "deny") return;
      const line = result.reason.split("\n\n")[2];
      expect(line).toContain(word);
      expect(line).toContain(wrapper);
      expect(line).not.toContain(other);
      expect(line).not.toContain("$()");
    });
});
