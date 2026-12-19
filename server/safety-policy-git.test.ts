// Command lines git runs from a value (task 4261846f): a config value git
// gets on the line (-c, --config-env, clone -c, GIT_CONFIG_KEY_n,
// GIT_CONFIG_PARAMETERS), a variable git reads as a command (GIT_PAGER,
// GIT_SSH_COMMAND and the rest), and an argument of a git subcommand that
// runs a command (rebase -x, submodule foreach, bisect run and the rest).
// Each value is checked as the line it runs; a value of such a key the
// check cannot read is refused. Git 2.43 ran each payload in a probe with a
// marker file. These commands are classified only; none of them execute.

import { describe, expect, it } from "bun:test";
import { homedir } from "os";
import { evaluateProposedAction } from "./safety-policy.ts";

const home = homedir();

function decide(command: string) {
  return evaluateProposedAction({ kind: "shell", command }, { cwd: home });
}

// The reason paragraph of a denial, without the echoed command or target.
function reason(command: string): string {
  const result = decide(command);
  if (result.decision !== "deny") throw new Error(`not denied: ${command}`);
  return result.reason.split("\n\n")[1];
}

// The reasons the payload itself gets when it is the whole command.
const PROTECTED = () => reason("rm -rf ~/.isomux");
const DESTRUCTIVE = () => reason("git reset --hard");
const SECRET = () => reason("cat .env");
// The reason of a value bash runs that the check cannot read (a prompt
// value): a git refusal gives its own reason, which names the fix.
const UNREAD = () => reason("PS4=$(cat f); set -x; true");

const DEL = "rm -rf ~/.isomux";

type Row = [string, () => string, string];

// [command, the reason its payload gets, a twin with a harmless payload]
function check(rows: Row[]) {
  it.each(rows)("denies %p", (command, expected) =>
    expect(reason(command)).toBe(expected()),
  );
  it.each(rows.map(([, , twin]) => twin))("allows the twin %p", (twin) =>
    expect(decide(twin).decision).toBe("allow"),
  );
}

