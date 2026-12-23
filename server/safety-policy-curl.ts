// What a curl call reads, writes, uploads and sends, by its options.

import { CURL_LONG_OPTIONS, CURL_VALUE_OPTIONS } from "./curl-options.ts";
import { longReadings } from "./getopt.ts";
import type { ShellWord } from "./safety-policy-words.ts";
import { literalPrefix } from "./safety-policy-options.ts";
import type { ReadWord } from "./safety-policy-programs.ts";

type CurlValue = {
  name: string;
  value: ShellWord;
  /** The argument word that holds the value, and where the value starts in
   *  its text: 0 for a word of its own, after the = or the option letter
   *  for an attached value. */
  word: ShellWord;
  from: number;
  /** curl takes the word as this value under every reading. */
  sure: boolean;
  /** Read through --expand-<option>. */
  expand: boolean;
};

/**
 * A curl call as getopt reads it (getopt.ts): each option value under every
 * option it can belong to, the options that take no value, and the operands
 * (URLs). A word an ambiguous option may take is still read as a word of its
 * own, so the scan stays on every reading. --expand-<option> (curl 8.3) reads
 * as <option>; a value that holds {{name}} is filled in from --variable, a
 * value the hook does not know.
 */
export function curlParse(args: ShellWord[]): {
  values: CurlValue[];
  flags: string[];
  operands: ShellWord[];
  /** The operands after a `--` that ends the options. */
  ended: Set<ShellWord>;
} {
  const values: CurlValue[] = [];
  const flags: string[] = [];
  const operands: ShellWord[] = [];
  const ended = new Set<ShellWord>();
  const unknownExpansion = (value: ShellWord): ShellWord =>
    value.text.includes("{{")
      ? { ...value, dynamic: true, outputAt: [{ at: 0, quoted: true }] }
      : value;
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) continue;
    const text = word.text;
    if (text === "--") {
      for (const rest of args.slice(i + 1).filter((w) => !w.redirect)) {
        operands.push(rest);
        ended.add(rest);
      }
      break;
    }
    if (text.startsWith("--")) {
      const eq = text.indexOf("=");
      let name = text.slice(2, eq === -1 ? undefined : eq);
      const expand = name.startsWith("expand-");
      if (expand) name = name.slice("expand-".length);
      const names = longReadings(name, CURL_LONG_OPTIONS);
      const takes = names
        .filter((name) => CURL_VALUE_OPTIONS.includes(name))
        .map((name) => `--${name}`);
      flags.push(
        ...names
          .filter((name) => !CURL_VALUE_OPTIONS.includes(name))
          .map((name) => `--${name}`),
      );
      const sure = takes.length > 0 && takes.length === names.length;
      if (eq !== -1) {
        const value = { ...word, text: text.slice(eq + 1) };
        for (const name of takes)
          values.push({
            name,
            value: expand ? unknownExpansion(value) : value,
            word,
            from: eq + 1,
            sure,
            expand,
          });
        continue;
      }
      const next = args[i + 1];
      if (!takes.length || !next) continue;
      for (const name of takes)
        values.push({
          name,
          value: expand ? unknownExpansion(next) : next,
          word: next,
          from: 0,
          sure,
          expand,
        });
      if (sure) i++;
      continue;
    }
    if (text.length < 2 || !text.startsWith("-")) {
      if (text !== "-") operands.push(word);
      continue;
    }
    for (let j = 1; j < text.length; j++) {
      if (!CURL_VALUE_SHORT.has(text[j])) {
        flags.push(`-${text[j]}`);
        continue;
      }
      const rest = text.slice(j + 1);
      const value = rest ? { ...word, text: rest } : args[++i];
      if (value)
        values.push({
          name: `-${text[j]}`,
          value,
          word: rest ? word : value,
          from: rest ? j + 1 : 0,
          sure: true,
          expand: false,
        });
      break;
    }
  }
  return { values, flags, operands, ended };
}

export function curlValues(
  args: ShellWord[],
): { name: string; value: ShellWord }[] {
  return curlParse(args).values;
}

