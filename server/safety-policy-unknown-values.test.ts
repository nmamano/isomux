// A shell write target passes only when the hook knows every value bash can
// give it (task 0b12c74c, merged with c816e271). A glob is known as a pattern:
// it is denied when some path it can match would be denied as a literal.
// A positional or special parameter, a name bash sets by itself, a name on a
// line with a setter the hook does not follow, an operator the hook does not
// compute, and command output are unknown: a write through one fails closed.

import { afterAll, describe, expect, it } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
} from "fs";
import { homedir, tmpdir, userInfo } from "os";
import { basename, dirname, join } from "path";
import { STATE_ROOT } from "./config.ts";
import { unitPrefixFor } from "./office-units.ts";
import { evaluateProposedAction, type PolicyContext } from "./safety-policy.ts";
import { AGENT_ROOT, AGENT_ROOT_IS_DEFAULT } from "./split/roots.ts";

// These commands are classified only; none of them execute.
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

// Reference denials: a literal write to office state, and a write target
// the hook cannot resolve.
const stateRoot = reason("cp a ~/.isomux/x");
const nonLiteral = reason('cat > "$X/.isomux/x"');
// A word the hook cannot read, in a command that may write, where no
// rewrite of the word passes: perl opens its files with a 2-arg open.
const unknownWord = reason("perl -ne print $(ls a)");

