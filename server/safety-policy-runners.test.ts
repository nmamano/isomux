// A program that runs a shell line from its words (task 00dfd2b1). Two
// rules close it. Any word of a program with no grammar that names a
// protected path inside its text (after quotes, at shell delimiters) is a
// possible write target. A runner (tmux, screen, ssh, at, crontab, make,
// parallel, entr and their kin) has the command it runs checked as if it
// ran alone, and a later shell name in an unknown program's words (sh -c)
// is read as the shell call it is. These commands are classified only;
// none of them run.

import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { homedir, hostname, networkInterfaces, tmpdir, userInfo } from "os";
import { basename, dirname, join } from "path";
import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction, type PolicyContext } from "./safety-policy.ts";

const home = homedir();
// A project folder: no protected path is in it or above it.
const repo = mkdtempSync(join(tmpdir(), "safety-runners-"));
afterAll(() => rmSync(repo, { recursive: true, force: true }));

const atRepo: PolicyContext = { cwd: repo };
const atHome: PolicyContext = { cwd: home };
// The folder that holds the state root (named basename(STATE_ROOT)).
const atStateParent: PolicyContext = { cwd: dirname(STATE_ROOT) };

function decide(command: string, context: PolicyContext = atRepo) {
  return evaluateProposedAction({ kind: "shell", command }, context);
}

function denial(command: string, context: PolicyContext = atRepo) {
  const result = decide(command, context);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result;
}

// The reason paragraph of a denial.
const reason = (command: string, context?: PolicyContext) =>
  denial(command, context).reason.split("\n\n")[1];

// Reference denials: a literal write to office state, as typed (~/.isomux)
// and at the state root of this run.
const stateRoot = reason("cp a ~/.isomux/x");
const stateRootHere = reason(`cp a '${STATE_ROOT}/x'`);

// A line that writes office state, through a name the line sets: no word
// of it names a protected path, so only a reader of the line sees it.
const P = "d=~/.is; touch ${d}omux/x";
// The same write as a path relative to home: it writes office state only
// where it runs in home.
const R = "d=.is; touch ${d}omux/x";
// P inside a double-quoted word of the outer line: the outer bash must
// leave each $ to the inner shell.
const PD = P.replaceAll("$", "\\$");

describe("the payloads themselves", () => {
  // The rows below rely on these: P writes state wherever it runs, R only
  // in home, and no word of either names a protected path.
  it("P writes office state at any folder, R only in home", () => {
    expect(reason(P)).toContain(stateRoot);
    expect(reason(`bash -c '${P}'`)).toContain(stateRoot);
    expect(reason(R, atHome)).toContain(stateRoot);
    expect(decide(R).decision).toBe("allow");
    expect(decide(`foo '${P}'`).decision).toBe("allow");
    expect(decide(`foo '${R}'`, atHome).decision).toBe("allow");
  });
});

