// The policy proofs runner (scripts/policy-proofs.ts) and its CI stage
// (task 00d83732), with a fake `cedar` that answers like `cedar symcc`: it
// exits 0 on both VERIFIED and DOES NOT HOLD, so the text is the verdict.

import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { policyProofsRun, runPipeline, type StageResult } from "./ci";
import {
  findProofTools,
  main,
  parseSymccOutcome,
  proofWorkers,
  runProofs,
  validateChecks,
} from "./policy-proofs.ts";
import {
  policiesForAction,
  shippedPolicyText,
} from "../server/policy/cedar.ts";
import { POLICY_IDS, type PolicyAction } from "../server/policy/core.ts";
import {
  PROPERTY_CHECKS,
  type PropertyCheck,
} from "../server/policy/proofs.ts";

const RULE_DIR = new URL("../server/policy/rules/", import.meta.url).pathname;
const PROPERTY_DIR = new URL("../server/policy/properties/", import.meta.url)
  .pathname;

const VERIFIED = "✓ Policy set 1 implies policy set 2: VERIFIED";
const NOT_HOLD = `✗ Policy set 1 implies policy set 2: DOES NOT HOLD
  Counterexample found:
principal: ApiToken::"VERIFIED", action: Action::"writeMemory", resource: Agent::""`;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "policy-proofs-"));
  dirs.push(dir);
  return dir;
}

describe("parseSymccOutcome", () => {
  test("reads the verdict line, not words in a counterexample", () => {
    expect(parseSymccOutcome(VERIFIED)).toBe("holds");
    expect(parseSymccOutcome("✓ Policy never errors: VERIFIED")).toBe("holds");
    // The counterexample names an entity "VERIFIED".
    expect(parseSymccOutcome(NOT_HOLD)).toBe("fails");
    expect(parseSymccOutcome("")).toBeNull();
    expect(parseSymccOutcome("error: failed to parse schema")).toBeNull();
  });
});

describe("validateChecks", () => {
  test("refuses an expected failure without a task, a repeated name and a missing property file", () => {
    const dir = tempDir();
    writeFileSync(
      join(dir, "p1.cedar"),
      "permit (principal, action, resource);",
    );
    const ok: PropertyCheck = {
      name: "a",
      action: "route.call",
      property: "p1.cedar",
      expect: "holds",
    };
    expect(validateChecks([ok], dir)).toEqual([]);
    expect(
      validateChecks(
        [ok, { ...ok, name: "b", expect: "fails", task: "df0026db" }],
        dir,
      ),
    ).toEqual([]);
    expect(
      validateChecks([{ ...ok, expect: "fails" }], dir).length,
    ).toBeGreaterThan(0);
    expect(validateChecks([ok, ok], dir).length).toBeGreaterThan(0);
    expect(
      validateChecks([{ ...ok, property: "missing.cedar" }], dir).length,
    ).toBeGreaterThan(0);
  });

  test("the shipped check list is valid", () => {
    expect(PROPERTY_CHECKS.length).toBeGreaterThan(0);
    expect(validateChecks(PROPERTY_CHECKS, PROPERTY_DIR)).toEqual([]);
  });
});

