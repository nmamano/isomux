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