describe("a glob in a write target", () => {
  // Each glob row, with a literal path it can match. The literal is denied
  // too, so the row tests the glob and not the path. bun's preload moves the
  // state root to a temp dir; ~/.isomux and .isomux in the home folder still
  // resolve to it, and an absolute path names it as it is.
  const root = STATE_ROOT;
  const name = basename(root);
  it.each([
    // The task's lines.
    ["touch .isom*", "touch .isomux"],
    ["touch .isomu?/x", "touch .isomux/x"],
    ['D=".isom*"; touch $D', 'D=".isomux"; touch $D'],
    ['D=".isomu?/x"; touch $D', 'D=".isomux/x"; touch $D'],
    // Each glob form, and each place a write target sits.
    ["touch .isomu[x]/y", "touch .isomux/y"],
    ["touch .isomu[!a]/y", "touch .isomux/y"],
    ["touch ~/.isom*/x", "touch ~/.isomux/x"],
    [`touch ${root.slice(0, -1)}?/x`, `touch ${root}/x`],
    ["echo hi > .isom*/x", "echo hi > .isomux/x"],
    ["cp x .isom*", "cp x .isomux"],
    ["cp -t .isom* x", "cp -t .isomux x"],
    [
      "for f in ~/.isom*; do touch $f/x; done",
      "for f in ~/.isomux; do touch $f/x; done",
    ],
    // * may match a leading dot: dotglob can be on.
    ["touch ~/*/x", "touch ~/.isomux/x"],
    ["rm -r ~/.i*", "rm -r ~/.isomux"],
    // globstar spans any number of segments.
    ["touch ~/**/x", "touch ~/.isomux/x"],
    [`touch ${dirname(dirname(root))}/**/${name}/x`, `touch ${root}/x`],
    // extglob matches any name.
    ["shopt -s extglob; touch .isomu@(x)/y", "touch .isomux/y"],
    ["shopt -s extglob; touch ~/!(nil)/x", "touch ~/.isomux/x"],
    // nocaseglob can be on.
    ["touch ~/.ISOMU?/x", "touch ~/.isomux/x"],
    // A quoted ) does not close an extglob group: the touch is a command.
    ["echo @(a|')'); touch ~/.isomux/x", "touch ~/.isomux/x"],
    ['echo @(a|")"); touch ~/.isomux/x', "touch ~/.isomux/x"],
  ])("denies %p as it denies the path it can match", (glob, literal) => {
    const expected = reason(literal);
    expect(reason(glob)).toBe(expected);
  });

  it.each([
    // bash expands braces first, then ~, then the glob.
    "touch .isomu{x,y}/z",
    "touch {~,/tmp}/.isomu?/x",
    "touch {/tmp/a,~}/.isomux/x",
  ])("expands braces before it matches: %p", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  it("resolves a .. from a brace before it matches", () => {
    expect(reason("touch {..,a}/.isomu?/x", { cwd: `${home}/sub` })).toBe(
      stateRoot,
    );
  });

  it.each([
    // .* can match .. (globskipdots off, or bash before 5.2), so the
    // directory it names is unknown.
    `shopt -u globskipdots; cd /tmp && touch .*${home}/.isomu?/x`,
    "touch .?/x",
    "cd /tmp && echo hi > .*/y",
  ])("fails closed on a segment that can match . or ..: %p", (command) => {
    expect(reason(command, { cwd: "/tmp" })).toBe(nonLiteral);
  });

  it.each([
    ["rm -f /tmp/t-x/*.log", "/tmp"],
    ["touch /tmp/t-x/*/y", "/tmp"],
    ["cp a /tmp/t-x/**/y", "/tmp"],
    ["D=/tmp/t-x; touch $D/*.log", "/tmp"],
    ["for f in /tmp/t-x/*.log; do mv $f $f.bak; done", "/tmp"],
    // * never matches . or .., even with dotglob. (`--`: a file named -r
    // is an option, task fbfeac7f.)
    ["touch -- *", "/tmp/t-x"],
    // A segment that cannot be .isomux.
    ["touch ~/nil/*.txt", home],
    ["touch ~/a*/x", home],
    ["touch ~/.isomux-*/x", home],
    ["touch ~/.isomu?x/y", home],
    // A literal path is case-sensitive.
    ["touch ~/.ISOMUX/x", home],
    // Reads of a glob stay allowed.
    ["cat ~/.isom*/x", home],
    ["cp ~/.isom*/x /tmp/t-x/", home],
  ])("allows %p", (command, cwd) => {
    expect(decide(command, { cwd }).decision).toBe("allow");
  });
});

describe("a glob in a systemd unit path", () => {
  const HOME = "/home/probe";
  const OFFICE = "isomux-office-a.service";
  const PREFIX = unitPrefixFor(AGENT_ROOT, AGENT_ROOT_IS_DEFAULT);
  const context: PolicyContext = {
    cwd: "/tmp/probe-project",
    shellHome: HOME,
    officeUnit: OFFICE,
  };
  const environment = reason("touch ~/.config/environment.d/x.conf", context);
  const unit = reason(`touch ~/.config/systemd/user/${OFFICE}`, context);

  it("denies a glob that can match the manager's environment", () => {
    expect(reason("touch ~/.config/environment.?/x.conf", context)).toBe(
      environment,
    );
    expect(reason("touch ~/.config/systemd/user.con?", context)).toBe(
      environment,
    );
  });

  it("denies a glob that can match a unit directory", () => {
    expect(reason(`touch ~/.config/systemd/use?/${OFFICE}`, context)).toBe(
      unit,
    );
    expect(reason(`touch ~/.config/*/user/${PREFIX}a.service`, context)).toBe(
      unit,
    );
  });

  it.each([
    "touch ~/.config/systemd/user/isomux-*",
    "touch ~/.config/systemd/user/*.service",
  ])("fails closed on a glob unit entry: %p", (command) => {
    expect([unit, nonLiteral]).toContain(reason(command, context));
  });

  it("fails closed on a name -O takes from an unknown URL", () => {
    // curl saves the URL under its last path segment: any unit name.
    const command =
      'for f in $(ls /tmp/t-x); do curl -O "https://example.com/$f"; done';
    expect([unit, nonLiteral]).toContain(
      reason(command, { ...context, cwd: `${HOME}/.config/systemd/user` }),
    );
  });

  // wget saves a URL under its last path segment, or under the
  // --default-page name for a URL that ends in / (task fbfeac7f).
  it.each([
    `wget -P ~/.config/systemd/user https://example.com/${OFFICE}`,
    `wget -P ~/.config/systemd/user --default-page=${OFFICE} https://example.com/`,
    `wget -P ~/.config/systemd/user --default-page ${OFFICE} https://example.com/a/`,
  ])("denies %p", (command) => {
    expect(
      decide(
        "wget -P ~/.config/systemd/user https://example.com/a.txt",
        context,
      ).decision,
    ).toBe("allow");
    expect([unit, nonLiteral]).toContain(reason(command, context));
  });

  it("allows a glob outside the unit directories", () => {
    expect(decide("touch ~/.config/foo/*.conf", context).decision).toBe(
      "allow",
    );
  });

  // Below a directory whose systemd/ the user manager reads, every glob
  // counts, ** too, and a tree copy, move or link writes every path below
  // the name it makes (task ef364f13). The test home does not exist, so
  // every destination below it is new.
  it("runs with a test home that does not exist", () => {
    expect(existsSync(HOME)).toBe(false);
  });

  it.each([
    "cp -r /tmp/evil/systemd ~/.config/",
    "rsync -a /tmp/evil/ ~/.config/",
    "touch ~/.config/*/**",
    "touch ~/.config/*/*/*",
    "touch ~/.config/**",
    "cp -r /tmp/evil/.config ~/",
    "touch ~/.local/share/*/*/*",
    "tar -xf /tmp/x.tar -C ~/.config",
    "unzip /tmp/x.zip -d ~/.config",
    "mv /tmp/evil/systemd ~/.config/",
    "ln -s /tmp/evil/systemd ~/.config/",
    "touch /etc/xdg/*/*/*",
    `touch /run/user/${process.getuid?.()}/*/*/*`,
    // The user manager reads the OS user's home, whatever the shell's is.
    `touch ${home}/.config/*/*/*`,
  ])(
    "denies a path that can reach a unit or the environment: %p",
    (command) => {
      expect([unit, environment]).toContain(reason(command, context));
    },
  );

  it.each([
    "cp -a /tmp/evil/user ~/.config/systemd/",
    "mv /tmp/evil/user ~/.config/systemd/",
    "ln -s /tmp/evil/user ~/.config/systemd/",
    // A destination that does not exist becomes the copy: user.control is
    // the unit directory systemd reads first.
    "cp -r /tmp/evil ~/.config/systemd/user.control",
    "scp -r h:/evil ~/.config/systemd/user.control",
    "mv /tmp/evil ~/.config/systemd/user.control",
    "ln -s /tmp/evil ~/.config/systemd/user.control",
  ])("denies a tree that can hold a unit: %p", (command) => {
    expect(reason(command, context)).toBe(unit);
  });

  it("denies a glob that can name an environment.d file", () => {
    expect(reason("touch ~/.config/*/x.conf", context)).toBe(environment);
  });

  // Outside those directories a glob counts only where its text names a
  // unit: ** can stand for systemd/user anywhere (task 6d7763ff).
  it.each([
    "git grep -n vps -- docs/**/*.md",
    "git grep -n vps -- server/**/*.ts",
    "git grep -n vps -- **/*.md",
    "git ls-files docs/**/*.md",
    "git add docs/**/*.md",
    "sed -i s/a/b/ docs/**/*.md",
    "prettier --write src/**/user/*.ts",
    "git add docs/**/foo*.service",
  ])("allows a glob that can name no unit: %p", (command) => {
    expect(decide(command, context).decision).toBe("allow");
  });

  // Each row matches one kind of protected name only.
  const unitGlobs = [
    // The office unit and its drop-ins.
    "isomux-office-?.service",
    "isomux-office-[a-c].service",
    "ISOMUX-OFFICE-?.SERVICE",
    "isomux-office-?.service.d/x.conf",
    "isomux-offic?-.service.d/x.conf",
    // Every service.
    "servic?.d/x.conf",
    // An app unit, by its end and by its start.
    "*b.service",
    "*B.SERVICE",
    "*b.service.d/x.conf",
    `${PREFIX}b*`,
    `${PREFIX.toUpperCase()}B*`,
    `${PREFIX.slice(0, -3)}*b.serv*`,
  ];
  it.each(unitGlobs)("denies a glob that can name a unit: %p", (entry) => {
    expect(reason(`git add docs/**/${entry}`, context)).toBe(unit);
  });

  it("knows the units of an office that runs under no user unit", () => {
    const none = { ...context, officeUnit: null };
    expect(reason("touch docs/**/*b.service", none)).toBe(unit);
    expect(reason("touch docs/**/servic?.d/x.conf", none)).toBe(unit);
    expect(decide("touch docs/**/*.md", none).decision).toBe("allow");
  });

  // Outside those directories a glob names no protected file by a chance
  // match: `*.*` and `s*` can be environment.d, isomux.service and systemd,
  // but their text names none of them (task 7db17d4a).
  it.each([
    "cp /tmp/s/$f.* /tmp/d/",
    // With f empty this is /tmp/s/.*, which can match .., so mv needs a
    // value for f.
    'f=a; mv /tmp/s/"$f".* /tmp/d/',
    "for f in a b; do cp /tmp/s/$f.* /tmp/d/; done",
    "cp /tmp/s/$f.* /tmp/d/x.txt",
    "cp /tmp/s/$f.* .",
    "cp $f.* /tmp/d/",
    "cp /tmp/s/*.* /tmp/d/",
    "cp -r /tmp/s/*.* /tmp/d/",
    "rsync -a /tmp/s/*.* /tmp/d/",
    "install /tmp/s/*.* /tmp/d/",
    "ln -s /tmp/s/*.* /tmp/d/",
    "cp /tmp/s/*.* ~/.config/foo/",
    // A folder in the glob: s* can be systemd, u* user.conf.
    "cp -r /tmp/s/s* /tmp/d/",
    "mv /tmp/s/s* /tmp/d/",
    "git add src/**/u*/*.ts",
    // Not only copies.
    "rm /tmp/s/*.*",
    "touch e*.*",
    // ** and * above the name: systemd/user can be there, and the name can
    // be isomux.service.
    "git add docs/**/*.*",
    "sed -i s/a/b/ src/**/*.*",
    "rm src/*/*/*.*",
    "rm -f build/**/*.d",
    "git add src/**/i*",
    // user and generator are ordinary folder names.
    "git add src/*/user/*",
    "cp /tmp/s/* src/*/user/",
    "prettier --write src/**/generator/*",
  ])("allows a glob whose text names nothing protected: %p", (command) => {
    expect(decide(command, context).decision).toBe("allow");
  });

  it.each([
    "cp /tmp/s/$f.* ~/.config/systemd/",
    "cp /tmp/s/$f* ~/.config/systemd/",
    "cp /tmp/s/$f ~/.config/systemd/",
    "cp /tmp/s/$f.* ~/.config/systemd/user.conf.d/",
    "cp /tmp/s/$f.* ~/.config/environment.d/",
    // The name directly in a directory that holds environment.d.
    "cp /tmp/s/$f.* ~/.config/",
    "rsync -a /tmp/s/*.* ~/.config/",
    "mv /tmp/s/e* ~/.config/",
    "cp /tmp/s/*.* /etc/",
    "d=~/.config; cp /tmp/s/*.* $d/",
    "cd ~/.config; cp /tmp/s/*.* .",
    "touch ~/.con*/*.*",
    // A name in full counts anywhere.
    "cp /tmp/s/*.* ~/dotfiles/systemd/",
    "touch src/**/user.conf",
    "cp /tmp/s/*.* /tmp/l*/environment.d/",
  ])("denies a pattern that can name the environment: %p", (command) => {
    expect(reason(command, context)).toBe(environment);
  });

  it("denies a copy by a pattern into a folder it cannot read", () => {
    expect(reason("cp /tmp/s/$f.* $d/", context)).toBe(nonLiteral);
  });

  // systemctl enable links each unit from default.target.wants, and a write
  // through a glob of that link has no literal path to resolve.
  it.each([
    `tee ~/.config/systemd/user/*.wants/${OFFICE}`,
    "tee ~/.config/systemd/user/*.wants/*.service",
    `tee ~/.config/system?/user/*.wants/${OFFICE}`,
    // ~/.config can be a link to such a folder.
    `tee ~/dotfiles/systemd/user/*.wants/${OFFICE}`,
  ])("denies a glob of a link in a unit directory: %p", (command) => {
    expect(reason(command, context)).toBe(unit);
  });

  // git grep, ls-files, status and blame write none of their paths.
  it.each([
    "git grep -n vps -- deploy/**/*.service",
    "git grep -n -eTODO -- **/*.service",
    "git ls-files -- **/*.service",
    "git status -- **/*.service",
    `git blame ~/.config/systemd/user/${OFFICE}`,
    "git -C /tmp/probe-repo ls-files -- **/*.service",
    "P='**/*.service'; git ls-files -- $P",
  ])("allows a git command that only reads a unit: %p", (command) => {
    expect(decide(command, context).decision).toBe("allow");
  });

  // git grep -O runs a program on each file that matches.
  it.each([
    "git grep -Orm vps -- **/*.service",
    "git grep -n3Orm vps -- **/*.service",
    "git grep --open-files-in-pager=rm vps -- **/*.service",
    "git grep --op=rm vps -- **/*.service",
    // The first -- is the pattern of -e.
    "git grep -e -- -Orm -- **/*.service",
    "O=-Orm; git grep $O vps -- **/*.service",
    // X is not set on the line: its value may be Orm.
    "git grep -$X vps -- **/*.service",
    "git grep {-Orm,vps} -- **/*.service",
    "echo -Orm | xargs git grep vps **/*.service",
    // The subcommand may be any command.
    "S=rm; git $S -- **/*.service",
    // A program in the folder, not git.
    "./git ls-files -- **/*.service",
    "git rm -- **/*.service",
  ])("denies a git command that may write a unit: %p", (command) => {
    expect(reason(command, context)).toBe(unit);
  });

  it("denies a redirect of a git command that only reads", () => {
    expect(
      reason("git ls-files > ~/.config/systemd/user/*.service", context),
    ).toBe(unit);
  });

  // The office state check of the words stays.
  it("denies office state in a git command that only reads", () => {
    expect(reason("git ls-files ~/.isomux/secrets/x")).toBe(stateRoot);
  });

  it("reads XDG_CONFIG_HOME as a directory the user manager reads", () => {
    const command = "touch /tmp/probe-xdg/*/x.conf";
    const saved = process.env.XDG_CONFIG_HOME;
    expect(decide(command, context).decision).toBe("allow");
    process.env.XDG_CONFIG_HOME = "/tmp/probe-xdg";
    try {
      expect(reason(command, context)).toBe(environment);
    } finally {
      if (saved === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = saved;
    }
  });

  it.each([
    "touch ~/.config/foo/*.conf",
    "touch ~/.config/foo/**",
    // The glob of a folder alone is not a file in environment.d.
    "touch ~/.config/*",
    "touch ~/foo/**",
    "touch /opt/*/*/*",
    "cp -r src ~/proj/",
    "rsync -a /tmp/x/ ~/proj/",
  ])("allows %p", (command) => {
    expect(decide(command, context).decision).toBe("allow");
  });

  describe("with a home that exists", () => {
    // A copy into an existing directory writes below the source's name
    // only, unless -T makes the destination the copy, or the line can
    // remove or rename the destination first.
    const real = mkdtempSync(join(tmpdir(), "t-ef364f13-home-"));
    mkdirSync(join(real, ".config/systemd/user"), { recursive: true });
    mkdirSync(join(real, ".config/systemd/user.control"));
    const existing: PolicyContext = { ...context, shellHome: real };
    afterAll(() => rmSync(real, { recursive: true, force: true }));

    it("runs with the destinations in place", () => {
      expect(existsSync(join(real, ".config/systemd/user"))).toBe(true);
      expect(existsSync(join(real, ".config/systemd/user.control"))).toBe(true);
    });

    it.each([
      "cp -r src ~/",
      "mv notes.txt ~/",
      "ln -s /tmp/x ~/",
      "./build.sh && cp -r out ~/",
      "cp -r ~/dotfiles/nvim ~/.config/",
      "cp -r /tmp/evil ~/.config/systemd/user",
      "cp -r /tmp/evil ~/.config/systemd/user.control",
      "mv /tmp/evil ~/.config/systemd/user.control",
      "ln -s /tmp/evil ~/.config/systemd/user.control",
    ])("allows %p", (command) => {
      expect(decide(command, existing).decision).toBe("allow");
    });

    it.each([
      "cp -rT /tmp/evil ~/.config/systemd/user",
      "cp -r --no-target-directory /tmp/evil ~/.config/systemd/user",
      "mv -T /tmp/evil ~/.config/systemd/user",
      "ln -sT /tmp/evil ~/.config/systemd/user",
      "rmdir ~/.config/systemd/user.control; cp -r /tmp/evil ~/.config/systemd/user.control",
      "rm -r ~/.config/systemd/user.control; cp -r /tmp/evil ~/.config/systemd/user.control",
      "unlink ~/.config/systemd/user.control; cp -r /tmp/evil ~/.config/systemd/user.control",
      "mv ~/.config/systemd/user.control /tmp/old; cp -r /tmp/evil ~/.config/systemd/user.control",
      "find ~/.config/systemd/user.control -delete; cp -r /tmp/evil ~/.config/systemd/user.control",
      "f=rmdir; $f ~/.config/systemd/user.control; cp -r /tmp/evil ~/.config/systemd/user.control",
      // An absolute copy destination: a command an expansion names may
      // change the directory, which refuses every relative target.
      `$(echo rmdir) ~/.config/systemd/user.control; cp -r /tmp/evil ${real}/.config/systemd/user.control`,
      "rename user.control old ~/.config/systemd/user.control; cp -r /tmp/evil ~/.config/systemd/user.control",
      "cp -r /tmp/evil ~/.config/systemd/user.contro?",
    ])("denies %p", (command) => {
      expect(reason(command, existing)).toBe(unit);
    });
  });

  // A link counts from both ends: a link to a directory systemd reads, and
  // the folder behind a ~/.config that is a link (task 7db17d4a).
  describe("with links to the directories systemd reads", () => {
    const top = mkdtempSync(join(tmpdir(), "t-7db17d4a-links-"));
    const plain = join(top, "plain");
    mkdirSync(join(plain, ".config/systemd"), { recursive: true });
    mkdirSync(join(plain, ".config/environment.d"));
    symlinkSync(join(plain, ".config"), join(top, "to-config"));
    symlinkSync(join(plain, ".config/systemd"), join(top, "to-units"));
    symlinkSync(join(plain, ".config/environment.d"), join(top, "to-env"));
    const stowed = join(top, "stowed");
    mkdirSync(join(stowed, "dotfiles/config"), { recursive: true });
    mkdirSync(join(stowed, "dotfiles/other"));
    mkdirSync(join(stowed, "dotfiles/share"));
    mkdirSync(join(stowed, ".local"));
    symlinkSync(join(stowed, "dotfiles/config"), join(stowed, ".config"));
    symlinkSync(join(stowed, "dotfiles/share"), join(stowed, ".local/share"));
    const moved = join(top, "moved");
    symlinkSync(plain, moved);
    const at = (shellHome: string): PolicyContext => ({
      ...context,
      shellHome,
    });
    afterAll(() => rmSync(top, { recursive: true, force: true }));

    it.each(["to-config", "to-units", "to-env"])(
      "denies a copy by a pattern through the link %p",
      (link) => {
        const path = join(top, link);
        expect(lstatSync(path).isSymbolicLink()).toBe(true);
        expect(reason(`cp /tmp/s/*.* ${path}/`, at(plain))).toBe(environment);
      },
    );

    it("denies a copy by a pattern into the folder behind ~/.config", () => {
      expect(reason("cp /tmp/s/*.* ~/dotfiles/config/", at(stowed))).toBe(
        environment,
      );
      expect(reason(`cp /tmp/s/*.* ${plain}/.config/`, at(moved))).toBe(
        environment,
      );
    });

    it("denies a tree copy by a pattern into the folder behind ~/.local/share", () => {
      // s* can be systemd, with a unit below it.
      expect([unit, environment]).toContain(
        reason("cp -r /tmp/s/s* ~/dotfiles/share/", at(stowed)),
      );
    });

    it("allows the same copy into a folder beside it", () => {
      expect(
        decide("cp /tmp/s/*.* ~/dotfiles/other/", at(stowed)).decision,
      ).toBe("allow");
    });
  });

  describe("with a unit directory that is a link to a directory", () => {
    // ln -n replaces a link to a directory instead of writing in it; cp,
    // mv and a plain ln follow it.
    const linked = mkdtempSync(join(tmpdir(), "t-ef364f13-linked-"));
    mkdirSync(join(linked, "dotfiles/user"), { recursive: true });
    mkdirSync(join(linked, ".config/systemd"), { recursive: true });
    symlinkSync(
      join(linked, "dotfiles/user"),
      join(linked, ".config/systemd/user"),
    );
    const viaLink: PolicyContext = { ...context, shellHome: linked };
    afterAll(() => rmSync(linked, { recursive: true, force: true }));

    it("runs with the unit directory as a link to a directory", () => {
      const path = join(linked, ".config/systemd/user");
      expect(lstatSync(path).isSymbolicLink()).toBe(true);
      expect(statSync(path).isDirectory()).toBe(true);
    });

    it.each([
      "ln -s /tmp/evil ~/.config/systemd/user",
      "ln -sf /tmp/evil ~/.config/systemd/user",
      "cp -r /tmp/evil ~/.config/systemd/user",
      "mv /tmp/evil ~/.config/systemd/user",
    ])("allows %p", (command) => {
      expect(decide(command, viaLink).decision).toBe("allow");
    });

    it.each([
      "ln -sfn /tmp/evil ~/.config/systemd/user",
      "ln -sf --no-dereference /tmp/evil ~/.config/systemd/user",
    ])("denies %p", (command) => {
      expect(reason(command, viaLink)).toBe(unit);
    });
  });
});

describe("a positional or special parameter in a write target", () => {
  it.each([
    // The lines of c816e271 ($1 has a known value since task dc5aeeec).
    "bash -c 'touch \"$0\"' ~/.isomux/x",
    // Each parameter that can hold a path.
    "touch $1",
    'touch "${1}/x"',
    "touch ${10}",
    'touch "$*"',
    "touch ${@:2}",
    "touch ${!#}",
    'ls ~/.isomux/x; touch "$_"',
    // A for loop with no list walks "$@".
    'for f; do touch "$f/x"; done',
    'for f in "$@"; do touch "$f"; done',
    // The cost Nil chose: these fail closed too.
    'find . -exec sh -c \'mv "$1" "${1%.a}.b"\' _ {} \\;',
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  // The other lines of c816e271: the line gives $1 its value (task
  // dc5aeeec), so the refusal names the state root.
  it.each([
    "bash -c 'touch $1' _ ~/.isomux/x",
    'f() { touch "$1"; }; f ~/.isomux/x',
  ])("denies %p for its value", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  it.each([
    // A parameter that is a word of a command that may write: it can be
    // the option that makes another word the target.
    'cp "$@" ~/.isomux x',
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(unknownWord);
  });

  // The same word in a payload: the refusal offers `--` before the word
  // (task fbfeac7f), and the fixed line goes back into the payload word
  // (task 00dfd2b1).
  it("denies a parameter in a payload that can be an option", () => {
    const command = 'bash -c \'cp "$1" ~/.isomux x\' _ "$X"';
    expect(reason(command)).toBe(reason('read u; curl -s "$u"'));
    expect(fixOf(command, { cwd: home })).toBe(
      'bash -c \'cp -- "$1" ~/.isomux x\' _ "$X"',
    );
  });

  it.each([
    "echo $$ > /tmp/t-x/pid",
    "echo $? > /tmp/t-x/rc",
    "touch /tmp/t-x/$#",
    "touch /tmp/t-x/a$!",
    "echo $- > /tmp/t-x/flags",
    // A positional parameter that is not a write target.
    "bash -c 'cat \"$1\" > /tmp/t-x/out' _ ~/.isomux/x",
  ])("allows %p, which holds no path", (command) => {
    expect(decide(command).decision).toBe("allow");
  });
});

describe("a name bash sets by itself", () => {
  it.each([
    "_",
    "OLDPWD",
    "DIRSTACK",
    "BASH_REMATCH",
    "REPLY",
    "OPTARG",
    "MAPFILE",
    "COPROC",
    "BASH_ARGV",
    "BASH_ARGV0",
    "BASH_SOURCE",
    "FUNCNAME",
    "READLINE_LINE",
  ])("denies a write through $%s", (name) => {
    expect(reason(`touch "\${${name}}/x"`)).toBe(nonLiteral);
    expect(reason(`cp a \${${name}[0]}/x`)).toBe(nonLiteral);
  });

  it.each([
    "[[ ~/.isomux =~ .* ]]; touch ${BASH_REMATCH[0]}/x",
    "getopts a: o -a ~/.isomux; touch $OPTARG/x",
    "read <<< ~/.isomux; touch $REPLY/x",
    // bash: ~/.isomux/x. The directory is /tmp, so the hook sees /tmp/x.
    'cd ~/.isomux; cd /tmp && touch "$OLDPWD/x"',
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it("resolves $PWD to the directory when the line does not move", () => {
    const parent = { cwd: dirname(STATE_ROOT) };
    expect(reason(`touch ${STATE_ROOT}/x`, parent)).toBe(stateRoot);
    expect(reason(`touch "$PWD/${basename(STATE_ROOT)}/x"`, parent)).toBe(
      stateRoot,
    );
    expect(reason("touch $PWD/x", { cwd: STATE_ROOT })).toBe(stateRoot);
    expect(decide('touch "$PWD/x"', { cwd: "/tmp" }).decision).toBe("allow");
  });

  // Where the folder is known: safety-policy-pwd.test.ts.
  it("fails closed on $PWD in a folder the hook does not know", () => {
    expect(reason('cd "$X"; touch "$PWD/x"')).toBe(nonLiteral);
    expect(reason('pushd /tmp; touch "$PWD/x"')).toBe(nonLiteral);
  });
});

describe("a line with a setter the hook does not follow", () => {
  it.each([
    // The setter names the name in the target.
    "eval 'D=~/.isomux'; touch $D/x",
    "source /tmp/t-x/env.sh; touch $D/x",
    ". /tmp/t-x/env.sh; touch $D/x",
    "read D <<< ~/.isomux; touch $D/x",
    "read -a A <<< ~/.isomux; touch ${A[0]}/x",
    'mapfile -t A < /tmp/t-x/l; touch "${A[0]}"',
    'readarray A < /tmp/t-x/l; touch "${A[0]}"',
    "getopts a: D -a ~/.isomux; touch $D/x",
    "wait -p D; touch $D/x",
    // Every untracked name is unknown, not only the one the setter names.
    "read -d '' X <<< a; touch $D/x",
    "printf -v X %s a; touch $D/x",
    "coproc cat; touch $D/x",
    // The mv source is written too.
    'while read f; do mv "$f" /tmp/out/; done < /tmp/list',
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it.each([
    // The target is literal, or the name is only read.
    "read X; echo $X > /tmp/t-x/out",
    "read D; cat $D",
    'while read f; do cat "$f" >> /tmp/out/all; done < /tmp/list',
    // No setter on the line: an untracked name holds what the office gave.
    "touch $D/x",
  ])("allows %p", (command) => {
    expect(decide(command, { cwd: "/tmp" }).decision).toBe("allow");
  });
});

describe("an operator on a name the line never sets", () => {
  it.each([
    // bash: /home/<user>/.isomux/x.
    'touch "${USER/*/$HOME\\/.isom}ux/x"',
    "touch ${U%/*}/x",
    "touch ${U:0:3}/x",
    "touch ${U^^}/x",
    "touch ${U@P}/x",
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it.each(["mkdir -p ${TMPDIR:-/tmp}/foo", "cp a ${U:-/tmp/b}"])(
    "allows a default operator: %p",
    (command) => {
      expect(decide(command, { cwd: "/tmp" }).decision).toBe("allow");
    },
  );
});

describe("command output in a write target", () => {
  it.each([
    'touch "$(echo ~/.isomu""x)/x"',
    'touch "$(cat /tmp/p)"',
    "touch `cat /tmp/p`",
    "D=$(cat /tmp/p); touch $D/x",
    "x=$(mktemp); echo hi > $x",
    'echo hi > "$(git rev-parse --show-toplevel)/x"',
    "touch /tmp/t-x/log-$(date +%s)",
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it("denies a command that writes, with an unknown word", () => {
    expect(fixOf('cp "$(cat /tmp/p)" /tmp/t-x/out', { cwd: home })).toBe(
      'cp -- "$(cat /tmp/p)" /tmp/t-x/out',
    );
  });

  it.each([
    'echo "$(date)" > /tmp/t-x/log',
    'cat "$(mktemp)"',
    'cat "$(cat /tmp/p)" > /tmp/t-x/out',
    "D=$(mktemp); cat $D",
    // Arithmetic gives a number, not command output.
    "touch /tmp/t-x/$((1 + 2))",
  ])("allows %p", (command) => {
    expect(decide(command, { cwd: "/tmp" }).decision).toBe("allow");
  });
});

describe("an unknown word in a command that may write", () => {
  it.each([
    // One quoted word, but bash gives the command its text: a flag, an
    // operand or a script that names the write target.
    // bash: dd of=~/.isomux/x.
    'read X; dd if=/dev/zero "$X"',
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(unknownWord);
  });

  // cp takes `--` before the word (task fbfeac7f).
  it.each([
    // bash: cp -t ~/.isomux x.
    ['read T; cp "$T" ~/.isomux x', 'read T; cp -- "$T" ~/.isomux x'],
    // f can be --target-directory=~/.isomux.
    [
      'while read f; do cp "$f" /tmp/out/; done < /tmp/list',
      'while read f; do cp -- "$f" /tmp/out/; done < /tmp/list',
    ],
  ])("denies %p and shows %p", (command, fix) => {
    expect(reason(command)).toBe(reason('read u; curl -s "$u"'));
    expect(fixOf(command, { cwd: home })).toBe(fix);
  });

  it("denies an mv source, which is written too", () => {
    expect(reason('while read f; do mv "$f" /tmp/out/; done < /tmp/list')).toBe(
      nonLiteral,
    );
  });

  it("denies a sed script from an unknown word", () => {
    // bash: sed 'w ~/.isomux/x' /tmp/a. The hook refuses the script it
    // cannot check (task 21214cfa).
    expect(reason('read S; sed "$S" /tmp/a')).toBe(
      reason("sed '1e true' /tmp/a"),
    );
  });
});

// A command that writes can also read: a curl URL, a sed or awk input file,
// a find start path, dd's if=, truncate's -r, openssl's -in. One quoted
// unknown word there adds no write, so the line passes on its real write
// target (task eb3749cc). The word is read as the parse sees it, as an
// operand or an option's value. An operand whose first character comes from
// the value is read only where options have ended before it (after `--`,
// after awk's program text or first operand): elsewhere the value can be an
// option, such as curl -K- or sed -i (task 8a808f7d). The same word where
// the command writes, or where the command can write through it, fails
// closed.
describe("an unknown word a writer only reads", () => {
  const loop = (body: string) => `for f in $(ls /tmp/t-x); do ${body}; done`;
  const url = "localhost:4000/r";
  // Not the home folder: there the ./* that -O writes can be ~/.isomux.
  const at = { cwd: "/tmp" };

  // The enabling condition of every allowed row: f is unknown, so the same
  // word as a write target fails closed.
  const fUnknown = () =>
    expect(reason(loop(`touch "$f"`), at)).toBe(nonLiteral);

  it("allows the task's lines once options have ended", () => {
    const curlLine =
      'while read u; do curl -s -o /dev/null -w "%{http_code}" -- "$u"; done < /tmp/file';
    const sedLine =
      'f=$(ls dir/*.srt | head -1); [ -n "$f" ] && sed -n 1,200p -- "$f" | grep ...';
    // u and f are unknown there: the same word written to fails closed.
    expect(
      reason(
        'while read u; do curl -s -o "$u" localhost:4000/r; done < /tmp/file',
      ),
    ).toBe(nonLiteral);
    expect(reason('f=$(ls dir/*.srt | head -1); sed -i 1d "$f"')).toBe(
      nonLiteral,
    );
    expect(decide(curlLine).decision).toBe("allow");
    expect(decide(sedLine).decision).toBe("allow");
  });

  it.each([
    // curl: a URL operand after `--` or with a literal first character,
    // or a --url value, with no -O, -T or -K.
    loop(`curl -s -o /dev/null -- "$f"`),
    loop(`curl -o /tmp/t-x/out -- "$f"`),
    loop(`curl -s -o /tmp/t-x/out -- "$f"`),
    loop(`curl -o /tmp/t-x/out --url "$f"`),
    loop(`curl -o /tmp/t-x/out --url "x$f"`),
    loop(`curl --output-dir /tmp/t-x -o out -- "$f"`),
    loop(`curl -o /tmp/t-x/out -d "$f" -- "$f"`),
    loop(`curl -s -o /dev/null "localhost:4000/$f"`),
    // sed: an input file after `--` or with a literal first character,
    // not in place; the script writes a literal file.
    loop(`sed -n 1p -- "$f" > /tmp/t-x/out`),
    loop(`sed -n 'w /tmp/t-x/out' "./$f"`),
    loop(`sed -n -e 1p -- "$f" /tmp/t-x/in`),
    loop(`sed --expression=1p -- "$f"`),
    loop(`sed -E -n 's/a/b/w /tmp/t-x/out' -- "$f" "$f"`),
    // awk: an input file after the program text, after `--`, or after a
    // first operand; not in place.
    loop(`awk '{print > "/tmp/t-x/out"}' "$f"`),
    loop(`awk -F, -v n=1 '{print $n > "/tmp/t-x/out"}' "$f"`),
    loop(`awk -e '{print > "/tmp/t-x/out"}' -- "$f"`),
    loop(`awk -f /tmp/t-x/p.awk -e '{print > "/tmp/t-x/out"}' -- "$f"`),
    loop(
      `awk -f /tmp/t-x/p.awk -e '{print > "/tmp/t-x/out"}' /tmp/t-x/in "$f"`,
    ),
    loop(`x=/tmp/t-x/in; awk -e '{print > "/tmp/t-x/out"}' "$x" "$f"`),
    // find: a start path with a literal first character, with no -delete
    // and no -exec family.
    loop(`find "./$f" -name '*.srt'`),
    loop(`find -L "./$f" /tmp/t-x -type f -fprint /tmp/t-x/out`),
    loop(`find "/tmp/t-x/$f" -name '*.srt' -fprint /tmp/t-x/out`),
    // dd: the value of a key dd only reads.
    loop(`dd if="$f" of=/dev/null`),
    loop(`dd if="$f" of=/tmp/t-x/out bs=1k count="$f" skip="$f"`),
    // truncate: the size or the reference file.
    loop(`truncate -r "$f" /tmp/t-x/out`),
    loop(`truncate --reference="$f" /tmp/t-x/out`),
    loop(`truncate -s "$f" /tmp/t-x/out`),
    loop(`truncate --size "$f" /tmp/t-x/out`),
    // openssl: input files.
    loop(`openssl x509 -in "$f" -out /tmp/t-x/out`),
    loop(`openssl pkeyutl -sign -inkey "$f" -in /tmp/t-x/d -out /tmp/t-x/out`),
    loop(
      `openssl cms -verify -in /tmp/t-x/m -CAfile "$f" -untrusted "$f" -out /tmp/t-x/out`,
    ),
  ])("allows %p", (command) => {
    fUnknown();
    expect(decide(command, at).decision).toBe("allow");
  });

  it.each([
    // curl: each spelling of an output option with the word as its value.
    loop(`curl -o "$f" ${url}`),
    loop(`curl --output "$f" ${url}`),
    loop(`curl -o"$f" ${url}`),
    loop(`curl --output="$f" ${url}`),
    loop(`curl -so"$f" ${url}`),
    loop(`curl --output-dir "$f" -o out ${url}`),
    loop(`curl -D "$f" -o /dev/null ${url}`),
    // An upload writes a file: URL.
    loop(`curl -T /tmp/t-x/a "$f"`),
    loop(`curl --upload-file /tmp/t-x/a --url "$f"`),
    // sed in place, in each spelling and place of -i.
    loop(`sed -i 1d "$f"`),
    loop(`sed -i.bak 1d "$f"`),
    loop(`sed --in-place 1d "$f"`),
    loop(`sed --in-place=.bak 1d "$f"`),
    loop(`sed -ni 1p "$f"`),
    loop(`sed 1d -i "$f"`),
    loop(`sed -n 1p "$f" -i`),
    // awk in place.
    loop(`awk -i inplace 1 "$f"`),
    loop(`awk --include=inplace 1 "$f"`),
    // find: -delete removes the start path; an -exec family {} names a
    // file below it; -fprint writes its value.
    loop(`find "$f" -delete`),
    loop(`find "$f" -name x -exec rm {} \\;`),
    loop(`find "$f" -ok rm {} \\;`),
    loop(`find /tmp/t-x -fprint "$f"`),
    // dd: of=.
    loop(`dd if=/tmp/t-x/in of="$f"`),
    // truncate: the file it resizes.
    loop(`truncate -s 0 "$f"`),
    loop(`truncate -r /tmp/t-x/in "$f"`),
    // openssl: an output.
    loop(`openssl x509 -in /tmp/t-x/c -out "$f"`),
    // The source of a move is written too.
    loop(`mv "$f" /tmp/t-x/`),
  ])("denies %p", (command) => {
    expect(reason(command, at)).toBe(nonLiteral);
  });

  // The word itself is what the command may read as an option or a file
  // it writes.
  it.each([
    // -O and -J name the written file from the URL; -O anywhere.
    loop(`curl -O "$f"`),
    loop(`curl --remote-name "$f"`),
    loop(`curl -OJ "$f"`),
    loop(`curl -sO "$f"`),
    loop(`curl --remote-name-all "$f"`),
    loop(`curl -s "$f" -O`),
    loop(`curl -O ${url}/a "$f"`),
    // A config file the hook does not read can set remote-name-all.
    loop(`curl -K /tmp/t-x/cfg -o /dev/null "$f"`),
    loop(`curl --config /tmp/t-x/cfg -o /dev/null "$f"`),
    // sed: the file of its script.
    loop(`sed -f "$f" /tmp/t-x/in`),
    // find: an -exec family {} names a file below the start path.
    loop(`find "$f" -execdir cat {} +`),
    // dd: a bare word (it can be of=...) and a key dd does not have. An
    // unquoted value is in "an unknown word that passes once quoted".
    loop(`dd if=/tmp/t-x/in "$f"`),
    loop(`dd if=/tmp/t-x/in foo="$f" of=/tmp/t-x/out`),
    // perl -n opens its files with a 2-arg open: '>x' writes x.
    loop(`perl -ne print "$f"`),
  ])("denies %p", (command) => {
    expect(reason(command, at)).toBe(unknownWord);
  });

  // An operand whose first character comes from the value, before options
  // have ended: the value can be an option. bash: a line -K- from the same
  // output makes curl read a config that writes any file; a file named -i
  // makes sed edit its input in place; -iinplace does the same in awk after
  // -f or -e; -delete makes find delete the tree below the working folder
  // (task 8a808f7d; eb3749cc read these as operands).
  // curl and awk take `--` before the word: the refusal offers it where no
  // later word can be an option, and known text first where one can
  // (task 19bcd751). find keeps the refusal for any unknown word.
  it.each([
    // eb3749cc's curl line, as written.
    'while read u; do curl -s -o /dev/null -w "%{http_code}" "$u"; done < /tmp/file',
    // curl: before and between the options.
    loop(`curl -s -o /dev/null "$f"`),
    loop(`curl -o /tmp/t-x/out "$f"`),
    loop(`curl --output-dir /tmp/t-x -o out "$f"`),
    loop(`curl -o /tmp/t-x/out -d "$f" "$f"`),
    // An empty literal, a brace and command output still start with the
    // value.
    loop(`curl -s -o /dev/null ''"$f"`),
    loop(`curl -s -o /dev/null "\${f}x"`),
    loop(`curl -s -o /dev/null "$(cat /tmp/t-x/u)"`),
    // A -- that is an option's value ends nothing.
    loop(`curl -s -o /dev/null -H -- "$f"`),
    // awk: with -f or -e the first operand is in option position.
    loop(
      `awk -f /tmp/t-x/p.awk -e '{print > "/tmp/t-x/out"}' "$f" /tmp/t-x/in`,
    ),
    loop(`awk -e '{print > "/tmp/t-x/out"}' "$f"`),
    // A wrapper with literal words is read through.
    loop(`timeout 5 curl -s -o /dev/null "$f"`),
  ])("denies %p and offers --", (command) => {
    fUnknown();
    expect(fixed(command)).toBe(dashHint());
    expect(fixOf(command)).toBeDefined();
  });

  // curl takes the word as the value of --url, which is never an option
  // (task fbfeac7f).
  it.each([
    // curl: before an option.
    [
      loop(`curl -s "$f" -o /tmp/t-x/out`),
      loop(`curl -s --url "$f" -o /tmp/t-x/out`),
    ],
    [
      `curl -s localhost:4000/r | while read f; do curl -s "$f" -o /dev/null; done`,
      `curl -s localhost:4000/r | while read f; do curl -s --url "$f" -o /dev/null; done`,
    ],
    [
      `curl -s localhost:4000/r | while read i; do curl -s -X DELETE "$i" -o /dev/null; done`,
      `curl -s localhost:4000/r | while read i; do curl -s -X DELETE --url "$i" -o /dev/null; done`,
    ],
  ])("denies %p and shows the word as the value of --url", (command, fix) => {
    fUnknown();
    expect(fixOf(command)).toBe(fix);
  });

  // sed and cp take `--` too (task fbfeac7f). Each row: the line, and the
  // fixed line its refusal shows.
  it.each([
    // eb3749cc's sed line, as written.
    [
      'f=$(ls dir/*.srt | head -1); [ -n "$f" ] && sed -n 1,200p "$f" | grep ...',
      'f=$(ls dir/*.srt | head -1); [ -n "$f" ] && sed -n 1,200p -- "$f" | grep ...',
    ],
    // A -- that is an option's value ends nothing.
    [
      loop(`sed -n -e -- "$f" > /tmp/t-x/out`),
      loop(`sed -n -e -- -- "$f" > /tmp/t-x/out`),
    ],
    // sed: getopt reads options after operands too.
    [
      loop(`sed -n 1p "$f" > /tmp/t-x/out`),
      loop(`sed -n 1p -- "$f" > /tmp/t-x/out`),
    ],
    [
      loop(`sed -n 'w /tmp/t-x/out' "$f"`),
      loop(`sed -n 'w /tmp/t-x/out' -- "$f"`),
    ],
    [
      loop(`sed -n -e 1p "$f" /tmp/t-x/in`),
      loop(`sed -n -e 1p -- "$f" /tmp/t-x/in`),
    ],
    [
      loop(`sed -n 1p /tmp/t-x/in "$f" > /tmp/t-x/out`),
      loop(`sed -n 1p /tmp/t-x/in -- "$f" > /tmp/t-x/out`),
    ],
    // A wrapper with literal words is read through.
    [loop(`env sed -n 1p "$f"`), loop(`env sed -n 1p -- "$f"`)],
    // The source of a copy into a directory with no protected name below.
    [loop(`cp "$f" /tmp/t-x/`), loop(`cp -- "$f" /tmp/t-x/`)],
  ])("denies %p and shows %p", (command, fix) => {
    fUnknown();
    expect(fixed(command)).toBe(dashHint());
    expect(fixOf(command)).toBe(fix);
  });

  // A later word can be an option, so `--` would change the line.
  it.each([
    loop(`sed -E -n 's/a/b/w /tmp/t-x/out' "$f" "$f"`),
    // awk: a first operand that is a glob can match a file named
    // -iinplace.
    loop(`awk -e '{print > "/tmp/t-x/out"}' * "$f"`),
  ])("denies %p", (command) => {
    fUnknown();
    expect(decide(command, at).decision).toBe("deny");
    fixOf(command);
  });

  it.each([
    // awk: a known first operand that starts with - is an option.
    loop(`x=-f; awk -e '{print > "/tmp/t-x/out"}' "$x" "$f"`),
    // find: a start path is read as the expression when it starts with -.
    loop(`find "$f" -name '*.srt'`),
    loop(`find -L "$f" /tmp/t-x -type f -fprint /tmp/t-x/out`),
    loop(`find /tmp/t-x "$f" -fprint /tmp/t-x/out`),
  ])("denies %p", (command) => {
    fUnknown();
    expect(reason(command, at)).toBe(unknownWord);
  });

  it("denies a sed script from the word", () => {
    expect(reason(loop(`sed "$f" /tmp/t-x/in`), at)).toBe(
      reason("sed '1e true' /tmp/a"),
    );
  });

  // An earlier word that bash expands to a known option makes the unknown
  // word its value: bash runs curl -s -o <f> localhost:4000/r. The command
  // as written has no write.
  it.each([
    `read f; x=-o; curl -s $x "$f" ${url}`,
    `read f; x=--output; curl "$x" "$f" ${url}`,
    `read f; x=-O; curl -s $x "$f"`,
    `read f; x=-i; sed -n $x 1p "$f"`,
    `read f; x=inplace; awk -i $x 1 "$f"`,
    `read f; x=-out; openssl x509 -in /tmp/t-x/c $x "$f"`,
  ])("denies %p", (command) => {
    expect(reason(command, at)).toBe(unknownWord);
  });

  it("checks more word lists than it can follow by the command", () => {
    // Six names with two values each: 64 word lists, over the cap.
    const values = ["a", "b", "c", "d", "e", "g"]
      .map((name) => `[ -t 0 ] && ${name}=1 || ${name}=2;`)
      .join(" ");
    const words = "$a $b $c $d $e $g";
    // A writer whose write an expansion can make fails closed.
    expect(
      reason(`${values} read f; x=-o; curl -s ${words} $x "$f" ${url}`, at),
    ).toBe(unknownWord);
    // A command that writes nothing whatever its words passes.
    expect(decide(`${values} read f; echo ${words} "$f"`, at).decision).toBe(
      "allow",
    );
    expect(decide(`${values} echo ${words}`, at).decision).toBe("allow");
  });
});

// An unquoted value bash can split is refused: `read i` keeps inner
// spaces, so i='x -o /tmp/y' makes curl write /tmp/y. Where the same word in
// double quotes passes, the refusal says to quote it instead of to write a
// literal (task 8a808f7d).
const at = { cwd: "/tmp" };

// A denial without the paragraph that names the word and its command:
// the part that is the same for every word refused for one reason.
function fixed(command: string): string {
  const result = decide(command, at);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason
    .split("\n\n")
    .filter((part) => !part.includes("(in `"))
    .join("\n\n");
}

// The refusals that offer `--` before the word, and known text first
// (task 19bcd751).
const dashHint = () => fixed('read u; curl -s "$u"');
const leadHint = () => fixed('read i j; awk -f /tmp/t-x/p.awk "$i" "$j"');

// The lines of a refusal, without the echo of the command.
function refusalLines(command: string, context: PolicyContext = at): string {
  const result = decide(command, context);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason
    .split("\n")
    .filter((line) => !line.startsWith("Command:"))
    .join("\n");
}

// The fixed line a refusal shows, if any: the reason shows it, and the
// check allows it (task fbfeac7f).
function fixOf(command: string, context: PolicyContext = at) {
  const result = decide(command, context);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  if (result.fix !== undefined) {
    expect(result.reason).toContain(result.fix);
    expect(decide(result.fix, context).decision).toBe("allow");
  }
  return result.fix;
}

describe("an unknown word that passes once quoted", () => {
  const src = "curl -s localhost:4000/r";
  const read = (body: string) => `${src} | while read i; do ${body}; done`;
  const each = (body: string) => `for i in $(${src}); do ${body}; done`;

  const taskLine = read(
    `curl -s -X DELETE localhost:4000/api/agents/a/scheduled-messages/$i -H "Authorization: Bearer $ISOMUX_AGENT_TOKEN" -o /dev/null -w "%{http_code}\\n"`,
  );
  const quoteHint = () => fixed(taskLine);
  const unknownFixed = () => fixed("perl -ne print $(ls a)");

  it("refuses the task's line with its own advice", () => {
    expect(quoteHint()).not.toBe(unknownFixed());
  });

  // Each row: the line as refused, and the same line with the word quoted,
  // which passes.
  it.each([
    [
      taskLine,
      read(
        `curl -s -X DELETE "localhost:4000/api/agents/a/scheduled-messages/$i" -H "Authorization: Bearer $ISOMUX_AGENT_TOKEN" -o /dev/null -w "%{http_code}\\n"`,
      ),
    ],
    [
      taskLine,
      read(
        `curl -s -X DELETE localhost:4000/api/agents/a/scheduled-messages/"$i" -H "Authorization: Bearer $ISOMUX_AGENT_TOKEN" -o /dev/null -w "%{http_code}\\n"`,
      ),
    ],
    // Each method and each place of -o.
    [
      read(`curl -s -X DELETE -o /dev/null localhost:4000/r/$i`),
      read(`curl -s -X DELETE -o /dev/null "localhost:4000/r/$i"`),
    ],
    [
      read(`curl -s -X POST localhost:4000/r/$i -o /dev/null`),
      read(`curl -s -X POST "localhost:4000/r/$i" -o /dev/null`),
    ],
    [
      read(`curl -s --request DELETE localhost:4000/r/$i -o /tmp/t-x/out`),
      read(`curl -s --request DELETE "localhost:4000/r/$i" -o /tmp/t-x/out`),
    ],
    [
      read(`curl -s localhost:4000/r/$i -o /dev/null`),
      read(`curl -s localhost:4000/r/"$i" -o /dev/null`),
    ],
    // A value split from command output in a for list.
    [
      each(`curl -s -X DELETE localhost:4000/r/$i -o /dev/null`),
      each(`curl -s -X DELETE "localhost:4000/r/$i" -o /dev/null`),
    ],
    [each(`curl -o /dev/null 'h'$i`), each(`curl -o /dev/null 'h'"$i"`)],
    // Values curl and dd only read.
    [
      read(`curl -o /tmp/t-x/out -d $i localhost:4000/r`),
      read(`curl -o /tmp/t-x/out -d "$i" localhost:4000/r`),
    ],
    [read(`dd if=$i of=/tmp/t-x/out`), read(`dd if="$i" of=/tmp/t-x/out`)],
    // After `--`, and in the other readers.
    [read(`curl -s -o /dev/null -- $i`), read(`curl -s -o /dev/null -- "$i"`)],
    [
      read(`sed -n 1p ./$i > /tmp/t-x/out`),
      read(`sed -n 1p "./$i" > /tmp/t-x/out`),
    ],
    [
      read(`sed -n 1p -- $i > /tmp/t-x/out`),
      read(`sed -n 1p -- "$i" > /tmp/t-x/out`),
    ],
    [
      read(`awk '{print > "/tmp/t-x/out"}' $i`),
      read(`awk '{print > "/tmp/t-x/out"}' "$i"`),
    ],
    [
      read(`find ./$i -fprint /tmp/t-x/out`),
      read(`find "./$i" -fprint /tmp/t-x/out`),
    ],
  ])(
    "refuses %p, says to quote the word, and passes it quoted",
    (unquoted, quoted) => {
      expect(fixed(unquoted)).toBe(quoteHint());
      expect(decide(quoted, at).decision).toBe("allow");
      expect(fixOf(unquoted)).toBeDefined();
    },
  );

  // A word that needs quotes and `--` gets both (task fbfeac7f).
  it("refuses a sed input file that can split and shows it quoted after --", () => {
    const line = read(`sed -n 1p $i > /tmp/t-x/out`);
    expect(fixed(line)).toBe(dashHint());
    expect(fixOf(line)).toBe(read(`sed -n 1p -- "$i" > /tmp/t-x/out`));
  });

  // Words that stay refused when quoted keep the advice they had, and show
  // no fixed line.
  it.each([
    // The value can be an option, quoted or not. The word starts with a
    // known dash: an option as written, where `--` would change the line.
    read(`curl -s -o /dev/null -$i localhost:4000/r`),
    // A writer that is not offered `--` (task 19bcd751).
    read(`find $i -fprint /tmp/t-x/out`),
    'read i; openssl x509 "$i"',
    // A glob after the quotes gives any number of words.
    read(`curl -s -o /dev/null "localhost:4000/r/$i"*`),
    // The word is where the command writes or reads a config or script.
    read(`curl -s -o /dev/null -K $i localhost:4000/r`),
    read(`curl -s -w $i -o /tmp/t-x/out localhost:4000/r`),
    read(`sed -f ./$i /tmp/t-x/in`),
  ])("refuses %p with the advice for any unknown word", (command) => {
    expect(fixed(command)).toBe(unknownFixed());
    expect(fixed(command)).not.toBe(quoteHint());
    expect(fixOf(command)).toBeUndefined();
  });
});

// A command whose options can add a write is checked for unknown words
// even when it does not write as written: `read i; curl localhost/$i`
// with i='x -o /path' makes curl write /path, and so does a quoted word
// whose value starts with `-o` (task 19bcd751). Commands that cannot write
// through an option stay allowed. A wrapper is checked for its own words
// only: the command it runs is checked for the rest.
describe("an unknown word that can add a write option", () => {
  const quoteHint = () => fixed("read i; curl localhost:4000/x/$i");
  const unknownFixed = () => fixed("perl -ne print $(ls a)");

  it("has four refusals, one for each fix", () => {
    const hints = [quoteHint(), dashHint(), leadHint(), unknownFixed()];
    expect(new Set(hints).size).toBe(hints.length);
  });

  // Each row: a line refused only because bash can split the word, and the
  // same line with the word quoted, which passes.
  it.each([
    ["read i; curl localhost:4000/x/$i", 'read i; curl localhost:4000/x/"$i"'],
    [
      "for id in $(cat ids); do curl localhost:4000/x/$id; done",
      'for id in $(cat ids); do curl localhost:4000/x/"$id"; done',
    ],
    ["read i; awk '{print}' $i", `read i; awk '{print}' "$i"`],
    ["read i; openssl x509 -in $i", 'read i; openssl x509 -in "$i"'],
    // A wrapper's own option value: i='%e -o /x' makes time write /x.
    ["read i; time -f $i cat x", 'read i; time -f "$i" cat x'],
    ["read v; strace -e $v ls", 'read v; strace -e "$v" ls'],
    // A wrapper with literal words is read through.
    ["read i; sudo curl localhost/$i", 'read i; sudo curl localhost/"$i"'],
  ])(
    "refuses %p, says to quote the word, and passes it quoted",
    (line, quoted) => {
      expect(fixed(line)).toBe(quoteHint());
      expect(decide(quoted, at).decision).toBe("allow");
      expect(fixOf(line)).toBe(quoted);
    },
  );

  // Each row: a line refused because the word's value starts where curl or
  // awk reads options, the form the refusal offers, and the line with that
  // form, which passes.
  it.each([
    ['read u; curl -s "$u"', '-- "$u"', 'read u; curl -s -- "$u"'],
    ["read u; curl -s $u", '-- "$u"', 'read u; curl -s -- "$u"'],
    [
      'u=$(jq -r .url f); curl -s "$u"',
      '-- "$u"',
      'u=$(jq -r .url f); curl -s -- "$u"',
    ],
    ['read i; curl "$i"', '-- "$i"', 'read i; curl -- "$i"'],
    // A later word that is a URL is no option (task 8b962a45).
    [
      'read u; curl -s "$u" https://example.com',
      '-- "$u"',
      'read u; curl -s -- "$u" https://example.com',
    ],
    // A wrapper with literal words is read through.
    [
      'read i; nice -n 5 curl "$i"',
      '-- "$i"',
      'read i; nice -n 5 curl -- "$i"',
    ],
    [
      'read i; curl localhost:4000/r "$i"',
      '-- "$i"',
      'read i; curl localhost:4000/r -- "$i"',
    ],
    [
      "read i; curl -s -o /dev/null $i",
      '-- "$i"',
      'read i; curl -s -o /dev/null -- "$i"',
    ],
    // `--` is -H's value here; the word after it is still an option.
    [
      "read i; curl -s -o /dev/null -H -- $i",
      '-- "$i"',
      'read i; curl -s -o /dev/null -H -- -- "$i"',
    ],
    // awk -f with a program file the hook does not read: i=-iinplace makes
    // gawk edit /tmp/t-x/in in place.
    [
      "read i; awk -f /tmp/t-x/p.awk $i /tmp/t-x/in",
      '-- "$i"',
      'read i; awk -f /tmp/t-x/p.awk -- "$i" /tmp/t-x/in',
    ],
    [
      'read i; gawk -f /tmp/t-x/p.awk "$i" /tmp/t-x/in',
      '-- "$i"',
      'read i; gawk -f /tmp/t-x/p.awk -- "$i" /tmp/t-x/in',
    ],
    [
      `read i; awk -e '{print > "/tmp/t-x/out"}' $i /tmp/t-x/in`,
      '-- "$i"',
      `read i; awk -e '{print > "/tmp/t-x/out"}' -- "$i" /tmp/t-x/in`,
    ],
  ])("refuses %p, offers %p, and passes with it", (line, offered, withDash) => {
    expect(fixed(line)).toBe(dashHint());
    const result = decide(line, at);
    expect(result.decision === "deny" ? result.reason : "").toContain(offered);
    expect(decide(withDash, at).decision).toBe("allow");
    expect(fixOf(line)).toBe(withDash);
  });

  it("offers `--` for a word that starts with an empty quote", () => {
    expect(fixed("read i; curl -s -o /dev/null ''$i")).toBe(dashHint());
  });

  // Each row: a line where `--` would make a later option a URL or a file,
  // the line with known text before the word, which passes, and the fixed
  // line the refusal shows: curl takes the word as the value of --url
  // (task fbfeac7f).
  it.each([
    [
      'read u; curl -s "$u" -o /dev/null',
      'read u; curl -s "https://h/$u" -o /dev/null',
      'read u; curl -s --url "$u" -o /dev/null',
    ],
    [
      "read u; curl -s $u -o /dev/null",
      'read u; curl -s "https://h/$u" -o /dev/null',
      'read u; curl -s --url "$u" -o /dev/null',
    ],
    [
      'read u v; curl -s "$u" "$v"',
      'read u v; curl -s "https://h/$u" "https://h/$v"',
      undefined,
    ],
    [
      'read i j; awk -f /tmp/t-x/p.awk "$i" "$j"',
      'read i j; awk -f /tmp/t-x/p.awk ./"$i" ./"$j"',
      undefined,
    ],
  ])(
    "refuses %p, says to put known text first, and passes with it",
    (line, led, fix) => {
      expect(decide(led, at).decision).toBe("allow");
      const shown = fixOf(line);
      if (fix !== undefined) expect(shown).toBe(fix);
    },
  );

  it.each([
    // Commands that cannot write through an option.
    "read i; cat $i",
    "read i; ls $i",
    "read i; grep foo $i",
    "read i; echo $i",
    "read i; jq . $i",
    "read i; timeout 5 cat $i",
    // Values curl only sends.
    'read i; curl localhost:4000/r -H "$i"',
    'read i; curl -s -X POST localhost:4000/r -d "$i"',
    // The word is the wrapped command's: that command decides.
    'read i; env FOO=1 cat "$i"',
    'read i; xargs -n1 grep "$i"',
    "read i; xargs grep $i",
    'read i; time -p cat "$i"',
    "read i; strace cat $i",
    // A quoted value of a wrapper's own option cannot be an option.
    'read v; env FOO="$v" ls',
    'read v; env -u "$v" cat x',
    'read d; env -C "$d" ls',
    'read n; xargs -n "$n" cat',
    'read f; time -f "$f" ls',
    'read f; strace -e "$f" ls',
    // A wrapper with literal words is read through: curl reads the URL.
    'read i; timeout 5 curl -s "https://h/$i"',
    'read i; time -f "%e" curl -s "https://h/$i"',
    'read i; strace -f curl -s "https://h/$i"',
    // A quoted value the wrapper takes for certain as its option's value,
    // or as env's NAME=VALUE, cannot move the command.
    'read u i; sudo -u "$u" curl -s "https://h/$i"',
    'read v i; env TOKEN="$v" curl -s "https://h/$i"',
    // An assignment before the command is never an option, quoted or not.
    'read v; TOKEN="$v" curl -s "https://h/x"',
    'read v i; TOKEN="$v" curl -s "https://h/$i"',
    'read v; X="$v" cp a b',
    // A later word is the command's first word or one more assignment.
    'read v; X="$v" Y=$v curl -s "https://h/$v"',
    'read v; X="$v" bash x.sh $(ls a)',
  ])("allows %p", (command) => {
    expect(decide(command, at).decision).toBe("allow");
  });

  it.each([
    // t='5 tee /x' makes the command tee.
    'read t i; timeout $t curl -s "https://h/$i"',
    // timeout's duration is an operand, not an option's value: t=-k makes
    // timeout read curl as the kill delay.
    'read t i; timeout "$t" curl -s "https://h/$i"',
  ])("refuses %p, whose wrapper word can move the command", (command) => {
    expect(decide(command, at).decision).toBe("deny");
  });
});

// curl takes a quoted word after a data option as that option's value,
// whatever its text, so an unknown value there adds no write; the -o target
// is still checked (task 4226708c). f comes from command output: unknown.
describe("an unknown value curl sends as data", () => {
  const loop = (body: string) => `for f in $(ls /tmp/t-x); do ${body}; done`;
  const url = "localhost:4000/r";

  it.each([
    "-d",
    "--data",
    "--data-ascii",
    "--data-binary",
    "--data-raw",
    "--data-urlencode",
    "--json",
    "-H",
    "--header",
    "--proxy-header",
    "-F",
    "--form",
    "--form-string",
    "--url-query",
  ])("allows an unknown value of %p next to -o", (option) => {
    // The enabling condition: f is unknown, so the same word as the -o
    // target fails closed.
    expect(reason(loop(`curl -s -o /dev/null -o "x$f" ${url}`))).toBe(
      nonLiteral,
    );
    expect(
      decide(loop(`curl -s -o /dev/null ${option} "x$f" ${url}`)).decision,
    ).toBe("allow");
  });

  it.each([
    // The task's line.
    loop(
      `curl -s -o /dev/null -X POST localhost:4000/api/agents/a/read-file -H 'Content-Type: application/json' -d "{\\"path\\":\\"/tmp/t-x/$f\\"}"`,
    ),
    loop(`curl -s -o /tmp/t-x/out -H "X: $f" ${url}`),
    // The value attached to its option.
    loop(`curl -o /tmp/t-x/out --data="$f" ${url}`),
    loop(`curl -o /tmp/t-x/out -sd"$f" ${url}`),
    // An earlier unknown data value does not move the parse.
    loop(`curl -H "X: $f" -d "$f" -o /tmp/t-x/out ${url}`),
    // Quoted command output is one word too.
    `curl -o /tmp/t-x/out -d "$(cat /tmp/t-x/p)" ${url}`,
    // A URL whose first character is literal and not - is never an
    // option.
    loop(`curl -o /tmp/t-x/out "localhost:4000/$f"`),
    // Earlier sent values and URLs that hold a name the office gives the
    // shell: one word each, whatever the value.
    loop(
      `curl -s -o /dev/null -H "Authorization: Bearer $ISOMUX_AGENT_TOKEN" -d "$f" ${url}`,
    ),
    loop(
      `curl -s -o /dev/null "localhost:4000/api/agents/$ISOMUX_AGENT_ID/read-file" -d "$f"`,
    ),
  ])("allows %p", (command) => {
    expect(decide(command).decision).toBe("allow");
  });

  it.each([
    // An unquoted glob after the quotes: any number of words.
    loop(`curl -o /tmp/t-x/out -d "$f"* ${url}`),
    // "$@" and "${a[@]}" give any number of words.
    `curl -o /tmp/t-x/out -d "$@" ${url}`,
    `read -a a; curl -o /tmp/t-x/out -d "\${a[@]}" ${url}`,
    // Options whose value can name a written file.
    loop(`curl -o /tmp/t-x/out -w "$f" ${url}`),
    loop(`curl -o /tmp/t-x/out -K "$f" ${url}`),
    loop(`curl -o /tmp/t-x/out --variable "$f" ${url}`),
    loop(`curl -o /tmp/t-x/out --expand-data "$f" ${url}`),
    // A URL operand that is an option as written: a leading -. An
    // unquoted value that can split is in "an unknown word that passes
    // once quoted".
    loop(`curl -o /tmp/t-x/out "-$f"`),
    // The unknown text is in the option, not its value.
    loop(`curl -o /tmp/t-x/out "--$f=x" ${url}`),
    loop(`curl -o /tmp/t-x/out "-s\${f}d" x ${url}`),
    // --hea reads as --header and as --head, which takes no value.
    loop(`curl -o /tmp/t-x/out --hea "$f" ${url}`),
    // An earlier word that bash expands can take the -d, so f is read as
    // an option: bash runs curl -o /tmp/t-x/out -H -d <f>.
    loop(`x=-H; curl -o /tmp/t-x/out $x -d "$f" ${url}`),
    loop(`x=-H; curl -o /tmp/t-x/out "$x" -d "$f" ${url}`),
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(unknownWord);
  });

  // A wrapper with literal words is read through, as the line without it
  // (task 19bcd751).
  it.each([
    loop(`env curl -o /tmp/t-x/out -d "$f" ${url}`),
    loop(`timeout 5 curl -o /tmp/t-x/out -d "$f" ${url}`),
  ])("allows %p", (command) => {
    expect(reason(loop(`curl -s -o "$f" ${url}`))).toBe(nonLiteral);
    expect(decide(command).decision).toBe("allow");
  });

  it.each([
    // The -o target itself.
    loop(`curl -s -o "$f" ${url}`),
    loop(`curl -s -d x -o "/tmp/$f" ${url}`),
    loop(`curl -od"$f" ${url}`),
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });
});

describe("a command named by an unknown value", () => {
  it.each([
    // Its words can be write targets: each one is checked as one.
    "$(echo touch) ~/.isomux/x",
    "C=$(echo touch); $C ~/.isomux/x",
    'read C; "$C" ~/.isomux/x',
    "bash -c '\"$0\" ~/.isomux/x' touch",
    'read C; $C "$D"',
  ])("denies %p", (command) => {
    expect([stateRoot, nonLiteral]).toContain(reason(command));
  });

  it.each([
    'eval "$CMD"',
    'eval "$(fnm env)"',
    '"$(git rev-parse --show-toplevel)/s.sh" --x',
    "$(which python) /tmp/t-x/s.py",
  ])("allows %p, whose words name nothing protected", (command) => {
    expect(decide(command, { cwd: "/tmp" }).decision).toBe("allow");
  });
});

// bash expands the word after :- - := = :+ + and gives it as the value
// (task 8df2ed7f). A word the hook can resolve is followed as a path; one
// that holds command output, a reference, a quote or a ~ the hook does not
// expand is unknown, as a plain $( ) target is.
describe("a default or alternative word in a write target", () => {
  const forms = [":-", "-", ":=", "=", ":+", "+"];
  const outputs = ["$(cat /tmp/p)", "`cat /tmp/p`"];
  it.each(
    forms.flatMap((form) =>
      outputs.flatMap((output) => [
        `echo x > \${a${form}${output}}`,
        `echo x > \${a${form}${output}}/foo`,
      ]),
    ),
  )("denies command output in %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it.each([
    // Plain `> $1` and `> $b` are unknown too.
    "echo x > ${a:-$1}",
    "b=$(cat /tmp/p); echo x > ${a:-$b}",
    "echo x > ${a:-${b:-$(cat /tmp/p)}}",
    "echo x > ${a:-a$(cat /tmp/p)}",
    // A name the line sets: its value and the word both count.
    "a=/tmp/t-x; echo x > ${a:-$(cat /tmp/p)}",
    "a=/tmp/t-x; echo x > ${a:+$(cat /tmp/p)}/foo",
    // An assignment keeps the unknown value.
    "b=${a:-$(cat /tmp/p)}; echo x > $b",
    "b=${a:+$(cat /tmp/p)}; touch $b/x",
  ])("denies an unknown word: %p", (command) => {
    expect(reason(command)).toBe(nonLiteral);
  });

  it.each([
    // bash expands a ~ in the word also mid-word, and ~user ~+ ~-, which
    // the hook does not resolve. a is empty, so bash uses the word.
    // bash: the state root.
    [`echo x > \${a:-~+}/${basename(STATE_ROOT)}/x`, dirname(STATE_ROOT)],
    // bash: <home>/.isomux/x.
    [`a=; echo x > \${a:-~${userInfo().username}}/.isomux/x`, "/tmp"],
    ["a=; echo x > /${a:-~}/.isomux/x", "/tmp"],
    // bash: the directory before the last cd, which the hook does not know.
    ["echo x > ${a:-~-}/x", home],
  ])("denies a ~ the hook does not expand: %p", (command, cwd) => {
    expect(reason(command, { cwd })).toBe(nonLiteral);
  });

  it.each([
    // The word is followed: a ~ at the start of the target, a glob, a
    // path, also when the line sets the name.
    "echo x > ${a:-~/.isomux}/x",
    "echo x > ${a:-~/.isom*}/x",
    `echo x > \${a:-${STATE_ROOT}}/x`,
    "a=/tmp/t-x; echo x > ${a:+~/.isomux/x}",
    `a=/tmp/t-x; echo x > \${a:+${STATE_ROOT}/x}`,
    "a=/tmp/t-x; b=${a:+~/.isomux}; echo x > $b/x",
    `a=/tmp/t-x; b=\${a:+${STATE_ROOT}}; echo x > $b/x`,
    // The other value: N under - and =, nothing under +.
    `a=${STATE_ROOT}; echo x > \${a:-/tmp/t-x}/x`,
    `a=${STATE_ROOT}; echo x > \${a=/tmp/t-x}/x`,
    `echo x > \${a:+/tmp/t-x}${STATE_ROOT}/x`,
    // A name Isomux sets to a state path stays one under each operator.
    "echo x > ${ISOMUX_HOME:+/tmp/t-x}/x",
  ])("denies a word that names office state: %p", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  it.each([
    "echo x > ${a:-/tmp/t-x/y}",
    "echo x > ${a:+/tmp/t-x}/foo",
    "echo x > ${a:?msg}/foo",
    "echo x > ${a-}/tmp/t-x/y",
    "a=/tmp/t-x; echo x > ${a:-/tmp/t-y}/z",
    "b=${a:-/tmp/t-x}; echo x > $b/y",
  ])("allows a word the hook resolves: %p", (command) => {
    expect(decide(command, { cwd: "/tmp" }).decision).toBe("allow");
  });

  it.each(["cat ${a:-.env}", "cat ${a:+.env}", "a=/tmp; cat ${a:-.env}"])(
    "reads the word as a file: %p",
    (command) => {
      expect(reason(command, { cwd: "/tmp" })).toBe(
        reason("cat .env", { cwd: "/tmp" }),
      );
    },
  );
});

// One rule for a command that can write through its words: a word the hook
// cannot read (a variable, command output, a glob) is refused unless the
// command cannot read it as an option, and the refusal shows the line
// rewritten so that the check allows it (task fbfeac7f; fe8df601, abc8ea04).
// A glob can match a file named -i or -e1w.bashrc.
describe("a refusal's fixed line", () => {
  const root = STATE_ROOT;

  // Each row: the line, the word the refusal names as written, the fixed
  // line, and the working folder.
  it.each([
    // fe8df601's lines: a glob in the home folder.
    ["sed -e s/a/b/ *", "*", "sed -e s/a/b/ -- *", home],
    [
      `awk -e '{print > "/tmp/x"}' *`,
      "*",
      `awk -e '{print > "/tmp/x"}' -- *`,
      home,
    ],
    [
      'for f in *; do sed -e s/a/b/ "$f"; done',
      '"$f"',
      'for f in *; do sed -e s/a/b/ -- "$f"; done',
      home,
    ],
    // getopt reads options after operands too.
    ["sed -e s/a/b/ x *", "*", "sed -e s/a/b/ x -- *", home],
    // The glob is the in-place file: a file named -e1w.bashrc makes the
    // script an input file.
    ["sed -i s/a/b/ *", "*", "sed -i s/a/b/ -- *", "/tmp"],
    // Each glob form.
    ["sed -e s/a/b/ ?x", "?x", "sed -e s/a/b/ -- ?x", home],
    ["sed -e s/a/b/ [-]x", "[-]x", "sed -e s/a/b/ -- [-]x", home],
    ["sed -e s/a/b/ {*,x}", "{*,x}", "sed -e s/a/b/ -- {*,x}", home],
    [
      "shopt -s extglob\nsed -e s/a/b/ @(x)",
      "@(x)",
      "shopt -s extglob\nsed -e s/a/b/ -- @(x)",
      home,
    ],
    [
      "shopt -s extglob\nsed -e s/a/b/ +(x)",
      "+(x)",
      "shopt -s extglob\nsed -e s/a/b/ -- +(x)",
      home,
    ],
    [
      "shopt -s extglob\nsed -e s/a/b/ !(x)",
      "!(x)",
      "shopt -s extglob\nsed -e s/a/b/ -- !(x)",
      home,
    ],
    // A writer with no output option: a file named -r makes rm recursive.
    ["rm *.log", "*.log", "rm -- *.log", home],
    ["chmod +x *.sh", "*.sh", "chmod +x -- *.sh", home],
    ["chmod -x *.sh", "*.sh", "chmod -x -- *.sh", home],
    ["cp * /tmp/t-x/", "*", "cp -- * /tmp/t-x/", "/tmp"],
    // No `--`: known text first.
    ["find * -name x", "*", "find ./* -name x", home],
    // An option's value: the first match is the value, a later one can
    // be -i. `--` there would be the value; the program gets the pattern.
    ["sed -f * x", "*", "sed -f '*' x", home],
    ["find . -name *.ts", "*.ts", "find . -name '*.ts'", home],
    [
      "rsync -a --exclude *.o src/ /tmp/x",
      "*.o",
      "rsync -a --exclude '*.o' src/ /tmp/x",
      home,
    ],
    // A glob after an empty quote, a known value that is a glob, and a
    // value an array takes from one.
    ["sed -e s/a/b/ ''*", "''*", "sed -e s/a/b/ -- ''*", home],
    ['sed -e s/a/b/ ""*', '""*', 'sed -e s/a/b/ -- ""*', home],
    ["p='*'; sed -e s/a/b/ $p", "$p", "p='*'; sed -e s/a/b/ -- $p", home],
    [
      'a=(*); sed -e s/a/b/ "${a[0]}"',
      '"${a[0]}"',
      'a=(*); sed -e s/a/b/ -- "${a[0]}"',
      home,
    ],
    // Values the hook does not know.
    ['read f; cp "$f" /tmp/x', '"$f"', 'read f; cp -- "$f" /tmp/x', "/tmp"],
    ['read f; sed s/a/b/ "$f"', '"$f"', 'read f; sed s/a/b/ -- "$f"', "/tmp"],
    [
      'read u; curl -s "$u" -o /tmp/out',
      '"$u"',
      'read u; curl -s --url "$u" -o /tmp/out',
      "/tmp",
    ],
    // abc8ea04's lines: sort and wget read options. The word needs quotes
    // and --.
    ["read i; sort $i", "$i", 'read i; sort -- "$i"', "/tmp"],
    ['read i; wget "$i"', '"$i"', 'read i; wget -- "$i"', "/tmp"],
    ['read i; shuf "$i"', '"$i"', 'read i; shuf -- "$i"', "/tmp"],
    // The other copy commands.
    [
      'read f; rsync -a "$f" /tmp/x',
      '"$f"',
      'read f; rsync -a -- "$f" /tmp/x',
      "/tmp",
    ],
    ['read f; scp "$f" /tmp/x', '"$f"', 'read f; scp -- "$f" /tmp/x', "/tmp"],
    [
      'read f; install "$f" /tmp/x',
      '"$f"',
      'read f; install -- "$f" /tmp/x',
      "/tmp",
    ],
    // Two words in two commands: each is fixed.
    [
      'read a b; cp "$a" /tmp/x && cp "$b" /tmp/y',
      '"$a"',
      'read a b; cp -- "$a" /tmp/x && cp -- "$b" /tmp/y',
      "/tmp",
    ],
    [
      "read a b; curl -s localhost/$a localhost/$b",
      "localhost/$a",
      'read a b; curl -s localhost/"$a" localhost/"$b"',
      "/tmp",
    ],
    // The word on a later line, and after a line continuation.
    ['read f\ncp "$f" /tmp/x', '"$f"', 'read f\ncp -- "$f" /tmp/x', "/tmp"],
    [
      'read f; cp \\\n"$f" /tmp/x',
      '"$f"',
      'read f; cp \\\n-- "$f" /tmp/x',
      "/tmp",
    ],
  ])("refuses %p, names %p and shows %p", (line, word, fix, cwd) => {
    const result = decide(line, { cwd });
    expect(result.decision).toBe("deny");
    expect(result.decision === "deny" ? result.reason : "").toContain(word);
    expect(fixOf(line, { cwd })).toBe(fix);
  });

  it.each([
    'read f; cp -- "$f" /tmp/x',
    'read f; cp ./"$f" /tmp/x',
    'read f; sort -o /tmp/x -- "$f"',
    'read f; sort -k 2 -t , -- "$f"',
    'read f; shuf -n 1 -- "$f"',
    'read u; wget -O /tmp/x -- "$u"',
    'read u; curl -s --url "$u" -o /tmp/out',
    "sed -e s/a/b/ ./*",
    "sed -e s/a/b/ -- *",
    "sed -e s/a/b/ x*",
    "sed -i s/a/b/ -- *.md",
    "rm -- *.log",
    'for f in ./*; do sed -e s/a/b/ "$f"; done',
    // Commands that cannot write through an option.
    "read f; cat $f",
    "grep x *",
    "ls *",
  ])("allows %p", (command) => {
    expect(decide(command, { cwd: "/tmp" }).decision).toBe("allow");
  });

  // An unknown copy source names the file written in a directory: the name
  // can be .isomux. Each row is refused with no line; its twin into
  // /tmp/x passes.
  it.each([
    'read f; cp -- "$f" ~',
    'read f; cp -r -- "$f" ~',
    'read f; cp -t ~ -- "$f"',
    'read f; rsync -a -- "$f" ~',
    'read f; scp -- "$f" ~',
  ])("refuses %p with no fixed line", (command) => {
    expect(decide(command.replace("~", "/tmp/x"), at).decision).toBe("allow");
    expect(fixOf(command, at)).toBeUndefined();
    // The refusal names the word whose name it does not know.
    expect(refusalLines(command, at)).toContain('"$f"');
  });

  // A recursive copy of a source whose name the hook does not know writes
  // a tree below that name: two folders above office state, it reaches it.
  it("denies a recursive copy of an unknown source", () => {
    const line = `read f; cp -- "$f" ${dirname(dirname(STATE_ROOT))}`;
    expect(decide(line, at).decision).toBe("allow");
    expect(reason(line.replace("cp", "cp -r"), at)).toBe(nonLiteral);
  });

  // A tree copy of a folder's contents writes every name below the
  // destination.
  it.each([
    "rsync -a /tmp/t-x/d/ ~/",
    "cp -r /tmp/t-x/d/. ~/",
    "cp -a /tmp/t-x/d/. ~",
  ])("denies %p", (command) => {
    expect(decide(command.replace(/~\/?$/, "/tmp/x/"), at).decision).toBe(
      "allow",
    );
    expect(reason(command, at)).toBe(nonLiteral);
  });

  // When no rewrite of the line passes, the refusal names the word or the
  // target that stops it.
  it.each([
    ['read f; cp "$f" ~', '"$f"'],
    ['read a b; cp "$a" /tmp/x && perl -ne print "$b"', '"$b"'],
  ])("refuses %p and names %p", (command, word) => {
    expect(fixOf(command, at)).toBeUndefined();
    expect(refusalLines(command, at)).toContain(word);
  });

  it.each([
    // perl opens a file name with a 2-arg open: 'cmd|' runs cmd, also
    // after --.
    ['read f; perl -pe 1 -- "$f"', "perl -pe 1 -- /tmp/t-x/in"],
    // mv removes its source.
    ['read f; mv -- "$f" /tmp/x', "mv -- /tmp/t-x/in /tmp/x"],
  ])("refuses %p with no fixed line", (command, literal) => {
    expect(decide(literal, at).decision).toBe("allow");
    expect(fixOf(command)).toBeUndefined();
  });

  // A word in a payload: the fixed line of the payload goes back into its
  // word (task 00dfd2b1), and the check allows it (fixOf).
  it("refuses a payload word that can be an option with the outer fixed line", () => {
    expect(fixOf("bash -c 'read f; cp \"$f\" /tmp/x'")).toBe(
      "bash -c 'read f; cp -- \"$f\" /tmp/x'",
    );
  });

  // abc8ea04: sort, shuf and wget write through options, as their literal
  // twins do.
  it.each([
    "sort -o ~/.isomux/x a",
    `sort -o${root}/x a`,
    `sort --output=${root}/x a`,
    `sort --output ${root}/x a`,
    "shuf -o ~/.isomux/x a",
    `shuf --output=${root}/x a`,
    // Temporary files go in the -T folder.
    "sort -T ~/.isomux a",
    `sort --temporary-directory=${root} a`,
    "wget -O ~/.isomux/x u",
    `wget --output-document=${root}/x u`,
    `wget -qO${root}/x u`,
    "wget -o ~/.isomux/log u",
    `wget --output-file=${root}/log u`,
    "wget -a ~/.isomux/log u",
    `wget --append-output=${root}/log u`,
    // Without -O, wget saves in the -P folder or the working folder.
    "wget -P ~/.isomux u",
    `wget --directory-prefix=${root} u`,
    "cd ~/.isomux && wget u",
    "wget --save-cookies ~/.isomux/c u",
    `wget --hsts-file=${root}/h u`,
    `wget --warc-file=${root}/w u`,
    `wget --warc-tempdir=${root} u`,
    `wget --rejected-log=${root}/r u`,
  ])("denies %p", (command) => {
    expect(reason(command)).toBe(stateRoot);
  });

  // wget saves a URL under its last path segment, as curl -O does.
  it.each([
    "wget https://example.com/file.tar.gz",
    "wget -q https://example.com/",
    "wget -c https://example.com/a/b.zip https://example.com/c",
  ])("allows %p in the home folder", (command) => {
    expect(decide("curl -O https://example.com/file.tar.gz").decision).toBe(
      "allow",
    );
    expect(decide(command).decision).toBe("allow");
  });

  it.each([
    'read u; wget -- "$u"',
    "wget --content-disposition https://example.com/f",
    "wget --trust-server-names https://example.com/f",
    "wget -i /tmp/t-x/urls",
    "wget -r https://example.com/",
  ])("denies %p in the home folder", (command) => {
    expect(decide(command, { cwd: "/tmp/t-x" }).decision).toBe("allow");
    expect(decide(command).decision).toBe("deny");
  });

  // rsync runs its -e and --rsync-path values as commands.
  it.each([
    "rsync -e 'touch ~/.isomux/x' h:x /tmp/x",
    "rsync --rsh='touch ~/.isomux/x' h:x /tmp/x",
    "rsync --rsync-path 'touch ~/.isomux/x' h:x /tmp/x",
  ])("denies %p", (command) => {
    expect(decide("rsync -e 'ssh -p 2222' h:x /tmp/x", at).decision).toBe(
      "allow",
    );
    expect(reason(command, at)).toBe(stateRoot);
  });

  it("denies wget run in office state", () => {
    expect(reason("wget u", { cwd: root })).toBe(stateRoot);
    // stdout is no file.
    expect(decide("wget -qO- u", { cwd: root }).decision).toBe("allow");
    expect(decide("wget -O - u", { cwd: root }).decision).toBe("allow");
  });

  // Options that run a program, or set a write in a way the hook does not
  // read. Each twin without the option passes.
  it.each([
    "wget -e robots=off -O /tmp/x u",
    "wget --execute=robots=off -O /tmp/x u",
    "wget --config=/tmp/t-x/rc -O /tmp/x u",
    "wget --use-askpass=/bin/true -O /tmp/x u",
    "sort --compress-program=gzip -o /tmp/x a",
  ])("denies %p", (command) => {
    expect(decide("wget -O /tmp/x u", at).decision).toBe("allow");
    expect(decide("sort -o /tmp/x a", at).decision).toBe("allow");
    expect(decide(command, at).decision).toBe("deny");
  });
});
