// The end of a git command's options (task 4703ea64). A word the check
// cannot read may start with -, so git may read it as an option. Where git
// ends its options at `--` and reads the words after it as before, the
// refusal shows that line. Each GIT_DASH_END entry is proven in real git on
// scratch copies of one repo: the fixed line does what the plain line does,
// and a word that starts with - is an operand. pull, revert, cherry-pick,
// remote update and remote add -f read options after `--` too (git 2.43),
// so no marker ends theirs. The lines of the policy tests never run.

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { evaluateProposedAction } from "./safety-policy.ts";
import { GIT_DASH_END } from "./safety-policy-unlisted.ts";

const root = mkdtempSync(join(tmpdir(), "safety-git-end-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const cwd = join(root, "template", "r");
mkdirSync(cwd, { recursive: true });

const decide = (command: string) =>
  evaluateProposedAction({ kind: "shell", command }, { cwd });

function denial(command: string) {
  const result = decide(command);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result;
}

// The fixed line of a refusal, if any: the check allows it.
function fixOf(command: string) {
  const { fix } = denial(command);
  if (fix !== undefined) expect(decide(fix).decision).toBe("allow");
  return fix;
}

const why = (command: string) => denial(command).reason.split("\n\n")[1];
const advice = (command: string) => denial(command).reason.split("\n\n").at(-1);
const words = (line: string | undefined) => line?.trim().split(/\s+/).join(" ");

const V = "W=$(cat ../w); ";

describe("the fixed line in real git", () => {
  // [entry, the line with "$W", the word, what the repo needs first]
  const WT = "git worktree add -q ../wt side2";
  const STASH = "echo z >>f; git stash -q";
  const CASES: [string, string, string, string?][] = [
    ["add", 'git add "$W"', "n", "echo n >n"],
    ["am", 'git am -q "$W"', "../side.patch"],
    ["apply", 'git apply "$W"', "../f.diff"],
    ["branch", 'git branch "$W" v1', "nb"],
    ["branch", 'git branch nb "$W"', "v1"],
    ["branch", 'git branch -m side2 "$W"', "nb"],
    ["branch", 'git branch -d "$W"', "old"],
    ["clone", 'git clone -q ../up.git "$W"', "../cl"],
    ["clone", 'git clone -q "$W" ../cl', "../up.git"],
    ["commit", 'git commit -qm x "$W"', "f", "echo z >>f"],
    ["fetch", 'git fetch -q origin "$W"', "side"],
    ["init", 'git init -q "$W"', "../new"],
    ["ls-files", 'git ls-files "$W"', "f"],
    ["ls-remote", 'git ls-remote -q "$W"', "origin"],
    ["merge", 'git merge -q --no-edit "$W"', "origin/side"],
    ["mv", 'git mv f "$W"', "f2"],
    ["push", 'git push -q origin "$W"', "nb", "git branch nb v1"],
    [
      "push",
      'git push -q origin "$W" --tags',
      "nb",
      "git branch nb; git tag t3",
    ],
    ["push", 'git push -q "$W" main:nb', "origin"],
    ["rebase", 'git rebase -q "$W"', "origin/side"],
    ["remote add", 'git remote add "$W" ../up.git', "up"],
    ["remote add", 'git remote add up "$W"', "../up.git"],
    ["remote get-url", 'git remote get-url "$W"', "origin"],
    ["remote remove", 'git remote remove "$W"', "origin"],
    ["remote rename", 'git remote rename origin "$W"', "up"],
    ["remote set-url", 'git remote set-url origin "$W"', "../x.git"],
    ["restore", 'git restore --staged "$W"', "f", "echo z >>f; git add f"],
    ["rm", 'git rm -q --cached "$W"', "f"],
    ["stash apply", 'git stash apply -q "$W"', "stash@{0}", STASH],
    ["stash pop", 'git stash pop -q "$W"', "stash@{0}", STASH],
    ["stash push", 'git stash push -q -m x "$W"', "f", "echo z >>f"],
    ["status", 'git status -s "$W"', "f", "echo z >>f"],
    ["switch", 'git switch -q "$W"', "side2"],
    ["tag", 'git tag "$W" v1', "t2"],
    ["tag", 'git tag t2 "$W"', "v1"],
    ["worktree add", 'git worktree add -q --detach "$W" v1', "../x"],
    ["worktree add", 'git worktree add -q --detach ../x "$W"', "v1"],
    ["worktree lock", 'git worktree lock "$W"', "../wt", WT],
    ["worktree move", 'git worktree move ../wt "$W"', "../wt2", WT],
    ["worktree remove", 'git worktree remove "$W"', "../wt", WT],
    [
      "worktree unlock",
      'git worktree unlock "$W"',
      "../wt",
      `${WT}; git worktree lock ../wt`,
    ],
  ];

  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    HOME: root,
    // No sample hooks: each copy stays small.
    GIT_TEMPLATE_DIR: "",
    LC_ALL: "C",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_EDITOR: "true",
    GIT_AUTHOR_NAME: "a",
    GIT_AUTHOR_EMAIL: "a@example.com",
    GIT_COMMITTER_NAME: "a",
    GIT_COMMITTER_EMAIL: "a@example.com",
    GIT_AUTHOR_DATE: "2020-01-01T00:00:00Z",
    GIT_COMMITTER_DATE: "2020-01-01T00:00:00Z",
  };
  async function bash(script: string, folder: string) {
    const child = Bun.spawn(["bash", "-c", script], {
      cwd: folder,
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { code, out: out + err };
  }

  // The repo after a line: few git calls, the rest as files.
  const STATE = `
git status --porcelain -b; git for-each-ref; git -C ../up.git for-each-ref
ls -A . ..; cat f; cd .git
tail -n +1 HEAD config FETCH_HEAD logs/refs/stash worktrees/*/{HEAD,gitdir,locked} 2>/dev/null`;
  const MARK = "=== state ===";

  let copies = 0;
  async function run(
    line: string,
    word: string,
    setup = "true",
    state = STATE,
  ) {
    const folder = join(root, `copy-${copies++}`);
    cpSync(join(root, "template"), folder, { recursive: true });
    writeFileSync(join(folder, "w"), word);
    const { code, out } = await bash(
      `{ ${setup}; } || exit 99
( ${line} ) 2>&1; code=$?
echo "${MARK}"; ${state}
exit $code`,
      join(folder, "r"),
    );
    rmSync(folder, { recursive: true, force: true });
    if (code === 99) throw new Error(`setup: ${setup}: ${out}`);
    const [shown, after] = out.replaceAll(folder, "<copy>").split(MARK);
    return { code, out: shown.trim(), state: after };
  }

  type Outcome = Awaited<ReturnType<typeof run>>;
  // Per case: the plain line and its fixed line, with the case's word and
  // with an option no git command has.
  const results = new Map<
    string,
    { before: string; plain: Outcome; fixed?: Outcome; dash: Outcome[] }
  >();

  beforeAll(async () => {
    const made = await bash(
      `set -e
git init -q -b main up; cd up
echo 1 >f; echo g >g; git add .; git commit -qm one; git tag v1
git switch -qc side; echo s >s; git add s; git commit -qm side
git format-patch -q --stdout -1 >../side.patch
git switch -q main; echo 2 >f; git diff >/dev/null; git commit -qam two
cd ..; git clone -q --bare up up.git; rm -rf up
rmdir r; git clone -q up.git r; cd r; git remote set-url origin ../up.git
git branch side2 v1; git branch old v1
echo 3 >>f; git diff >../f.diff; git checkout -q f; true >../w`,
      join(root, "template"),
    );
    if (made.code !== 0) throw new Error(made.out);
    const befores = new Map<string, Promise<Outcome>>();
    const before = (setup = "true") => {
      if (!befores.has(setup)) befores.set(setup, run("true", "", setup));
      return befores.get(setup)!;
    };
    const queue = [...CASES];
    const worker = async () => {
      for (let one = queue.shift(); one; one = queue.shift()) {
        const [, line, word, setup] = one;
        const plain = V + line;
        const result = decide(plain);
        const fix = result.decision === "deny" ? result.fix : undefined;
        results.set(line, {
          before: (await before(setup)).state,
          plain: await run(plain, word, setup),
          ...(fix ? { fixed: await run(fix, word, setup) } : {}),
          dash: [
            await run(plain, "--zz", setup, ":"),
            ...(fix ? [await run(fix, "--zz", setup, ":")] : []),
          ],
        });
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
  }, 60_000);

  // The commands that only print.
  const PRINTS = ["ls-files", "ls-remote", "remote get-url", "status"];
  const UNKNOWN_OPTION = /unknown option|usage:/i;

  it("has a case for each command of the list", () => {
    expect([...new Set(CASES.map(([entry]) => entry))].sort()).toEqual(
      [...GIT_DASH_END].sort(),
    );
  });

  it.each(CASES)("%s: %s", (entry, line) => {
    const { before, plain, fixed, dash } = results.get(line)!;
    // The plain line works: it changes the repo, or prints.
    expect(plain.code).toBe(0);
    if (PRINTS.includes(entry)) expect(plain.out).not.toBe("");
    else expect(plain.state).not.toBe(before);
    // An option no git command has is one in the plain line.
    expect(dash[0].out).toMatch(UNKNOWN_OPTION);
    expect(words(fixOf(V + line)) ?? "no fixed line").toContain(' -- "$W"');
    expect(fixed).toEqual(plain);
    expect(dash[1].out).not.toMatch(UNKNOWN_OPTION);
  });
});

describe("the fixed line", () => {
  it.each([
    // The task's lines.
    [
      'D=$(mktemp -d); git worktree add --detach "$D" main',
      'D=$(mktemp -d); git worktree add --detach -- "$D" main',
    ],
    [
      'S=$(git rev-parse HEAD); git worktree add ../x "$S"',
      'S=$(git rev-parse HEAD); git worktree add ../x -- "$S"',
    ],
    [
      'T=$(mktemp -d); git clone https://example.com/y "$T"',
      'T=$(mktemp -d); git clone https://example.com/y -- "$T"',
    ],
    // Two unknown words: one marker, before the first.
    [
      'read D; read S; git worktree add --detach "$D" "$S"',
      'read D; read S; git worktree add --detach -- "$D" "$S"',
    ],
    // Later options move before the word, with their values.
    [
      'read D; git worktree add "$D" main --detach',
      'read D; git worktree add --detach -- "$D" main',
    ],
    [
      'read T; git clone https://example.com/y "$T" --depth 1',
      'read T; git clone https://example.com/y --depth 1 -- "$T"',
    ],
    [
      'read P; git branch --list "$P" --no-contains x',
      'read P; git branch --list --no-contains x -- "$P"',
    ],
    // A later -- moves: a second one would be a path.
    ['read A; git add "$A" -- b', 'read A; git add -- "$A" b'],
    ['read A; git add "$A" -v -- -b', 'read A; git add -v -- "$A" -b'],
    // A global option before a command of two words.
    [
      'read D; git -C r worktree add "$D" main',
      'read D; git -C r worktree add -- "$D" main',
    ],
    // A cluster of flags, a --no- flag, a flag with an optional value.
    ['read F; git add -fv "$F"', 'read F; git add -fv -- "$F"'],
    ['read B; git merge --no-ff "$B"', 'read B; git merge --no-ff -- "$B"'],
    ['read F; git commit -S "$F"', 'read F; git commit -S -- "$F"'],
    // An option between the two words of the command.
    ['read N; git remote -v add "$N" u', 'read N; git remote -v add -- "$N" u'],
    // remote add without -f runs no fetch.
    [
      'read N; git remote add -t main "$N" u',
      'read N; git remote add -t main -- "$N" u',
    ],
  ])("refuses %s and shows %s", (command, fixed) => {
    expect(words(fixOf(command))).toBe(words(fixed));
  });

  // -- starts paths or patterns there, or the subcommand is unknown.
  const gitName = advice("read A; git range-diff $A");
  it.each([
    'read B; git checkout "$B"',
    'read B; git reset "$B"',
    'read B; git grep "$B"',
    'read B; git blame "$B"',
    'read B; git config user.name "$B"',
    'read B; git stash "$B"',
  ])("refuses %s with the advice for a git name", (command) => {
    expect(fixOf(command)).toBeUndefined();
    expect(advice(command)).toBe(gitName);
  });

  it("shows no line for an unknown second word of the command", () => {
    expect(fixOf('read S; git worktree "$S" x')).toBeUndefined();
  });

  // An option of unknown arity cannot move. -- still ends the options, so
  // the advice is another one.
  it("gives other advice where the later options cannot move", () => {
    const command = 'read B; git push origin "$B" --frob x';
    expect(fixOf(command)).toBeUndefined();
    expect(advice(command)).not.toBe(gitName);
    expect(advice(command)).toContain("--");
  });
});

describe("a git option's value", () => {
  // git takes the next word whatever it is, also after --no-contains.
  it.each([
    'read B; git checkout -b "$B"',
    'read B; git switch -c "$B"',
    'read B; git worktree add -b "$B" ../x main',
    'read N; git clone --depth "$N" https://example.com/y z',
    'read C; git branch --contains "$C"',
    'read C; git branch --no-contains "$C"',
    'read C; git branch --no-merged "$C"',
    'read C; git tag --no-contains "$C"',
    'read C; git tag --points-at "$C"',
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  // Values that name a program or a folder git writes, and clusters
  // where a letter takes the rest of the word (-S, -u, -n of tag): the
  // word after them is an operand.
  it.each([
    'read X; git clone --template "$X" u d',
    'read X; git clone --separate-git-dir "$X" u d',
    'read X; git init --separate-git-dir "$X"',
    'read X; git merge -s "$X" b',
    'read X; git apply --build-fake-ancestor "$X" p',
    'read X; git apply --directory "$X" p',
    'read X; git am --directory "$X" p',
    'read X; git commit -Sm "$X"',
    'read X; git commit -um "$X"',
    'read X; git tag -nm "$X"',
  ])("refuses %s", (command) => {
    expect(decide(command).decision).toBe("deny");
  });
});

describe("commands that read options after -- too", () => {
  it.each([
    'git pull origin "$P"',
    'git pull origin -- "$P"',
    'git pull -- "$P"',
    'git pull --end-of-options origin "$P"',
    'git revert "$P"',
    'git revert -- "$P"',
    'git revert HEAD -- "$P"',
    'git revert --end-of-options "$P"',
    'git cherry-pick "$P"',
    'git cherry-pick -- "$P"',
    'git cherry-pick --end-of-options "$P"',
    'git remote update "$P"',
    'git remote update -- "$P"',
    'git remote -v update -- "$P"',
    'git remote add -f "$P" u',
    'git remote add -f -- "$P" u',
    'git remote add -ft main -- "$P" u',
    'git remote add --fetch -- "$P" u',
    // A prefix of --fetch: an option the check does not know.
    'git remote add --fet -- "$P" u',
  ])("refuses %s with no marker in the advice", (command) => {
    expect(fixOf(`read P; ${command}`)).toBeUndefined();
    expect(advice(`read P; ${command}`)).not.toMatch(/(^|\W)--(\W|$)|--end/);
  });

  // The command's name in a variable, as a word of its own.
  it.each([
    'S=pull; read P; git "$S" origin -- "$P"',
    'S=cherry-pick; read P; git $S --end-of-options "$P"',
    'V=update; read P; git remote "$V" -- "$P"',
    'V="remote update"; read P; git $V -- "$P"',
    'V=update; read P; git remote -v "$V" -- "$P"',
    'read P; git $(echo pull) -- "$P"',
  ])("refuses %s with no marker in the advice", (command) => {
    expect(decide(command).decision).toBe("deny");
    expect(fixOf(command)).toBeUndefined();
    // unnamed: the check's own word for this case, never a marker.
    expect(advice(command)).not.toMatch(/(^|\W)--(\W|$)|--end|unnamed/);
  });

  it.each([
    'read P; git pull origin "refs/heads/$P"',
    'read P; git revert "refs/heads/$P"',
    "git pull origin -- main",
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  // The program an --upload-pack after -- names is a command git runs.
  const DEL = "git reset --hard";
  it.each([
    `git pull origin -- '--upload-pack=${DEL}'`,
    `git pull -- origin --upload-pack '${DEL}'`,
    `git remote add -f -- '--upload-pack=${DEL}' u`,
    `git remote update -- '--upload-pack=${DEL}'`,
  ])("refuses %s as the command it runs", (command) => {
    expect(why(command)).toBe(why(DEL));
  });

  it("reads a word after -- of fetch as an operand", () => {
    expect(decide(`git fetch origin -- '--upload-pack=${DEL}'`).decision).toBe(
      "allow",
    );
  });
});

describe("a + refspec after --", () => {
  const force = why("git push origin +main");
  it.each([
    "git push origin -- +main",
    "git push -- origin +main",
    'read P; git push origin -- "+$P"',
    'P=+main; git push origin -- "$P"',
    'P=+$(x); git push origin "$P"',
    'P=+$(x); git push origin -- "$P"',
  ])("refuses %s as a force push", (command) => {
    expect(why(command)).toBe(force);
  });

  it.each([
    "git push origin -- main",
    'read P; git push origin -- "$P"',
    'P=refs/heads/$(x); git push origin "$P"',
  ])("allows %s", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});