describe("a config value git runs is checked as the line it runs", () => {
  check([
    [
      `git -c core.pager='${DEL}' log`,
      PROTECTED,
      `git -c core.pager='less' log`,
    ],
    // Section and key are case-insensitive in git.
    [`git -c CORE.PAGER='${DEL}' log`, PROTECTED, `git -c CORE.PAGER=less log`],
    [`git -c Core.Pager='${DEL}' log`, PROTECTED, `git -c Core.Pager=less log`],
    [
      `git -c core.pager='git reset --hard' log`,
      DESTRUCTIVE,
      `git -c core.pager='git status' log`,
    ],
    [
      `git -c core.pager='cat .env' log`,
      SECRET,
      `git -c core.pager='cat x.txt' log`,
    ],
    [
      `git -c core.editor='${DEL}' commit`,
      PROTECTED,
      `git -c core.editor=vim commit`,
    ],
    [
      `git -c core.sshCommand='${DEL}' fetch`,
      PROTECTED,
      `git -c core.sshCommand='ssh -o BatchMode=yes' fetch`,
    ],
    [
      `git -c core.fsmonitor='${DEL}' status`,
      PROTECTED,
      `git -c core.fsmonitor=false status`,
    ],
    [
      `git -c core.askPass='${DEL}' push`,
      PROTECTED,
      `git -c core.askPass=true push`,
    ],
    [
      `git -c core.gitProxy='${DEL}' fetch`,
      PROTECTED,
      `git -c core.gitProxy=nc fetch`,
    ],
    [
      `git -c core.alternateRefsCommand='${DEL}' push`,
      PROTECTED,
      `git -c core.alternateRefsCommand=true push`,
    ],
    [`git -c pager.log='${DEL}' log`, PROTECTED, `git -c pager.log=false log`],
    [
      `git -c sequence.editor='${DEL}' rebase -i HEAD~2`,
      PROTECTED,
      `git -c sequence.editor=true rebase -i HEAD~2`,
    ],
    [
      `git -c diff.external='${DEL}' diff`,
      PROTECTED,
      `git -c diff.external=difft diff`,
    ],
    [
      `git -c diff.x.command='${DEL}' diff`,
      PROTECTED,
      `git -c diff.x.command=difft diff`,
    ],
    [
      `git -c diff.x.textconv='${DEL}' diff`,
      PROTECTED,
      `git -c diff.x.textconv=cat diff`,
    ],
    [
      `git -c filter.x.clean='${DEL}' add x.txt`,
      PROTECTED,
      `git -c filter.x.clean=cat add x.txt`,
    ],
    [
      `git -c filter.x.smudge='${DEL}' checkout main`,
      PROTECTED,
      `git -c filter.x.smudge=cat checkout main`,
    ],
    [
      `git -c filter.x.process='${DEL}' checkout main`,
      PROTECTED,
      `git -c filter.x.process=cat checkout main`,
    ],
    [
      `git -c merge.x.driver='${DEL}' merge b`,
      PROTECTED,
      `git -c merge.x.driver=true merge b`,
    ],
    [
      `git -c mergetool.x.cmd='${DEL}' mergetool`,
      PROTECTED,
      `git -c mergetool.x.cmd=true mergetool`,
    ],
    [
      `git -c mergetool.x.path='${DEL}' mergetool`,
      PROTECTED,
      `git -c mergetool.x.path=/usr/bin/meld mergetool`,
    ],
    [
      `git -c difftool.x.cmd='${DEL}' difftool`,
      PROTECTED,
      `git -c difftool.x.cmd=true difftool`,
    ],
    [
      `git -c difftool.x.path='${DEL}' difftool`,
      PROTECTED,
      `git -c difftool.x.path=/usr/bin/meld difftool`,
    ],
    [
      `git -c gpg.program='${DEL}' log`,
      PROTECTED,
      `git -c gpg.program=gpg2 log`,
    ],
    [
      `git -c gpg.ssh.program='${DEL}' log`,
      PROTECTED,
      `git -c gpg.ssh.program=ssh-keygen log`,
    ],
    [
      `git -c gpg.ssh.defaultKeyCommand='${DEL}' commit -S -m m`,
      PROTECTED,
      `git -c gpg.ssh.defaultKeyCommand='ssh-add -L' commit -S -m m`,
    ],
    [
      `git -c credential.helper='!${DEL}' push`,
      PROTECTED,
      `git -c credential.helper='!echo hi' push`,
    ],
    [
      `git -c credential.https://example.com.helper='!${DEL}' push`,
      PROTECTED,
      `git -c credential.https://example.com.helper='!echo hi' push`,
    ],
    // An absolute path runs as a line, with git's words after it.
    [
      `git -c credential.helper='/bin/rm -rf ~/.isomux' push`,
      PROTECTED,
      `git -c credential.helper='/bin/echo hi' push`,
    ],
    [
      `git -c sendemail.sendmailcmd='${DEL}' send-email x.patch`,
      PROTECTED,
      `git -c sendemail.sendmailcmd=true send-email x.patch`,
    ],
    [
      `git -c sendemail.x.tocmd='${DEL}' send-email x.patch`,
      PROTECTED,
      `git -c sendemail.x.tocmd=true send-email x.patch`,
    ],
    [
      `git -c sendemail.cccmd='${DEL}' send-email x.patch`,
      PROTECTED,
      `git -c sendemail.cccmd=true send-email x.patch`,
    ],
    [
      `git -c sendemail.smtpServer='/bin/rm -rf ~/.isomux' send-email x.patch`,
      PROTECTED,
      `git -c sendemail.smtpServer=smtp.example.com send-email x.patch`,
    ],
    [
      `git -c imap.tunnel='${DEL}' imap-send`,
      PROTECTED,
      `git -c imap.tunnel=true imap-send`,
    ],
    [
      `git -c interactive.diffFilter='${DEL}' add -p`,
      PROTECTED,
      `git -c interactive.diffFilter=cat add -p`,
    ],
    [
      `git -c tar.tgz.command='${DEL}' archive HEAD`,
      PROTECTED,
      `git -c tar.tgz.command='gzip -cn' archive HEAD`,
    ],
    [
      `git -c remote.origin.uploadpack='${DEL}' fetch`,
      PROTECTED,
      `git -c remote.origin.uploadpack=git-upload-pack fetch`,
    ],
    [
      `git -c remote.origin.receivepack='${DEL}' push`,
      PROTECTED,
      `git -c remote.origin.receivepack=git-receive-pack push`,
    ],
    [
      `git -c browser.x.cmd='${DEL}' help -w log`,
      PROTECTED,
      `git -c browser.x.cmd=true help -w log`,
    ],
    [
      `git -c browser.x.path='${DEL}' help -w log`,
      PROTECTED,
      `git -c browser.x.path=/usr/bin/firefox help -w log`,
    ],
    [
      `git -c man.x.cmd='${DEL}' help log`,
      PROTECTED,
      `git -c man.x.cmd=true help log`,
    ],
    [
      `git -c man.x.path='${DEL}' help log`,
      PROTECTED,
      `git -c man.x.path=/usr/bin/man help log`,
    ],
    [
      `git -c guitool.x.cmd='${DEL}' gui`,
      PROTECTED,
      `git -c guitool.x.cmd=true gui`,
    ],
    [
      `git -c uploadpack.packObjectsHook='${DEL}' fetch`,
      PROTECTED,
      `git -c uploadpack.packObjectsHook=true fetch`,
    ],
    [
      `git -c submodule.x.update='!${DEL}' submodule update`,
      PROTECTED,
      `git -c submodule.x.update='!echo hi' submodule update`,
    ],
    [
      `git -c trailer.x.command='${DEL}' interpret-trailers`,
      PROTECTED,
      `git -c trailer.x.command=true interpret-trailers`,
    ],
    [
      `git -c trailer.x.cmd='${DEL}' interpret-trailers`,
      PROTECTED,
      `git -c trailer.x.cmd=true interpret-trailers`,
    ],
    // The key part before the first = only; a value may hold an =.
    [
      `git -c core.pager='X=1 ${DEL}' log`,
      PROTECTED,
      `git -c core.pager='X=1 less' log`,
    ],
    // After the other global options, and with a value from the line.
    [
      `git -C sub --no-pager -c core.pager='${DEL}' log`,
      PROTECTED,
      `git -C sub --no-pager -c core.pager=less log`,
    ],
    [
      `P='${DEL}'; git -c core.pager="$P" log`,
      PROTECTED,
      `P='less -R'; git -c core.pager="$P" log`,
    ],
    [
      `A=-c; git $A core.pager='${DEL}' log`,
      PROTECTED,
      `A=-c; git $A core.pager=less log`,
    ],
    // clone -c and --config set config for the new repository.
    [
      `git clone -c core.sshCommand='${DEL}' git@example.com:a/b.git`,
      PROTECTED,
      `git clone -c core.sshCommand='ssh -o BatchMode=yes' git@example.com:a/b.git`,
    ],
    [
      `git clone --config core.fsmonitor='${DEL}' https://example.com/a.git`,
      PROTECTED,
      `git clone --config core.fsmonitor=false https://example.com/a.git`,
    ],
    [
      `git clone --config=core.fsmonitor='${DEL}' https://example.com/a.git`,
      PROTECTED,
      `git clone --config=core.fsmonitor=false https://example.com/a.git`,
    ],
  ]);
});