// A fake cedar. It logs one line per call: the subcommand, the action
// (Action::"<name>" in any argument) and the property (the `prop-id:` line in
// any file argument; for never-errors, the @id of its one policy), and prints the verdict the responses file gives that
// key: VERIFIED, NOT_HOLD, GARBAGE, or EXIT (no output, exit 2). Default:
// always-denies does not hold, everything else holds.
function fakeTools(dir: string): { cedar: string; cvc5: string } {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const cedar = join(bin, "cedar");
  writeFileSync(
    cedar,
    `#!/bin/bash
kind=""; action="-"; prop="-"; files=()
for a in "$@"; do
  case "$a" in never-errors|always-denies|implies|equivalent) kind="$a";; esac
  if [[ "$a" =~ Action::\\"([^\\"]+)\\" ]]; then action="\${BASH_REMATCH[1]}"; fi
  if [[ -f "$a" ]]; then
    p=$(grep -o 'prop-id: [a-z0-9-]*' "$a" | head -1 | cut -d' ' -f2)
    if [[ -n "$p" ]]; then prop="$p"; fi
    files+=("$a")
  fi
done
# never-errors takes one policy: name it by its @id.
if [[ "$kind" == "never-errors" ]]; then
  for f in "\${files[@]}"; do
    id=$(grep -o '@id("[^"]*")' "$f" | head -1 | cut -d'"' -f2)
    if [[ -n "$id" ]]; then prop="$id"; fi
  done
fi
key="$kind $action $prop"
echo "$key" >> "${dir}/calls.log"
v=$(awk -F'|' -v k="$key" '$1==k{print $2; exit}' "${dir}/responses" 2>/dev/null)
if [[ -z "$v" ]]; then
  if [[ "$kind" == "always-denies" ]]; then v=NOT_HOLD; else v=VERIFIED; fi
fi
case "$v" in
  VERIFIED) echo "✓ Policy set 1 implies policy set 2: VERIFIED";;
  NOT_HOLD) printf '%s\\n' "✗ Policy set 1 implies policy set 2: DOES NOT HOLD" "  Counterexample found:";;
  GARBAGE) echo "thread 'main' panicked";;
  EXIT) exit 2;;
esac
exit 0
`,
  );
  const cvc5 = join(bin, "cvc5");
  writeFileSync(cvc5, "#!/bin/sh\necho 'This is cvc5 version 1.4.2'\n");
  chmodSync(cedar, 0o755);
  chmodSync(cvc5, 0o755);
  return { cedar, cvc5 };
}

describe("runProofs", () => {
  const ACTIONS: PolicyAction[] = ["route.call", "agent.fit"];
  const CHECKS: PropertyCheck[] = [
    { name: "c1", action: "route.call", property: "p1.cedar", expect: "holds" },
    {
      name: "c2",
      action: "route.call",
      property: "p2.cedar",
      expect: "fails",
      task: "df0026db",
    },
    { name: "c3", action: "agent.fit", property: "p3.cedar", expect: "holds" },
  ];

  function setup(responses: string[]) {
    const dir = tempDir();
    const tools = fakeTools(dir);
    const props = join(dir, "properties");
    mkdirSync(props);
    for (const p of ["p1", "p2", "p3"])
      writeFileSync(
        join(props, `${p}.cedar`),
        `// prop-id: ${p}\npermit (principal, action, resource);\n`,
      );
    writeFileSync(
      join(dir, "responses"),
      responses.map((r) => `${r}\n`).join(""),
    );
    const lines: string[] = [];
    const run = () =>
      runProofs({
        tools,
        checks: CHECKS,
        actions: ACTIONS,
        ruleDir: RULE_DIR,
        propertyDir: props,
        log: (line) => lines.push(line),
      });
    const calls = () =>
      readFileSync(join(dir, "calls.log"), "utf8")
        .split("\n")
        // A call with no symcc subcommand (a version probe) is not a check.
        .filter((line) => line !== "" && !line.startsWith(" "))
        .sort();
    return { run, calls, lines };
  }

  test("every outcome as expected: exit 0, and each action gets never-errors and always-denies", async () => {
    const s = setup(["implies route.call p2|NOT_HOLD"]);
    expect(await s.run()).toBe(0);
    // never-errors takes one policy: one call per policy in the action's
    // scope.
    const text = shippedPolicyText();
    const neverErrors = ACTIONS.flatMap((action) =>
      Object.keys(policiesForAction(text, action)).map(
        (id) => `never-errors ${action} ${id}`,
      ),
    );
    expect(neverErrors.length).toBeGreaterThan(ACTIONS.length);
    expect(s.calls()).toEqual(
      [
        "always-denies agent.fit -",
        "always-denies route.call -",
        "implies agent.fit p3",
        "implies route.call p1",
        "implies route.call p2",
        ...neverErrors,
      ].sort(),
    );
  });

  test.each([
    [
      "a property that should hold does not",
      ["implies route.call p2|NOT_HOLD", "implies agent.fit p3|NOT_HOLD"],
      "c3",
    ],
    ["a known failure starts to hold (its fix must update the list)", [], "c2"],
    [
      "rules that deny every request (vacuity)",
      ["implies route.call p2|NOT_HOLD", "always-denies agent.fit -|VERIFIED"],
      "agent.fit",
    ],
    [
      "a rule that can error",
      [
        "implies route.call p2|NOT_HOLD",
        `never-errors route.call ${POLICY_IDS.repliesOnly}|NOT_HOLD`,
      ],
      POLICY_IDS.repliesOnly,
    ],
    [
      "output with no verdict",
      ["implies route.call p2|NOT_HOLD", "implies route.call p1|GARBAGE"],
      "c1",
    ],
    [
      "a crash with no output",
      ["implies route.call p2|NOT_HOLD", "implies route.call p1|EXIT"],
      "c1",
    ],
  ])("%s: exit 1, and the log names it", async (_name, responses, named) => {
    const s = setup(responses);
    expect(await s.run()).toBe(1);
    expect(s.lines.some((line) => line.includes(named))).toBe(true);
  });
});

