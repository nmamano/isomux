/**
 * The options of the git commands an agent runs with a variable, as `git
 * <command> -h` lists them on git 2.43 (task 4703ea64). An option that runs
 * a program, names a folder git writes, or is not here has an arity the
 * check does not know, on purpose: clone, fetch, pull and ls-remote
 * --upload-pack, push --receive-pack and --exec, rebase --exec, --strategy,
 * --template, --separate-git-dir, apply and am --directory, apply
 * --build-fake-ancestor.
 */

const words = (text: string): readonly string[] => text.trim().split(/\s+/);

type GitOptions = {
  /** Options that take no next word; one with an optional joined value
   *  (--force-with-lease) is one of them. */
  flags?: readonly string[];
  /** Options whose next word is a value git only reads: text, a number, a
   *  ref name, an input file. */
  read?: readonly string[];
  /** Short flags that take the rest of their word as a value (commit -S). */
  joined?: string;
};

const LS_FILES = {
  flags: words(`-z -t -v -f -c --cached -d --deleted -m --modified -o --others
    -i --ignored -s --stage -k --killed --directory --eol --empty-directory
    -u --unmerged --resolve-undo --exclude-standard --full-name
    --recurse-submodules --error-unmatch --abbrev --debug --deduplicate
    --sparse`),
  read: words(`-x --exclude -X --exclude-from --exclude-per-directory
    --with-tree --format`),
};
// --contains and its kin take the next word whatever it is, also --.
const REF_FILTERS = `--contains --no-contains --merged --no-merged --points-at
  --sort --format`;
const CHECKOUT_FLAGS = `--guess -q --quiet --recurse-submodules
  --progress -m --merge -d --detach -t --track -f --force --overwrite-ignore
  --ignore-other-worktrees`;
const PATH_FLAGS = `-2 --ours -3 --theirs -p --patch
  --ignore-skip-worktree-bits --pathspec-file-nul`;
const FETCH_READ = `--depth --shallow-since --shallow-exclude --deepen
  --refmap -o --server-option --negotiation-tip`;

