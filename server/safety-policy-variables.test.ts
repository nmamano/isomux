// A shell write to office state through a variable (task 7ea62548). The hook
// follows the NAME=value assignments on the line, and treats the variables
// Isomux sets to state paths as state paths. It does not ban variable paths
// in general: a variable that holds a path outside the state root stays
// allowed.

import { describe, expect, it } from "bun:test";
import { homedir, userInfo } from "os";
import { basename, dirname, join, relative } from "path";
import { STATE_ROOT } from "./config.ts";
import {
  buildEnvForUserId,
  setPersonalProviderActiveProvider,
} from "./env-loader.ts";
import { openCodeToolEnvironment } from "./backends/opencode/config-layers.ts";
import { claudeEnvFilePath } from "./backends/claude/engine-env.ts";
import { MEMBER_AGENT_DIR } from "./agent-host.ts";
import { AGENT_ROOT } from "./split/roots.ts";
import {
  evaluateProposedAction,
  STATE_PATH_EXCLUSIONS,
  STATE_PATH_VARIABLES,
} from "./safety-policy.ts";

// These commands are classified only; none of them execute.
const cwd = "/tmp/safety-variables";

function decide(command: string) {
  return evaluateProposedAction({ kind: "shell", command }, { cwd });
}

// The reason paragraph of a denial, without the echoed command or target.
function reason(command: string): string {
  const result = decide(command);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason.split("\n\n")[1];
}

// Reference denials: a literal write to office state, and a write target
// the hook cannot resolve.
const stateRoot = reason("cp a ~/.isomux/x");
// X is set nowhere, so the hook cannot follow it.
const nonLiteral = reason('cat > "$X/.isomux/x"');

