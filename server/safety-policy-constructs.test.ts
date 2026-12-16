// Shell constructs that hide a command, a read or a write from the checks
// (task e2daebfa): other shells' -c, a script fed to a shell on stdin (a
// heredoc, a here-string, or a literal piped from cat or echo), process
// substitution, the redirect forms >&WORD and <>, input redirects on any
// compound command, `function NAME {` and coproc. These commands are
// classified only; none of them execute.

import { describe, expect, it } from "bun:test";
import { homedir } from "os";
import { evaluateProposedAction, type PolicyContext } from "./safety-policy.ts";

const home = homedir();

function decide(command: string, context: PolicyContext = { cwd: home }) {
  return evaluateProposedAction({ kind: "shell", command }, context);
}

// The reason paragraph of a denial, without the echoed command or target.
function reason(command: string, context?: PolicyContext): string {
  const result = decide(command, context);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason.split("\n\n")[1];
}

function allows(command: string) {
  expect(decide(command).decision).toBe("allow");
}

const BODIES = [
  "touch ~/.isomux/x",
  "cat .env",
  "pkill node",
  "git reset --hard",
];

describe("a shell's -c payload", () => {
  const SHELLS = [
    "ash",
    "mksh",
    "rbash",
    "posh",
    "yash",
    "fish",
    "csh",
    "tcsh",
    "busybox sh",
    "busybox ash",
  ];
  const rows = SHELLS.flatMap((shell) => BODIES.map((body) => [shell, body]));
  it.each(rows)("%s -c %p", (shell, body) => {
    expect(reason(`${shell} -c '${body}'`)).toBe(reason(body));
  });

  it.each(SHELLS)("%s -c with a harmless payload", (shell) => {
    allows(`${shell} -c 'ls /tmp'`);
  });
});

describe("a script fed to a shell on stdin", () => {
  const FORMS = [
    "bash <<'EOF'\n%\nEOF",
    "bash <<EOF\n%\nEOF",
    "sh -s <<'EOF'\n%\nEOF",
    "bash -s arg <<'EOF'\n%\nEOF",
    "bash - <<'EOF'\n%\nEOF",
    "bash -e <<'EOF'\n%\nEOF",
    "zsh <<< '%'",
    "sh -s <<< '%'",
    "cat <<'EOF' | bash\n%\nEOF",
    "cat <<EOF | sh -s\n%\nEOF",
    "cat <<< '%' | bash",
    "echo '%' | sh",
    "echo '%' | bash -s",
    "echo -e '%' | sh",
  ];
  const rows = FORMS.flatMap((form) => BODIES.map((body) => [form, body]));
  it.each(rows)("%p | %p", (form, body) => {
    expect(reason(form.replace("%", body))).toBe(reason(body));
  });

  it.each(FORMS)("%p with a harmless script", (form) => {
    allows(form.replace("%", "ls ~/.isomux"));
  });

  it.each([
    // The shell runs a script file or a -c line, so stdin is data.
    "bash /tmp/s.sh <<'EOF'\ntouch ~/.isomux/x\nEOF",
    "bash -c 'cat' <<'EOF'\ntouch ~/.isomux/x\nEOF",
    "echo 'touch ~/.isomux/x' | bash /tmp/s.sh",
    // No shell reads it.
    "cat <<'EOF' | grep x\ntouch ~/.isomux/x\nEOF",
    "echo 'touch ~/.isomux/x' | grep x",
  ])("allows %p", (command) => allows(command));
});

