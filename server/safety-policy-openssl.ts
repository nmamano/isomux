// What an openssl call writes: its output options, and the names rehash makes.

import type { EffectiveCommand, ShellWord } from "./safety-policy-words.ts";

// openssl options that name a file openssl writes. Every subcommand, and
// each cipher and digest name, parses its options with one parser, and an
// option a subcommand does not take ends the run before it writes, so the
// list holds for every subcommand.
const OPENSSL_WRITE_OPTIONS = [
  "out",
  "keyout",
  "keylogfile",
  "sess_out",
  "msgfile",
  "writerand",
  "outdir",
  "certsout",
  "CAserial",
  "srpvfile",
  "outpubkey",
  "reqout",
  "respout",
  "certout",
  "chainout",
  "extracertsout",
  "cacertsout",
  "newkeyout",
  "srvcertout",
  "newwithnew",
  "newwithold",
  "oldwithnew",
  "crlout",
  "template",
  "keyspec",
  "reqout_only",
  "rspout",
];
// The options that write stdout for the value `-`; every other option opens
// a file named `-`.
const OPENSSL_STDOUT_OPTIONS = ["out", "keyout"];
// cmp's options that take a list of files, split on commas and whitespace.
const OPENSSL_LIST_OPTIONS = ["reqout", "rspout"];

/** The part of a word from start to end, with its references. */
function wordPart(word: ShellWord, start: number, end: number): ShellWord {
  const inside = (at: number) => at >= start && at < end;
  return {
    text: word.text.slice(start, end),
    quoted: word.quoted,
    ...(word.dynamic ? { dynamic: true } : {}),
    ...(word.refs
      ? {
          refs: word.refs
            .filter((ref) => inside(ref.at))
            .map((ref) => ({
              ...ref,
              at: ref.at - start,
              ...(ref.end === undefined ? {} : { end: ref.end - start }),
            })),
        }
      : {}),
    ...(word.quotedAt
      ? { quotedAt: word.quotedAt.filter(inside).map((at) => at - start) }
      : {}),
    ...(word.outputAt
      ? {
          outputAt: word.outputAt
            .filter((o) => inside(o.at))
            .map((o) => ({ ...o, at: o.at - start })),
        }
      : {}),
  };
}

/** Each option of an openssl call (`-name v`, `-name=v`, `--name v`,
 *  `--name=v`) with its value. Every word is read: options after an operand
 *  or `--` make openssl fail, so reading them only over-reads. */
function opensslOptions(
  args: ShellWord[],
): { name: string; value: ShellWord | undefined }[] {
  const found: { name: string; value: ShellWord | undefined }[] = [];
  args.forEach((word, i) => {
    const match = /^--?([A-Za-z0-9_-]+)(=?)/.exec(word.text);
    if (!match) return;
    const next = args[i + 1];
    const value = match[2]
      ? wordPart(word, match[0].length, word.text.length)
      : next && !next.redirect
        ? next
        : undefined;
    found.push({ name: match[1], value });
  });
  return found;
}

/**
 * The files an openssl call writes from its words: each write option's
 * value, x509's serial file named from -CA, cms and smime -signer under
 * -verify, and the names rehash makes in each directory it is given.
 */
export function opensslWrites(args: ShellWord[]): ShellWord[] {
  const plain = args.filter((word) => !word.redirect);
  const subcommand = plain[0]?.text;
  if (subcommand === "rehash") return rehashWrites(plain.slice(1));
  const options = opensslOptions(plain);
  const out: ShellWord[] = [];
  const value = (name: string) =>
    options.filter((o) => o.name === name && o.value).map((o) => o.value!);
  for (const { name, value: word } of options) {
    if (!word || !OPENSSL_WRITE_OPTIONS.includes(name)) continue;
    if (word.text === "-" && OPENSSL_STDOUT_OPTIONS.includes(name)) continue;
    if (!OPENSSL_LIST_OPTIONS.includes(name)) {
      out.push(word);
      continue;
    }
    for (const part of word.text.matchAll(/[^,\s]+/g))
      out.push(wordPart(word, part.index, part.index + part[0].length));
  }
  // x509 -CA keeps its serial in a file named from the CA's: openssl cuts
  // the name at its last `.`, anywhere in the path, and adds `.srl`.
  if (subcommand === "x509" && !value("CAserial").length)
    for (const ca of value("CA")) {
      const dot = ca.text.lastIndexOf(".");
      const stem = wordPart(ca, 0, dot === -1 ? ca.text.length : dot);
      out.push({ ...stem, text: `${stem.text}.srl` });
    }
  // Under -verify, -signer names the file the signer certificates go to.
  if (
    (subcommand === "cms" || subcommand === "smime") &&
    options.some((o) => o.name === "verify")
  )
    out.push(...value("signer"));
  return out;
}

/** rehash and c_rehash make names in each directory operand. */
export function rehashWrites(args: ShellWord[]): ShellWord[] {
  return args
    .filter((word) => !word.redirect && !word.text.startsWith("-"))
    .map((directory) => ({
      ...directory,
      text: `${directory.text}/*`,
      ...(directory.raw ? { raw: `${directory.raw}/*` } : {}),
      dynamic: true,
    }));
}

/** rehash or c_rehash with no directory operand: it links into each
 *  directory of SSL_CERT_DIR. */
export function rehashesCertDirectories(command: EffectiveCommand): boolean {
  const plain = command.args.filter((word) => !word.redirect);
  if (command.name === "openssl") {
    if (plain[0]?.text !== "rehash") return false;
    plain.shift();
  } else if (command.name !== "c_rehash") return false;
  return rehashWrites(plain).length === 0;
}