/** By `git <command>`, as KNOWN_FLAGS and VALUE_OPTIONS name a call. */
export const GIT_OPTIONS: Record<string, GitOptions> = {
  "git add": {
    flags: words(`-n --dry-run -v --verbose -i --interactive -p --patch -e
      --edit -f --force -u --update --renormalize -N --intent-to-add -A --all
      --ignore-removal --refresh --ignore-errors --ignore-missing --sparse
      --pathspec-file-nul`),
    read: words("--chmod --pathspec-from-file"),
  },
  "git am": {
    flags: words(`-i --interactive -n -3 --3way -q --quiet -s --signoff -u
      --utf8 -k --keep --keep-non-patch -m --message-id --keep-cr -c
      --scissors --ignore-space-change --ignore-whitespace --reject --continue
      -r --resolved --skip --abort --quit --show-current-patch --allow-empty
      --committer-date-is-author-date --ignore-date --rerere-autoupdate -S
      --gpg-sign`),
    read: words(`--quoted-cr --whitespace --exclude --include -C -p
      --patch-format --empty`),
    joined: "S",
  },
  "git apply": {
    flags: words(`--stat --numstat --summary --check --index -N
      --intent-to-add --cached --unsafe-paths --apply -3 --3way -z
      --ignore-space-change --ignore-whitespace -R --reverse --unidiff-zero
      --reject --allow-overlap -v --verbose -q --quiet --inaccurate-eof
      --recount --allow-empty`),
    read: words("--exclude --include -p -C --whitespace"),
  },
  "git branch": {
    flags: words(`-v --verbose -q --quiet -t --track --unset-upstream --color
      -r --remotes --abbrev -a --all -d --delete -D -m --move -M --omit-empty
      -c --copy -C -l --list --show-current --create-reflog
      --edit-description -f --force --column -i --ignore-case
      --recurse-submodules`),
    read: words(`-u --set-upstream-to ${REF_FILTERS}`),
    joined: "t",
  },
  "git checkout": {
    flags: words(`-l --overlay ${CHECKOUT_FLAGS} ${PATH_FLAGS}`),
    read: words("-b -B --conflict --orphan --pathspec-from-file"),
    joined: "t",
  },
  "git clone": {
    flags: words(`-v --verbose -q --quiet --progress --reject-shallow -n
      --checkout --bare --mirror -l --local --hardlinks -s --shared
      --recurse-submodules --recursive --dissociate --single-branch --tags
      --shallow-submodules -4 --ipv4 -6 --ipv6 --also-filter-submodules
      --remote-submodules --sparse`),
    read: words(`-j --jobs --reference --reference-if-able -o --origin -b
      --branch --depth --shallow-since --shallow-exclude --server-option
      --filter`),
  },
  "git commit": {
    flags: words(`-q --quiet -v --verbose --reset-author -s --signoff -e
      --edit --status -S --gpg-sign -a --all -i --include --interactive -p
      --patch -o --only -n --verify --dry-run --short --branch --ahead-behind
      --porcelain --long -z --null --amend --post-rewrite -u
      --untracked-files --pathspec-file-nul`),
    read: words(`-m --message -F --file --author --date -c --reedit-message
      -C --reuse-message --fixup --squash --trailer -t --template --cleanup
      --pathspec-from-file`),
    joined: "Su",
  },
  "git fetch": {
    flags: words(`-v --verbose -q --quiet --all --set-upstream -a --append
      --atomic -f --force -m --multiple -t --tags -n --prefetch -p --prune -P
      --prune-tags --recurse-submodules --dry-run --porcelain
      --write-fetch-head -k --keep -u --update-head-ok --progress --unshallow
      --refetch --update-shallow -4 --ipv4 -6 --ipv6 --negotiate-only
      --auto-maintenance --auto-gc --show-forced-updates
      --write-commit-graph --stdin`),
    read: words(`-j --jobs --filter ${FETCH_READ}`),
  },
  "git init": {
    flags: words("--bare --shared -q --quiet"),
    read: words("-b --initial-branch --object-format"),
  },
  "git ls-files": LS_FILES,
  "git ls-remote": {
    flags: words(`-q --quiet -t --tags -h --heads --refs --get-url
      --exit-code --symref`),
    read: words("--sort -o --server-option"),
  },
  "git merge": {
    flags: words(`-n --stat --summary --log --squash --commit -e --edit --ff
      --ff-only --rerere-autoupdate --verify-signatures -v --verbose -q
      --quiet --abort --quit --continue --allow-unrelated-histories --progress
      -S --gpg-sign --autostash --overwrite-ignore --signoff --verify`),
    read: words(`--cleanup -X --strategy-option -m --message -F --file
      --into-name`),
    joined: "S",
  },
  "git mv": {
    flags: words("-v --verbose -n --dry-run -f --force -k --sparse"),
  },
  "git pull": {
    flags: words(`-v --verbose -q --quiet --progress --recurse-submodules -r
      --rebase -n --stat --log --signoff --squash --commit --edit --ff
      --ff-only --verify --verify-signatures --autostash -S --gpg-sign
      --allow-unrelated-histories --all -a --append -f --force -t --tags -p
      --prune -j --jobs --dry-run -k --keep --unshallow --update-shallow -4
      --ipv4 -6 --ipv6 --show-forced-updates --set-upstream`),
    read: words(`--cleanup -X --strategy-option ${FETCH_READ}`),
    joined: "rSj",
  },
  "git push": {
    flags: words(`-v --verbose -q --quiet --all --branches --mirror -d
      --delete --tags -n --dry-run --porcelain -f --force --force-with-lease
      --force-if-includes --thin -u --set-upstream --progress --prune --verify
      --follow-tags --signed --atomic -4 --ipv4 -6 --ipv6`),
    read: words("--repo --recurse-submodules -o --push-option"),
  },
  "git rebase": {
    flags: words(`--keep-base --verify -q --quiet -v --verbose -n --stat
      --signoff --committer-date-is-author-date --reset-author-date
      --ignore-whitespace -f --force-rebase --ff --continue --skip --abort
      --quit --edit-todo --show-current-patch --apply -m --merge -i
      --interactive --rerere-autoupdate --autosquash --update-refs -S
      --gpg-sign --autostash -r --rebase-merges --fork-point --root
      --reschedule-failed-exec --reapply-cherry-picks`),
    read: words("--onto -C --whitespace --empty -X --strategy-option"),
    joined: "Sr",
  },
  "git remote add": {
    flags: words("-f --fetch --tags --mirror"),
    read: words("-t --track -m --master"),
  },
  "git remote get-url": { flags: words("--push --all") },
  "git remote set-url": { flags: words("--push --add --delete") },
  "git reset": {
    flags: words(`-q --quiet --refresh --mixed --soft --hard --merge --keep
      --recurse-submodules -p --patch -N --intent-to-add
      --pathspec-file-nul`),
    read: words("--pathspec-from-file"),
  },
  "git restore": {
    flags: words(`-S --staged -W --worktree --ignore-unmerged --overlay -q
      --quiet --recurse-submodules --progress -m --merge ${PATH_FLAGS}`),
    read: words("-s --source --conflict --pathspec-from-file"),
  },
  "git revert": {
    flags: words(`--quit --continue --abort --skip -n --commit -e --edit -s
      --signoff --rerere-autoupdate -S --gpg-sign --reference`),
    read: words("--cleanup -m --mainline -X --strategy-option"),
    joined: "S",
  },
  "git rm": {
    flags: words(`-n --dry-run -q --quiet --cached -f --force -r
      --ignore-unmatch --sparse --pathspec-file-nul`),
    read: words("--pathspec-from-file"),
  },
  "git stash apply": { flags: words("-q --quiet --index") },
  "git stash pop": { flags: words("-q --quiet --index") },
  "git stash push": {
    flags: words(`-k --keep-index -S --staged -p --patch -q --quiet -u
      --include-untracked -a --all --pathspec-file-nul`),
    read: words("--pathspec-from-file"),
  },
  "git status": {
    flags: words(`-v --verbose -s --short -b --branch --show-stash
      --ahead-behind --porcelain --long -z --null -u --untracked-files
      --ignored --ignore-submodules --column --renames -M --find-renames`),
    joined: "uM",
  },
  "git switch": {
    flags: words(`${CHECKOUT_FLAGS} --discard-changes`),
    read: words("-c --create -C --force-create --conflict --orphan"),
    joined: "t",
  },
  "git tag": {
    flags: words(`-l --list -n -d --delete -v --verify -a --annotate -e
      --edit -s --sign -f --force --create-reflog --column --omit-empty
      --color -i --ignore-case`),
    read: words(`-m --message -F --file --cleanup -u --local-user
      ${REF_FILTERS}`),
    joined: "n",
  },
  "git worktree add": {
    flags: words(`-f --force --orphan -d --detach --checkout --lock -q --quiet
      --track --guess-remote`),
    read: words("-b -B --reason"),
  },
  "git worktree lock": { read: words("--reason") },
  "git worktree move": { flags: words("-f --force") },
  "git worktree remove": { flags: words("-f --force") },
};
