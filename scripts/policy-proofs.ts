// Proves the policy core's properties (server/policy/proofs.ts) with
// `cedar symcc` and cvc5. CI's "policy proofs" stage. The Cedar CLI is
// cedar-policy-cli 4.15.0 built with --features analyze; CEDAR and CVC5 name
// the binaries, else PATH. POLICY_PROOFS_REQUIRED=1 (ci:remote): missing
// tools fail the stage instead of skipping it.
//
//   bun scripts/policy-proofs.ts             run every check
//   bun scripts/policy-proofs.ts --diff REF  for each action, `implies` both
//                                            ways between the rules at REF and
//                                            the tree: the requests a change
//                                            opens or closes (no verdict)

import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { policiesForAction } from "../server/policy/cedar.ts";
import {
  ACTION_TYPES,
  POLICY_ACTIONS,
  type PolicyAction,
} from "../server/policy/core.ts";
import {
  PROPERTY_CHECKS,
  type PropertyCheck,
} from "../server/policy/proofs.ts";
import { findProofTools, type ProofTools } from "./policy-proof-tools.ts";

export { findProofTools, type ProofTools };

export type SymccOutcome = "holds" | "fails";

const ROOT = join(import.meta.dir, "..");
const RULE_DIR = join(ROOT, "server/policy/rules");
const PROPERTY_DIR = join(ROOT, "server/policy/properties");
// One check takes well under a second (internal-docs/evidence/policy-core);
// the limit only stops a solver that hangs.
const CHECK_TIMEOUT_MS = 300_000;

// The symcc calls at once: each is one cedar and one cvc5 process, most of
// its time process start and schema load, and the stage runs beside bun test
// (8 workers on the 28-thread CI desktop).
export const MAX_PROOF_WORKERS = 4;
export function proofWorkers(threads = availableParallelism()): number {
  return Math.max(1, Math.min(MAX_PROOF_WORKERS, Math.floor(threads / 6)));
}

// Runs `run` on each job, at most `workers` at once (at least 1): one promise
// per job, in job order, each with a handler attached so a rejection the
// caller has not awaited yet does not end the process. After a rejection no
// new job starts, and the jobs not started reject with the same error.
// `settled` resolves when every started job has settled.
function pool<J, R>(
  jobs: readonly J[],
  workers: number,
  run: (job: J) => Promise<R>,
): { results: Promise<R>[]; settled: Promise<void> } {
  const deferred = jobs.map(() => Promise.withResolvers<R>());
  const results = deferred.map(({ promise }) => {
    promise.catch(() => {});
    return promise;
  });
  let next = 0;
  let failure: { error: unknown } | null = null;
  const lane = async () => {
    while (failure === null && next < jobs.length) {
      const i = next++;
      try {
        deferred[i]!.resolve(await run(jobs[i]!));
      } catch (error) {
        failure ??= { error };
        deferred[i]!.reject(error);
      }
    }
  };
  const lanes = Math.min(Math.max(1, Math.floor(workers)), jobs.length);
  const settled = Promise.all(Array.from({ length: lanes }, lane)).then(() => {
    if (failure !== null)
      for (let i = next; i < jobs.length; i++)
        deferred[i]!.reject(failure.error);
  });
  return { results, settled };
}

// Each result in job order, as soon as its turn comes; a rejection is thrown
// only after every started job has settled.
async function inOrder<R>(
  { results, settled }: { results: Promise<R>[]; settled: Promise<void> },
  each: (result: R) => void,
): Promise<void> {
  try {
    for (const result of results) each(await result);
  } finally {
    await settled;
  }
}

// The verdict line of symcc: "✓ <what>: VERIFIED" or "✗ <what>: DOES NOT
// HOLD". Words in a counterexample are not a verdict.
const VERDICT_RE = /^[✓✗] [^\n]*: (VERIFIED|DOES NOT HOLD)\s*$/mu;

// VERIFIED is holds, DOES NOT HOLD is fails; anything else is null (symcc
// exits 0 on both, so the text is the verdict).
export function parseSymccOutcome(output: string): SymccOutcome | null {
  const verdict = VERDICT_RE.exec(output)?.[1];
  if (verdict === "VERIFIED") return "holds";
  if (verdict === "DOES NOT HOLD") return "fails";
  return null;
}

