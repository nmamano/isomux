// scripts/shellcheck.ts: which shell scripts it checks, and that a script it
// could not check is never a pass. A stand-in takes the place of the ShellCheck
// binary, and no case uses the network: the shellcheck stage of `bun run ci`
// runs the real one over the repository.

import { afterEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  NOT_CHECKED,
  SHELLCHECK_VERSION,
  embeddedScripts,
  fetchShellcheck,
  runShellcheck,
  scriptsToCheck,
  unquotedScripts,
} from "./shellcheck.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "isomux-shellcheck-")));
  dirs.push(dir);
  return dir;
}

const text = (...lines: string[]) => `${lines.join("\n")}\n`;
const BASH = "#!/usr/bin/env bash";

/** A repository that tracks `files`, with an rc file as this one has. */
function repo(files: Record<string, string>): string {
  const root = tempDir();
  for (const [path, body] of Object.entries({
    ".shellcheckrc": "",
    ...files,
  })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  for (const args of [
    ["init", "-q", "--template="],
    ["add", "."],
  ]) {
    const r = Bun.spawnSync(["git", ...args], { cwd: root });
    if (r.exitCode !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
  }
  return root;
}

describe("embeddedScripts", () => {
  /** The lines of a script that are not blank, by their number. */
  const numbered = (script: string) =>
    Object.fromEntries(
      script
        .split("\n")
        .map((line, i) => [i + 1, line] as const)
        .filter(([, line]) => line !== ""),
    );

  it.each([
    ["single quotes", "cat >x <<'EOF'"],
    ["double quotes", 'cat >x <<"EOF"'],
    ["a backslash", "cat >x <<\\EOF"],
    ["a space before it", "cat >x << 'EOF'"],
    ["more of the command after it", "if ! put <<'EOF' >x; then"],
  ])("finds a script whose delimiter has %s, on its own lines", (_, opener) => {
    const found = embeddedScripts(
      text(BASH, opener, "#!/bin/sh", "echo one", "", "echo two", "EOF", "ls"),
    );
    expect(found.map((s) => s.line)).toEqual([3]);
    // A finding on line 4 or 6 of the text is on that line of the file.
    expect(numbered(found[0]!.text)).toEqual({
      1: "#!/bin/sh",
      4: "echo one",
      6: "echo two",
    });
  });

  it("takes the tabs off a <<- body and its end, as bash does", () => {
    const found = embeddedScripts(
      text("cat <<-'EOF'", "\t#!/bin/sh", "\t\techo one", "\tEOF", "echo no"),
    );
    expect(found.map((s) => s.line)).toEqual([2]);
    expect(numbered(found[0]!.text)).toEqual({ 1: "#!/bin/sh", 3: "echo one" });
  });

  it("leaves out bodies that are no shell script", () => {
    const source = text(
      "python3 - <<'PY'",
      "#!/usr/bin/env python3",
      "PY",
      "cat <<'DOC'",
      "Write it with:",
      // Text of the DOC body, not a heredoc.
      "cat >x <<'EOF'",
      "#!/bin/sh",
      "EOF",
      "DOC",
    );
    expect(embeddedScripts(source)).toEqual([]);
  });

  // What looks like a heredoc, and is none, must not swallow the script after
  // it: that script would be checked by nothing.
  it.each([
    ["a comment", "# written with <<'EOF'"],
    ["a here-string", "grep -q x <<<'EOF'"],
    ["a shift", "n=$((1 << k))"],
    ["a string", "echo \"use <<'END' here\""],
  ])("finds the script after %s that holds <<", (_, before) => {
    const found = embeddedScripts(
      text(before, "cat >x <<'EOF'", "#!/bin/sh", "echo one", "EOF"),
    );
    expect(found.map((s) => s.line)).toEqual([3]);
  });

  it("throws on a script with no end", () => {
    expect(() =>
      embeddedScripts(text("cat >x <<'EOF'", "#!/bin/sh", "echo one")),
    ).toThrow();
  });
});

describe("unquotedScripts", () => {
  it("gives the shebang lines of scripts that bash expands, and no others", () => {
    const source = text(
      "cat >a <<EOF",
      "#!/bin/sh",
      "echo $HOME",
      "EOF",
      "cat >b <<'EOF'",
      BASH,
      "EOF",
      "cat >c <<EOF",
      "a setting: $HOME",
      "EOF",
      "cat >d <<-END",
      `\t${BASH}`,
      "\tEND",
    );
    expect(unquotedScripts(source)).toEqual([2, 12]);
  });
});

/** Puts `script` in a heredoc whose first body line is line 3. */
const embed = (script: string) =>
  text(BASH, "cat >x <<'EOF'") + script + "EOF\n";

describe("scriptsToCheck", () => {
  const paths = (root: string) =>
    scriptsToCheck(root)
      .map((s) => (s.embeddedAt ? `${s.path}:${s.embeddedAt}` : s.path))
      .sort();

  it("takes every tracked script by its name or its shebang, less NOT_CHECKED", () => {
    const excluded = Object.keys(NOT_CHECKED)[0]!;
    const root = repo({
      "a/new.sh": "echo no shebang\n",
      "bin/tool": text("#!/bin/sh", "echo"),
      "bin/other": text("#!/usr/bin/env python3"),
      [`${excluded}old.sh`]: text(BASH),
      "notes.md": "cat <<'EOF'\n#!/bin/sh\nEOF\n",
    });
    writeFileSync(join(root, "untracked.sh"), text(BASH));
    expect(paths(root)).toEqual(["a/new.sh", "bin/tool"]);
  });

  it("skips an embedded copy of a checked script, not one that differs", () => {
    const tool = text(BASH, "echo tool");
    const root = repo({
      "tool.sh": tool,
      "copy.sh": embed(tool),
      "changed.sh": embed(tool.replace("tool", "tool two")),
    });
    expect(paths(root)).toEqual([
      "changed.sh",
      "changed.sh:3",
      "copy.sh",
      "tool.sh",
    ]);
  });

  // Nothing else checks that text.
  it("checks an embedded copy of a script that NOT_CHECKED leaves out", () => {
    const old = text(BASH, "echo old");
    const root = repo({
      [`${Object.keys(NOT_CHECKED)[0]}old.sh`]: old,
      "copy.sh": embed(old),
    });
    expect(paths(root)).toEqual(["copy.sh", "copy.sh:3"]);
  });

  it("finds a script embedded in an embedded one, at its line of the file", () => {
    const inner = text("cat >y <<'IN'", "#!/bin/sh", "echo deep", "IN");
    const root = repo({ "outer.sh": embed(text(BASH) + inner) });
    expect(paths(root)).toEqual(["outer.sh", "outer.sh:3", "outer.sh:5"]);
  });
});

/**
 * A stand-in for ShellCheck, called as the comment of runShellcheck says. It
 * writes what it got to calls/, reports each line that holds FAULT in the gcc
 * format, and exits 4 on a script that holds BROKEN, as the real one does on
 * a bad option.
 */
function standIn(): { binary: string; calls: () => Record<string, string>[] } {
  const dir = tempDir();
  const binary = join(dir, "shellcheck");
  const calls = join(dir, "calls");
  mkdirSync(calls);
  writeFileSync(
    binary,
    `#!/usr/bin/env bash
rc="" format="" target=""
while (($#)); do
  case $1 in
    --rcfile=*) rc=\${1#--rcfile=} ;;
    --color=never) ;;
    -f) format=$2; shift ;;
    --) shift; target=$1; (($# == 1)) || exit 3 ;;
    *) exit 3 ;;
  esac
  shift
done
[[ $format == gcc ]] || exit 3
[[ $target == - ]] && script=$(cat) || script=$(cat -- "$target") || exit 2
printf '%s\\n' "$target" "$PWD" "$rc" "\${SHELLCHECK_OPTS-unset}" >"${calls}/$$"
[[ $script != *BROKEN* ]] || exit 4
n=0 code=0
while IFS= read -r line; do
  n=$((n + 1))
  [[ $line != *FAULT* ]] || { echo "$target:$n:1: note: a fault [SC9999]"; code=1; }
done <<<"$script"
exit "$code"
`,
  );
  chmodSync(binary, 0o755);
  return {
    binary,
    calls: () =>
      readdirSync(calls)
        .map((f) => {
          const [target, cwd, rc, opts] = readFileSync(
            join(calls, f),
            "utf8",
          ).split("\n");
          return { target: target!, cwd: cwd!, rc: rc!, opts: opts! };
        })
        .sort((a, b) => (a.target < b.target ? -1 : 1)),
  };
}

describe("runShellcheck", () => {
  const found = (output: string) =>
    output
      .split("\n")
      .map((line) => /^(\S+?:\d+):/.exec(line)?.[1])
      .filter((at) => at !== undefined)
      .sort();

  it("passes clean scripts, and gives each one the root's rules", async () => {
    const root = repo({
      "a.sh": text(BASH),
      "sub/outer.sh": embed(text(BASH, "echo in")),
      // A rules file of a subfolder must not count.
      "sub/.shellcheckrc": "disable=all\n",
    });
    const tool = standIn();
    const before = process.env.SHELLCHECK_OPTS;
    // It can switch every finding off.
    process.env.SHELLCHECK_OPTS = "--exclude=SC9999";
    try {
      const { code, output } = await runShellcheck(root, [], tool.binary);
      expect(code, output).toBe(0);
    } finally {
      if (before === undefined) delete process.env.SHELLCHECK_OPTS;
      else process.env.SHELLCHECK_OPTS = before;
    }
    const all = { rc: join(root, ".shellcheckrc"), opts: "unset" };
    expect(tool.calls()).toEqual([
      // A path that a script sources is relative to its file.
      { target: "-", cwd: join(root, "sub"), ...all },
      { target: "a.sh", cwd: root, ...all },
      { target: "sub/outer.sh", cwd: root, ...all },
    ]);
  });

  const faults = {
    "clean.sh": text(BASH),
    "new.sh": text(BASH, "echo FAULT"),
    tool: text("#!/bin/sh", "", "echo FAULT"),
    // The stand-in reads the text of the heredoc with the file as well.
    "sub/outer.sh": embed(text(BASH, "echo its own FAULT")),
  };

  it("fails on a finding in any script, at its line of the file", async () => {
    const { code, output } = await runShellcheck(
      repo(faults),
      [],
      standIn().binary,
    );
    expect(code, output).toBe(1);
    expect(found(output)).toEqual([
      "new.sh:2",
      "sub/outer.sh:4",
      "sub/outer.sh:4",
      "tool:3",
    ]);
  });

  it("checks only the paths it is given, with the scripts in them", async () => {
    const root = repo(faults);
    const tool = standIn();
    const { code, output } = await runShellcheck(
      root,
      ["clean.sh", "sub/outer.sh"],
      tool.binary,
    );
    expect(code, output).toBe(1);
    expect(found(output)).toEqual(["sub/outer.sh:4", "sub/outer.sh:4"]);
    expect(tool.calls().map((c) => c.target)).toEqual([
      "-",
      "clean.sh",
      "sub/outer.sh",
    ]);
  });

  it("fails on a script in a heredoc that bash expands", async () => {
    const root = repo({
      "a.sh": text(BASH, "cat >x <<EOF", "#!/bin/sh", "echo $HOME", "EOF"),
    });
    const { code, output } = await runShellcheck(root, [], standIn().binary);
    expect(code, output).toBe(1);
    expect(found(output)).toEqual(["a.sh:3"]);
  });

  // The scan of heredocs is no full parser. What it cannot follow is a finding,
  // so no script is left out with no word.
  it.each([
    [
      "after a comment that names the same delimiter",
      4,
      "ls # as <<'EOF'\ncat >x <<'EOF'",
    ],
    ["after a command of two lines", 4, "cat <<'EOF' \\\n  >x"],
    ["with a delimiter quoted in part", 3, "cat >x <<E'O'F"],
    ["below an empty line", 4, "cat >x <<'EOF'\n"],
    [
      "after one that it can follow",
      7,
      "cat >x <<'A'\n#!/bin/sh\nA\ncat <<'EOF' \\\n  >y",
    ],
  ])("fails on a script %s, at line %i", async (_, line, opener) => {
    const root = repo({
      "a.sh": text(BASH, opener, "#!/bin/sh", "echo in", "EOF"),
    });
    const { code, output } = await runShellcheck(root, [], standIn().binary);
    expect(code, output).toBe(1);
    expect(found(output)).toEqual([`a.sh:${line}`]);
  });

  it("fails on a script that it cannot follow behind the tabs of a <<-", async () => {
    const root = repo({
      "a.sh": text(BASH, "cat <<-'EOF' \\", "  >x", "\t#!/bin/sh", "\tEOF"),
    });
    const { code, output } = await runShellcheck(root, [], standIn().binary);
    expect(code, output).toBe(1);
    expect(found(output)).toEqual(["a.sh:4"]);
  });

  const excluded = Object.keys(NOT_CHECKED)[0]!;
  // Each row: the files, the paths given, what the output names.
  it.each<[string, Record<string, string>, string[], string]>([
    ["there is no script", { "a.md": "a\n" }, [], ""],
    [
      "one script breaks the tool, beside a finding",
      { "a.sh": "echo FAULT\n", "b.sh": "echo BROKEN\n", "c.sh": "echo\n" },
      [],
      "b.sh",
    ],
    [
      "an embedded script has no end",
      { "a.sh": text(BASH, "cat >x <<'EOF'", "#!/bin/sh"), "b.sh": "echo\n" },
      [],
      "a.sh",
    ],
    [
      "a path is not tracked",
      { "a.sh": "echo\n" },
      ["a.sh", "gone.sh"],
      "gone.sh",
    ],
    [
      "a path is no shell script",
      { "a.sh": "echo\n", "a.md": "a\n" },
      ["a.md"],
      "a.md",
    ],
    [
      "a path is one that NOT_CHECKED leaves out",
      { "a.sh": "echo\n", [`${excluded}old.sh`]: "echo\n" },
      [`${excluded}old.sh`],
      NOT_CHECKED[excluded]!,
    ],
  ])(
    "gives no pass and no plain finding when %s",
    async (_, files, paths, named) => {
      const { code, output } = await runShellcheck(
        repo(files),
        paths,
        standIn().binary,
      );
      expect(code, output).toBe(2);
      expect(output).toContain(named);
      expect(output.trim()).not.toBe("");
    },
  );

  it("gives no pass when the tool does not start", async () => {
    const root = repo({ "a.sh": text(BASH) });
    const { code, output } = await runShellcheck(
      root,
      [],
      join(root, "no-such-binary"),
    );
    expect(code, output).toBe(2);
  });
});

describe("fetchShellcheck", () => {
  const platform = "linux-x64";

  /** A release archive with a runnable shellcheck, and its pin. */
  function release() {
    const dir = tempDir();
    const name = `shellcheck-v${SHELLCHECK_VERSION}`;
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, "README.txt"), "read me\n");
    writeFileSync(join(dir, name, "shellcheck"), "#!/bin/sh\necho it runs\n");
    chmodSync(join(dir, name, "shellcheck"), 0o755);
    const tar = Bun.spawnSync(["tar", "-czf", "a.tar.gz", name], { cwd: dir });
    if (tar.exitCode !== 0) throw new Error(`tar: ${tar.stderr}`);
    const bytes = new Uint8Array(readFileSync(join(dir, "a.tar.gz")));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    return { bytes, pin: { name: `${name}.test.tar.gz`, sha256 } };
  }

  /** A fetch that gives one answer per call, the last one again after that. */
  function answers(...list: (() => Response)[]) {
    const urls: string[] = [];
    return {
      urls,
      fetch: async (url: string) => {
        urls.push(url);
        return list[Math.min(urls.length, list.length) - 1]!();
      },
    };
  }
  const offline = () => {
    throw new TypeError("fetch failed");
  };
  const busy = () => new Response("busy", { status: 503 });

  const files = (dir: string) =>
    existsSync(dir)
      ? readdirSync(dir, { recursive: true, withFileTypes: true })
          .filter((entry) => !entry.isDirectory())
          .map((entry) => join(entry.parentPath, entry.name))
      : [];

  it("unpacks a runnable binary once, and leaves nothing else", async () => {
    const { bytes, pin } = release();
    const dir = join(tempDir(), "cache");
    const net = answers(() => new Response(bytes));
    const options = { platform, archives: { [platform]: pin }, ...net };
    const binary = await fetchShellcheck(dir, options);
    expect(Bun.spawnSync([binary]).stdout.toString()).toBe("it runs\n");
    expect(files(dir)).toEqual([binary]);
    expect(net.urls).toHaveLength(1);
    expect(net.urls[0]).toEndWith(`/${pin.name}`);
    expect(await fetchShellcheck(dir, options)).toBe(binary);
    expect(net.urls).toHaveLength(1);
  });

  // Two gates of the remote share the cache.
  it("works for two callers at once", async () => {
    const { bytes, pin } = release();
    const dir = tempDir();
    const net = answers(() => new Response(bytes));
    const options = { platform, archives: { [platform]: pin }, ...net };
    const [one, two] = await Promise.all([
      fetchShellcheck(dir, options),
      fetchShellcheck(dir, options),
    ]);
    // Both started before a binary was there.
    expect(net.urls).toHaveLength(2);
    expect(one).toBe(two);
    expect(files(dir)).toEqual([one]);
  });

  it("tries again after a failed download", async () => {
    const { bytes, pin } = release();
    const net = answers(offline, busy, () => new Response(bytes));
    const binary = await fetchShellcheck(tempDir(), {
      platform,
      archives: { [platform]: pin },
      retryMs: 0,
      ...net,
    });
    expect(net.urls).toHaveLength(3);
    expect(Bun.spawnSync([binary]).stdout.toString()).toBe("it runs\n");
  });

  it.each([
    // The archive is not the pinned one: a second download would not help.
    ["another archive", platform, () => new Response(release().bytes), 1],
    ["no answer", platform, offline, 3],
    ["only errors", platform, busy, 3],
    ["no archive for the platform", "plan9-mips", offline, 0],
  ])("gives no binary on %s", async (_, on, answer, tries) => {
    const { pin } = release();
    const dir = tempDir();
    const net = answers(answer);
    let binary: string | undefined;
    let error: unknown;
    try {
      binary = await fetchShellcheck(dir, {
        platform: on,
        archives: { [platform]: { ...pin, sha256: "0".repeat(64) } },
        retryMs: 0,
        ...net,
      });
    } catch (e) {
      error = e;
    }
    expect(binary).toBeUndefined();
    expect(error).toBeInstanceOf(Error);
    expect(net.urls).toHaveLength(tries);
    expect(files(dir)).toEqual([]);
  });
});