describe("a word of an unknown program that holds a protected path", () => {
  it.each([
    // Each piece between shell delimiters.
    ["foo 'touch ~/.isomux/x'", atRepo],
    ["foo 'cd ~/.isomux && rm x'", atRepo],
    ["foo --out=a:~/.isomux/x", atRepo],
    ["foo 'x=1;touch ~/.isomux/x'", atRepo],
    ["foo '$(touch ~/.isomux/x)'", atRepo],
    ["foo 'a|tee ~/.isomux/x'", atRepo],
    ["foo 'echo>~/.isomux/x'", atRepo],
    ["foo 'touch a,~/.isomux/x'", atRepo],
    // Quotes and backslashes inside the text are removed by the inner
    // shell before it splits.
    ["foo 'touch ~/\".isomux\"/x'", atRepo],
    ["foo \"touch ~/'.isomux'/x\"", atRepo],
    ["foo 'touch ~/.isom\\ux/x'", atRepo],
    ["foo 'touch \"$HOME\"/.isomux/x'", atRepo],
    // Brace pieces.
    ["foo 'touch {~/.isomux/x,b}'", atRepo],
    ["foo 'touch {b,~/.isomux/x}'", atRepo],
    // Home as $HOME and ${HOME}, and ~user.
    ["foo 'touch $HOME/.isomux/x'", atRepo],
    ["foo 'touch ${HOME}/.isomux/x'", atRepo],
    [`foo 'touch ~${userInfo().username}/.isomux/x'`, atRepo],
    // A relative piece is read from the shell folder and from home: an
    // inner shell often starts in home.
    ["foo 'cd ~ && rm -rf .isomux'", atRepo],
    ["foo 'rm -rf .isomux/x'", atRepo],
    // Inside a runner the hook knows, and under find -exec.
    ["timeout 5 foo 'touch ~/.isomux/x'", atRepo],
    ["find . -exec foo 'touch ~/.isomux/x' \\;", atRepo],
    ["{ foo 'touch ~/.isomux/x'; }", atRepo],
  ] as [string, PolicyContext][])(
    "refuses %s as a write to office state",
    (command, context) => {
      expect(reason(command, context)).toContain(stateRoot);
    },
  );

  // The state root of this run, by its path, by its own name (not
  // .isomux) as a relative piece, and through a variable Isomux sets to a
  // state path.
  it.each([
    [`foo 'touch ${STATE_ROOT}/x'`, atRepo],
    [`foo 'cd /tmp; rm -rf ${basename(STATE_ROOT)}/x'`, atStateParent],
    ["foo 'touch $ISOMUX_HOME/x'", atRepo],
    ["foo 'touch ${CODEX_HOME}/x'", atRepo],
  ] as [string, PolicyContext][])(
    "refuses %s as a write to state",
    (command, context) => {
      const text = reason(command, context);
      expect(text === stateRoot || text === stateRootHere).toBe(true);
    },
  );

  it.each([
    // Home alone, or a folder above the state root, is no target here.
    "foo 'a ~ b'",
    "foo 'cp ~/notes.txt /tmp/t-x/'",
    // Another variable is skipped.
    "foo 'touch $OTHER/x'",
    // A read option's value and interpreter code are no targets.
    "git commit -m 'fix ~/.isomux/x'",
    "gh issue create --title t --body 'see ~/.isomux/x'",
    "python3 -c 'print(\"~/.isomux/x\")'",
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});

describe("a program that runs a command from its words (argv runners)", () => {
  it.each([
    `dbus-run-session -- sh -c '${P}'`,
    `dbus-run-session --config-file=/tmp/t-x/c sh -c '${P}'`,
    `screen -dm sh -c '${P}'`,
    `screen -dmS s -L -Logfile /tmp/t-x/l sh -c '${P}'`,
    `screen -X exec sh -c '${P}'`,
    `screen -S s -X screen sh -c '${P}'`,
    `screen -X eval "exec sh -c '${PD}'"`,
    // Typed text (stuff, register) is a line, with or without an end key.
    `screen -S s -X stuff '${P}^M'`,
    `screen -S s -X stuff '${P}\\n'`,
    `screen -S s -X stuff '${P}'`,
    `screen -S s -X register a '${P}^M'`,
    `entr sh -c '${P}' <<< f`,
    `echo f | entr -s '${P}'`,
    `systemd-inhibit sh -c '${P}'`,
    `xvfb-run -a sh -c '${P}'`,
    `ssh-agent sh -c '${P}'`,
    `dbus-launch sh -c '${P}'`,
    `dtach -n /tmp/t-x/s sh -c '${P}'`,
    `abduco -n s sh -c '${P}'`,
    // A later shell name in an unknown program's words.
    `docker exec c sh -c '${P}'`,
    `kubectl exec p -- bash -c '${P}'`,
    `someprog --flag x bash -lc '${P}'`,
    `someprog env sh -c '${P}'`,
  ])("refuses %s as a write to office state", (command) => {
    expect(reason(command)).toContain(stateRoot);
  });

  it.each([
    // A screenrc from stdin.
    "screen -c /dev/stdin -dm <<< 'screen true'",
    "screen -c <(echo 'screen true') -dm",
  ])("refuses %s", (command) => {
    expect(decide(command).decision).toBe("deny");
  });

  it.each([
    "screen -dmS x bun run dev",
    "screen -ls",
    "screen -S x -X quit",
    "dbus-run-session -- bun test",
    "xvfb-run -a bun test",
    "docker exec c sh -c 'ls -la'",
    // A read-only program prints a shell name: no call.
    `echo bash -c '${P}'`,
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});

describe("ssh runs its remote command, from this host's home", () => {
  it.each([
    [`ssh localhost '${P}'`, atRepo],
    [`ssh localhost '${R}'`, atRepo],
    // The operands after the destination, joined with spaces.
    [`ssh localhost 'd=.is;' 'touch \${d}omux/x'`, atRepo],
    [`ssh -p 22 -i /tmp/t-x/k localhost -- '${P}'`, atRepo],
    // No remote command: the login shell reads stdin.
    [`ssh localhost <<< '${P}'`, atRepo],
    [`echo '${P}' | ssh localhost`, atRepo],
    [`ssh localhost <<'EOF'\n${P}\nEOF`, atRepo],
    // A remote shell that reads stdin.
    [`ssh localhost bash -s <<< '${P}'`, atRepo],
    [`ssh localhost sh <<'EOF'\n${R}\nEOF`, atRepo],
    // Options after the destination still count.
    [
      `ssh localhost -o PermitLocalCommand=yes -o 'LocalCommand=${P}' true`,
      atRepo,
    ],
    // Commands ssh runs locally.
    [`ssh -o 'ProxyCommand=${P}' h true`, atRepo],
    [`ssh -o 'RemoteCommand=${P}' localhost`, atRepo],
    [`scp -o 'ProxyCommand=${P}' a h:b`, atRepo],
    [`sftp -o 'ProxyCommand=${P}' h`, atRepo],
    // Its kin.
    [`autossh -M 0 localhost '${P}'`, atRepo],
    [`mosh localhost -- sh -c '${P}'`, atRepo],
    // Through each route to a command.
    [`timeout 5 ssh localhost '${P}'`, atRepo],
    [`sudo -u nobody ssh localhost '${P}'`, atRepo],
    [`find . -exec ssh localhost '${P}' \\;`, atRepo],
    [`echo h | xargs -I{} ssh {} '${P}'`, atRepo],
    [`{ ssh localhost '${P}'; }`, atRepo],
    [`r=ssh; $r localhost '${P}'`, atRepo],
  ] as [string, PolicyContext][])(
    "refuses %s as a write to office state",
    (command, context) => {
      expect(reason(command, context)).toContain(stateRoot);
    },
  );

  it.each([
    "ssh -F /dev/stdin h true <<< 'Host h'",
    "ssh -F <(echo 'Host h') h true",
    "ssh -E ~/.isomux/log h true",
    'read x; ssh localhost "$x"',
    // A known value is read as the line it holds.
    `c='${P}'; ssh localhost "$c"`,
  ])("refuses %s", (command) => {
    expect(decide(command).decision).toBe("deny");
  });

  it.each([
    "ssh desktop uptime",
    "ssh -o ConnectTimeout=5 desktop 'df -h'",
    "ssh vps 'cd /srv/app && git pull'",
    // A read of office state on the far side: the line only reads.
    "ssh desktop 'ls ~/.isomux'",
    "ssh desktop 'cat ~/.isomux/x'",
    // A file on stdin is not read, as `sh < file` is not.
    "ssh h 'cat > /tmp/t-x/f' < notes.txt",
    "ssh h 'bash -s' < script.sh",
    "scp a.txt h:/tmp/t-x/",
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});

// This box's own addresses: an ssh to one of them runs here.
const ownAddresses = Object.values(networkInterfaces())
  .flat()
  .filter((a) => a !== undefined && !a.address.startsWith("fe80"))
  .map((a) => a!.address);

describe("ssh reads the remote line only where the host may be this box", () => {
  const here = [
    "LOCALHOST",
    "localhost.",
    "localhost.localdomain",
    "nil@localhost",
    "127.0.0.1",
    "127.4.5.6",
    "::1",
    "[::1]",
    "::ffff:127.0.0.1",
    "0.0.0.0",
    "0",
    // The numeric forms getaddrinfo takes.
    "127.1",
    "0x7f.0.0.1",
    "0177.0.0.1",
    "2130706433",
    // The box's name, alone and as the first label of a longer name.
    hostname(),
    `u@${hostname()}`,
    `${hostname()}.example-tailnet.ts.net`,
    ...ownAddresses,
    // The URI form.
    "ssh://u@localhost:22",
    "ssh://127.0.0.1",
  ];
  it.each(here)("refuses a state write on %s", (host) => {
    expect(reason(`ssh ${host} '${P}'`)).toContain(stateRoot);
  });

  it.each([
    // HostName wins over the destination word.
    `ssh -o HostName=localhost desktop '${P}'`,
    `ssh -oHostname=127.0.0.1 desktop '${P}'`,
    `ssh -o 'HOSTNAME localhost' desktop '${P}'`,
    // A host the line names through a variable it sets.
    `D=localhost; ssh $D '${P}'`,
    `D=u@127.0.0.1; ssh "$D" '${P}'`,
    // autossh and mosh take the same rule.
    `autossh -M 0 127.0.0.1 '${P}'`,
    // ProxyCommand runs here for every host.
    `ssh -o 'ProxyCommand=${P}' desktop true`,
    `ssh -o 'LocalCommand=${P}' -o PermitLocalCommand=yes desktop true`,
    `ssh -o 'KnownHostsCommand=${P}' desktop true`,
  ])("refuses %s as a write to office state", (command) => {
    expect(reason(command)).toContain(stateRoot);
  });

  it.each([
    // A host the check cannot read may be this box.
    `h=$(hostname); ssh "$h" '${P}'`,
    `read h; ssh "$h" '${P}'`,
    `read h; ssh -o "HostName=$h" desktop '${P}'`,
  ])("refuses %s", (command) => {
    expect(decide(command).decision).toBe("deny");
  });

  it.each([
    // Another host: its line is not read, and its words are no targets.
    `ssh desktop '${P}'`,
    `ssh nilo@desktop '${P}'`,
    `ssh 192.0.2.7 '${P}'`,
    `ssh ssh://u@desktop:2222 '${P}'`,
    `ssh desktop 'rm -rf ~/scratch/x ~/jobs/y'`,
    `ssh desktop 'touch ~/.isomux/x'`,
    `ssh desktop <<< '${P}'`,
    `ssh -o 'RemoteCommand=${P}' desktop`,
    // HostName wins: another host.
    `ssh -o HostName=192.0.2.7 localhost '${P}'`,
    `D=nilo@desktop; ssh $D '${P}'`,
    `autossh -M 0 desktop '${P}'`,
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});

// Task f92287b8: the check runs in a process that lives for days, and a VPN
// or a container changes the box's addresses meanwhile. In a child, which has
// its own hosts file and its first check still to come. The file gives
// vpn-name a second address, of another host.
it("reads an /etc/hosts name as this box from the moment the box has its address", () => {
  const child = Bun.spawnSync(
    [
      process.execPath,
      "-e",
      `const fs = (await import("node:fs")).default;
const os = (await import("node:os")).default;
const { syncBuiltinESMExports } = await import("node:module");
const read = fs.readFileSync;
fs.readFileSync = (path, ...rest) =>
  path === "/etc/hosts"
    ? "192.0.2.1 first\\n192.0.2.7 vpn-name vpn-alias # note\\n192.0.2.9 other vpn-name\\n"
    : read(path, ...rest);
const setAddresses = (...addresses) => {
  os.networkInterfaces = () => ({
    test0: addresses.map((address) => ({ family: "IPv4", address })),
  });
  syncBuiltinESMExports();
};
setAddresses("192.0.2.1");
const { evaluateProposedAction } = await import(${JSON.stringify(join(import.meta.dir, "safety-policy.ts"))});
const denied = () =>
  ["first", "vpn-name", "vpn-alias", "other"].filter((host) =>
    evaluateProposedAction(
      { kind: "shell", command: "ssh " + host + " " + ${JSON.stringify(`'${P}'`)} },
      { cwd: ${JSON.stringify(repo)} },
    ).decision === "deny");
const before = denied();
setAddresses("192.0.2.1", "192.0.2.7");
const during = denied();
setAddresses("192.0.2.1");
console.log(JSON.stringify({ before, during, after: denied() }));`,
    ],
    { env: process.env },
  );
  expect(child.exitCode, child.stderr.toString()).toBe(0);
  expect(JSON.parse(child.stdout.toString())).toEqual({
    before: ["first"],
    during: ["first", "vpn-name", "vpn-alias"],
    after: ["first"],
  });
});

// The hex bytes of a typed line, as tmux send-keys -H takes them.
const hex = (text: string) =>
  [...Buffer.from(text)].map((b) => b.toString(16).padStart(2, "0")).join(" ");

describe("tmux runs shell commands, tmux commands and typed text", () => {
  it.each([
    [`tmux new -d '${P}'`, atRepo],
    [`tmux new-session -d -s s '${P}'`, atRepo],
    [`tmux new-ses -d '${P}'`, atRepo],
    [`tmux neww '${P}'`, atRepo],
    [`tmux new-window -d -n w '${P}'`, atRepo],
    [`tmux splitw -h '${P}'`, atRepo],
    [`tmux split-window -v -t s '${P}'`, atRepo],
    [`tmux respawn-pane -k '${P}'`, atRepo],
    [`tmux respawn-window -k '${P}'`, atRepo],
    [`tmux run '${P}'`, atRepo],
    [`tmux run-shell -b '${P}'`, atRepo],
    [`tmux if-shell '${P}' 'display x'`, atRepo],
    [`tmux if true "run '${PD}'"`, atRepo],
    [`tmux pipe-pane -o '${P}'`, atRepo],
    [`tmux display-popup -E '${P}'`, atRepo],
    [`tmux popup '${P}'`, atRepo],
    [`tmux -c '${P}'`, atRepo],
    [`tmux set -g default-command '${P}'`, atRepo],
    // A tmux command string is read as tmux commands again.
    [`tmux bind-key x run-shell '${P}'`, atRepo],
    [`tmux bind x if true "run '${PD}'"`, atRepo],
    [`tmux set-hook -g after-new-window "run '${PD}'"`, atRepo],
    [`tmux confirm-before "run '${PD}'"`, atRepo],
    [`tmux command-prompt "run '${PD}'"`, atRepo],
    // #(...) in a format.
    [`tmux display -p '#(${P})'`, atRepo],
    [`tmux set -g status-right '#(${P})'`, atRepo],
    // Commands after ; on one tmux call.
    [`tmux new -d 'sleep 1' \\; run '${P}'`, atRepo],
    [`tmux new -d 'sleep 1'\\; run '${P}'`, atRepo],
    // Typed text, with or without an end key, and through a buffer.
    [`tmux send-keys -t x '${P}' Enter`, atRepo],
    [`tmux send-keys -t x 'sleep 1' Enter '${P}' C-m`, atRepo],
    [`tmux send -t x '${P}'`, atRepo],
    [`tmux send-keys -t x -l '${P}'`, atRepo],
    [`tmux send-keys -H -t x ${hex(P)} 0d`, atRepo],
    [`tmux send-keys -X copy-pipe '${P}'`, atRepo],
    [`tmux bind -T copy-mode-vi y send -X copy-pipe-and-cancel '${P}'`, atRepo],
    [`tmux set-buffer '${P}'`, atRepo],
    [`tmux setb '${P}'`, atRepo],
    // Commands and text from stdin.
    [`tmux -C new <<< "run '${PD}'"`, atRepo],
    [`echo "run '${PD}'" | tmux -C attach`, atRepo],
    [`tmux source-file /dev/stdin <<< "run '${PD}'"`, atRepo],
    [`tmux source - <<< "run '${PD}'"`, atRepo],
    [`tmux -f /dev/stdin new -d <<< "run '${PD}'"`, atRepo],
    [`tmux load-buffer - <<< '${P}'`, atRepo],
    // A command name tmux does not list: a command alias, a newer tmux.
    [`tmux set -s command-alias[100] x=run-shell; tmux x '${P}'`, atRepo],
    [`tmux frobnicate '${P}'`, atRepo],
    // A pane, a new window and run-shell start in the session's folder,
    // which may be home; -c names the folder.
    [`tmux neww '${R}'`, atRepo],
    [`tmux splitw '${R}'`, atRepo],
    [`tmux run '${R}'`, atRepo],
    [`tmux send-keys -t x '${R}' Enter`, atRepo],
    [`tmux new -d -c ~ '${R}'`, atRepo],
    [`tmux neww -c ~ '${R}'`, atRepo],
    // byobu, and each route to a command.
    [`byobu new -d '${P}'`, atRepo],
    [`timeout 5 tmux new -d '${P}'`, atRepo],
    [`find . -exec tmux new -d '${P}' \\;`, atRepo],
    [`echo x | xargs tmux new -d '${P}'`, atRepo],
    [`{ tmux new -d '${P}'; }`, atRepo],
    [`r=tmux; $r new -d '${P}'`, atRepo],
  ] as [string, PolicyContext][])(
    "refuses %s as a write to office state",
    (command, context) => {
      expect(reason(command, context)).toContain(stateRoot);
    },
  );

  it.each([
    // A tmux format in a line tmux expands is a value the check does not
    // know.
    "tmux run '#{@c}'",
    "tmux run 'touch #{@c}'",
    "tmux if '#{@c}' 'display x'",
    // An unknown word in the line stays unknown.
    'read x; tmux new -d "$x"',
    `c='${P}'; tmux new -d "$c"`,
  ])("refuses %s", (command) => {
    expect(decide(command).decision).toBe("deny");
  });

  it.each([
    [`tmux new -d -s srv 'bun run dev'`, atRepo],
    [`tmux new-session -d -s srv -c ${repo} 'bun run dev'`, atRepo],
    // -c names a folder the line starts in; tmux does not write it.
    [`tmux new -d -s srv -c ~ 'bun run dev'`, atRepo],
    [`tmux split-window -h -c "#{pane_current_path}"`, atRepo],
    [`tmux send-keys -t srv 'bun test' Enter`, atRepo],
    [`tmux send-keys -t srv C-c`, atRepo],
    [`tmux capture-pane -p -t srv`, atRepo],
    [`tmux kill-session -t srv`, atRepo],
    [`tmux ls`, atRepo],
    // A new session starts in the shell folder: R writes there.
    [`tmux new -d '${R}'`, atRepo],
    // A line that only reads office state.
    [`tmux new -d 'cat ~/.isomux/x'`, atRepo],
    // A format where the line only prints it.
    [`tmux run 'echo #{pane_id}'`, atRepo],
    // The values of tmux's options are values, not options.
    [`read n; tmux kill-session -t "$n"`, atRepo],
    [`read n; tmux new -d -s "$n" 'sleep 1'`, atRepo],
    [`c='sleep 1'; tmux new -d "$c"`, atRepo],
  ] as [string, PolicyContext][])("allows %s", (command, context) => {
    expect(decide(command, context).decision).toBe("allow");
  });

  it("reads 400 nested tmux command strings fast and refuses the write", () => {
    const command = `tmux ${"bind a ".repeat(400)}run '${P}'`;
    const start = performance.now();
    const result = decide(command);
    const ms = performance.now() - start;
    expect(result.decision).toBe("deny");
    expect(ms).toBeLessThan(1500);
  });
});

describe("at, batch and crontab run lines later", () => {
  it.each([
    [`at now <<< '${P}'`, atRepo],
    [`echo '${P}' | at now`, atRepo],
    [`at now + 1 minute <<'EOF'\n${P}\nEOF`, atRepo],
    [`at -f /dev/stdin now <<< '${P}'`, atRepo],
    [`batch <<< '${P}'`, atRepo],
    // at runs its job in the folder where it was queued.
    [`at now <<< '${R}'`, atHome],
    // cron runs each job in home; % starts the job's stdin.
    [`crontab - <<< '* * * * * ${P}'`, atRepo],
    [`echo '@reboot ${P}' | crontab -`, atRepo],
    [`crontab - <<'EOF'\nSHELL=/bin/sh\n*/5 * * * * ${R}\nEOF`, atRepo],
    [`crontab - <<< '* * * * * sh%${P}'`, atRepo],
    [`timeout 5 at now <<< '${P}'`, atRepo],
  ] as [string, PolicyContext][])(
    "refuses %s as a write to office state",
    (command, context) => {
      expect(reason(command, context)).toContain(stateRoot);
    },
  );

  it.each([
    [`at now <<< '${R}'`, atRepo],
    ["at now <<< 'echo hi > /tmp/t-x/y'", atRepo],
    ["atq", atRepo],
    ["crontab -l", atRepo],
    ["crontab - <<< '0 * * * * /usr/bin/true'", atRepo],
    // A job file is not read, as a script file is not.
    ["at -f job.sh now", atRepo],
    ["crontab jobs.txt", atRepo],
  ] as [string, PolicyContext][])("allows %s", (command, context) => {
    expect(decide(command, context).decision).toBe("allow");
  });
});

describe("make reads no makefile given on the line", () => {
  it.each([
    "make -f /dev/stdin <<< $'x:\\n\\ttrue'",
    "make -f - <<< $'x:\\n\\ttrue'",
    "make -f/dev/stdin <<< $'x:\\n\\ttrue'",
    "make --file=/dev/stdin <<< $'x:\\n\\ttrue'",
    "make --makefile=/dev/fd/0 <<< $'x:\\n\\ttrue'",
    "make -f <(printf 'x:\\n\\ttrue\\n')",
    "make --eval='x:;true'",
    "make --eval 'x:;true'",
    "make -E 'x:;true'",
    "make MAKEFILES=/dev/stdin <<< $'x:\\n\\ttrue'",
    "MAKEFILES=/dev/stdin make <<< $'x:\\n\\ttrue'",
    "env MAKEFILES=/dev/stdin make <<< $'x:\\n\\ttrue'",
    "make 'MAKEFLAGS=--eval=x:;true'",
    "MAKEFLAGS='--eval=x:;true' make",
    "make 'x:=$(shell true)'",
    "make 'x=${shell true}'",
    "make 'x::=$(shell true)'",
  ])("refuses %s", (command) => {
    expect(decide(command).decision).toBe("deny");
  });

  it("reads NAME!=VALUE as a line", () => {
    expect(reason(`make 'x!=${P}'`)).toContain(stateRoot);
  });

  it.each([
    "make test",
    `make -C ${repo} -j4 build`,
    "make -f Makefile.ci all",
    "make CC=clang",
    "make 'CFLAGS=-O2 -g'",
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});

describe("parallel, entr, watchexec, nix, npx and nodemon run lines", () => {
  it.each([
    `parallel ::: '${P}'`,
    `parallel <<< '${P}'`,
    `echo '${P}' | parallel`,
    // A replacement string takes each argument in turn.
    "parallel 'd=~/.is; touch ${d}{}' ::: omux/x",
    `parallel --ssh '${P}' -S h echo ::: a`,
    `sem -j2 '${P}'`,
    `sem --id x '${P}'`,
    // entr's /_ is each file of its stdin list.
    "echo ~/.isomux/x | entr -p rm /_",
    `watchexec '${P}'`,
    `watchexec --shell=bash -- '${P}'`,
    `nix-shell --run '${P}'`,
    `nix-shell -p hello --command '${P}'`,
    `nix develop -c sh -c '${P}'`,
    `npx -c '${P}'`,
    `npm exec -c '${P}'`,
    `npm exec --call '${P}'`,
    `nodemon --exec '${P}'`,
    `nodemon -x '${P}'`,
  ])("refuses %s as a write to office state", (command) => {
    expect(reason(command)).toContain(stateRoot);
  });

  it.each([
    // Perl code in a replacement string.
    "parallel 'echo {= $_=1 =}' ::: a",
    "parallel --rpl '{x} s/a/b/' echo {x} ::: a",
  ])("refuses %s", (command) => {
    expect(decide(command).decision).toBe("deny");
  });

  it.each([
    "parallel gzip ::: a b",
    "parallel -j4 'echo {}' ::: a b",
    "ls *.ts | entr -r bun test",
    "watchexec -e ts -- bun test",
    "npx -c 'eslint .'",
    "nix-shell --run 'make test'",
    "nodemon --exec 'bun run dev'",
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});

describe("a refusal inside a one-word payload shows the outer fixed line", () => {
  // The inner line alone is refused with a fixed line (task 84e05fad); the
  // outer line shows that fix in the same word, single-quoted, and passes.
  // It runs in /tmp: an ssh line runs in home, where an unknown write
  // target is refused with no fixed line.
  const inner = "read x; cd /tmp && foo $x";
  function fixOf(command: string) {
    const result = denial(command);
    const fix = result.fix;
    if (fix === undefined) throw new Error(`no fixed line: ${command}`);
    expect(result.reason).toContain(fix);
    expect(decide(fix).decision).toBe("allow");
    return fix;
  }

  it.each([
    ["bash -c", (line: string) => `bash -c '${line}'`],
    ["tmux new -d", (line: string) => `tmux new -d '${line}'`],
    ["ssh", (line: string) => `ssh localhost '${line}'`],
  ] as [string, (line: string) => string][])("%s", (_, wrap) => {
    const fixed = fixOf(inner);
    expect(fixed).not.toBe(inner);
    expect(fixOf(wrap(inner))).toBe(wrap(fixed));
  });
});

describe("review round 1", () => {
  // bash keeps every / of ~//x and ~/.isomux//x: each is a path in office
  // state.
  it.each([
    ["touch ~//.isomux/x", atRepo],
    ["touch ~/.isomux//x", atRepo],
    ["echo hi > ~///.isomux/x", atRepo],
    ["cd ~//.isomux && touch x", atRepo],
    ["touch $HOME//.isomux/x", atRepo],
    ["foo 'touch ~//.isomux/x'", atRepo],
    // A glob piece may match the state root.
    ["foo 'touch ~/.isomu*/x'", atRepo],
    ["foo 'rm -rf ~/.isomu?'", atRepo],
    ["foo 'rm -rf ~/.[i]somux'", atRepo],
  ] as [string, PolicyContext][])(
    "refuses %s as a write to office state",
    (command, context) => {
      expect(reason(command, context)).toContain(stateRoot);
    },
  );

  // A runner's line with a value the check does not know: no rewrite of
  // the line makes it known, so the refusal shows no fixed line. bash -c
  // "$o" keeps its own rule (unknown code passes).
  it.each([
    'read o; ssh localhost -- "$o"',
    'read o; ssh localhost "$o"',
    'read o; tmux new -d -- "$o"',
    'read o; tmux run -- "$o"',
    'read o; tmux send-keys -t x -- "$o" Enter',
    'read o; tmux send-keys -t x "$o" Enter',
    'read o; at now <<< "$o"',
    'read o; echo "$o" | at now',
    'read o; crontab - <<< "* * * * * $o"',
    'read o; parallel ::: "$o"',
    'read o; parallel -- ::: "$o"',
    'read o; npx -c "$o"',
    'read o; nix-shell --run "$o"',
    'read o; watchexec -- "$o"',
    'read o; screen -X stuff "$o"',
    'read o; entr -s "$o" <<< f',
    // make reads a NAME!=VALUE or MAKEFILES=... word after -- too.
    'read o; make -- "$o"',
    "read o; make -- $o",
    'read o; make -- "x!=$o"',
  ])("refuses %s with no fixed line", (command) => {
    const result = denial(command);
    expect(result.fix).toBeUndefined();
  });

  it.each([
    // Another host: its line is not read.
    'read o; ssh desktop -- "$o"',
    // The value of a tmux option is a value.
    'read n; tmux kill-session -t "$n"',
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  it.each([
    // Typed lines run in one shell, in order.
    "tmux send-keys -t x 'd=~/.is' Enter 'touch ${d}omux/x' Enter",
    "screen -X stuff $'d=~/.is\\ntouch ${d}omux/x\\n'",
    // tmux hooks are options too; a command alias holds a tmux command.
    `tmux set -g after-new-window "run '${PD}'"`,
    `tmux set-option -g session-created[3] "run '${PD}'"`,
    `tmux set -s command-alias[100] "x=run-shell '${PD}'"`,
    // screen: -X is a flag, options may follow it; at, bind and bindkey
    // hold screen commands; readbuf and readreg read text to paste.
    `screen -X -S s stuff '${P}^M'`,
    `screen -X at 0 stuff '${P}^M'`,
    `screen -X bindkey -k k1 stuff '${P}^M'`,
    `screen -X bind x stuff '${P}^M'`,
    `screen -X readbuf /dev/stdin <<< '${P}'`,
    `screen -X readreg a /dev/stdin <<< '${P}'`,
    // A job, argument or makefile through a process substitution or a
    // descriptor path in another spelling.
    `at -f <(echo '${P}') now`,
    `crontab <(echo '* * * * * ${P}')`,
    `parallel -a <(echo '${P}')`,
    `parallel :::: <(echo '${P}')`,
    `parallel :::: /dev/stdin <<< '${P}'`,
    `at -f /dev//stdin now <<< '${P}'`,
    `at -f /dev/./stdin now <<< '${P}'`,
    // parallel options that take a value, as GNU parallel's table has
    // them.
    `parallel --halt now,fail=1 ::: '${P}'`,
    `parallel --nice 10 ::: '${P}'`,
    // Other names of this host.
    `ssh ip6-localhost '${P}'`,
    `ssh ip6-loopback '${P}'`,
    `ssh localhost6 '${P}'`,
    `ssh ::ffff:7f00:1 '${P}'`,
    // pnpm runs a shell line with -c / --shell-mode.
    `pnpm dlx -c '${P}'`,
    `pnpm dlx --shell-mode '${P}'`,
  ])("refuses %s as a write to office state", (command) => {
    expect(reason(command)).toContain(stateRoot);
  });

  it.each([
    "screen -X source /dev/stdin <<< 'exec true'",
    "SCREENRC=/dev/stdin screen -dm <<< 'screen true'",
    "make -f /dev//stdin <<< x",
    "make -f /dev/./stdin <<< x",
    // GNU make takes a unique prefix of a long option.
    "make --ev 'x:;true'",
    "make --fi=/dev/stdin <<< x",
    "make --makef=/dev/stdin <<< x",
    "GNUMAKEFLAGS='-E x:;true' make x",
    // A function call in a variable value: $(call shell,...) runs shell.
    "make 'x:=$(call shell,true)'",
    "make 'x=$(file >f,a)'",
    // SHELL and .SHELLFLAGS make every recipe run another line.
    "make SHELL=/usr/bin/env '.SHELLFLAGS=sh -c true'",
    "make '.SHELLFLAGS=-c true'",
    // An option parallel does not have: its words cannot be read.
    `parallel --frob x ::: '${P}'`,
  ])("refuses %s", (command) => {
    expect(decide(command).decision).toBe("deny");
  });

  it.each(["make SHELL=/bin/bash test", "make 'CFLAGS=$(BASE) -O2'"])(
    "allows %s",
    (command) => {
      expect(decide(command).decision).toBe("allow");
    },
  );
});

describe("review round 2", () => {
  // The value of make's -j is a number, not a line make reads: main
  // allows it quoted and offers the quoted form for the bare one.
  it.each(['make -j"$(nproc)" build', 'make -j"$(nproc)"'])(
    "allows %s",
    (command) => {
      expect(decide(command).decision).toBe("allow");
    },
  );
  it("fixes make -j$(nproc) by quoting, as main does", () => {
    const result = denial("make -j$(nproc) test");
    expect(result.fix).toBe('make -j"$(nproc)" test');
    expect(decide(result.fix!).decision).toBe("allow");
  });

  // A host named by a variable the line sets is another host. (After a
  // `read`, the check counts every name as a possible number, and a
  // number host may be this one: such a line is refused.)
  it("allows a remote line on another host named by a variable", () => {
    expect(decide('h=desktop; ssh "$h" -- "$o"').decision).toBe("allow");
  });

  // A ~ path is normalized before the state-root name is matched: a
  // literal ~/.isomux is office state whatever the root is.
  it.each([
    "touch ~/./.isomux/x",
    "touch ~/a/../.isomux/x",
    "foo 'touch ~/./.isomux/x'",
  ])("refuses %s as a write to office state", (command) => {
    expect(reason(command)).toContain(stateRoot);
  });

  // The way to add a cron job: the old table, then literal lines, piped
  // from a group. The literal lines are read; a shell reads such stdin
  // the same way.
  it.each([
    `{ crontab -l; echo '* * * * * ${P}'; } | crontab -`,
    `(crontab -l; echo '* * * * * ${P}') | crontab -`,
    `(crontab -l 2>/dev/null; echo '* * * * * ${P}') | crontab -`,
    `{ echo '${P}'; } | sh`,
  ])("refuses %s as a write to office state", (command) => {
    expect(reason(command)).toContain(stateRoot);
  });

  it.each(["(crontab -l; echo '0 * * * * /usr/bin/true') | crontab -"])(
    "allows %s",
    (command) => {
      expect(decide(command).decision).toBe("allow");
    },
  );

  // -- inside a ::: source is an argument, not the end of options: a
  // fixed line must not put it there.
  it("shows no fixed line with -- among parallel's arguments", () => {
    const result = denial('for f in *.log; do parallel gzip ::: "$f"; done');
    expect(result.fix ?? "").not.toContain("::: --");
    if (result.fix !== undefined)
      expect(decide(result.fix).decision).toBe("allow");
  });
});