// The errors of the check list: an expect "fails" without a task, a repeated
// name, a property file that does not exist.
export function validateChecks(
  checks: readonly PropertyCheck[],
  propertyDir: string,
): string[] {
  const errors: string[] = [];
  const names = new Set<string>();
  for (const check of checks) {
    if (names.has(check.name)) errors.push(`${check.name}: the name repeats`);
    names.add(check.name);
    if (check.expect === "fails" && !check.task)
      errors.push(
        `${check.name}: a known failure names the task that fixes it`,
      );
    if (!existsSync(join(propertyDir, check.property)))
      errors.push(`${check.name}: no property file ${check.property}`);
  }
  return errors;
}

function shippedRules(ruleDir: string): string {
  return readdirSync(ruleDir)
    .filter((name) => name.endsWith(".cedar"))
    .sort()
    .map((name) => readFileSync(join(ruleDir, name), "utf8"))
    .join("\n");
}

// One `cedar symcc` call for `action`; the outcome, or null with the output
// when it gave no verdict.
async function symcc(
  tools: ProofTools,
  schema: string,
  action: PolicyAction,
  args: string[],
): Promise<{ outcome: SymccOutcome | null; output: string }> {
  const types = ACTION_TYPES[action];
  const child = Bun.spawn(
    [
      tools.cedar,
      "symcc",
      "--cvc5-path",
      tools.cvc5,
      "--principal-type",
      types.principal,
      "--action",
      `Action::"${action}"`,
      "--resource-type",
      types.resource,
      "-s",
      schema,
      "--error-format",
      "plain",
      "--counterexample",
      ...args,
    ],
    { stdout: "pipe", stderr: "pipe", timeout: CHECK_TIMEOUT_MS },
  );
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const output = `${out}${err}`;
  return { outcome: code === 0 ? parseSymccOutcome(output) : null, output };
}

function tail(output: string): string {
  const lines = output.trimEnd().split("\n");
  return (lines.length > 0 && lines[0] !== "" ? lines : ["(no output)"])
    .slice(0, 20)
    .map((line) => `    ${line}`)
    .join("\n");
}

type Job = {
  label: string;
  want: SymccOutcome;
  why: string;
  action: PolicyAction;
  args: string[];
};