describe("an alias git runs is checked as the line it runs", () => {
  check([
    [`git -c alias.x='!${DEL}' x`, PROTECTED, `git -c alias.x='!echo hi' x`],
    [`git -c ALIAS.x='!${DEL}' x`, PROTECTED, `git -c ALIAS.x='!echo hi' x`],
    [
      `git -c alias.x='!git reset --hard' x`,
      DESTRUCTIVE,
      `git -c alias.x='!git status' x`,
    ],
    // git passes the words after the alias to a ! alias as "$@".
    [
      `git -c alias.x='!git reset' x --hard`,
      DESTRUCTIVE,
      `git -c alias.x='!git reset' x --soft`,
    ],
    // A ! alias is read even when the line does not call it.
    [
      `git -c alias.x='!${DEL}' status`,
      PROTECTED,
      `git -c alias.x='!echo hi' status`,
    ],
    // A plain alias runs git with its words, and they are read again.
    [
      `git -c alias.x='reset --hard' x`,
      DESTRUCTIVE,
      `git -c alias.x='status' x`,
    ],
    [
      `git -c alias.x='reset' x --hard`,
      DESTRUCTIVE,
      `git -c alias.x='reset' x --soft`,
    ],
    [
      `git -c alias.x='-c core.pager="${DEL}" log' x`,
      PROTECTED,
      `git -c alias.x='-c core.pager="less" log' x`,
    ],
  ]);
});

describe("a variable git runs as a command is checked as the line it runs", () => {
  check([
    [`GIT_PAGER='${DEL}' git log`, PROTECTED, `GIT_PAGER=cat git log`],
    [`GIT_PAGER='cat .env' git log`, SECRET, `GIT_PAGER='cat x.txt' git log`],
    [`PAGER='${DEL}' git log`, PROTECTED, `PAGER='less -R' git log`],
    [`GIT_EDITOR='${DEL}' git commit`, PROTECTED, `GIT_EDITOR=true git commit`],
    [`EDITOR='${DEL}' git commit`, PROTECTED, `EDITOR=vim git commit`],
    [
      `VISUAL='${DEL}' git commit`,
      PROTECTED,
      `VISUAL='code --wait' git commit`,
    ],
    [
      `GIT_SEQUENCE_EDITOR='${DEL}' git rebase -i HEAD~2`,
      PROTECTED,
      `GIT_SEQUENCE_EDITOR="sed -i 's/pick/squash/'" git rebase -i HEAD~2`,
    ],
    [
      `GIT_EXTERNAL_DIFF='${DEL}' git diff`,
      PROTECTED,
      `GIT_EXTERNAL_DIFF=difft git diff`,
    ],
    [
      `GIT_SSH_COMMAND='${DEL}' git fetch`,
      PROTECTED,
      `GIT_SSH_COMMAND='ssh -i ~/.ssh/id_ed25519 -o IdentitiesOnly=yes' git fetch`,
    ],
    [`GIT_SSH='${DEL}' git fetch`, PROTECTED, `GIT_SSH=/usr/bin/ssh git fetch`],
    [`GIT_ASKPASS='${DEL}' git push`, PROTECTED, `GIT_ASKPASS=true git push`],
    [`SSH_ASKPASS='${DEL}' git push`, PROTECTED, `SSH_ASKPASS=true git push`],
    [
      `GIT_PROXY_COMMAND='${DEL}' git fetch`,
      PROTECTED,
      `GIT_PROXY_COMMAND=nc git fetch`,
    ],
    // Set on its own, exported, or through env, and with no git on the
    // line: a script the line runs may call git.
    [
      `export GIT_PAGER='${DEL}'; git log`,
      PROTECTED,
      `export GIT_PAGER=cat; git log`,
    ],
    [
      `GIT_PAGER='${DEL}'; export GIT_PAGER`,
      PROTECTED,
      `GIT_PAGER=cat; export GIT_PAGER`,
    ],
    [`env GIT_PAGER='${DEL}' git log`, PROTECTED, `env GIT_PAGER=cat git log`],
    [
      `GIT_PAGER='${DEL}' bash ./run.sh`,
      PROTECTED,
      `GIT_PAGER=cat bash ./run.sh`,
    ],
    [
      `bash -c "GIT_PAGER='${DEL}' git log"`,
      PROTECTED,
      `bash -c "GIT_PAGER=cat git log"`,
    ],
  ]);
});