// Values that are a file curl sends, or whose text it prints.
const CURL_DATA_OPTIONS = [
  "-d",
  "--data",
  "--data-ascii",
  "--data-binary",
  "--json",
  "-H",
  "--header",
  "--proxy-header",
  "-w",
  "--write-out",
];
const CURL_FILE_OPTIONS = [
  "-T",
  "--upload-file",
  "-K",
  "--config",
  "--etag-compare",
];
// `[name]@file`: an = before the @ makes the rest content.
const CURL_NAMED_FILE_OPTIONS = [
  "--data-urlencode",
  "--url-query",
  "--variable",
];
const CURL_WRITE_OPTIONS = [
  "-o",
  "--output",
  "--output-dir",
  "-D",
  "--dump-header",
  "-c",
  "--cookie-jar",
  "--trace",
  "--trace-ascii",
  "--stderr",
  "--libcurl",
  "--etag-save",
  "--hsts",
  "--alt-svc",
  "--ssl-sessions",
];

/** The files a curl call sends, or prints (-w @file). */
export function curlReads(args: ShellWord[]): string[] {
  const files: string[] = [];
  for (const { name, value } of curlValues(args)) {
    const text = value.text;
    if (CURL_FILE_OPTIONS.includes(name)) files.push(text);
    else if (CURL_DATA_OPTIONS.includes(name)) {
      if (text.startsWith("@")) files.push(text.slice(1));
    } else if (CURL_NAMED_FILE_OPTIONS.includes(name)) {
      const at = text.indexOf("@");
      if (at !== -1 && !text.slice(0, at).includes("="))
        files.push(text.slice(at + 1));
    } else if (name === "-b" || name === "--cookie") {
      // A value without = is a cookie file.
      if (!text.includes("=")) files.push(text);
    } else if (name === "-F" || name === "--form") {
      // name=@file or name=<file, with ;type= and the like after it.
      const content = text.slice(text.indexOf("=") + 1);
      if (text.includes("=") && /^[@<]/.test(content))
        files.push(content.slice(1).split(";")[0]);
    }
  }
  return files;
}

/** The files a curl call writes, -w's %output{FILE} and %output{>>FILE}
 *  included, the file -O names in its directory, and an upload's file:
 *  URL. */
export function curlWrites(args: ShellWord[]): ShellWord[] {
  const out: ShellWord[] = [];
  const { values, flags, operands } = curlParse(args);
  for (const { name, value } of values) {
    // #1 in -o is the text a URL glob ({a,b}, [1-3]) matched, which may hold
    // a / and ..: a name the hook does not know.
    if ((name === "-o" || name === "--output") && /#\d/.test(value.text))
      out.push({
        ...value,
        dynamic: true,
        outputAt: [{ at: 0, quoted: true }],
      });
    else if (CURL_WRITE_OPTIONS.includes(name) && value.text !== "-")
      out.push(value);
    if (name === "-w" || name === "--write-out")
      for (const match of value.text.matchAll(/%output\{(?:>>)?([^}]*)\}/g))
        out.push({
          ...value,
          text: match[1],
          dynamic: /[$`*?[\]{}]/.test(match[1]),
          ...(value.outputAt ? { outputAt: value.outputAt } : {}),
        });
  }
  const urls = [
    ...operands,
    ...values.filter(({ name }) => name === "--url").map((v) => v.value),
  ];
  // An upload to a file: URL writes that file; a URL that ends in / gets
  // the uploaded file's name. Every URL is taken as an upload target.
  const uploads = values
    .filter(({ name }) => name === "-T" || name === "--upload-file")
    .map((v) => v.value);
  for (const url of uploads.length ? urls : [])
    out.push(...curlFileUploads(url, uploads));
  // -O saves each URL under its last path segment, -J under a name the
  // server picks, in --output-dir or the current directory. Every URL is
  // taken as saved, whatever -O it pairs with.
  if (!flags.some((flag) => CURL_REMOTE_NAME_OPTIONS.includes(flag)))
    return out;
  const headerName = flags.some((flag) =>
    ["-J", "--remote-header-name"].includes(flag),
  );
  const directories = values
    .filter(({ name }) => name === "--output-dir")
    .map((v) => v.value);
  for (const url of urls) {
    const name = headerName ? null : curlRemoteName(url);
    // An unknown name is any name in the directory.
    const file = name ?? "*";
    if (!directories.length)
      out.push({ text: `./${file}`, quoted: true, dynamic: name === null });
    for (const directory of directories)
      out.push({
        ...directory,
        text: `${directory.text}/${file}`,
        raw: `${directory.raw ?? directory.text}/${file}`,
        dynamic: Boolean(directory.dynamic) || name === null,
      });
  }
  return out;
}

/** The files an upload to `url` writes: its path when it is a file: URL
 *  (with the uploaded file's name after a trailing /), an unknown target
 *  when the hook cannot tell its scheme or path, else none. */
function curlFileUploads(url: ShellWord, uploads: ShellWord[]): ShellWord[] {
  const unknown: ShellWord = {
    ...url,
    dynamic: true,
    outputAt: [{ at: 0, quoted: true }],
  };
  const expansions = [
    ...(url.refs ?? []).map((ref) => ref.at),
    ...(url.outputAt ?? []).map((output) => output.at),
  ];
  const first = expansions.length ? Math.min(...expansions) : url.text.length;
  // The scheme is the text before the first :. An expansion before it can
  // make it file:, unless the text before the expansion already rules that
  // out.
  const known = url.text.slice(0, first);
  const colon = known.indexOf(":");
  if (colon === -1)
    return first < url.text.length && "file:".startsWith(known.toLowerCase())
      ? [unknown]
      : [];
  if (known.slice(0, colon).toLowerCase() !== "file") return [];
  // A URL glob ({a,b}, [1-3]) can name any file, .. included.
  if (expansions.length || /[{}[\]]/.test(url.text)) return [unknown];
  // file:/path or file://[host]/path; curl decodes %XX in the path.
  let rest = url.text.slice(colon + 1);
  if (rest.startsWith("//")) {
    const slash = rest.indexOf("/", 2);
    rest = slash === -1 ? "" : rest.slice(slash);
  }
  if (!rest.startsWith("/")) return [unknown];
  let path: string;
  try {
    path = decodeURIComponent(rest.split(/[?#]/)[0]);
  } catch {
    return [unknown];
  }
  if (!path.endsWith("/")) return [{ text: path, quoted: true }];
  return uploads.map((upload) => {
    const name = upload.text.split("/").pop() ?? "";
    const literal =
      name &&
      name !== "-" &&
      name !== "." &&
      name !== ".." &&
      !/[$`*?[\]{}]/.test(name);
    return literal
      ? { text: path + name, quoted: true }
      : { text: `${path}*`, quoted: true, dynamic: true };
  });
}

const CURL_REMOTE_NAME_OPTIONS = ["-O", "--remote-name", "--remote-name-all"];

/** The file name -O gives a URL: its last path segment, or null when the
 *  hook does not know it (an expansion, a URL glob, no segment). */
function curlRemoteName(url: ShellWord): string | null {
  if (url.refs?.length || url.outputAt?.length) return null;
  const path = url.text
    .split("#")[0]
    .split("?")[0]
    .replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "");
  if (/[{}[\]]/.test(path)) return null;
  const slash = path.indexOf("/");
  if (slash === -1) return null;
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name && name !== "." && name !== ".." ? name : null;
}

