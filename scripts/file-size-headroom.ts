// The file size headroom check, in the gate and in ci:remote (task
// 7c822650). ESLint's max-lines rule warns only over MAX_FILE_LINES, and CI's
// lint runs with --quiet, so nobody sees a file come near the limit. This
// warns about each file the diff makes grow to FILE_SIZE_WARN_AT of the limit
// or more, so the worker who adds the lines sees it at the gate and Isomux
// Main at the merge. It only warns: max-lines is a warning rule, except for
// server/agent-manager.ts, whose own limit is an error.
//
//   bun scripts/file-size-headroom.ts <base> [<head>]
//
// compares each code file the diff from <base> to <head> (HEAD when not
// given) changes. A renamed file counts from its old path. It prints one ⚠
// line per file that grew into the band, or one line that says the check
// ran, and exits 0; it exits 2 when git fails. It imports nothing from the
// repo: ci-remote-fixture.ts copies it into its fixtures alone.
import { spawnSync } from "node:child_process";

/** The max of the max-lines rule for all files in eslint.config.js. */
export const MAX_FILE_LINES = 3000;

/** The share of MAX_FILE_LINES from which a file that grows warns. */
export const FILE_SIZE_WARN_AT = 0.8;

/** The files max-lines reads, as in eslint.config.js. */
const CODE = /\.(ts|tsx|js|mjs|cjs)$/;
/** The message catalogs, which eslint.config.js exempts from max-lines. */
const EXEMPT = /^shared\/i18n\/(en|es|ca|zh)\.ts$/;
/** ESLint's line breaks (lineBreakPattern in eslint/lib/shared/ast-utils.js). */
const LINE_BREAK = /\r\n|[\r\n\u2028\u2029]/u;

/** One changed file: its text at the base and at head (undefined: absent). */
export type FileSizeChange = {
  path: string;
  before: string | undefined;
  after: string | undefined;
};

/** A file in the band that grew: its line counts. */
export type FileSizeWarning = {
  path: string;
  before: number;
  after: number;
};

/** The line count of `text` as ESLint's max-lines rule counts it. */
export function eslintLineCount(text: string): number {
  const lines = text.split(LINE_BREAK);
  // max-lines does not count the empty line after a last line break.
  return lines.length > 1 && lines.at(-1) === ""
    ? lines.length - 1
    : lines.length;
}

/** Whether the max-lines rule reads the file at `path`. */
export function countsForFileSize(path: string): boolean {
  return CODE.test(path) && !EXEMPT.test(path);
}

/**
 * The files whose line count at head is FILE_SIZE_WARN_AT of MAX_FILE_LINES
 * or more and larger than at the base. A new file counts from 0; a deleted
 * file never warns.
 */
export function fileSizeHeadroom(changes: FileSizeChange[]): FileSizeWarning[] {
  const limit = MAX_FILE_LINES * FILE_SIZE_WARN_AT;
  const count = (text: string | undefined) =>
    text === undefined ? 0 : eslintLineCount(text);
  const warnings: FileSizeWarning[] = [];
  for (const { path, before, after } of changes) {
    if (after === undefined || !countsForFileSize(path)) continue;
    const sizes = { path, before: count(before), after: count(after) };
    if (sizes.after >= limit && sizes.after > sizes.before)
      warnings.push(sizes);
  }
  return warnings;
}

function git(...args: string[]): { ok: boolean; out: string } {
  const r = spawnSync("git", args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  return { ok: r.status === 0, out: r.stdout ?? "" };
}

/** A file's text at a commit, or undefined when the commit does not hold it. */
function fileAt(rev: string, path: string): string | undefined {
  const r = git("show", `${rev}:${path}`);
  return r.ok ? r.out : undefined;
}

/** The commit `rev` names, or undefined. */
function commitOf(rev: string): string | undefined {
  const r = git("rev-parse", "--verify", "--quiet", `${rev}^{commit}`);
  return r.ok ? r.out.trim() : undefined;
}

/**
 * The code files the diff from `base` to `head` adds or changes, each with
 * the path it had at the base: a renamed file keeps its old path there.
 * Undefined when git fails.
 */
function changedFiles(
  base: string,
  head: string,
): { path: string; basePath: string | undefined }[] | undefined {
  const diff = git(
    "diff",
    "--name-status",
    "-z",
    "-M",
    "--diff-filter=ACMRT",
    base,
    head,
  );
  if (!diff.ok) return undefined;
  // -z: "<status>\0<path>\0", and for a rename or a copy
  // "<status>\0<old path>\0<new path>\0".
  const fields = diff.out.split("\0");
  const files: { path: string; basePath: string | undefined }[] = [];
  for (let i = 0; i + 1 < fields.length;) {
    const status = fields[i];
    if (status.startsWith("R") || status.startsWith("C")) {
      const [from, to] = [fields[i + 1], fields[i + 2]];
      // A copy leaves its source in place: the new file counts from 0.
      files.push({
        path: to,
        basePath: status.startsWith("R") ? from : undefined,
      });
      i += 3;
    } else {
      files.push({ path: fields[i + 1], basePath: fields[i + 1] });
      i += 2;
    }
  }
  return files.filter(({ path }) => countsForFileSize(path));
}

function main(args: string[]): number {
  if (args.length < 1 || args.length > 2) {
    console.log("usage: bun scripts/file-size-headroom.ts <base> [<head>]");
    return 2;
  }
  const base = commitOf(args[0]);
  if (base === undefined) {
    console.log(`✗ file-size-headroom: ${args[0]} is not a commit`);
    return 2;
  }
  const headArg = args[1] ?? "HEAD";
  const head = commitOf(headArg);
  if (head === undefined) {
    console.log(`✗ file-size-headroom: ${headArg} is not a commit`);
    return 2;
  }
  const files = changedFiles(base, head);
  if (files === undefined) {
    console.log(`✗ file-size-headroom: git diff from ${args[0]} failed`);
    return 2;
  }
  const warnings = fileSizeHeadroom(
    files.map(({ path, basePath }) => ({
      path,
      before: basePath === undefined ? undefined : fileAt(base, basePath),
      after: fileAt(head, path),
    })),
  );
  const share = FILE_SIZE_WARN_AT * 100;
  if (warnings.length === 0) {
    console.log(
      `→ file size: ${files.length} code files changed, none grew to ${share}% of the ${MAX_FILE_LINES}-line limit`,
    );
    return 0;
  }
  for (const { path, before, after } of warnings) {
    // Under the limit the share is the whole message; over it, the growth
    // and the advice follow.
    console.log(
      after > MAX_FILE_LINES
        ? `⚠ ${path}: ${after} lines, over the ${MAX_FILE_LINES}-line limit, ${after - before} more than at the base: do not make it longer; splitting it is a task of its own`
        : `⚠ ${path}: ${after} lines, ${Math.floor((after / MAX_FILE_LINES) * 100)}% of the ${MAX_FILE_LINES}-line limit`,
    );
  }
  return 0;
}

if (import.meta.main) {
  let code: number;
  try {
    code = main(process.argv.slice(2));
  } catch (error) {
    console.log(`✗ file-size-headroom failed: ${String(error)}`);
    code = 2;
  }
  process.exit(code);
}