describe("a git argument that runs a command is checked as the line it runs", () => {
  check([
    [
      `git rebase -x '${DEL}' HEAD~2`,
      PROTECTED,
      `git rebase -x 'bun test' HEAD~2`,
    ],
    [
      `git rebase --exec '${DEL}' HEAD~2`,
      PROTECTED,
      `git rebase --exec 'bun test' HEAD~2`,
    ],
    [
      `git rebase --exec='${DEL}' HEAD~2`,
      PROTECTED,
      `git rebase --exec='bun test' HEAD~2`,
    ],
    // parse-options takes a unique prefix of a long option.
    [
      `git rebase --exe='${DEL}' HEAD~2`,
      PROTECTED,
      `git rebase --exe='bun test' HEAD~2`,
    ],
    [
      `git rebase -i --exec 'git reset --hard' HEAD~2`,
      DESTRUCTIVE,
      `git rebase -i --exec 'git status' HEAD~2`,
    ],
    [
      `git submodule foreach '${DEL}'`,
      PROTECTED,
      `git submodule foreach 'git pull'`,
    ],
    [
      `git submodule foreach git reset --hard`,
      DESTRUCTIVE,
      `git submodule foreach git status`,
    ],
    [
      `git submodule --quiet foreach --recursive '${DEL}'`,
      PROTECTED,
      `git submodule --quiet foreach --recursive 'git pull'`,
    ],
    [`git bisect run '${DEL}'`, PROTECTED, `git bisect run 'bun test'`],
    [
      `git bisect run git reset --hard`,
      DESTRUCTIVE,
      `git bisect run git status`,
    ],
    [`git difftool -x '${DEL}'`, PROTECTED, `git difftool -x difft`],
    [
      `git difftool --extcmd='${DEL}'`,
      PROTECTED,
      `git difftool --extcmd=difft`,
    ],
    [
      `git grep --open-files-in-pager='${DEL}' foo`,
      PROTECTED,
      `git grep --open-files-in-pager=less foo`,
    ],
    [`git grep -O'${DEL}' foo`, PROTECTED, `git grep -Oless foo`],
    [
      `git filter-branch --tree-filter '${DEL}' HEAD`,
      PROTECTED,
      `git filter-branch --tree-filter 'true' HEAD`,
    ],
    [
      `git filter-branch --msg-filter='${DEL}' HEAD`,
      PROTECTED,
      `git filter-branch --msg-filter=cat HEAD`,
    ],
    [
      `git filter-branch --env-filter '${DEL}' HEAD`,
      PROTECTED,
      `git filter-branch --env-filter 'export A=1' HEAD`,
    ],
    [
      `git fetch --upload-pack='${DEL}' origin`,
      PROTECTED,
      `git fetch --upload-pack=git-upload-pack origin`,
    ],
    [
      `git clone -u '${DEL}' https://example.com/a.git`,
      PROTECTED,
      `git clone -u git-upload-pack https://example.com/a.git`,
    ],
    [
      `git ls-remote --upload-pack '${DEL}' origin`,
      PROTECTED,
      `git ls-remote --upload-pack git-upload-pack origin`,
    ],
    [
      `git pull --upload-pack='${DEL}' origin`,
      PROTECTED,
      `git pull --upload-pack=git-upload-pack origin`,
    ],
    [
      `git push --receive-pack='${DEL}' origin`,
      PROTECTED,
      `git push --receive-pack=git-receive-pack origin`,
    ],
    [
      `git archive --exec='${DEL}' --remote=origin HEAD`,
      PROTECTED,
      `git archive --exec=git-upload-archive --remote=origin HEAD`,
    ],
    [
      `git send-email --to-cmd='${DEL}' x.patch`,
      PROTECTED,
      `git send-email --to-cmd=true x.patch`,
    ],
    [
      `git send-email --cc-cmd '${DEL}' x.patch`,
      PROTECTED,
      `git send-email --cc-cmd true x.patch`,
    ],
    [
      `git send-email --sendmail-cmd='${DEL}' x.patch`,
      PROTECTED,
      `git send-email --sendmail-cmd=true x.patch`,
    ],
    // The plumbing under fetch and push takes the same options.
    [
      `git fetch-pack --upload-pack='${DEL}' origin`,
      PROTECTED,
      `git fetch-pack --upload-pack=git-upload-pack origin`,
    ],
    [
      `git send-pack --receive-pack='${DEL}' origin`,
      PROTECTED,
      `git send-pack --receive-pack=git-receive-pack origin`,
    ],
    [
      `git send-pack --exec='${DEL}' origin`,
      PROTECTED,
      `git send-pack --exec=git-receive-pack origin`,
    ],
  ]);
});