// Runs every check, up to `workers` symcc calls at once, and logs each line
// in job order with the time of its own call; the exit code: 0 when each
// outcome is the expected one, 1 otherwise (an unparseable output too).
export async function runProofs(opts: {
  tools: ProofTools;
  checks: readonly PropertyCheck[];
  actions: readonly PolicyAction[];
  ruleDir: string;
  propertyDir: string;
  log: (line: string) => void;
  /** The symcc calls at once; default proofWorkers(). */
  workers?: number;
}): Promise<number> {
  const { tools, log } = opts;
  const invalid = validateChecks(opts.checks, opts.propertyDir);
  for (const error of invalid) log(`✗ ${error}`);
  if (invalid.length > 0) return 1;
  const schema = join(opts.ruleDir, "policy.cedarschema");
  const rulesText = shippedRules(opts.ruleDir);
  const workers = opts.workers ?? proofWorkers();
  const started = performance.now();
  const dir = mkdtempSync(join(tmpdir(), "policy-proofs-"));
  let failed = 0;
  // A check whose expected outcome is a failure says so when it passes.
  const known = (want: SymccOutcome) =>
    want === "fails" ? " (does not hold, as expected)" : "";
  const seconds = (ms: number) => `${(ms / 1000).toFixed(2)} s`;
  const time = (ms: number) => `(${seconds(ms)})`;
  const report = (
    job: Job,
    got: { outcome: SymccOutcome | null; output: string; ms: number },
  ) => {
    if (got.outcome === job.want) {
      log(`✓ ${job.label}${known(job.want)} ${time(got.ms)}`);
      return;
    }
    failed += 1;
    log(
      `✗ ${job.label}: ${got.outcome === null ? "no verdict" : `${got.outcome}, expected ${job.want}`} (${job.why}) ${time(got.ms)}`,
    );
    log(tail(got.output));
  };
  const jobs: Job[] = [];
  try {
    const rules = join(dir, "rules.cedar");
    writeFileSync(rules, rulesText);
    for (const action of opts.actions) {
      // never-errors takes one policy: each policy whose scope has the action.
      const policies = Object.entries(policiesForAction(rulesText, action));
      for (const [id, policy] of policies) {
        const file = join(dir, `${action} ${id}.cedar`);
        writeFileSync(file, policy);
        jobs.push({
          label: `${action}: ${id} never errors`,
          want: "holds",
          why: "a rule that can error",
          action,
          args: ["never-errors", "-p", file],
        });
      }
      jobs.push({
        label: `${action}: always-denies`,
        want: "fails",
        why: "rules that deny every request make every property hold with no meaning",
        action,
        args: ["always-denies", "-p", rules],
      });
    }
    for (const check of opts.checks)
      jobs.push({
        label: `${check.name}${check.task ? ` (known failure, task ${check.task})` : ""}`,
        want: check.expect,
        why:
          check.expect === "fails"
            ? `a known failure, task ${check.task}: when it holds, update server/policy/proofs.ts`
            : `rules/*.cedar do not imply properties/${check.property}`,
        action: check.action,
        args: [
          "implies",
          "--policies1",
          rules,
          "--policies2",
          join(opts.propertyDir, check.property),
        ],
      });
    await inOrder(
      pool(jobs, workers, async (job) => {
        const start = performance.now();
        const got = await symcc(tools, schema, job.action, job.args);
        return { job, got: { ...got, ms: performance.now() - start } };
      }),
      ({ job, got }) => report(job, got),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const summary = `${jobs.length} checks, ${seconds(performance.now() - started)}`;
  log(
    failed === 0
      ? `policy proofs: all as expected (${summary})`
      : `policy proofs: ${failed} unexpected (${summary})`,
  );
  return failed === 0 ? 0 : 1;
}

// For each action, `implies` both ways between the rules at `ref` and the
// tree: each counterexample is a request the change opens or closes.
async function diffRules(
  tools: ProofTools,
  ref: string,
  log: (line: string) => void,
): Promise<number> {
  const listed = Bun.spawnSync(
    ["git", "ls-tree", "--name-only", ref, "server/policy/rules/"],
    { cwd: ROOT },
  );
  if (listed.exitCode !== 0) {
    log(`✗ cannot read the rules at ${ref}: ${listed.stderr.toString()}`);
    return 1;
  }
  const old = listed.stdout
    .toString()
    .split("\n")
    .filter((path) => path.endsWith(".cedar"))
    .sort()
    .map((path) =>
      Bun.spawnSync(["git", "show", `${ref}:${path}`], {
        cwd: ROOT,
      }).stdout.toString(),
    )
    .join("\n");
  const dir = mkdtempSync(join(tmpdir(), "policy-diff-"));
  try {
    const before = join(dir, "before.cedar");
    const after = join(dir, "after.cedar");
    writeFileSync(before, old);
    writeFileSync(after, shippedRules(RULE_DIR));
    const schema = join(RULE_DIR, "policy.cedarschema");
    const jobs = POLICY_ACTIONS.flatMap((action) =>
      (
        [
          [after, before, "opens"],
          [before, after, "closes"],
        ] as const
      ).map(([from, to, what]) => ({ action, from, to, what })),
    );
    await inOrder(
      pool(jobs, proofWorkers(), async (job) => ({
        job,
        got: await symcc(tools, schema, job.action, [
          "implies",
          "--policies1",
          job.from,
          "--policies2",
          job.to,
        ]),
      })),
      ({ job: { action, what }, got }) =>
        log(
          got.outcome === "holds"
            ? `= ${action}: the change ${what} no request`
            : got.outcome === "fails"
              ? `! ${action}: the change ${what} a request:\n${tail(got.output)}`
              : `? ${action}: no verdict:\n${tail(got.output)}`,
        ),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return 0;
}

// The stage's exit code for `env`: missing tools are 0 (skipped) unless
// POLICY_PROOFS_REQUIRED=1, then 1.
export async function main(
  argv: readonly string[],
  env: Record<string, string | undefined>,
): Promise<number> {
  const log = (line: string) => console.log(line);
  const tools = findProofTools(env);
  if (!tools) {
    const required = env.POLICY_PROOFS_REQUIRED === "1";
    log(
      `${required ? "✗" : "↷"} policy proofs: no Cedar CLI or cvc5 (set CEDAR and CVC5, or put cedar and cvc5 on PATH)`,
    );
    return required ? 1 : 0;
  }
  if (argv[0] === "--diff") {
    if (!argv[1]) {
      log("usage: bun scripts/policy-proofs.ts --diff <ref>");
      return 2;
    }
    return diffRules(tools, argv[1], log);
  }
  return runProofs({
    tools,
    checks: PROPERTY_CHECKS,
    actions: POLICY_ACTIONS,
    ruleDir: RULE_DIR,
    propertyDir: PROPERTY_DIR,
    log,
  });
}

if (import.meta.main)
  process.exit(await main(process.argv.slice(2), process.env));