// The pool (task 2c965200): runProofs runs up to `workers` symcc calls at
// once, logs the lines in job-list order as soon as each one's turn comes,
// and each check line ends with that call's own time. A second fake cedar,
// with one action and two small rules, so the job list is short and known.
// Files in its dir: `sleeps` (key|seconds), `barrier` (the first N calls
// wait, up to 1.5 s, until N calls started), `die` (after the call with this key
// ends, the fake deletes itself, so the next spawn fails with ENOENT). It
// writes `peaks` (the calls in flight, sampled twice per call), `ends` (the
// key of each call that ended, in end order) and `kept` (key and whether its
// input file was still there after its sleep).
function poolTools(dir: string): { cedar: string; cvc5: string } {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  mkdirSync(join(dir, "inflight"));
  const cedar = join(bin, "cedar");
  writeFileSync(
    cedar,
    `#!/bin/bash
D="${dir}"
kind=""; prop="-"; input=""
for a in "$@"; do
  case "$a" in never-errors|always-denies|implies) kind="$a";; esac
  if [[ -f "$a" && "$a" == *.cedar ]]; then
    p=$(grep -o 'prop-id: [a-z0-9-]*' "$a" | head -1 | cut -d' ' -f2)
    if [[ -n "$p" ]]; then prop="$p"; fi
    if [[ "$kind" == "never-errors" ]]; then
      id=$(grep -o '@id("[^"]*")' "$a" | head -1 | cut -d'"' -f2)
      if [[ -n "$id" ]]; then prop="$id"; fi
    fi
    if [[ -z "$input" ]]; then input="$a"; fi
  fi
done
key="$kind $prop"
inflight() { local f=("$D"/inflight/*); echo "\${#f[@]}"; }
touch "$D/inflight/$$"
echo x >> "$D/started"
n=$(wc -l < "$D/started")
barrier=$(cat "$D/barrier")
if (( n <= barrier )); then
  # Wait up to 1.5 s (bash's clock, in microseconds).
  end=$(( \${EPOCHREALTIME/./} + 1500000 ))
  while (( $(wc -l < "$D/started") < barrier && \${EPOCHREALTIME/./} < end )); do
    sleep 0.01
  done
fi
inflight >> "$D/peaks"
s=$(awk -F'|' -v k="$key" '$1==k{print $2; exit}' "$D/sleeps")
sleep "\${s:-0}"
inflight >> "$D/peaks"
if [[ -f "$input" ]]; then echo "$key|yes" >> "$D/kept"; else echo "$key|no" >> "$D/kept"; fi
echo "$key" >> "$D/ends"
rm -f "$D/inflight/$$"
if [[ -f "$D/die" && "$key" == "$(cat "$D/die")" ]]; then rm -f "$0"; fi
if [[ "$kind" == "always-denies" ]]; then
  printf '%s\\n' "✗ Policy set 1 implies policy set 2: DOES NOT HOLD" "  Counterexample found:"
else
  echo "✓ Policy set 1 implies policy set 2: VERIFIED"
fi
exit 0
`,
  );
  const cvc5 = join(bin, "cvc5");
  writeFileSync(cvc5, "#!/bin/sh\necho 'This is cvc5 version 1.4.2'\n");
  chmodSync(cedar, 0o755);
  chmodSync(cvc5, 0o755);
  return { cedar, cvc5 };
}

