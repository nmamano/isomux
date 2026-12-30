// The programs that only read with some of their options (task b5a8eaad):
// findmnt, lsblk, journalctl and systemctl. The read list
// (safety-policy-read-only.ts) holds a program whole; these are read by
// their options, and systemctl by its verb. An option a table does not hold
// makes the call one that can write, so a table holds only options that are
// known to read, by their full name.

import type { ShellWord } from "./safety-policy-words.ts";
import { leadingGlob } from "./safety-policy-expansion.ts";
import { layoutWith, type OptionTable } from "./safety-policy-options.ts";
import { literalTilde } from "./safety-policy-quoting.ts";

type ReaderTable = OptionTable & {
  flags: ReadonlySet<string>;
  /** The first operand is a verb, and these only read. */
  verbs?: ReadonlySet<string>;
};

/** The option names in a table's text: `-u --unit`. */
const names = (text: string): ReadonlySet<string> =>
  new Set(text.trim().split(/\s+/));

// Left out: -F/--tab-file, which prints parts of the file it names.
const FINDMNT: ReaderTable = {
  flags: names(`
    -s --fstab -m --mtab -k --kernel -A --all -a --ascii -b --bytes
    -C --nocanonicalize -c --canonicalize -D --df -e --evaluate
    -f --first-only -i --invert -J --json -l --list -n --noheadings
    --output-all -P --pairs --pseudo --shadowed -R --submounts -r --raw
    --real --tree -U --uniq -u --notruncate -v --nofsroot -y --shell
    -x --verify --verbose --vfs-all -h --help -V --version --poll`),
  value: names(`
    -w --timeout -d --direction -N --task -O --options -o --output
    -S --source -T --target -M --mountpoint -t --types`),
  optional: names("-p"),
};

// Left out: --sysroot, which reads another folder as the system's root.
const LSBLK: ReaderTable = {
  flags: names(`
    -A --noempty -D --discard -J --json -M --merge -O --output-all
    -P --pairs -S --scsi -N --nvme -v --virtio --tree -a --all -b --bytes
    -d --nodeps -f --fs -i --ascii -l --list -m --perms -n --noheadings
    -p --paths -r --raw -s --inverse -t --topology -y --shell -z --zoned
    -h --help -V --version`),
  value: names(`
    -E --dedup -I --include -e --exclude -o --output -w --width -x --sort`),
  optional: names("-T"),
};

// Left out: the options that write (--cursor-file, the vacuum, rotate,
// flush, sync, key and catalog update ones) and those that read another
// folder, file, image or machine as the journal.
const JOURNALCTL: ReaderTable = {
  flags: names(`
    --system --user -m --merge --boot --case-sensitive -k --dmesg --lines
    -r --reverse --show-cursor --utc -x --catalog --no-hostname --no-full
    -l --full -a --all -f --follow --no-tail --truncate-newline -q --quiet
    --no-pager -e --pager-end -h --help --version -N --fields --list-boots
    --disk-usage --verify --header --list-catalog --dump-catalog
    -0 -1 -2 -3 -4 -5 -6 -7 -8 -9`),
  value: names(`
    --namespace -S --since -U --until -c --cursor --after-cursor -u --unit
    --user-unit -t --identifier -p --priority --facility -g --grep
    -o --output --output-fields -F --field`),
  // -b and --boot also take a next word such as -1. journalctl has no
  // digit options, so the digits above stand for that number.
  optional: names("-b -n"),
};

// Left out: the options of the verbs that change something, and those that
// name another host, machine, folder or image.
const SYSTEMCTL: ReaderTable = {
  flags: names(`
    -h --help --version --system --user --failed -a --all -l --full
    -r --recursive --reverse --after --before --with-dependencies
    --show-types --value -q --quiet --no-warn --wait --no-legend --no-pager
    --no-ask-password --plain`),
  value: names(`
    -t --type --state -p --property -P --legend -n --lines -o --output
    --timestamp`),
  // help runs man. show-environment prints the manager's variables.
  verbs: names(`
    status show cat is-active is-enabled is-failed is-system-running
    get-default list-units list-unit-files list-timers list-sockets
    list-paths list-automounts list-jobs list-dependencies`),
};

const TABLES: Record<string, ReaderTable> = {
  findmnt: FINDMNT,
  lsblk: LSBLK,
  journalctl: JOURNALCTL,
  systemctl: SYSTEMCTL,
};

/** Whether bash may make the word another text than it shows, other than
 *  the names a glob in it matches. */
const unread = (word: ShellWord): boolean =>
  Boolean(
    word.refs?.length ||
    word.outputAt?.length ||
    word.open !== undefined ||
    (word.dynamic && /[$`{}]/.test(word.raw ?? "$")),
  );

/** Whether bash may give the word a first character it does not show, so that
 *  it can be an option: from a glob, or from the value of HOME for a ~. */
const unknownStart = (word: ShellWord): boolean =>
  leadingGlob(word) || (word.text.startsWith("~") && !literalTilde(word));

/** Whether this is a call of one of these programs whose every word the check
 *  knows to only read. Any other call counts as one that can write. */
export function optionReaderCall(name: string, args: ShellWord[]): boolean {
  const table = Object.hasOwn(TABLES, name) ? TABLES[name] : undefined;
  if (!table) return false;
  const words = args.filter((word) => !word.redirect);
  if (words.some(unread)) return false;
  const layout = layoutWith(table, words);
  if (layout.unknownAt !== undefined) return false;
  // A glob gives any number of words, so one in an option's place or as its
  // whole value moves the words after it. After known text (--unit=iso*, an
  // operand iso*) each word it gives starts with that text.
  if ([...layout.values].some((word) => word.dynamic)) return false;
  if (
    layout.operands.some(
      (word) => !layout.ended.has(word) && unknownStart(word),
    )
  )
    return false;
  const verb = layout.operands[0];
  return !table.verbs || !verb || table.verbs.has(verb.text);
}