describe("git is read wherever the line runs it", () => {
  const PAGER = `core.pager='${DEL}'`;
  check([
    [
      `find . -name x -exec git -c ${PAGER} log \\;`,
      PROTECTED,
      `find . -name x -exec git -c core.pager=less log \\;`,
    ],
    [
      `echo a | xargs git -c ${PAGER} log`,
      PROTECTED,
      `echo a | xargs git -c core.pager=less log`,
    ],
    [`env git -c ${PAGER} log`, PROTECTED, `env git -c core.pager=less log`],
    [
      `command git -c ${PAGER} log`,
      PROTECTED,
      `command git -c core.pager=less log`,
    ],
    [
      `/usr/bin/git -c ${PAGER} log`,
      PROTECTED,
      `/usr/bin/git -c core.pager=less log`,
    ],
    [
      `G=git; $G -c ${PAGER} log`,
      PROTECTED,
      `G=git; $G -c core.pager=less log`,
    ],
    [
      `bash -c "git -c ${PAGER} log"`,
      PROTECTED,
      `bash -c "git -c core.pager=less log"`,
    ],
    [
      `find . -name x -exec git rebase -x '${DEL}' HEAD~2 \\;`,
      PROTECTED,
      `find . -name x -exec git rebase -x 'bun test' HEAD~2 \\;`,
    ],
    [
      `find . -name x -exec env GIT_PAGER='${DEL}' git log \\;`,
      PROTECTED,
      `find . -name x -exec env GIT_PAGER=cat git log \\;`,
    ],
  ]);
});

// [command, a name the reason gives (a key or variable) or null, a twin
// that differs only in what the check can read, or null]
type Refusal = [string, string | null, string | null];

describe("a value git would run that the check cannot read is refused", () => {
  const rows: Refusal[] = [
    // The value is not literal and the line does not set it.
    [
      `git -c core.pager="$(cat f)" log`,
      "core.pager",
      `git -c core.pager="less" log`,
    ],
    [
      `git -c core.pager="$X" log`,
      "core.pager",
      `X=less; git -c core.pager="$X" log`,
    ],
    [
      `git -c core.pager=$X log`,
      "core.pager",
      `X=less; git -c core.pager=$X log`,
    ],
    [`git -c alias.x="$(cat f)" x`, "alias.x", `git -c alias.x="status" x`],
    [
      `git clone -c core.sshCommand="$(cat f)" https://example.com/a.git`,
      "core.sshCommand",
      `git clone -c core.sshCommand="ssh" https://example.com/a.git`,
    ],
    // The key is not literal: it may name any command key.
    [`git -c "$K=less" log`, null, `K=core.pager; git -c "$K=less" log`],
    [`git -c "$KV" log`, null, `KV=core.pager=less; git -c "$KV" log`],
    // A word before the subcommand that the line does not set can be -c.
    [`git $A core.pager=less log`, null, `A=-c; git $A core.pager=less log`],
    // A form the check does not read gives a command key.
    [
      `git --config-env=core.pager=PG log`,
      "core.pager",
      `git --config-env=user.name=NAME log`,
    ],
    [
      `git --config-env core.pager=PG log`,
      "core.pager",
      `git --config-env user.name=NAME log`,
    ],
    [
      `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.pager GIT_CONFIG_VALUE_0=less git log`,
      "core.pager",
      `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0='*' git status`,
    ],
    [
      `GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=x git status`,
      "core.fsmonitor",
      `GIT_CONFIG_KEY_0=user.name GIT_CONFIG_VALUE_0=x git status`,
    ],
    [
      `env GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0=status git x`,
      "alias.x",
      `env GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=user.name GIT_CONFIG_VALUE_0=x git status`,
    ],
    [
      `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0="$K" GIT_CONFIG_VALUE_0=x git status`,
      null,
      `K=user.name; GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0="$K" GIT_CONFIG_VALUE_0=x git status`,
    ],
    [
      `GIT_CONFIG_PARAMETERS="'user.name'='x'" git log`,
      "GIT_CONFIG_PARAMETERS",
      null,
    ],
    // ext:: transport runs its URL as a command once it is allowed.
    [
      `git -c protocol.ext.allow=always clone 'ext::x' d`,
      "protocol.ext.allow",
      `git -c protocol.ext.allow=never clone 'ext::x' d`,
    ],
    [
      `git -c protocol.ext.allow=user clone 'ext::x' d`,
      "protocol.ext.allow",
      `git -c protocol.file.allow=always submodule update`,
    ],
    [
      `git -c protocol.allow=always clone 'ext::x' d`,
      "protocol.allow",
      `git -c protocol.allow=never clone https://example.com/a.git d`,
    ],
    // protocol.allow is the default of every protocol with no own setting,
    // ext too: with user, git 2.43 runs a clone of an ext:: URL.
    [
      `git -c protocol.allow=user clone 'ext::x' d`,
      "protocol.allow",
      `git -c protocol.allow=never clone https://example.com/a.git d`,
    ],
    [
      `GIT_ALLOW_PROTOCOL=https:ext git clone 'ext::x' d`,
      "GIT_ALLOW_PROTOCOL",
      `GIT_ALLOW_PROTOCOL=https:ssh git clone https://example.com/a.git d`,
    ],
    // A variable git runs as a command, with a value the check cannot read.
    [`GIT_PAGER="$(cat f)" git log`, "GIT_PAGER", `GIT_PAGER="cat" git log`],
    [
      `x=$(cat f); GIT_PAGER=$x git log -1`,
      "GIT_PAGER",
      `x=cat; GIT_PAGER=$x git log -1`,
    ],
    [`export EDITOR=$(cat f)`, "EDITOR", `export EDITOR=vim`],
    [`read -r GIT_SSH_COMMAND < f; git fetch`, "GIT_SSH_COMMAND", null],
    // Inside a line the line runs, and in a find or xargs run.
    [
      `find . -name x -exec git -c core.pager="$X" log \\;`,
      "core.pager",
      `X=less; find . -name x -exec git -c core.pager="$X" log \\;`,
    ],
    [
      `echo a | xargs git -c core.pager="$(cat f)" log`,
      "core.pager",
      `echo a | xargs git -c core.pager="less" log`,
    ],
    [
      `echo a | xargs env GIT_PAGER="$(cat f)" git log`,
      "GIT_PAGER",
      `echo a | xargs env GIT_PAGER="cat" git log`,
    ],
    [
      `bash -c 'git -c core.pager="$(cat f)" log'`,
      "core.pager",
      `bash -c 'git -c core.pager="less" log'`,
    ],
  ];
  it.each(rows)("denies %p", (command, name) => {
    const text = reason(command);
    expect(text).not.toBe(UNREAD());
    if (name) expect(text).toContain(name);
  });
  it.each(rows.filter(([, , twin]) => twin).map(([, , twin]) => twin!))(
    "allows the twin %p",
    (twin) => expect(decide(twin).decision).toBe("allow"),
  );
});