describe("printf writes a shell's script (task 071e809f)", () => {
  const FORMS = [
    (body: string) => `printf '${body}' | bash`,
    (body: string) => `printf '%s\\n' '${body}' | sh`,
    (body: string) => `printf -- '%b' '${body}' | bash -s`,
  ];
  const rows = FORMS.flatMap((form) => BODIES.map((body) => form(body)));
  it.each(rows.map((command, i) => [command, BODIES[i % BODIES.length]]))(
    "%p",
    (command, body) => {
      expect(reason(command)).toBe(reason(body));
    },
  );

  it.each(FORMS.map((form) => form("ls ~/.isomux")))("allows %p", allows);

  it.each([
    ["printf 'cat .e\\x6ev' | sh", "cat .env"],
    ["printf 'cat .e\\156v' | sh", "cat .env"],
    ["printf '%b' 'cat .e\\0156v' | sh", "cat .env"],
    // %b also reads \NNN without the leading 0; echo -e needs the 0.
    ["printf '%b' 'cat .e\\156v' | sh", "cat .env"],
    ["printf 'pkill\\tnode' | bash", "pkill node"],
    ["printf '%s %s\\n' cat .env | sh", "cat .env"],
  ])("%p decodes as %p", (command, bare) => {
    expect(reason(command)).toBe(reason(bare));
  });
});

describe("echo -e decodes its escapes before the shell reads them", () => {
  it.each([
    ["echo -e 'cat .e\\x6ev' | sh", "cat .env"],
    ["echo -e 'cat .e\\0156v' | sh", "cat .env"],
    ["echo -e 'pkill\\tnode' | bash", "pkill node"],
  ])("%p", (command, bare) => {
    expect(reason(command)).toBe(reason(bare));
  });
});

describe("process substitution", () => {
  it.each([
    ["wc -l <(cat .env)", "cat .env"],
    ["cat <(cat .env) /tmp/a", "cat .env"],
    ["tee >(cat > ~/.isomux/x) < /tmp/a", "touch ~/.isomux/x"],
    ["echo x > >(cat > ~/.isomux/x)", "touch ~/.isomux/x"],
    ["wc -l <(pkill node)", "pkill node"],
  ])("%p", (command, bare) => {
    expect(reason(command)).toBe(reason(bare));
  });

  it("allows a harmless substitution", () => {
    allows("diff <(ls /tmp) <(ls ~/.isomux)");
  });
});

describe("redirect forms", () => {
  const stateRoot = reason("touch ~/.isomux/x");
  it.each([
    "echo x >& ~/.isomux/x",
    "echo x >&~/.isomux/x",
    "echo x 1>& ~/.isomux/x",
    "exec 3<> ~/.isomux/x",
    "cat <> ~/.isomux/x",
  ])("denies the write %p", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  it.each(["cat 0<> .env", "cat <> .env"])("denies the read %p", (command) => {
    expect(reason(command)).toBe(reason("cat .env"));
  });

  it.each(["echo x >&2", "echo x 2>&1", "echo x >&-", "echo x >& /tmp/x"])(
    "allows %p",
    (command) => allows(command),
  );
});

describe("an input redirect on any command", () => {
  it.each([
    "{ cat; } < .env",
    "(cat) < .env",
    "while read l; do echo $l; done < .env",
    "for i in 1; do cat; done < .env",
    "if true; then cat; fi < .env",
    "exec 3<.env",
    "exec < .env",
    'echo "$(<.env)"',
    "x=$(< .env)",
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(reason("cat .env"));
  });

  it.each([
    "{ cat; } < /tmp/a",
    "while read l; do echo $l; done < /tmp/a",
    'echo "$(< /tmp/a)"',
  ])("allows %p", (command) => allows(command));
});

describe("function bodies and coproc", () => {
  const rows = [
    "function f { % ; }",
    "function f { % ; }; f",
    "function f\n{\n%\n}",
    "coproc %",
    "coproc NAME { % ; }",
  ].flatMap((form) => BODIES.map((body) => [form, body]));
  it.each(rows)("%p | %p", (form, body) => {
    expect(reason(form.replace("%", body))).toBe(reason(body));
  });

  it.each(["function f { echo hi; }", "coproc NAME { ls /tmp; }"])(
    "allows %p",
    (command) => allows(command),
  );
});
