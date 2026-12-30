// ShellCheck over every tracked shell script, with a pinned release of the tool.
//
//   bun run shellcheck [<path>...]
//
// .shellcheckrc holds the rules that are off for all scripts. Every other
// exception is a `# shellcheck` comment beside its line, with the reason.
//
// Not covered: shell in YAML workflows, in TypeScript strings and in a quoted
// string of a script (the canary in deploy/bwrap-apparmor.sh).

import { randomUUID } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { SHEBANG, shellScripts } from "./shell-pipe-grep.ts";

/** Tracked shell scripts that are not checked: path prefix -> why. */
export const NOT_CHECKED: Record<string, string> = {
  "internal-docs/evidence/":
    "records of past experiments, kept as they were run",
};

export const SHELLCHECK_VERSION = "0.12.0";

/** The release archive per `${process.platform}-${process.arch}`. */
export type ShellcheckArchives = Record<
  string,
  { name: string; sha256: string }
>;

export const SHELLCHECK_ARCHIVES: ShellcheckArchives = {
  "linux-x64": {
    name: `shellcheck-v${SHELLCHECK_VERSION}.linux.x86_64.tar.gz`,
    sha256: "11b3672390576d2dc9d7172d52d51a90f917100b07e0f840a1a96bcc6bc9294e",
  },
  "linux-arm64": {
    name: `shellcheck-v${SHELLCHECK_VERSION}.linux.aarch64.tar.gz`,
    sha256: "67c620344c90f87fe229844d537bc45499c9e6bb93efeb136d0ccf05b6f51aed",
  },
  "darwin-x64": {
    name: `shellcheck-v${SHELLCHECK_VERSION}.darwin.x86_64.tar.gz`,
    sha256: "5d7d970bb3b1f4bbc085bb832931732628969873df9e13678cd0204ab540fc65",
  },
  "darwin-arm64": {
    name: `shellcheck-v${SHELLCHECK_VERSION}.darwin.aarch64.tar.gz`,
    sha256: "c014f7e5f766d68c9ce6f2cd322f8c2b7e531dc7ad7f008b30ec76b6d606a307",
  },
};

const DOWNLOAD_TRIES = 3;
const DOWNLOAD_TIMEOUT_MS = 30_000;
// The largest process, on deploy/install.sh, took 390 MB (2026-12-29).
const MAX_PROCESSES = 4;

// A heredoc operator, not a here-string: its dash, then the delimiter with its
// quotes, or a delimiter with a backslash.
const HEREDOC =
  /(?<!<)<<(?!<)(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\([A-Za-z_]\w*)|([A-Za-z_]\w*))/g;

type Heredoc = {
  quoted: boolean;
  delimiter: string;
  /** The body's first line, from 0. */
  start: number;
  /** The line of the closing delimiter, or undefined when there is none. */
  end: number | undefined;
  /** The body, without the leading tabs that `<<-` drops. */
  body: string[];
};

/** The heredocs of a script; one inside another's body does not count. */
function heredocs(source: string): Heredoc[] {
  const lines = source.split("\n");
  const found: Heredoc[] = [];
  let next = 0;
  while (next < lines.length) {
    const line = lines[next++]!;
    if (line.trimStart().startsWith("#")) continue;
    // The bodies of one line's heredocs follow each other.
    for (const [, dash, single, double, escaped, bare] of line.matchAll(
      HEREDOC,
    )) {
      const delimiter = single ?? double ?? escaped ?? bare!;
      const strip = (text: string) => (dash ? text.replace(/^\t+/, "") : text);
      let end: number | undefined;
      for (let i = next; i < lines.length && end === undefined; i++)
        if (strip(lines[i]!) === delimiter) end = i;
      found.push({
        quoted: bare === undefined,
        delimiter,
        start: next,
        end,
        body: lines.slice(next, end).map(strip),
      });
      // `<<` that is no heredoc, such as a shift, has no end.
      if (end !== undefined) next = end + 1;
    }
  }
  return found;
}