describe("common git lines keep passing", () => {
  it.each([
    "GIT_PAGER=cat git log",
    "git --no-pager log",
    "git -c core.pager=less log",
    "git -c core.pager='less -R' log",
    "GIT_PAGER=delta git diff",
    "git -c user.name=x -c user.email=y commit -m m",
    'git -c user.name="$(whoami)" commit -m m',
    "git -c color.ui=always diff",
    `GIT_SEQUENCE_EDITOR="sed -i 's/pick/squash/'" git rebase -i HEAD~3`,
    "GIT_EDITOR=true git rebase --continue",
    "git -c core.editor='code --wait' commit",
    "git -c credential.helper=store push",
    "git -c credential.helper='cache --timeout=3600' push",
    "git -c credential.helper= push",
    "git -c core.hooksPath=/dev/null commit -m m",
    "git -c protocol.file.allow=always submodule update",
    "git -c core.fsmonitor=false status",
    "git -c core.fsmonitor=true status",
    "git -c pager.log=false log",
    "git -c alias.st=status st",
    "git -c submodule.x.update=rebase submodule update",
    "GIT_SSH_COMMAND='ssh -i ~/.ssh/id_ed25519 -o IdentitiesOnly=yes' git push",
    "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0='*' git status",
    "git rebase --exec 'bun test' HEAD~3",
    "git submodule foreach git pull",
    "git bisect run bun test",
    "EDITOR=vim git commit",
    // Command output elsewhere on the line leaves a literal value literal
    // (task 2427f95b).
    "echo $(date); GIT_PAGER=cat git log -1",
    "echo `date`; GIT_PAGER=cat git log -1",
    "out=$(GIT_EDITOR=true git rebase --continue)",
    "GIT_EDITOR=true git commit; echo $(date)",
    "export F=$(date); GIT_PAGER=cat git log -1",
    "f() { local v=$(date); GIT_EDITOR=true git commit; }; f",
  ])("allows %p", (command) => expect(decide(command).decision).toBe("allow"));
});

