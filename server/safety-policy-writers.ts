// The programs that write files through a grammar of their own (tasks
// dcfc28eb, 62ca8f2b), by name: one record per program, read by every
// check (writeTargets, readOnlyWords, optionLayout, codeOption, the
// unknown-word rule and the environment check), so a program cannot be
// known to one check and missing from another.

import { ARCHIVER_GRAMMARS } from "./safety-policy-archivers.ts";
import {
  layoutReads,
  type ReadWord,
  type WriterGrammar,
} from "./safety-policy-options.ts";
import { PACKERS } from "./safety-policy-packers.ts";
import type { EffectiveCommand, ShellWord } from "./safety-policy-shell.ts";

for (const name of Object.keys(PACKERS))
  if (Object.hasOwn(ARCHIVER_GRAMMARS, name))
    throw new Error(`safety policy: two grammars for ${name}`);
const WRITERS: Record<string, WriterGrammar> = {
  ...ARCHIVER_GRAMMARS,
  ...PACKERS,
};

/** The grammar of a program that writes through its own words. */
export function writerGrammar(name: string): WriterGrammar | undefined {
  return Object.hasOwn(WRITERS, name) ? WRITERS[name] : undefined;
}

/** Every program name the registry holds. */
export const WRITER_NAMES = Object.keys(WRITERS);

const argsOf = (command: EffectiveCommand) =>
  command.args.filter((word) => !word.redirect);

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