/**
 * The scripts that heredocs with a quoted delimiter hold: a body whose first
 * line is a sh or bash shebang. `line` is the body's first line in `source`,
 * from 1. Line N of `text` is line N of `source`, but the shebang is on line 1.
 * Throws when such a heredoc has no end.
 */
export function embeddedScripts(
  source: string,
): { line: number; text: string }[] {
  return heredocs(source)
    .filter(({ quoted, body }) => quoted && SHEBANG.test(body[0] ?? ""))
    .map(({ start, end, delimiter, body }) => {
      if (end === undefined)
        throw new Error(
          `the heredoc at line ${start} has no closing ${delimiter}`,
        );
      const [shebang, ...rest] = body;
      // The shebang takes line 1, so its own line is empty.
      const text = [shebang, ...Array<string>(start).fill(""), ...rest];
      return { line: start + 1, text: text.join("\n") + "\n" };
    });
}

/**
 * The lines, from 1, of the shebangs of scripts in a heredoc with an unquoted
 * delimiter. Bash expands such a body, so it cannot be checked.
 */
export function unquotedScripts(source: string): number[] {
  return heredocs(source)
    .filter(
      ({ quoted, end, body }) =>
        !quoted && end !== undefined && SHEBANG.test(body[0] ?? ""),
    )
    .map(({ start }) => start + 1);
}

/**
 * The shebang lines below the first line that start no script embeddedScripts
 * found and lie in none: the scan of heredocs is no full parser, and a script
 * that it cannot follow must not be left out with no word.
 */
function missedScripts(source: string): { line: number; why: string }[] {
  const embedded = embeddedScripts(source).map(({ line, text }) => ({
    from: line,
    // The text has the line numbers of the source, and ends in a line break.
    to: text.split("\n").length - 1,
  }));
  const unquoted = new Set(unquotedScripts(source));
  return source.split("\n").flatMap((text, index) => {
    const line = index + 1;
    if (line === 1 || !SHEBANG.test(text.replace(/^\t+/, ""))) return [];
    if (embedded.some(({ from, to }) => from <= line && line <= to)) return [];
    const why = unquoted.has(line)
      ? "a script in a heredoc with an unquoted delimiter cannot be checked: quote the delimiter"
      : "a script starts here that shellcheck.ts cannot follow: put it in a heredoc of its own, `<<'NAME'` at the end of a command on one line, with the shebang on the next line";
    return [{ line, why }];
  });
}

export type ScriptToCheck = {
  /** The tracked file, relative to the root. */
  path: string;
  /** Set for an embedded script: its first line in `path`. */
  embeddedAt?: number;
  /** Set for an embedded script: what embeddedScripts gives. */
  text?: string;
};

/** The reason NOT_CHECKED gives for a path, if any. */
function notChecked(path: string): string | undefined {
  return Object.entries(NOT_CHECKED).find(([prefix]) =>
    path.startsWith(prefix),
  )?.[1];
}

/** The body of an embedded script as the file it becomes. */
function bodyOf({ line, text }: { line: number; text: string }): string {
  const lines = text.split("\n");
  return [lines[0], ...lines.slice(line)].join("\n");
}

/**
 * Every tracked shell script less NOT_CHECKED, and each script embedded in one
 * of them, at any depth, unless its body is the text of a script checked here:
 * nothing else reads a copy of one under NOT_CHECKED.
 */
export function scriptsToCheck(root: string): ScriptToCheck[] {
  const sources = new Map(
    shellScripts(root)
      .filter((path) => notChecked(path) === undefined)
      .map((path) => [path, readFileSync(join(root, path), "utf8")]),
  );
  const tracked = new Set(sources.values());
  const scripts: ScriptToCheck[] = [];
  const addEmbedded = (path: string, source: string): void => {
    let embedded: ReturnType<typeof embeddedScripts>;
    try {
      embedded = embeddedScripts(source);
    } catch (error) {
      throw new Error(`${path}: ${(error as Error).message}`, { cause: error });
    }
    for (const script of embedded) {
      if (tracked.has(bodyOf(script))) continue;
      scripts.push({ path, embeddedAt: script.line, text: script.text });
      addEmbedded(path, script.text);
    }
  };
  for (const [path, source] of sources) {
    scripts.push({ path });
    addEmbedded(path, source);
  }
  return scripts;
}

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