describe("runProofs pool", () => {
  const RULES = `@id("r-one")
permit (principal, action == Action::"route.call", resource);
@id("r-two")
permit (principal, action == Action::"route.call", resource);
`;
  const PROPS = ["p1", "p2", "p3", "p4"];
  // The job list in order: never-errors per policy, always-denies, then the
  // checks. Each job's key in the fake, and the word that names it in its
  // log line.
  const JOBS = [
    { key: "never-errors r-one", name: "r-one" },
    { key: "never-errors r-two", name: "r-two" },
    { key: "always-denies -", name: "always-denies" },
    ...PROPS.map((p) => ({ key: `implies ${p}`, name: `c-${p}` })),
  ];

  function setup(opts: {
    barrier?: number;
    sleeps?: Record<string, number>;
    die?: string;
    failing?: string;
  }) {
    const dir = tempDir();
    const tools = poolTools(dir);
    const ruleDir = join(dir, "rules");
    mkdirSync(ruleDir);
    writeFileSync(join(ruleDir, "rules.cedar"), RULES);
    writeFileSync(join(ruleDir, "policy.cedarschema"), "");
    const props = join(dir, "properties");
    mkdirSync(props);
    for (const p of PROPS)
      writeFileSync(
        join(props, `${p}.cedar`),
        `// prop-id: ${p}\npermit (principal, action, resource);\n`,
      );
    writeFileSync(join(dir, "barrier"), `${opts.barrier ?? 0}\n`);
    writeFileSync(
      join(dir, "sleeps"),
      Object.entries(opts.sleeps ?? {})
        .map(([k, s]) => `${k}|${s}\n`)
        .join(""),
    );
    if (opts.die) writeFileSync(join(dir, "die"), `${opts.die}\n`);
    const checks: PropertyCheck[] = PROPS.map((p) =>
      p === opts.failing
        ? {
            name: `c-${p}`,
            action: "route.call",
            property: `${p}.cedar`,
            expect: "fails",
            task: "abcdefab",
          }
        : {
            name: `c-${p}`,
            action: "route.call",
            property: `${p}.cedar`,
            expect: "holds",
          },
    );
    const lines: { line: string; at: number }[] = [];
    const runOpts = (workers: number) => ({
      tools,
      checks,
      actions: ["route.call"] as PolicyAction[],
      ruleDir,
      propertyDir: props,
      workers,
      log: (line: string) => lines.push({ line, at: performance.now() }),
    });
    const run = (workers: number) => runProofs(runOpts(workers));
    const read = (name: string) => {
      try {
        return readFileSync(join(dir, name), "utf8")
          .split("\n")
          .filter((l) => l !== "");
      } catch {
        return [];
      }
    };
    // The log lines of the checks (a failure's output tail is indented, the
    // summary is last), each with the job it names.
    const checkLines = () =>
      lines
        .slice(0, -1)
        .filter((l) => !l.line.startsWith(" "))
        .map((l) => ({
          ...l,
          job: JOBS.findIndex((j) => l.line.includes(j.name)),
        }));
    return { run, runOpts, read, lines, checkLines };
  }

  // The seconds a check line ends with, as "(<n> s)".
  function seconds(line: string): number {
    const m = /\((\d+(?:\.\d+)?) s\)\s*$/.exec(line);
    if (!m) throw new Error(`no time at the end of: ${line}`);
    return Number(m[1]);
  }

  test("the job list is the one these tests assume", () => {
    expect(Object.keys(policiesForAction(RULES, "route.call"))).toEqual([
      "r-one",
      "r-two",
    ]);
  });

  test.each([1, 3])(
    "workers=%i: exactly that many calls run at once, never more",
    async (workers) => {
      const s = setup({ barrier: workers });
      expect(await s.run(workers)).toBe(0);
      expect(s.read("ends").length).toBe(JOBS.length);
      expect(Math.max(...s.read("peaks").map(Number))).toBe(workers);
    },
    15_000,
  );

  test("workers=0 runs the checks one at a time instead of waiting forever", async () => {
    const s = setup({});
    const hung = new Promise<"hung">((r) => setTimeout(() => r("hung"), 3000));
    expect(await Promise.race([s.run(0), hung])).toBe(0);
    expect(Math.max(...s.read("peaks").map(Number))).toBe(1);
  });

  test("lines follow the job list, not the end order, and each is logged when its turn comes", async () => {
    // Earlier jobs end later; the last job ends last of all.
    const s = setup({
      sleeps: {
        "never-errors r-one": 0.25,
        "never-errors r-two": 0.15,
        "always-denies -": 0.05,
        "implies p4": 1.0,
      },
    });
    expect(await s.run(JOBS.length)).toBe(0);
    const ends = s.read("ends");
    // The enabling condition: the calls did not end in job-list order.
    expect(ends.indexOf("never-errors r-two")).toBeLessThan(
      ends.indexOf("never-errors r-one"),
    );
    expect(ends.at(-1)).toBe("implies p4");
    const checks = s.checkLines();
    expect(checks.map((c) => c.job)).toEqual(JOBS.map((_, i) => i));
    // The first line did not wait for the last call: about 0.75 s apart.
    const summary = s.lines.at(-1)!.at;
    expect(summary - checks[0]!.at).toBeGreaterThan(400);
  });

  test("each check line, passed or failed, ends with that call's own time; the summary has the count and the total", async () => {
    // One at a time, each call 0.25 s: a time counted from the queue
    // would grow by 0.25 s per job.
    const s = setup({
      sleeps: Object.fromEntries(JOBS.map((j) => [j.key, 0.25])),
      failing: "p3",
    });
    expect(await s.run(1)).toBe(1);
    const checks = s.checkLines();
    expect(checks.length).toBe(JOBS.length);
    const failed = checks.filter((c) => c.line.includes("c-p3"));
    expect(failed.length).toBe(1);
    for (const c of checks) {
      expect(seconds(c.line)).toBeGreaterThanOrEqual(0.25);
      expect(seconds(c.line)).toBeLessThan(0.9);
    }
    const numbers = (s.lines.at(-1)!.line.match(/\d+(?:\.\d+)?/g) ?? []).map(
      Number,
    );
    expect(numbers).toContain(JOBS.length);
    expect(Math.max(...numbers)).toBeGreaterThanOrEqual(0.25 * JOBS.length);
  }, 15_000);

  test("a call that cannot start: the run rejects after the calls in flight end, and their files are still there", async () => {
    // Three at once: r-one and always-denies sleep, r-two ends at once and
    // deletes the fake, so the next spawn (p1) throws ENOENT while the
    // reporter still waits on r-one.
    const s = setup({
      sleeps: { "never-errors r-one": 0.6, "always-denies -": 0.6 },
      die: "never-errors r-two",
    });
    await expect(s.run(3)).rejects.toThrow();
    expect(s.read("ends").sort()).toEqual(
      ["always-denies -", "never-errors r-one", "never-errors r-two"].sort(),
    );
    expect(s.read("kept").sort()).toEqual(
      [
        "always-denies -|yes",
        "never-errors r-one|yes",
        "never-errors r-two|yes",
      ].sort(),
    );
  });

  test("a log line that throws (stdout closed): the run rejects after the calls in flight end, and their files are still there", async () => {
    // r-one ends at once and its line throws; r-two and always-denies are
    // still running then.
    const s = setup({
      sleeps: { "never-errors r-two": 0.4, "always-denies -": 0.4 },
    });
    const log = () => {
      throw new Error("EPIPE");
    };
    await expect(runProofs({ ...s.runOpts(3), log })).rejects.toThrow("EPIPE");
    const ends = s.read("ends");
    expect(ends).toContain("never-errors r-two");
    expect(ends).toContain("always-denies -");
    expect(s.read("kept").every((k) => k.endsWith("|yes"))).toBe(true);
    expect(s.read("kept").length).toBe(ends.length);
  });
});

