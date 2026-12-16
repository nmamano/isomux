# Safety hook: what each check reads

This table is the canonical list of the commands and shell forms the Bash safety check reads (`server/safety-policy.ts` and its modules; the program grammars are in `server/safety-policy-programs.ts`), and what each check sees in them. Update it with every change to a grammar. `internal-docs/safety-hooks.md` describes the checks themselves.

The rule for what is in scope: a command is understood when at least one check lists it. For such a command, every check reads its full grammar: its options in any order, short options clustered, and a long option by any prefix (`server/getopt.ts`). A prefix that names more than one option reads as each of them, and the command is refused when any reading is refused: the hook cannot know which program or version runs, and the program itself refuses an ambiguous prefix. A command that no check lists is not understood, and every check misses it. `docs/security-audit.md` section 6.3 says this for members.

A command name reads as the program it runs (`programName` in `server/shell-wrappers.ts`), so every check of that program applies: a version and arch suffix on perl, sed, openssl, the awk family and the shells (`perl5.38.2`, `perl5.38-x86_64-linux-gnu`, `gawk-5.1.0`, `zsh-5.9`, `openssl3`); the `g` prefix macOS Homebrew gives GNU coreutils, findutils, grep, sed, tar, patch, time and which (`gsed`, `gcp`, `gtimeout`); and the distro names `original-awk`, `ssed`, `nc.openbsd`, `nc.traditional`, `nodejs`, `bash-static`, `zsh-static`, `mksh-static`, `sudo-rs` and `su-rs`. Any other name is a program of its own (`killall5`, `run0`, `gzip`).