/**
 * The path of the pinned binary, `<dir>/<version>-<platform>/shellcheck`.
 * Downloads the archive when it is not there: 3 tries, but a wrong checksum
 * throws at once. Throws when there is no binary to give.
 */
export async function fetchShellcheck(
  dir: string,
  options: {
    /** `${process.platform}-${process.arch}` by default. */
    platform?: string;
    fetch?: (url: string) => Promise<Response>;
    /** SHELLCHECK_ARCHIVES by default. */
    archives?: ShellcheckArchives;
    /** The wait before another try, in milliseconds. */
    retryMs?: number;
  } = {},
): Promise<string> {
  const {
    platform = `${process.platform}-${process.arch}`,
    fetch: get = (url: string) =>
      fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) }),
    archives = SHELLCHECK_ARCHIVES,
    retryMs = 2_000,
  } = options;
  const folder = join(dir, `${SHELLCHECK_VERSION}-${platform}`);
  const binary = join(folder, "shellcheck");
  if (isFile(binary)) return binary;
  const archive = archives[platform];
  if (archive === undefined)
    throw new Error(`no pinned ShellCheck for ${platform}`);

  const url = `https://github.com/koalaman/shellcheck/releases/download/v${SHELLCHECK_VERSION}/${archive.name}`;
  let bytes: Uint8Array | undefined;
  for (let attempt = 1; bytes === undefined; attempt++)
    try {
      const response = await get(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      bytes = new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      if (attempt === DOWNLOAD_TRIES)
        throw new Error(`could not download ${url}: ${why}`, { cause: error });
      await Bun.sleep(retryMs);
    }
  const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  if (sha256 !== archive.sha256)
    throw new Error(
      `${url} has the SHA-256 ${sha256}, not the pinned ${archive.sha256}`,
    );

  // To stdout: nothing of the archive but the binary reaches the disk.
  const tar = Bun.spawnSync(
    ["tar", "-xzOf", "-", `shellcheck-v${SHELLCHECK_VERSION}/shellcheck`],
    { stdin: bytes, stdout: "pipe", stderr: "pipe" },
  );
  if (tar.exitCode !== 0 || tar.stdout.length === 0)
    throw new Error(
      `could not unpack ${archive.name}: ${tar.stderr.toString().trim()}`,
    );
  // Two runs can share the folder: each puts a whole file in place.
  mkdirSync(folder, { recursive: true });
  const staged = `${binary}.${randomUUID()}`;
  try {
    writeFileSync(staged, tar.stdout);
    chmodSync(staged, 0o755);
    renameSync(staged, binary);
  } finally {
    rmSync(staged, { force: true });
  }
  return binary;
}

type Result = { code: 0 | 1 | 2; output: string };

