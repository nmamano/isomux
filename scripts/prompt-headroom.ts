// The headroom check for the system prompt, in the gate and in ci:remote
// (task f0a2e8c3). The cap test warns when a rendered prompt is over
// SYSTEM_PROMPT_WARN_AT of its cap, and nobody reads the warning; this fails
// the diff that makes such a size grow, so the worker who adds a line cuts
// one in the same task (task 3886eae4).
//
//   bun scripts/prompt-headroom.ts <base> [<head>]
//
// measures the base and head commits (head: HEAD when not given): each is
// copied out of git (server/ and shared/, the prompt's import graph) into a
// temp dir, and a child bun with a minimal env and a fresh office home runs
// that commit's largestSystemPromptSizes (server/system-prompt-size.ts). It
// prints one line per size over the share that grew, and exits 1 on any;
// otherwise one line with the sizes at head, and exits 0. A base without the
// size module is not measured (exit 0). Exit 2: the check could not run. It
// imports only the caps module: the size module loads the whole server,
// which reads the env at load.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PRIVILEGED_SECTION_CAP,
  SYSTEM_PROMPT_CAPS,
  SYSTEM_PROMPT_WARN_AT,
} from "../server/system-prompt-caps.ts";
import type { SystemPromptSizes } from "../server/system-prompt-size.ts";

/** A size over the share of its cap that grew: its bytes at base and head. */
export type PromptHeadroomViolation = {
  size: keyof SystemPromptSizes;
  before: number;
  after: number;
  cap: number;
};

const SIZES = ["claude", "codex", "opencode", "privileged"] as const;
const CAPS: SystemPromptSizes = {
  ...SYSTEM_PROMPT_CAPS,
  privileged: PRIVILEGED_SECTION_CAP,
};

/**
 * The sizes over SYSTEM_PROMPT_WARN_AT of their cap at head that are larger
 * than at the base.
 */
export function promptHeadroom(
  before: SystemPromptSizes,
  after: SystemPromptSizes,
): PromptHeadroomViolation[] {
  const violations: PromptHeadroomViolation[] = [];
  for (const size of SIZES) {
    const cap = CAPS[size];
    if (after[size] > cap * SYSTEM_PROMPT_WARN_AT && after[size] > before[size])
      violations.push({ size, before: before[size], after: after[size], cap });
  }
  return violations;
}

const SIZE_MODULE = "server/system-prompt-size.ts";
/** Everything the prompt imports lives here (checked: a missing import fails). */
const SOURCE_DIRS = ["server", "shared"];
const CHILD_TIMEOUT_MS = 60_000;

class CheckError extends Error {}

function git(...args: string[]): { ok: boolean; out: string; err: string } {
  const r = spawnSync("git", args, { encoding: "utf8" });
  return { ok: r.status === 0, out: r.stdout ?? "", err: r.stderr ?? "" };
}

const hasSizeModule = (rev: string) =>
  git("cat-file", "-e", `${rev}:${SIZE_MODULE}`).ok;

