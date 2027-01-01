import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { heapEnv } from "./heap-report";

const repoRoot = join(import.meta.dirname, "..");

/** The parts of a lint of the whole tree, in the order lint.ts reports them. */
export const PARTS = ["main", "ui", "untyped"] as const;
export type Part = (typeof PARTS)[number];

/** One ESLint process of a part. */
export type Step = {
  code: number;
  /** Ends only after this event (see `events` of lintShell). */
  after?: string;
  /** Takes 0.3 s more, so that a process which must wait for it shows. */
  slow?: boolean;
  /** The lines its heaps write to the heap report; none when absent. */
  heaps?: string[];
};

/** The steps of each part, in order; a part left out ends once with 0. */
export type Script = Partial<Record<Part, Step[]>>;

/**
 * Runs `command` in the repository through sh, with a fake `bun x` on PATH
 * for ESLint, and records each `bun x` call.
 *
 * `script` is the exit codes of the calls in order, for a lint whose processes
 * run one after the other, or the steps of each part. `events` then holds
 * "start <part>" and "end <part>" as they came; a step whose `after` does not
 * come within about 2 seconds, less than a test's limit, adds "no <event>" and
 * ends.
 *
 * `caller` runs it as CI does, with the heap report asked for by the caller;
 * `report` is then the text of that report. `left` names what the run left in
 * its temporary folder.
 */
export async function lintShell(
  command: string,
  script: number[] | Script,
  { caller = false }: { caller?: boolean } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "lint-shell-test-"));
  try {
    writeFileSync(join(dir, "calls"), "");
    writeFileSync(join(dir, "events"), "");
    if (Array.isArray(script))
      writeFileSync(join(dir, "codes"), script.join("\n") + "\n");
    else
      for (const part of PARTS)
        (script[part] ?? [{ code: 0 }]).forEach((step, index) => {
          const file = join(dir, `${part}.${index + 1}`);
          writeFileSync(`${file}.code`, String(step.code));
          if (step.after) writeFileSync(`${file}.after`, step.after);
          if (step.slow) writeFileSync(`${file}.slow`, "");
          if (step.heaps)
            writeFileSync(`${file}.heaps`, step.heaps.join("\n") + "\n");
        });
    const fake = join(dir, "bin");
    mkdirSync(fake);
    writeFileSync(
      join(fake, "bun"),
      [
        "#!/bin/sh",
        '[ "$1" = x ] || exec "$LINT_REAL_BUN" "$@"',
        'echo "$*" >> "$LINT_FAKE/calls"',
        'if [ -e "$LINT_FAKE/codes" ]; then',
        '  n=$(wc -l < "$LINT_FAKE/calls")',
        '  exit "$(sed -n "${n}p" "$LINT_FAKE/codes")"',
        "fi",
        // The part, from the paths ESLint gets: the root, ui/ or the globs.
        "part=untyped",
        'for arg in "$@"; do',
        '  case "$arg" in .) part=main ;; ui) part=ui ;; esac',
        "done",
        // Two processes of one part never run at once, so this count is safe.
        'echo x >> "$LINT_FAKE/$part.runs"',
        'step="$LINT_FAKE/$part.$(wc -l < "$LINT_FAKE/$part.runs" | tr -d " ")"',
        'echo "start $part" >> "$LINT_FAKE/events"',
        'if [ -e "$step.slow" ]; then sleep 0.3; fi',
        'if [ -e "$step.after" ]; then',
        '  event=$(cat "$step.after")',
        "  tries=0",
        '  until grep -qx "$event" "$LINT_FAKE/events"; do',
        "    tries=$((tries + 1))",
        '    if [ "$tries" -gt 100 ]; then',
        '      echo "no $event" >> "$LINT_FAKE/events"',
        "      break",
        "    fi",
        "    sleep 0.02",
        "  done",
        "fi",
        'if [ -e "$step.heaps" ]; then',
        '  cat "$step.heaps" >> "$ISOMUX_HEAP_REPORT"',
        "fi",
        'echo "end $part" >> "$LINT_FAKE/events"',
        // A run past the script: a code no case expects.
        'exit "$(cat "$step.code" 2>/dev/null || echo 99)"',
        "",
      ].join("\n"),
    );
    chmodSync(join(fake, "bun"), 0o755);
    // `bun run` puts a node shim of its own, which holds the real bun, first on
    // the PATH when it finds no node. A node here keeps the fake bun first.
    writeFileSync(
      join(fake, "node"),
      "#!/bin/sh\necho 'lint test: no node in this test' >&2\nexit 127\n",
    );
    chmodSync(join(fake, "node"), 0o755);
    // Only the host tools the shell and the fake need, so the PATH holds no
    // host node on any machine.
    const tools = join(dir, "tools");
    mkdirSync(tools);
    for (const name of [
      "sh",
      "bash",
      "git",
      "wc",
      "sed",
      "tr",
      "cat",
      "grep",
      "sleep",
    ]) {
      const path = Bun.which(name, { PATH: "/usr/bin:/bin" });
      if (!path) throw new Error(`lintShell: no ${name} in /usr/bin or /bin`);
      symlinkSync(path, join(tools, name));
    }
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env))
      if (
        value !== undefined &&
        key !== "ISOMUX_HEAP_REPORT" &&
        key !== "NODE" &&
        !key.startsWith("npm_")
      )
        env[key] = value;
    const report = join(dir, "caller.heap");
    if (caller) Object.assign(env, heapEnv(report, env.NODE_OPTIONS));
    const temp = join(dir, "tmp");
    mkdirSync(temp);
    env.TMPDIR = temp;
    env.PATH = `${fake}:${tools}`;
    env.LINT_FAKE = dir;
    // The clone can limit its heavy runs (scripts/box-slot.sh): no wait here.
    env.ISOMUX_BOX_SLOT = "1";
    env.LINT_REAL_BUN = process.execPath;
    const child = Bun.spawn(["sh", "-c", command], {
      cwd: repoRoot,
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const lines = (name: string) =>
      readFileSync(join(dir, name), "utf8").split("\n").filter(Boolean);
    return {
      code,
      calls: lines("calls"),
      events: lines("events"),
      report: existsSync(report) ? readFileSync(report, "utf8") : "",
      left: readdirSync(temp),
      stdout,
      stderr,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * One recorded ESLint call: its paths from the repository's root ("" is the
 * root), the patterns it ignores, its threads, and its other flags.
 */
export function eslintCall(call: string) {
  const [x, eslint, ...args] = call.split(" ");
  if (x !== "x" || eslint !== "eslint")
    throw new Error(`not an ESLint call: ${call}`);
  const parsed = {
    paths: [] as string[],
    ignored: [] as string[],
    threads: "",
    flags: [] as string[],
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--ignore-pattern") parsed.ignored.push(args[++i]);
    else if (arg.startsWith("--concurrency="))
      parsed.threads = arg.slice("--concurrency=".length);
    else if (arg.startsWith("-")) parsed.flags.push(arg);
    else parsed.paths.push(relative(repoRoot, resolve(repoRoot, arg)));
  }
  parsed.paths.sort();
  parsed.flags.sort();
  return parsed;
}

/** The part of the whole tree that a recorded ESLint call lints. */
export function callPart(call: string): Part {
  const { paths } = eslintCall(call);
  if (paths.includes("")) return "main";
  return paths.includes("ui") ? "ui" : "untyped";
}