/** One ShellCheck process. */
async function checkScript(
  root: string,
  script: ScriptToCheck,
  binary: string,
): Promise<Result> {
  const { path, text } = script;
  const where =
    script.embeddedAt === undefined
      ? path
      : `${path}:${script.embeddedAt} (embedded script)`;
  // It could switch rules off.
  const { SHELLCHECK_OPTS: _dropped, ...env } = process.env;
  let stdout: string, stderr: string, code: number | null;
  let signal: string | null;
  try {
    const child = Bun.spawn(
      [
        binary,
        `--rcfile=${join(root, ".shellcheckrc")}`,
        "--color=never",
        "-f",
        "gcc",
        "--",
        text === undefined ? path : "-",
      ],
      {
        cwd: text === undefined ? root : join(root, dirname(path)),
        env,
        stdin: text === undefined ? "ignore" : new Blob([text]),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    signal = child.signalCode === null ? null : String(child.signalCode);
  } catch (error) {
    return {
      code: 2,
      output: `${where}: ShellCheck did not start: ${(error as Error).message}\n`,
    };
  }
  const output =
    (text === undefined ? stdout : stdout.replace(/^-:/gm, () => `${path}:`)) +
    stderr;
  if (code === 0 && signal === null) return { code: 0, output };
  if (code === 1 && signal === null) return { code: 1, output };
  return {
    code: 2,
    output: `${output}${where}: ShellCheck could not check it (${signal ?? `exit ${code}`})\n`,
  };
}

/**
 * Checks `paths` with the scripts embedded in them, or everything when `paths`
 * is empty. Code 0: no finding. 1: findings, `<path>:<line>:<col>: ...` in
 * `output`. 2: a script could not be checked, or a path is not one to check.
 *
 * A shebang below the first line that is in no embedded script is a finding
 * too, also in a text that only shows a script.
 *
 * One process per script. A tracked file runs in `root`:
 *   <binary> --rcfile=<root>/.shellcheckrc --color=never -f gcc -- <path>
 * An embedded script comes on stdin, in the folder of its outer file, and the
 * `-:` that starts each output line becomes `<path>:`:
 *   <binary> --rcfile=<root>/.shellcheckrc --color=never -f gcc -- -
 * The child gets no SHELLCHECK_OPTS.
 */
export async function runShellcheck(
  root: string,
  paths: string[],
  binary: string,
): Promise<{ code: number; output: string }> {
  const failed = (output: string) => ({ code: 2, output: `${output}\n` });
  let scripts: ScriptToCheck[];
  try {
    scripts = scriptsToCheck(root);
  } catch (error) {
    return failed((error as Error).message);
  }
  if (paths.length > 0) {
    const known = new Set(scripts.map(({ path }) => path));
    const wanted = new Set(paths.map((path) => path.replace(/^\.\//, "")));
    for (const path of wanted) {
      const why = notChecked(path);
      if (why !== undefined) return failed(`${path} is not checked: ${why}`);
      if (!known.has(path))
        return failed(`${path} is not a tracked shell script`);
    }
    scripts = scripts.filter(({ path }) => wanted.has(path));
  }
  if (scripts.length === 0) return failed("no shell script found");

  const results: Result[] = scripts.map(({ path, text }) => {
    const missed = missedScripts(
      text ?? readFileSync(join(root, path), "utf8"),
    );
    return {
      code: missed.length > 0 ? 1 : 0,
      output: missed
        .map(({ line, why }) => `${path}:${line}:1: error: ${why}\n`)
        .join(""),
    };
  });
  // The longest first, so that none starts last and holds the end back.
  const size = ({ path, text }: ScriptToCheck) =>
    text?.length ?? statSync(join(root, path)).size;
  const queue = scripts
    .map((script, index) => ({ script, index, size: size(script) }))
    .sort((a, b) => b.size - a.size);
  const worker = async () => {
    for (let job = queue.shift(); job !== undefined; job = queue.shift()) {
      const { code, output } = await checkScript(root, job.script, binary);
      const own = results[job.index]!;
      results[job.index] = {
        code: code > own.code ? code : own.code,
        output: own.output + output,
      };
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(MAX_PROCESSES, availableParallelism()) },
      worker,
    ),
  );
  return {
    code: Math.max(...results.map(({ code }) => code)),
    output: results.map(({ output }) => output).join(""),
  };
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  try {
    const paths = process.argv.slice(2);
    const option = paths.find((arg) => arg.startsWith("-"));
    if (option !== undefined) throw new Error(`unknown option ${option}`);
    const binary = await fetchShellcheck(
      // scripts/ci-remote.sh keeps it in a folder that its runs share.
      process.env.ISOMUX_SHELLCHECK_DIR ??
        join(root, "node_modules/.cache/shellcheck"),
    );
    const { code, output } = await runShellcheck(root, paths, binary);
    process.stdout.write(output);
    console.log(
      code === 0
        ? "shellcheck: no findings"
        : code === 1
          ? "✗ shellcheck: fix each finding, or add a `# shellcheck disable=` comment with the reason"
          : "✗ shellcheck: not every script could be checked",
    );
    process.exitCode = code;
  } catch (error) {
    console.error(
      `✗ shellcheck: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 2;
  }
}