function parseSizes(line: string | undefined): SystemPromptSizes | undefined {
  if (line === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  const record = value as Record<string, unknown>;
  const sizes = {} as SystemPromptSizes;
  for (const size of SIZES) {
    const n = record[size];
    if (typeof n !== "number" || !Number.isFinite(n)) return undefined;
    sizes[size] = n;
  }
  return sizes;
}

/** The sizes the commit `rev` renders, measured in a copy outside the checkout. */
function measure(rev: string, label: string, top: string): SystemPromptSizes {
  const scratch = mkdtempSync(join(tmpdir(), "isomux-prompt-headroom-"));
  try {
    const root = join(scratch, "tree");
    const home = join(scratch, "home");
    mkdirSync(root);
    mkdirSync(home);
    // git archive refuses a path the commit does not hold.
    const listed = git("ls-tree", "--name-only", rev, "--", ...SOURCE_DIRS);
    if (!listed.ok)
      throw new CheckError(`could not list ${label}: ${listed.err.trim()}`);
    const dirs = listed.out.split("\n").filter(Boolean);
    const archive = spawnSync(
      "bash",
      [
        "-c",
        'set -o pipefail; git archive "$1" -- "${@:3}" | tar -x -C "$2"',
        "archive",
        rev,
        root,
        ...dirs,
      ],
      { encoding: "utf8" },
    );
    if (archive.status !== 0)
      throw new CheckError(
        `could not copy ${label} out of git: ${archive.stderr.trim()}`,
      );
    const modules = join(top, "node_modules");
    if (existsSync(modules)) symlinkSync(modules, join(root, "node_modules"));
    const env: Record<string, string> = { ISOMUX_HOME: home };
    for (const key of ["PATH", "HOME", "TMPDIR"]) {
      const value = process.env[key];
      if (value !== undefined) env[key] = value;
    }
    const code = `const m = await import(${JSON.stringify(join(root, SIZE_MODULE))});
console.log(JSON.stringify(m.largestSystemPromptSizes()));`;
    const child = spawnSync(process.execPath, ["--eval", code], {
      cwd: root,
      env,
      encoding: "utf8",
      timeout: CHILD_TIMEOUT_MS,
    });
    const output = `${child.stdout ?? ""}${child.stderr ?? ""}`.trim();
    if (child.error || child.status !== 0)
      throw new CheckError(
        `measuring ${label} failed (${child.error ? String(child.error) : `exit ${child.status}`}):\n${output}`,
      );
    const last = (child.stdout ?? "")
      .split("\n")
      .filter((l) => l.trim() !== "")
      .at(-1);
    const sizes = parseSizes(last);
    if (!sizes)
      throw new CheckError(
        `measuring ${label} printed no sizes (claude, codex, opencode, privileged as numbers):\n${output}`,
      );
    return sizes;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const NAMES: Record<keyof SystemPromptSizes, string> = {
  claude: "system prompt, claude",
  codex: "system prompt, codex",
  opencode: "system prompt, opencode",
  privileged: "privileged section",
};

function main(args: string[]): number {
  if (args.length < 1 || args.length > 2) {
    console.log("usage: bun scripts/prompt-headroom.ts <base> [<head>]");
    return 2;
  }
  const base = git("rev-parse", "--verify", "--quiet", `${args[0]}^{commit}`);
  if (!base.ok) {
    console.log(`✗ prompt-headroom: ${args[0]} is not a commit`);
    return 2;
  }
  const headArg = args[1] ?? "HEAD";
  const head = git("rev-parse", "--verify", "--quiet", `${headArg}^{commit}`);
  if (!head.ok) {
    console.log(`✗ prompt-headroom: ${headArg} is not a commit`);
    return 2;
  }
  const headSha = head.out.trim();
  const top = git("rev-parse", "--show-toplevel");
  if (!top.ok) {
    console.log("✗ prompt-headroom: not in a git checkout");
    return 2;
  }
  const baseSha = base.out.trim();
  const share = SYSTEM_PROMPT_WARN_AT * 100;
  // Lanes that left main before the size module landed.
  if (!hasSizeModule(baseSha)) {
    console.log(
      `→ system prompt: ${args[0]} has no ${SIZE_MODULE}, not measured`,
    );
    return 0;
  }
  if (!hasSizeModule(headSha)) {
    console.log(
      `✗ prompt-headroom: ${headArg} has no ${SIZE_MODULE}, the check cannot run`,
    );
    return 2;
  }
  let before: SystemPromptSizes;
  let after: SystemPromptSizes;
  try {
    before = measure(baseSha, args[0], top.out.trim());
    after = measure(headSha, headArg, top.out.trim());
  } catch (error) {
    if (!(error instanceof CheckError)) throw error;
    console.log(`✗ prompt-headroom: ${error.message}`);
    return 2;
  }
  const violations = promptHeadroom(before, after);
  if (violations.length === 0) {
    console.log(
      `→ system prompt: claude ${after.claude} of ${CAPS.claude} B, codex ${after.codex} of ${CAPS.codex}, opencode ${after.opencode} of ${CAPS.opencode}, privileged section ${after.privileged} of ${CAPS.privileged}; none over ${share}% grew`,
    );
    return 0;
  }
  for (const { size, before: b, after: a, cap } of violations) {
    const pct = ((a / cap) * 100).toFixed(1);
    console.log(
      `✗ ${NAMES[size]}: ${b} -> ${a} of ${cap} B (${pct}%), over ${share}% of the cap, and it grew. Cut a line, or move how-to detail to a reference page.`,
    );
  }
  return 1;
}

if (import.meta.main) {
  let code: number;
  try {
    code = main(process.argv.slice(2));
  } catch (error) {
    console.log(`✗ prompt-headroom failed: ${String(error)}`);
    code = 2;
  }
  process.exit(code);
}