The checks: **write** (protected writes: the state root, office systemd units), **read** (files that usually hold secrets), **kill** (process kills by name), **destructive** (git and rm), **other** (tunnels, the admin socket, `systemctl`, another process's environment).

## Wrappers and shells

| Form | Every check | Misses |
| --- | --- | --- |
| A wrapper (`server/shell-wrappers.ts`; at load, every option a spec gives a role is checked to be in its own grammar: sudo, doas, run0, pkexec, env, time, xargs, nohup, builtin, command, exec, timeout, nice, ionice, stdbuf, setsid, flock, taskset, chrt, nsenter, unshare, prlimit, su, runuser, sg, script, watch, setpriv, numactl, chroot, strace, ltrace, valgrind, gdb `--args`, fakeroot, faketime, firejail, sshpass, chronic, unbuffer, eatmydata, nocache, torsocks, proxychains, systemd-run, busybox, toybox, coreutils) | The command it runs, as if it ran alone. After an option the wrapper's grammar does not know, the command can start at either of the next two words, and both are checked. faketime reads a word it does not know as its timestamp. The wrapper parses of one word list may take a bounded number of steps; past it the line is refused, as past the find budget. A wrapper word with a value the hook does not have can move the command (split, dropped, or read as an option), so each later word is a write target. | A wrapper not in the table. |
| A wrapper that runs a command line through a shell: `su -c`, `runuser -c`, `sg GROUP LINE`, `script -c`, `flock -c`, `env -S`, `watch` (its words, joined), `trap LINE SIGNAL` | The line, as a `bash -c` payload. `trap - SIG` and `trap -p` run nothing. | |
| A wrapper's own reads: `xargs -a`/`--arg-file FILE` | read | |
| The words xargs reads (`server/xargs-input.ts`): its stdin word (the last fd-0 here-string or heredoc, else literal piped text), read with the line's values | Each run xargs makes is a command of its own, with the items appended, or in place of the `-I` string in every word; split as GNU xargs splits (quotes, `\`, `-0`, `-d`, `-L`, `-n`, `-I`). When `-I`, `-L` and `-n` are mixed, or `-0` and `-d`, the runs of each reading. Text the hook cannot read (another command's output, a file, `-a`, `-E`, `-s`, an option it does not know, after `sudo -S`) is one unknown word, as `$(…)` is. The runs take from the find budget. | |
| A wrapper's own files: `flock FILE`, `script [FILE]` (else `./typescript`), `script -I/-O/-B/-T`, `strace -o`, `ltrace -o`, `time -o`, `valgrind --log-file`, `fakeroot -s` | write | |
| A wrapper that sets the command's directory: `env -C`, `sudo -D`, `run0 -D`, `nsenter -w`, `unshare -w`, `systemd-run --working-directory`, `chroot` | The command's relative paths resolve there; a directory that is not literal is unknown, as after `cd $X`. Redirects still open in the shell's directory. | |
| A login: `su -`/`-l`, `runuser -l`, `sudo -i`, `pkexec` | The directory is unknown. | |
| `systemd-run` without `--scope` or `-d` | The command runs in the home directory (`--user`) or in `/`. | |
| A shell (bash, sh, zsh, dash, ksh, ash, mksh, rbash, posh, yash, fish, csh, tcsh) with `-c` | The payload, read with the bash grammar. bash, sh, dash, ash and rbash read options up to the first operand, `--`, a lone `-` or a lone `+`; `c` in a short cluster that starts with `-` or `+` makes that operand the line, and each `o` and `O` in a cluster takes one next word. `--rcfile` and `--init-file` are read with a value (bash) and without (busybox ash), and both readings are checked. zsh, ksh, mksh, yash and posh: the word after `-c` and the first operand, both checked. fish, csh and tcsh: the word after `-c`. The words after the line or the script file are data (task 2ecda2ce). | Syntax of fish and csh that bash reads another way. |
| A shell with no `-c` and no script operand, or with `-s`: a heredoc or a here-string, or literal text piped from `cat` (a heredoc or here-string and no file), from `echo` or from `printf` | The text, as a `-c` payload; `echo -e` text after its escapes are decoded, as bash's echo does. printf: `%s`, `%b`, `%%` and the format's escapes, the format repeated while arguments remain; any other format is not read. | Computed text (`curl … \| bash`, `$X \| sh`). |
| Text bash runs as code from a value: `mapfile`/`readarray -C CALLBACK`, `compgen`/`complete -C COMMAND` and `-W LIST`, a value the line gives `PS0`-`PS4` or `PROMPT_COMMAND`, a `${NAME@P}` reference (also in an unquoted heredoc body), and an alias | As a payload: the callback with the words bash appends (mapfile: the index and each here-string or heredoc line, else an unknown word; compgen: its name and the word); `PROMPT_COMMAND` as a line; for a prompt value, a `${NAME@P}` value and a `-W` list, the command substitutions bash runs after it decodes `\nnn`; each word list with every unquoted word that names an alias replaced by its value. A value the hook cannot read (command output, `read`, `printf -v`, a nameref, a setter whose target name is not literal, a `${NAME@P}` name the line does not set or eval may set) is refused. | `hash -p`, `source`, `BASH_ENV`. |
| Arithmetic: `$(( ))`, `$[ ]`, `(( ))`, `for (( ))`, `let`, the operands of `[[ -eq ]]` and its kin, the subscripts and `${x:off:len}` parts of a reference, and the subscript of a word bash reads as a name (an assignment's name; the operands of `unset`, `read`, `wait` and the declaration builtins; `printf -v`; `test -v`; a nameref's value; every word after a command name the hook cannot read); also a `${!NAME}` value, and in an unquoted heredoc body. When the line may give a name the integer attribute anywhere (`-i`, an option or a command name the hook cannot read, an alias, also in `eval`), the subscripts of every value bash may assign (assignment values, the stdin of `read`/`mapfile`, the words of `printf -v`) | As a payload: each `$( )` and backtick body in that text and in each value it reads by name, followed through values of values (bash expands an element's subscript). | A value the hook cannot read (command output, `read`, `$1`). |
| History: `fc`, and history expansion (`!!`, `!word`, `^old^new^`) in a shell that may have it on (`-i`, `-H`, `-o histexpand`, `set -H`, `shopt -o histexpand`, a `SHELLOPTS` or `BASH_ENV` assignment) | Refused, as text the hook cannot read: every `fc` but a listing (options only `l`, `n`, `r`, one `l`), and a history event in the text of such a shell, or any such text on a line that names `histchars`. | |
| `eval` | The words, joined, as a payload. A name the line sets is expanded first, also when eval or source may set it again (`P='cat .env'; eval "$P"`). | A value the line does not set. |
| A command name or an operand from a variable | The write check expands every name the line sets, and checks each word of a command named by an unknown value as a write target. The read and destructive checks expand a name the line sets, as a command name (`C=cat; $C .env`) or an operand (`X=.env; cat $X`, `F=-rf; rm $F ~/x`), up to the same bound of combinations as the write check. | The read and destructive checks: a name the line does not set, and a command name from command output (`$(echo cat) .env`). |
| `coproc CMD`, `coproc NAME { … }` | The command; it runs in a child and does not move the directory. | |
| `function f { … }`, `f() { … }` | The body. | |
| `source FILE`, `. FILE` | | Runs the file; does not print it. Not listed. |

## Shell syntax

| Form | Seen as | Misses |
| --- | --- | --- |
| `> f`, `>> f`, `>\| f`, `&> f`, `&>> f`, `N> f` | write | |
| `>& f`, `N>& f` (f is not a number or `-`) | write | |
| `<> f`, `N<> f` | write and read | |
| `< f`, `N< f` on any command, group, subshell, loop, `if`, `exec`, and `$(< f)` | read | |
| `<<<`, a heredoc | stdin text: data, or a shell's script | |
| `<(…)`, `>(…)` | The commands inside, as a substitution. | |
| `$(…)`, backticks, `"$(…)"` | The commands inside. | |

## Readers and writers

| Command | Read | Write | Misses |
| --- | --- | --- | --- |
| cat, head, tail, less, more, bat, strings, hexdump, od, base64, nl, tac, cut, sqlite3 | every operand | | |
| grep family, rg, ag | The operands after the pattern; `-f`, `--include`, `--exclude-from`, `-g`, `--ignore-file` values | | |
| sed | The operands after the script; `-f`; the files of `r` and `R` in the script (`server/sed-script.ts`) | `-i` operands; `w`, `W`, `s///w` files; `e` refuses | A `-f` script file. |
| awk, gawk, mawk, nawk | The operands after the program; `-f`, `-E`/`--exec`, `-i`, `--include`; `getline < "f"` and `@include "f"` with a literal file (`server/awk-script.ts`) | `print`/`printf` `> "f"` and `>> "f"`; operands with `-i inplace` or `@include "inplace"`; the literal lines of `system()`, `print \| "…"`, `print \|& "…"`, `"…" \| getline` and `"…" \|& getline` as payloads. A literal is one string, strings side by side, or either in parentheses. | Computed: a target or a line awk builds (`print > $1`, `system("rm " f)`). The text of a `-f` program file. |
| perl | | `-i` operands; with the `-n` loop (`-n`, `-p`, `-a`, `-F`) and no `-i`, the file of an operand perl opens for write (`>f`, `>>f`, `+<f`) and the line of a pipe operand (`cmd\|`, `\|cmd`) as a payload | Program text (interpreter), and the operands an explicit `<>` in it opens. |
| cp, mv, ln, install, scp, rsync | sources | destinations, names below a directory destination | |
| rsync | | `--backup-dir`, `--log-file`, `-T`/`--temp-dir`, `--partial-dir`, `--write-batch`, `--only-write-batch`; a relative backup, temp or partial directory is also below each destination | |
| dd | `if=` | `of=` | |
| curl (every long option of `server/curl-options.ts`; `--expand-<option>` reads as the option, and a value with `{{` is unknown) | Sent or printed: `-d`, `--data`, `--data-binary`, `--data-ascii`, `--json`, `-H`, `--proxy-header` and `-w` with `@file`; `--data-urlencode`, `--url-query` and `--variable` with `[name]@file`; `-F name=@file` and `name=<file`; `-b FILE`; `-T`, `-K`, `--etag-compare` | `-o`, `--output-dir`, `-D`, `-c`, `--trace`, `--trace-ascii`, `--stderr`, `--libcurl`, `--etag-save`, `--hsts`, `--alt-svc`, `--ssl-sessions`, `-w` with `%output{FILE}` or `%output{>>FILE}`; `-o` with `#N` (text a URL glob matched) is unknown; with `-O`, `--remote-name` or `--remote-name-all`, each URL's last path segment in the `--output-dir` or the working directory, any name there with `-J` or when the segment is not literal; with `-T`/`--upload-file`, the path of each `file:` URL (`%XX` decoded; a trailing `/` adds the uploaded file's name), unknown when the scheme or the path is not literal or holds a URL glob (`{a,b}`, `[1-3]`) | Files curl uses without sending or printing them (`--cert`, `--key`, `--netrc-file`, `--cacert`). |
| find | | `-delete` start paths, `-fprint*` files; `-exec` lists as commands | A file chosen by `-name` (`find . -name .env -exec cat {} \;`); start paths from `-files0-from`. |
| touch, mkdir, rmdir, rm, chmod, chown, tee, truncate | | every operand | |
| sort, shuf, wget | | sort and shuf `-o`, sort `-T` below; wget `-O`, `-o`, `-a`, `--save-cookies` and the rest, each URL's name in `-P` or the working folder; sort `--compress-program` and wget `-e`, `--config`, `--use-askpass` refuse | |
| tar (an old-style first word, `xzf`, gives its value letters the next words) | | Extract: any path below the working folder, each `-C` (cumulative) and `--one-top-level`; any path with `-P` or `-T`; none with `-O`. Writing modes (`-c`, `-r`, `-u`, `-A`, `--delete`): the `-f` archive; `--remove-files` members and their trees. Every mode: `--index-file`, `-g`, `--volno-file`. `--to-command`, `-I`, `--rsh-command`, `--rmt-command`, `-F`, a `--checkpoint-action` that may run a program, and a remote archive (`host:file`, or a name the hook cannot read, without `--force-local`) refuse. | The archive's member names. Writes through a symlink an earlier extract made. |
| unzip | | Any path below each `-d` and below the working folder unless a `-d` is certain; any path with `-:`; the archive with `-T`; none when listing (`-l`, `-t`, `-v`, `-z`, `-c`, `-p`, `-Z` before the archive, not negated) | |
| gzip, gunzip, pigz, unpigz, bzip2, bunzip2, xz, unxz, lzma, unlzma, zstd, unzstd, zstdmt, zstdcat | | Each input it removes, the name with any suffix it writes (any name starting with the stem when it decompresses, any name in the folder with `-N`), below with `-r`; zstd `-o`, `--trace`, `--output-dir-*`, `--train`; any path with a file list. None with `-c`, `-t`, `-l` except zstd `-o`. | |
| split, csplit, uniq, iconv, xxd | | split's and csplit's prefix with any suffix (any path when csplit `-b` holds a `/`); the output operand of uniq and xxd; iconv `-o`. split `--filter` refuses. | |