describe("a variable that holds a state path", () => {
  it.each([
    // The incident line (task e4d1636d), in shape.
    `P=${STATE_ROOT}/opencode/profiles/abc; D=$P/data/opencode; mv -n $D/x.tmp $D/x`,
    "T=~/.isomux/a; echo hi > $T/pw",
    "T=~/.isomux/a; echo hi >> ${T}/pw",
    "D=~/.isomux/a; cp x $D/y",
    "D=~/.isomux/a; ls | tee $D/y",
    "D=~/.isomux/a; dd if=/dev/zero of=$D/y",
    "D=~/.isomux/a; ln -s /tmp/x $D/y",
    "D=~/.isomux/a; rsync x $D/y",
    "D=~/.isomux/a; install -m 600 /dev/null $D/y",
    // An mv source leaves office state too.
    "D=~/.isomux; mv $D/x /tmp/y",
  ])("denies %p as a state-root write", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  it.each([
    'export D=~/.isomux/a; cp a "${D}/b"',
    "declare -x D=~/.isomux/a; cp a $D/b",
    "readonly D=~/.isomux/a; cp a $D/b",
    "typeset D=~/.isomux/a; cp a $D/b",
    "local D=~/.isomux/a; cp a $D/b",
  ])("follows a declaration builtin: %p", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  it("follows a command-prefix assignment", () => {
    // bash expands $D before the prefix binds, so this runs with the old
    // value. The hook takes the new one on purpose: it fails closed.
    expect(reason("D=~/.isomux mv a $D/y")).toBe(stateRoot);
  });

  it.each([
    "env D=~/.isomux/a sh -c 'cp x $D/y'",
    "sudo D=~/.isomux/a sh -c 'cp x $D/y'",
    "nohup env D=~/.isomux/a bash -c 'echo hi > $D/y'",
  ])("follows an assignment a wrapper passes on: %p", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  it("follows a for-loop variable", () => {
    expect(reason("for d in /tmp/a ~/.isomux/a; do cp x $d/; done")).toBe(
      stateRoot,
    );
  });

  it("resolves a value with the names set before it", () => {
    expect(reason("A=~; B=$A/.isomux; cp a $B/x")).toBe(stateRoot);
    expect(reason(`A=${STATE_ROOT}; B=$A/x; cp a "$B/y"`)).toBe(stateRoot);
  });

  it("checks every value a name gets on the line, not only the last", () => {
    // In bash the first assignment wins here: the || branch does not run.
    expect(reason("D=~/.isomux/x || D=/tmp; cp a $D/y")).toBe(stateRoot);
  });

  it.each([
    "HOME=~/.isomux; touch ~/x",
    `export HOME=${STATE_ROOT}; echo hi > ~/x`,
    "HOME=/tmp/h || HOME=~/.isomux/a; cp a ~/y",
  ])("resolves ~ through the HOME set on the line: %p", (command) => {
    // ~ in a later command expands from HOME, on every engine (task fc942b38).
    expect(reason(command)).toBe(stateRoot);
  });

  it("expands a name anywhere in the target, not only at the start", () => {
    expect(reason("D=.isomux; cp a ~/$D/x")).toBe(stateRoot);
  });

  it("checks the target after every name in it is expanded", () => {
    // No value and no written word names .isomux; the expansion does.
    const result = reason("E=.iso; F=mux; D=$HOME; cp a $D/$E$F/x");
    expect([stateRoot, nonLiteral]).toContain(result);
    expect(reason("E=.iso; F=mux; cp a ~/$E$F/x")).toBe(stateRoot);
  });

  it.each([
    "D=(~/.isomux/a); cp x $D/y",
    "D=(/tmp ~/.isomux/a); cp x ${D[1]}/y",
  ])("follows an array element: %p", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  it.each([
    'D=~/.isomux/a; bash -c "cp x $D/y"',
    'D=~/.isomux/a; eval "cp x \\$D/y"',
    "bash -c 'D=~/.isomux/a; cp x $D/y'",
  ])("follows names into a nested shell: %p", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });
});

// bash expands ~<user>, ~+ and ~- at the start of a word too (task 9997586d).
// Under the test preload STATE_ROOT is a temp dir: an absolute
// <home>/.isomux/x is not state here, so the rows reach the state root
// through a relative write after cd (resolvePath maps <home>/.isomux there)
// or through a cwd next to STATE_ROOT.
describe("a tilde prefix other than ~", () => {
  const own = userInfo();
  const other = own.username === "root" ? "nobody" : "root";
  // A cd to a directory the hook does not know, then a relative write.
  const unknownCwd = reason("cd - && echo x > y");
  const decideAt = (command: string, at: string) =>
    evaluateProposedAction({ kind: "shell", command }, { cwd: at });

  it("resolves ~<own user> to that user's passwd home, not to HOME", () => {
    // As bash does. The hook runs in a child whose HOME is elsewhere, as a CI
    // run sets it, so a hook that reads ~<own user> from HOME misses the state
    // root there. Bun reads HOME once, so it cannot change in this process.
    const toRoot = relative(own.homedir, STATE_ROOT);
    // Deeper than the passwd home, so toRoot from it cannot reach the root.
    const elsewhere = join("/tmp/safety-variables-home", own.homedir);
    const commands = [
      `echo x > ~${own.username}/${toRoot}/y`,
      `cd ~${own.username}/${toRoot} && echo x > y`,
      // A path below it outside the state root stays allowed.
      `echo x > ~${own.username}/x`,
    ];
    const child = Bun.spawnSync(
      [
        process.execPath,
        "-e",
        `const { homedir } = await import("node:os");
const { STATE_ROOT } = await import(${JSON.stringify(join(import.meta.dir, "config.ts"))});
const { evaluateProposedAction } = await import(${JSON.stringify(join(import.meta.dir, "safety-policy.ts"))});
const commands = ${JSON.stringify(commands)};
console.log(JSON.stringify({
  home: homedir(),
  stateRoot: STATE_ROOT,
  results: commands.map((command) => {
    const r = evaluateProposedAction({ kind: "shell", command }, { cwd: ${JSON.stringify(cwd)} });
    return r.decision === "deny" ? r.reason.split("\\n\\n")[1] : r.decision;
  }),
}));`,
      ],
      { env: { ...process.env, HOME: elsewhere } },
    );
    expect(child.exitCode, child.stderr.toString()).toBe(0);
    const out = JSON.parse(child.stdout.toString());
    // The child's HOME is not the passwd home, and its state root is ours.
    expect(out.home).toBe(elsewhere);
    expect(out.stateRoot).toBe(STATE_ROOT);
    expect(out.results).toEqual([stateRoot, stateRoot, "allow"]);
  });

  it("resolves ~+ to the cwd", () => {
    const at = dirname(STATE_ROOT);
    const root = basename(STATE_ROOT);
    const reasonAt = (command: string) => {
      const result = decideAt(command, at);
      if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
      return result.reason.split("\n\n")[1];
    };
    expect(reasonAt(`echo x > ~+/${root}/y`)).toBe(stateRoot);
    expect(reasonAt(`D=~+/${root}; echo x > $D/y`)).toBe(stateRoot);
    // A path below the cwd outside the state root stays allowed.
    expect(decide("echo x > ~+/x").decision).toBe("allow");
  });

  it.each([
    `echo x > ~${other}/x`,
    "echo x > ~isomux-no-such-user/x",
    "echo x > ~-/x",
    "echo x > ~2/x",
    "echo x > ~+1/x",
    "echo x > ~-1/x",
    `D=~${other}; echo x > $D/y`,
    `C=touch; $C ~${other}/x`,
    // bash sets PWD at the cd: the hook no longer knows it.
    "cd ~ && echo x > ~+/.isomux/x",
    // A HOME or PWD the line fills with a value the hook does not compute,
    // next to the $HOME twin.
    "read HOME; echo x > ~/x",
    "read HOME; echo x > $HOME/x",
    "HOME=$(cat f); echo x > ~/x",
    "read PWD; echo x > ~+/x",
  ])("denies a write through a prefix it cannot resolve: %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it.each([
    `cd ~${other} && echo x > y`,
    "cd ~- && echo x > y",
    "read HOME; cd ~ && echo x > y",
  ])(
    "leaves the directory unknown after cd to such a prefix: %p",
    (command) => {
      expect(reason(command)).toBe(unknownCwd);
    },
  );
});

describe("a write target the hook cannot resolve", () => {
  it.each([
    'mv a "$(echo ~/.isomux)/x"',
    'D="$(cd ~/.isomux; pwd)"; cp a $D/x',
    "D=`echo ~/.isomux`; cp a $D/x",
  ])("denies a substitution that names .isomux: %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it("denies a name set by printf -v", () => {
    expect(reason("printf -v D %s ~/.isomux/a; cp x $D/y")).toBe(nonLiteral);
  });

  it.each([
    "declare -n R=D; D=~/.isomux/a; cp x $R/y",
    "local -n R=D; D=~/.isomux/a; cp x $R/y",
    "typeset -xn R; R=D; D=~/.isomux/a; cp x $R/y",
  ])("denies a nameref: %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it("denies an indirect expansion", () => {
    expect(reason("ref=D; D=~/.isomux/a; cp x ${!ref}/y")).toBe(nonLiteral);
  });

  it("denies a name with too many values, and stays fast", () => {
    // Each D=$D/x adds a value; past the cap the name is unresolvable.
    const chain = "D=/tmp/v; " + "D=$D/x; ".repeat(40) + "cp a $D/y";
    expect(reason(chain)).toBe(nonLiteral);
    // Twenty names with two values each: 2^20 expansions if nothing caps them.
    const names = Array.from({ length: 20 }, (_, i) => `N${i}`);
    const combos =
      names.map((n) => `${n}=p || ${n}=q; `).join("") +
      `cp a /tmp/${names.map((n) => `$${n}`).join("/")}`;
    const started = performance.now();
    expect(reason(combos)).toBe(nonLiteral);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("Isomux's own state-path variables", () => {
  it.each([...STATE_PATH_VARIABLES])(
    "denies a write through $%s and allows a read",
    (name) => {
      expect(reason(`cp a $${name}/x`)).toBe(stateRoot);
      expect(reason(`echo hi > "\${${name}}/x"`)).toBe(stateRoot);
      expect(decide(`cat $${name}/x`).decision).toBe("allow");
      // A cp source is read, not written.
      expect(decide(`cp $${name}/x /tmp/y`).decision).toBe("allow");
    },
  );

  it("denies whatever path follows the variable", () => {
    expect(reason("cp a ${CLAUDE_CONFIG_DIR:-/tmp}/x")).toBe(stateRoot);
    expect(reason("cp a $CLAUDE_CONFIG_DIR/../../tmp/x")).toBe(stateRoot);
    // A new value on the line does not clear it.
    expect(reason("CLAUDE_CONFIG_DIR=/tmp/c; cp a $CLAUDE_CONFIG_DIR/x")).toBe(
      stateRoot,
    );
  });

  it.each(Object.keys(STATE_PATH_EXCLUSIONS))(
    "keeps writes through $%s allowed",
    (name) => {
      expect(decide(`cp a $${name}/x`).decision).toBe("allow");
    },
  );

  it("lists each variable the server sets to a state path", () => {
    const listed = new Set([
      ...STATE_PATH_VARIABLES,
      ...Object.keys(STATE_PATH_EXCLUSIONS),
    ]);
    const atOrBelowStateRoot = (value: string | undefined) =>
      value !== undefined &&
      (value === STATE_ROOT || value.startsWith(STATE_ROOT + "/"));
    const previous = setPersonalProviderActiveProvider(() => true);
    let session: Record<string, string | undefined>;
    try {
      session = buildEnvForUserId("u-state-vars", {})!;
    } finally {
      setPersonalProviderActiveProvider(previous);
    }
    // The OpenCode tools take the env's own values (task 956b994b): the
    // profile folders reach the server process, not a session's tools.
    const env = { HOME: "/users-home", XDG_DATA_HOME: "/users-xdg-data" };
    const openCode = openCodeToolEnvironment(
      env,
      join(STATE_ROOT, "opencode", "profiles", "k"),
      null,
    );
    // The condition this test depends on: the session builder sets state
    // paths, and the tools carry the env's values, not the profile's.
    expect(atOrBelowStateRoot(session.CLAUDE_CONFIG_DIR)).toBe(true);
    expect(openCode.HOME).toBe("/users-home");
    expect(openCode.XDG_DATA_HOME).toBe("/users-xdg-data");
    expect(atOrBelowStateRoot(openCode.XDG_DATA_HOME)).toBe(false);
    const unlisted = Object.entries({ ...session, ...openCode })
      .filter(([name, value]) => atOrBelowStateRoot(value) && !listed.has(name))
      .map(([name]) => name);
    expect(unlisted).toEqual([]);
  });
});

// Task 2abdc171: the CLI runs the env file of a session before each Bash
// command, so a write to it is code that runs ahead of every later command
// unchecked. Isomux writes it at each spawn; the agent never does.
describe("the Claude env file of a session", () => {
  it.each([
    'echo "export X=1" >> "$CLAUDE_ENV_FILE"',
    "cp a $CLAUDE_ENV_FILE",
    "tee -a ${CLAUDE_ENV_FILE} < a",
    'sed -i "s/a/b/" "$CLAUDE_ENV_FILE"',
  ])("denies %p as a state write", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  it("allows a read of it", () => {
    expect(decide('cat "$CLAUDE_ENV_FILE"').decision).toBe("allow");
    expect(decide('. "$CLAUDE_ENV_FILE"').decision).toBe("allow");
  });

  it("denies a write to the file by its path, in the office's and in a member's agent space", () => {
    const office = claudeEnvFilePath(AGENT_ROOT, "agent-a1");
    expect(decide(`echo x >> '${office}'`).decision).toBe("deny");
    // A member's agent space is in their home (MEMBER_AGENT_DIR).
    const member = claudeEnvFilePath(
      join(homedir(), MEMBER_AGENT_DIR),
      "agent-a1",
    );
    const result = decide(`echo x >> '${member}'`);
    expect(result.decision).toBe("deny");
    if (result.decision === "deny")
      expect(result.reason.split("\n\n")[1]).not.toBe(nonLiteral);
  });
});

describe("a variable path outside the state root", () => {
  it.each([
    "D=/tmp/x; mv a $D/y",
    "D=/tmp/x; echo hi > $D/y",
    'P=/tmp/a/key; install -m 600 /dev/null "$P"',
    "cp -p conf/$p.json conf/$p.json.bak-$S",
    "for f in a b; do cp $f /tmp/out/; done",
    // read fills f; f is only read (task 0b12c74c moved the mv and cp
    // forms to the denials: an unknown word of a command that writes).
    'while read f; do cat "$f" >> /tmp/out/all; done < /tmp/list',
    // A sibling of the state root is not the state root.
    "D=~/.isomux-backup; cp a $D/x",
    // Reads of a state path stay allowed.
    "D=~/.isomux/a; cat $D/x",
    "D=~/.isomux; cp $D/x /tmp/y",
  ])("allows %p", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});