describe("proofWorkers", () => {
  test("one per six threads, at least 1, at most 4", () => {
    expect(proofWorkers(1)).toBe(1);
    expect(proofWorkers(11)).toBe(1);
    expect(proofWorkers(12)).toBe(2);
    expect(proofWorkers(28)).toBe(4);
    expect(proofWorkers(1024)).toBe(4);
    expect(proofWorkers()).toBeGreaterThanOrEqual(1);
    expect(proofWorkers()).toBeLessThanOrEqual(4);
  });
});

describe("tools and the CI stage", () => {
  test("findProofTools: CEDAR and CVC5 first, else PATH; null when either is missing", () => {
    const dir = tempDir();
    const tools = fakeTools(dir);
    const bin = join(dir, "bin");
    const empty = join(dir, "empty");
    mkdirSync(empty);
    expect(
      findProofTools({ PATH: empty, CEDAR: tools.cedar, CVC5: tools.cvc5 }),
    ).toEqual(tools);
    expect(findProofTools({ PATH: bin })).toEqual(tools);
    expect(findProofTools({ PATH: empty })).toBeNull();
    expect(
      findProofTools({
        PATH: empty,
        CEDAR: join(dir, "nope"),
        CVC5: tools.cvc5,
      }),
    ).toBeNull();
  });

  test("main: missing tools skip (exit 0), unless POLICY_PROOFS_REQUIRED=1 (exit 1)", async () => {
    const empty = join(tempDir(), "empty");
    mkdirSync(empty);
    expect(await main([], { PATH: empty })).toBe(0);
    expect(await main([], { PATH: empty, POLICY_PROOFS_REQUIRED: "1" })).toBe(
      1,
    );
  });

  test("policyProofsRun: the stage runs with the tools, or when required", () => {
    const dir = tempDir();
    fakeTools(dir);
    const empty = join(dir, "empty");
    mkdirSync(empty);
    expect(policyProofsRun({ PATH: join(dir, "bin") })).toBe(true);
    expect(policyProofsRun({ PATH: empty })).toBe(false);
    expect(policyProofsRun({ PATH: empty, POLICY_PROOFS_REQUIRED: "1" })).toBe(
      true,
    );
  });

  test("runPipeline runs the stage only when told to", async () => {
    for (const proofs of [false, true]) {
      const calls: string[] = [];
      const results = await runPipeline(
        async (name): Promise<StageResult> => {
          calls.push(name);
          return {
            name,
            log: `${name}.log`,
            seconds: 0,
            status: "passed",
            exitCode: 0,
          };
        },
        (name) => `${name}.log`,
        false,
        proofs,
      );
      expect(calls.includes("policy proofs")).toBe(proofs);
      expect(results.find((r) => r.name === "policy proofs")?.status).toBe(
        proofs ? "passed" : "skipped",
      );
    }
  });
});