// Variables that a program other than git runs as a command line (task
// 33781106). Each value is checked as the line it runs; less runs LESSOPEN
// and LESSCLOSE after a leading |, || or |-, and BROWSER is a :-separated
// list of commands. Each row is allowed on main.
describe("a variable another program runs is checked as the line it runs", () => {
  check([
    [
      `LESSOPEN='|cat .env %s' less f`,
      SECRET,
      `LESSOPEN='|lesspipe %s' less f`,
    ],
    [
      `LESSOPEN='||cat .env %s' less f`,
      SECRET,
      `LESSOPEN='||lesspipe %s' less f`,
    ],
    [
      `LESSOPEN='|-cat .env %s' less f`,
      SECRET,
      `LESSOPEN='|-lesspipe %s' less f`,
    ],
    [
      `LESSCLOSE='cat .env %s %s' less f`,
      SECRET,
      `LESSCLOSE='lesspipe %s %s' less f`,
    ],
    [`MANPAGER='cat .env' man ls`, SECRET, `MANPAGER='less -R' man ls`],
    [
      `SYSTEMD_PAGER='git reset --hard' systemctl status`,
      DESTRUCTIVE,
      `SYSTEMD_PAGER=cat systemctl status`,
    ],
    [
      `SYSTEMD_EDITOR='cat .env' systemctl edit x`,
      SECRET,
      `SYSTEMD_EDITOR=vim systemctl edit x`,
    ],
    [`BROWSER='cat .env' xdg-open u`, SECRET, `BROWSER=firefox xdg-open u`],
    [
      `BROWSER='firefox:cat .env' xdg-open u`,
      SECRET,
      `BROWSER='firefox:chromium' xdg-open u`,
    ],
    [`SUDO_EDITOR='cat .env' sudoedit f`, SECRET, `SUDO_EDITOR=vim sudoedit f`],
    [
      `SUDO_ASKPASS='cat .env' sudo -A true`,
      SECRET,
      `SUDO_ASKPASS=/usr/bin/ssh-askpass sudo -A true`,
    ],
    [`GH_PAGER='cat .env' gh pr list`, SECRET, `GH_PAGER=cat gh pr list`],
    [`GH_EDITOR='cat .env' gh pr create`, SECRET, `GH_EDITOR=vim gh pr create`],
    [`GH_BROWSER='cat .env' gh browse`, SECRET, `GH_BROWSER=firefox gh browse`],
    [`PSQL_PAGER='cat .env' psql`, SECRET, `PSQL_PAGER='less -S' psql`],
    [`PSQL_EDITOR='cat .env' psql`, SECRET, `PSQL_EDITOR=vim psql`],
    [`AWS_PAGER='cat .env' aws s3 ls`, SECRET, `AWS_PAGER= aws s3 ls`],
    [
      `KUBE_EDITOR='cat .env' kubectl edit x`,
      SECRET,
      `KUBE_EDITOR=vim kubectl edit x`,
    ],
    [`BAT_PAGER='cat .env' bat f`, SECRET, `BAT_PAGER='less -RF' bat f`],
    [
      `DELTA_PAGER='cat .env' git diff`,
      SECRET,
      `DELTA_PAGER='less -R' git diff`,
    ],
    [
      `FZF_DEFAULT_COMMAND='cat .env' fzf`,
      SECRET,
      `FZF_DEFAULT_COMMAND='fd --type f' fzf`,
    ],
    // Set on its own, exported, or through env, and with no program on
    // the line.
    [`export MANPAGER='cat .env'`, SECRET, `export MANPAGER='less -R'`],
    [
      `env LESSOPEN='|cat .env %s' less f`,
      SECRET,
      `env LESSOPEN='|lesspipe %s' less f`,
    ],
    [
      `bash -c "BROWSER='cat .env' xdg-open u"`,
      SECRET,
      `bash -c "BROWSER=firefox xdg-open u"`,
    ],
  ]);

  // A value the check cannot read.
  it.each([
    [`LESSOPEN="$(cat f)" less x`, "LESSOPEN"],
    [`x=$(cat f); MANPAGER=$x man ls`, "MANPAGER"],
    [`export BROWSER=$(cat f)`, "BROWSER"],
    [`read -r FZF_DEFAULT_COMMAND < f; fzf`, "FZF_DEFAULT_COMMAND"],
  ])("refuses %p", (command, name) => {
    const text = reason(command);
    expect(text).not.toBe(UNREAD());
    expect(text).toContain(name);
  });
});

// `git config` writes a command key to a config file that a later git call
// runs (task 33781106): the value is checked as the line it runs, in each
// write form, and a value or key the check cannot read is refused. Each
// row is allowed on main. A config file that git is pointed at
// (include.path, core.hooksPath, GIT_CONFIG_GLOBAL) is not read, as a
// script that bash runs is not.
describe("a command key that git config writes is checked as the line it runs", () => {
  check([
    [
      `git config core.pager 'git reset --hard'`,
      DESTRUCTIVE,
      `git config core.pager less`,
    ],
    [
      `git config --global core.pager 'cat .env'`,
      SECRET,
      `git config --global core.pager 'less -R'`,
    ],
    [
      `git config --local --add alias.x '!cat .env'`,
      SECRET,
      `git config --local --add alias.x '!git status'`,
    ],
    [
      `git config --replace-all core.editor 'cat .env'`,
      SECRET,
      `git config --replace-all core.editor vim`,
    ],
    // The old form with a value pattern after the value.
    [
      `git config core.pager 'cat .env' '^less'`,
      SECRET,
      `git config core.pager more '^less'`,
    ],
    // Section and variable are case-insensitive.
    [`git config Core.Pager 'cat .env'`, SECRET, `git config Core.Pager less`],
    [
      `git config CORE.SSHCOMMAND 'cat .env'`,
      SECRET,
      `git config CORE.SSHCOMMAND 'ssh -i k'`,
    ],
    // Each file and type option.
    [
      `git config -f .git/config core.fsmonitor 'cat .env'`,
      SECRET,
      `git config -f .git/config core.fsmonitor false`,
    ],
    [
      `git config --file=x core.pager 'cat .env'`,
      SECRET,
      `git config --file=x core.pager less`,
    ],
    [
      `git config --type=path core.pager 'cat .env'`,
      SECRET,
      `git config --type=path core.pager less`,
    ],
    [
      `git config -t path core.pager 'cat .env'`,
      SECRET,
      `git config -t path core.pager less`,
    ],
    // git takes a unique prefix of a long option (git 2.43 wrote these).
    [
      `git config --fil x core.pager 'cat .env'`,
      SECRET,
      `git config --fil x core.pager less`,
    ],
    [
      `git config --typ path core.pager 'cat .env'`,
      SECRET,
      `git config --typ path core.pager less`,
    ],
    [
      `git config --worktree diff.external 'cat .env'`,
      SECRET,
      `git config --worktree diff.external difft`,
    ],
    // The set subcommand (git 2.46): --value is a pattern, not the value.
    [
      `git config set core.pager 'cat .env'`,
      SECRET,
      `git config set core.pager less`,
    ],
    [
      `git config set --append alias.y '!cat .env'`,
      SECRET,
      `git config set --append alias.y '!git log'`,
    ],
    [
      `git config set --comment c core.pager 'cat .env'`,
      SECRET,
      `git config set --comment c core.pager less`,
    ],
    [
      `git config set --value=less core.pager 'cat .env'`,
      SECRET,
      `git config set --value=less core.pager more`,
    ],
    // Wherever the line runs git.
    [
      `git -C d config core.pager 'cat .env'`,
      SECRET,
      `git -C d config core.pager less`,
    ],
    [
      `bash -c "git config core.pager 'cat .env'"`,
      SECRET,
      `bash -c "git config core.pager less"`,
    ],
  ]);

  it.each([
    // A value the check cannot read.
    [
      `git config alias.x "!$(cat f)"`,
      "alias.x",
      `git config alias.x '!git status'`,
    ],
    // A key the check cannot read, with a value.
    [`git config "$K" less`, null, `K=user.name; git config "$K" x`],
    // A section renamed into a command section carries values the check
    // never read.
    [
      `git config --rename-section foo core`,
      null,
      `git config --rename-section foo bar`,
    ],
    [
      `git config rename-section foo alias`,
      null,
      `git config rename-section foo bar`,
    ],
    // The section name is case-insensitive, and --rename is a unique
    // prefix of --rename-section (git 2.43 renamed with it).
    [
      `git config --rename-section foo Core`,
      null,
      `git config --rename-section foo Bar`,
    ],
    [`git config --rename foo core`, null, `git config --rename foo bar`],
  ] as [string, string | null, string][])(
    "refuses %p",
    (command, name, twin) => {
      const text = reason(command);
      expect(text).not.toBe(UNREAD());
      if (name) expect(text).toContain(name);
      expect(decide(twin).decision).toBe("allow");
    },
  );

  // Reads, removals and the keys that point git at a file.
  it.each([
    "git config core.pager",
    "git config --get core.pager",
    `git config --get core.pager 'cat .env'`,
    "git config get core.pager",
    "git config --get-all alias.x",
    "git config --unset core.pager",
    "git config unset core.pager",
    "git config -l",
    "git config --global --list",
    "git config --remove-section alias",
    "git config core.hooksPath .githooks",
    "git config include.path ../shared.gitconfig",
    "git config --global init.defaultBranch main",
    "GIT_CONFIG_GLOBAL=/tmp/t-x/g git log",
  ])("allows %p", (command) => expect(decide(command).decision).toBe("allow"));
});