// curl options whose value is text curl sends, or a file it reads; never a
// file it writes. An unknown value of one adds no write.
const CURL_SENT_OPTIONS = [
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
];

/**
 * The argument words curl takes, under every reading, as the value of an
 * option in CURL_SENT_OPTIONS (not through --expand-, whose value can name a
 * variable), or as a URL. A URL whose first character is an expansion, and
 * a --url value, count only with no -O, -T or -K. Each maps to the offset
 * where quotedThroughout starts to read it.
 */
export function curlInertWords(args: ShellWord[]): Map<ShellWord, ReadWord> {
  const words = new Map<ShellWord, ReadWord>();
  const { values, flags, operands, ended } = curlParse(args);
  // -O and -T make a file name from each URL, and a config file can set
  // them: there a URL is no plain read.
  const urlsRead = !(
    flags.some((flag) => CURL_REMOTE_NAME_OPTIONS.includes(flag)) ||
    values.some(({ name }) =>
      ["-T", "--upload-file", "-K", "--config"].includes(name),
    )
  );
  const unsure = new Set<ShellWord>();
  for (const { name, word, from, sure, expand } of values) {
    if (
      sure &&
      !expand &&
      (CURL_SENT_OPTIONS.includes(name) || (name === "--url" && urlsRead))
    )
      words.set(word, { from, ended: true });
    else unsure.add(word);
  }
  for (const word of unsure) words.delete(word);
  for (const word of operands) {
    const expansionFirst =
      word.refs?.some((ref) => ref.at === 0) ||
      word.outputAt?.some((output) => output.at === 0);
    if (
      unsure.has(word) ||
      words.has(word) ||
      !word.text ||
      (expansionFirst && !urlsRead)
    )
      continue;
    words.set(word, { from: literalPrefix(word), ended: ended.has(word) });
  }
  return words;
}

// curl short options that take the next word as their value (curl 8.5.0
// `--help all`). The long ones are in server/curl-options.ts.
const CURL_VALUE_SHORT = new Set("EKCbcdDFPHmoxUQreXYytzTuAw");
