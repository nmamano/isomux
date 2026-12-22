// The programs that write files through a grammar of their own (tasks
// dcfc28eb, 62ca8f2b), by name: one record per program, read by every
// check (writeTargets, readOnlyWords, optionLayout, codeOption, the
// unknown-word rule and the environment check), so a program cannot be
// known to one check and missing from another.

import { ARCHIVER_GRAMMARS } from "./safety-policy-archivers.ts";
import { AWK_COMMANDS } from "./shell-wrappers.ts";
import {
  layoutReads,
  type ReadWord,
  type WriterGrammar,
} from "./safety-policy-options.ts";
import { PACKERS } from "./safety-policy-packers.ts";
import { SCRIPTED_GRAMMARS } from "./safety-policy-scripted.ts";
import type { EffectiveCommand, ShellWord } from "./safety-policy-words.ts";

for (const name of [...Object.keys(PACKERS), ...Object.keys(SCRIPTED_GRAMMARS)])
  if (
    Object.hasOwn(ARCHIVER_GRAMMARS, name) ||
    (Object.hasOwn(PACKERS, name) && Object.hasOwn(SCRIPTED_GRAMMARS, name))
  )
    throw new Error(`safety policy: two grammars for ${name}`);
const WRITERS: Record<string, WriterGrammar> = {
  ...ARCHIVER_GRAMMARS,
  ...PACKERS,
  ...SCRIPTED_GRAMMARS,
};

/** The grammar of a program that writes through its own words. */
export function writerGrammar(name: string): WriterGrammar | undefined {
  return Object.hasOwn(WRITERS, name) ? WRITERS[name] : undefined;
}

/** Every program name the registry holds. */
export const WRITER_NAMES = Object.keys(WRITERS);

// A grammar that reads stdin text gets the stdin word too.
const argsOf = (command: EffectiveCommand) =>
  command.args.filter(
    (word) =>
      !word.redirect ||
      (writerGrammar(command.name)?.stdin &&
        word.redirect === "string" &&
        word.stdin),
  );

/** The files and trees a call writes, without its redirects. */
export function writerWrites(command: EffectiveCommand): ShellWord[] {
  return writerGrammar(command.name)?.writes(argsOf(command)) ?? [];
}

/** The words a call only reads. The caller drops its write targets. */
export function writerReads(
  command: EffectiveCommand,
): Map<ShellWord, ReadWord> {
  const grammar = writerGrammar(command.name);
  if (!grammar) return new Map();
  const args = argsOf(command);
  return (
    grammar.reads?.(args) ??
    layoutReads(grammar.layout(args), grammar.writeValues)
  );
}

/** The option that makes a call run a program or write where the hook
 *  cannot follow. */
export function writerCode(command: EffectiveCommand): string | null {
  return writerGrammar(command.name)?.code?.(argsOf(command)) ?? null;
}

/** The environment variables that add options to a program. */
export function writerVariables(name: string): readonly string[] {
  return writerGrammar(name)?.variables ?? [];
}

// Commands whose positional operands are write targets. Interpreters, text
// processors, dd and truncate need command-specific handling in writeTargets:
// their operands are programs, input files or option values, not destinations.
export const WRITE_COMMANDS = [
  "cp",
  "mv",
  "rm",
  "mkdir",
  "rmdir",
  "touch",
  "chmod",
  "chown",
  "tee",
  "install",
  "rsync",
  "scp",
  "ln",
];

/** Commands that read an unknown word that may start with - as an option,
 *  and take `--` to end their options before it (tasks 19bcd751,
 *  fbfeac7f, dcfc28eb). find and openssl take no `--`, and unzip reads -d
 *  after it. */
export const DASH_COMMANDS = [
  ...WRITER_NAMES.filter((name) => writerGrammar(name)?.dash),
  ...WRITE_COMMANDS,
  "curl",
  ...AWK_COMMANDS,
  "sed",
  "sort",
  "shuf",
  "wget",
  "truncate",
];