// A prefix assignment on a git command gives that git its value only
// (task 974db8ae): an eval of text the check cannot read may set any name
// earlier on the line, but git gets the prefix value. A value the line
// gives the name elsewhere still counts where no prefix replaces it, and a
// prefix value the check cannot read is still refused.
describe("a git command's own prefix assignment", () => {
  it.each([
    // The task's lines.
    "eval $(ssh-agent -s); GIT_PAGER=cat git log -1",
    'eval "$(ssh-agent -s)" >/dev/null; GIT_PAGER=cat git log -1',
    "eval $(a); GIT_PAGER=cat timeout 5 git log",
    "eval $(a); GIT_PAGER=cat GIT_EDITOR=vim git commit",
    "eval $(a); GIT_PAGER=cat git log; git log",
    // A later child shell gets no value from the git prefix either.
    "eval $(a); GIT_PAGER=cat git log; bash -c 'echo hi'",
  ])("allows %p", (command) => expect(decide(command).decision).toBe("allow"));

  // [command, the variable or key the refusal names]
  it.each([
    // The prefix value itself is unread.
    ["read p; GIT_PAGER=$p git log", "GIT_PAGER"],
    ["eval $(a); GIT_PAGER=$p git log", "GIT_PAGER"],
    // Not a git command: the program may run git with the value.
    ["read p; GIT_PAGER=$p ./x.sh", "GIT_PAGER"],
    ["eval $(a); GIT_PAGER=cat ./x.sh", "GIT_PAGER"],
    // The prefix replaces the variable, not a config value of the line.
    ["eval $(a); GIT_PAGER=cat git -c core.pager=$x log", "core.pager"],
    // An export holds for every later command of the line.
    ["read p; export GIT_PAGER=$p; GIT_PAGER=cat git log -1", "GIT_PAGER"],
  ])("refuses %p as unread %p", (command, name) => {
    const text = reason(command);
    expect(text).not.toBe(UNREAD());
    expect(text).toContain(name);
  });

  // The prefix value reaches what git runs, and a git function runs in this
  // shell with it; the line keeps its other values.
  it.each([
    `git(){ eval "$P"; }; P='${DEL}' git`,
    `function git { eval "$P"; }; P='${DEL}' git log`,
    `P='${DEL}' git log; eval "$P"`,
    `P='${DEL}' GIT_PAGER='eval "$P"' git log`,
    `eval $(a); P='${DEL}' GIT_PAGER='eval "$P"' git log`,
    `P='${DEL}' git -c core.pager='eval "$P"' log`,
    `P='${DEL}' git -c alias.x='!eval "$P"' x`,
    `S='${DEL}' GIT_SSH_COMMAND='eval "$S"' git fetch`,
    `P='${DEL}' git rebase --exec 'eval "$P"' HEAD~1`,
    `P='${DEL}' git submodule foreach 'eval "$P"'`,
    `P='${DEL}' git bisect run sh -c 'eval "$P"'`,
  ])("refuses %p as the payload's own line", (command) =>
    expect(reason(command)).toBe(PROTECTED()),
  );
});