## Destructive

| Command | Refused | Allowed |
| --- | --- | --- |
| `git reset` | `--hard`, `--merge` | `--soft`, `--mixed`, paths |
| `git clean` | `-f`/`--force` without `-n`/`--dry-run` | `-n`, `--dry-run` |
| `git push` | `-f`, `--force`, `--mirror`, a `+` refspec | `--force-with-lease`, `--force-if-includes` |
| `git branch` | `-D`, delete with force | `-d`, `-f NAME START` |
| `git checkout` | `-f`/`--force`, `--`, a pathspec operand that cannot be a ref name (`.`, `./x`, `:/`, a glob) | a ref, `-b`, `-B`, `--orphan` |
| `git switch` | `-f`, `--force`, `--discard-changes` | a branch, `-c` |
| `git restore` | without `--staged`, or with `--worktree` | `--staged` alone |
| `git stash` | `drop`, `clear` | |
| `rm` | recursive and force together, outside `/tmp` and `/var/tmp` | either alone, temp paths |

A git or rm the parser does not resolve as the command that runs (behind a runner it does not know, such as `uv run`) is still matched by the text patterns in `DESTRUCTIVE_PATTERNS`.

## Not listed

Every check misses these: interpreters and scripts (python, node, ruby, php, perl without `-i`), editors (vim, ex, ed, nano, emacs), other text tools (diff, cmp, comm, paste, join, fold, fmt, pr, rev, expand, column, jq, yq, the z*, bz* and xz* readers), other writers (chgrp, unlink, link, mkfifo, mknod, shred, sponge, patch, zip, cpio, 7z, lz4 and the other archivers), tools that write in their own tree (git, make, npm, cargo), two-word runners (uv run, npx, bundle exec, poetry run, nix-shell --run), remote runners (ssh, docker, kubectl), operands from stdin (parallel) and symlinks.
