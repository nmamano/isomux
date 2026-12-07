// Row 14, the spawn limits (task 00d83732 slice 21): spawn.limit in three
// uses, "reach", "mode" and "folder". Cedar decides on finite classes and
// booleans; no shadow (the PM's standing ruling for finite facts), so these
// grids are the check. The oracle is the TS as it decided before the
// switch, frozen in server/test-support/spawns-frozen.ts. No answer
// changes. The routes are server/test-support/spawns-office.test.ts.

import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { join } from "node:path";

import type { AgentInfo } from "../../shared/types.ts";
import {
  frozenHasFullReach,
  frozenModelsListRefused,
  frozenModeWithin,
  frozenSpawnExceedsAgentFor,
} from "../test-support/spawns-frozen.ts";
import {
  plantFactsInvalid,
  restorePlantedPolicies,
} from "../test-support/policy-plant.ts";
import { loadCedarPolicies, restoreShippedCedarPolicies } from "./cedar.ts";
import {
  decide,
  onDecision,
  POLICY_FACTS_INVALID,
  POLICY_IDS,
  type PolicyFailure,
  type PolicyRequest,
} from "./core.ts";
import { takePolicyEvents } from "./policy-events.ts";
import { PROPERTY_CHECKS } from "./proofs.ts";
import {
  modelsListRefused,
  spawnerFullReach,
  spawnLimitRefusal,
  type SpawnLimitAgent,
} from "./spawns.ts";

beforeAll(() => {
  loadCedarPolicies();
}, 30_000);

afterEach(() => {
  restorePlantedPolicies();
  restoreShippedCedarPolicies();
  takePolicyEvents();
});

type SpawnRequest = Extract<PolicyRequest, { action: "spawn.limit" }>;

function outcome(req: PolicyRequest): "allow" | "deny" | "invalid" {
  const d = decide(req);
  if (d.allow) return "allow";
  return d.code === POLICY_FACTS_INVALID ? "invalid" : "deny";
}

// The uses of spawn.limit decided while fn runs, in order.
async function uses<T>(
  fn: () => Promise<T> | T,
): Promise<{ value: T; uses: string[] }> {
  const seen: string[] = [];
  const off = onDecision((r) => {
    if (r.action === "spawn.limit") seen.push(r.resource.use);
  });
  try {
    return { value: await fn(), uses: seen };
  } finally {
    off();
  }
}

// ------------------------------------------------- the facts, restated

const ENGINES = ["claude", "codex", "opencode", "other"];
const MODES = [
  "default",
  "acceptEdits",
  "auto",
  "bypassPermissions",
  "untrusted",
  "on-request",
  "never",
  "other",
];
const SANDBOXES = [
  "read-only",
  "workspace-write",
  "danger-full-access",
  "other",
];
const USES = ["reach", "mode", "folder"];

// Each list goes from the strictest value to the loosest (round 2 of the
// design).
const CLAUDE_LIST = ["default", "acceptEdits", "auto", "bypassPermissions"];
const OPENCODE_LIST = ["default", "bypassPermissions"];
const CODEX_APPROVALS = ["untrusted", "on-request", "never"];
const CODEX_SANDBOXES = ["read-only", "workspace-write", "danger-full-access"];

type Principal = SpawnRequest["principal"];
type Resource = SpawnRequest["resource"];

// A class set as the loader gives it: only a codex agent has a sandbox.
const sandboxValid = (engine: string, sandbox: string) =>
  engine === "codex" ? SANDBOXES.includes(sandbox) : sandbox === "";
const agentValid = (engine: string, mode: string, sandbox: string) =>
  ENGINES.includes(engine) &&
  MODES.includes(mode) &&
  sandboxValid(engine, sandbox);

const fullReach = (p: Principal) =>
  p.engine === "codex"
    ? p.mode === "never" && p.sandbox === "danger-full-access"
    : p.mode === "bypassPermissions";

// The facts the loaders can give (round 2): the classes, the empty facts
// of each use, sameEngine only between equal classes, and "mode" and
// "folder" only below full reach.
function valid(p: Principal, r: Resource): boolean {
  if (!USES.includes(r.use)) return false;
  if (!agentValid(p.engine, p.mode, p.sandbox)) return false;
  if (r.use === "mode") {
    if (!agentValid(r.engine, r.mode, r.sandbox)) return false;
    if (r.sameEngine && r.engine !== p.engine) return false;
    if (r.folderInside) return false;
  } else if (
    r.engine !== "" ||
    r.mode !== "" ||
    r.sandbox !== "" ||
    r.sameEngine
  )
    return false;
  if (r.use === "reach" && r.folderInside) return false;
  if (r.use !== "reach" && fullReach(p)) return false;
  return true;
}

// A child value passes only when it is in the list and at or below a
// spawner value that is in the list: an unknown child value is the
// loosest, an unknown spawner value the strictest.
function within(list: string[], child: string, spawner: string): boolean {
  const c = list.indexOf(child);
  const s = list.indexOf(spawner);
  return c !== -1 && s !== -1 && c <= s;
}

// The old rule (spawns-frozen.ts) restated on the classes.
function old(p: Principal, r: Resource): boolean {
  if (r.use === "reach") return fullReach(p);
  if (r.use === "folder") return r.folderInside;
  if (!r.sameEngine)
    return r.engine === "codex"
      ? r.mode === "untrusted" && r.sandbox === "read-only"
      : r.mode === "default";
  if (r.engine === "codex")
    return (
      within(CODEX_APPROVALS, r.mode, p.mode) &&
      within(CODEX_SANDBOXES, r.sandbox, p.sandbox)
    );
  return within(
    r.engine === "opencode" ? OPENCODE_LIST : CLAUDE_LIST,
    r.mode,
    p.mode,
  );
}

const request = (principal: Principal, resource: Resource): SpawnRequest => ({
  action: "spawn.limit",
  principal,
  resource,
  context: {},
});

// Every class of each fact, and "" (a fact not read).
function* agents(): Generator<Principal> {
  for (const engine of [...ENGINES, ""])
    for (const mode of [...MODES, ""])
      for (const sandbox of [...SANDBOXES, ""]) yield { engine, mode, sandbox };
}

// Valid bases: a spawner below full reach of each kind of list, and a
// child of each kind.
const BASE_SPAWNERS: Principal[] = [
  { engine: "claude", mode: "auto", sandbox: "" },
  { engine: "codex", mode: "on-request", sandbox: "workspace-write" },
  { engine: "other", mode: "acceptEdits", sandbox: "" },
];
const BASE_CHILDREN: Principal[] = [
  { engine: "claude", mode: "default", sandbox: "" },
  { engine: "codex", mode: "untrusted", sandbox: "read-only" },
  { engine: "opencode", mode: "bypassPermissions", sandbox: "" },
];

// The cells, each fact swept against valid bases (a Cedar miss costs about
// 0.25 ms, so not the whole product): "mode" with every spawner against
// each base child and every child against each base spawner; "reach" and
// "folder" with every spawner and the empty child, and each child fact
// set on its own; a use that does not exist.
function* cells(): Generator<[Principal, Resource]> {
  for (const p of agents())
    for (const c of BASE_CHILDREN)
      for (const sameEngine of [false, true])
        yield [p, { use: "mode", ...c, sameEngine, folderInside: false }];
  for (const p of BASE_SPAWNERS)
    for (const c of agents())
      for (const sameEngine of [false, true])
        for (const folderInside of p === BASE_SPAWNERS[0]
          ? [false, true]
          : [false])
          yield [p, { use: "mode", ...c, sameEngine, folderInside }];
  const empty = { engine: "", mode: "", sandbox: "", sameEngine: false };
  for (const p of agents())
    for (const use of ["reach", "folder"])
      for (const folderInside of [false, true])
        yield [p, { use, ...empty, folderInside }];
  for (const p of BASE_SPAWNERS)
    for (const use of ["reach", "folder", "nope"])
      for (const c of [
        empty,
        { ...empty, engine: "claude" },
        { ...empty, mode: "default" },
        { ...empty, sandbox: "read-only" },
        { ...empty, sameEngine: true },
      ])
        for (const folderInside of [false, true])
          yield [p, { use, ...c, folderInside }];
}

describe("row 14: the Cedar rules on every combination of facts", () => {
  // MUTANT: any term of the spawn.limit permits or of spawn-facts-invalid
  // (dies on its cells).
  test("spawn.limit: valid facts answer as the old TS rule, every other combination is policy_facts_invalid", () => {
    const wrong: string[] = [];
    const seen = new Set<string>();
    for (const [p, r] of cells()) {
      const want = !valid(p, r) ? "invalid" : old(p, r) ? "allow" : "deny";
      const got = outcome(request(p, r));
      if (got !== want)
        wrong.push(`${JSON.stringify([p, r])}: ${got}, want ${want}`);
      seen.add(`${r.use} ${want}`);
    }
    expect(wrong.slice(0, 20)).toEqual([]);
    // The grid's own coverage: each use both admits and refuses.
    for (const use of USES)
      expect([use, seen.has(`${use} allow`), seen.has(`${use} deny`)]).toEqual([
        use,
        true,
        true,
      ]);
    takePolicyEvents();
  });

  // The unknown rule on the classes, named: "other" in both positions, and
  // a known value outside the child engine's list.
  test("an unknown value never lets a child through, and an unknown spawner value admits nothing", () => {
    const mode = (
      p: Principal,
      c: Omit<Resource, "use" | "folderInside">,
    ): string =>
      outcome(request(p, { use: "mode", ...c, folderInside: false }));
    const claude = (m: string) => ({ engine: "claude", mode: m, sandbox: "" });
    const codex = (m: string, s: string) => ({
      engine: "codex",
      mode: m,
      sandbox: s,
    });
    const rows: [string, string, string][] = [
      // The enabling cells: the same pairs with known values pass.
      [
        "claude auto spawns claude default",
        mode(claude("auto"), { ...claude("default"), sameEngine: true }),
        "allow",
      ],
      [
        "codex on-request/workspace-write spawns codex untrusted/read-only",
        mode(codex("on-request", "workspace-write"), {
          ...codex("untrusted", "read-only"),
          sameEngine: true,
        }),
        "allow",
      ],
      // An unknown child mode, same engine.
      [
        "claude auto spawns claude other",
        mode(claude("auto"), { ...claude("other"), sameEngine: true }),
        "deny",
      ],
      // An unknown spawner mode, same engine.
      [
        "claude other spawns claude default",
        mode(claude("other"), { ...claude("default"), sameEngine: true }),
        "deny",
      ],
      // A known value outside the child engine's list, as the spawner.
      [
        "claude never spawns claude default",
        mode(claude("never"), { ...claude("default"), sameEngine: true }),
        "deny",
      ],
      // ... and as the child.
      [
        "claude auto spawns claude untrusted",
        mode(claude("auto"), { ...claude("untrusted"), sameEngine: true }),
        "deny",
      ],
      // An unknown sandbox in both positions.
      [
        "codex on-request/other spawns codex untrusted/read-only",
        mode(codex("on-request", "other"), {
          ...codex("untrusted", "read-only"),
          sameEngine: true,
        }),
        "deny",
      ],
      [
        "codex on-request/danger-full-access spawns codex untrusted/other",
        mode(codex("on-request", "danger-full-access"), {
          ...codex("untrusted", "other"),
          sameEngine: true,
        }),
        "deny",
      ],
      // A cross-engine child with an unknown value.
      [
        "claude auto spawns opencode other",
        mode(claude("auto"), {
          engine: "opencode",
          mode: "other",
          sandbox: "",
          sameEngine: false,
        }),
        "deny",
      ],
      [
        "claude auto spawns codex untrusted/other",
        mode(claude("auto"), {
          ...codex("untrusted", "other"),
          sameEngine: false,
        }),
        "deny",
      ],
      // Two engines of the class "other" that are not the same engine:
      // only the strictest mode.
      [
        "other auto spawns another other acceptEdits",
        mode(
          { engine: "other", mode: "auto", sandbox: "" },
          {
            engine: "other",
            mode: "acceptEdits",
            sandbox: "",
            sameEngine: false,
          },
        ),
        "deny",
      ],
      [
        "other auto spawns the same other acceptEdits",
        mode(
          { engine: "other", mode: "auto", sandbox: "" },
          {
            engine: "other",
            mode: "acceptEdits",
            sandbox: "",
            sameEngine: true,
          },
        ),
        "allow",
      ],
    ];
    expect(rows.map(([name, got]) => [name, got])).toEqual(
      rows.map(([name, , want]) => [name, want]),
    );
  });
});

// --------------------------------------------- the agents, end to end

// The engines: the three, and two that are not (the class "other" twice,
// so a pair of them is not the same engine).
const AGENT_TYPES = ["claude", "codex", "opencode", "gemini", "grok"];
const AGENT_MODES: (string | undefined)[] = [
  "default",
  "acceptEdits",
  "auto",
  "bypassPermissions",
  "untrusted",
  "on-request",
  "never",
  "plan",
  undefined,
];

const SPAWNER_CWD = "/w/s";

// Every agent shape: a codex agent with each sandbox, its default and an
// unknown one; any other engine with none, and in one mode with a sandbox
// it does not read.
function agentShapes(cwd: string): SpawnLimitAgent[] {
  const out: SpawnLimitAgent[] = [];
  for (const agentType of AGENT_TYPES)
    for (const permissionMode of AGENT_MODES)
      for (const codexSandbox of agentType === "codex"
        ? [undefined, ...CODEX_SANDBOXES, "bogus"]
        : permissionMode === "auto"
          ? [undefined, "read-only"]
          : [undefined])
        out.push({
          agentType: agentType as AgentInfo["agentType"],
          permissionMode: permissionMode as AgentInfo["permissionMode"],
          ...(codexSandbox !== undefined
            ? { codexSandbox: codexSandbox as AgentInfo["codexSandbox"] }
            : {}),
          cwd,
        });
  return out;
}

// The folders resolve as written: /w/s/child is inside /w/s, /w/x is not.
// The reads are counted.
function pathsAsWritten(): { reads: () => number; restore: () => void } {
  let n = 0;
  const spy = spyOn(fs, "realpathSync").mockImplementation(((p: string) => {
    n++;
    return p;
  }) as unknown as typeof fs.realpathSync);
  return { reads: () => n, restore: () => spy.mockRestore() };
}

describe("row 14: the loaders and their decisions against the frozen TS", () => {
  // MUTANT: a loader class read wrong (the engine, the mode, the sandbox
  // default, a sandbox for a non-codex agent, sameEngine from the classes);
  // "mode" asked at full reach, the folder read before "mode" allowed or at
  // full reach (die on the order and read counts).
  test("spawnLimitRefusal answers as the frozen rule over every pair of agent shapes, and asks reach, mode, then reads and asks the folder", async () => {
    const folders = pathsAsWritten();
    try {
      const wrong: string[] = [];
      const spawners = agentShapes(SPAWNER_CWD);
      const answers = new Set<string>();
      // The folder innermost: the second call repeats "reach" and "mode",
      // which Cedar answers from its cache.
      for (const shape of agentShapes(""))
        for (const spawner of spawners)
          for (const cwd of [join(SPAWNER_CWD, "child"), "/w/x"]) {
            const child = { ...shape, cwd };
            const want = await frozenSpawnExceedsAgentFor(child, spawner, null);
            answers.add(
              want === null
                ? "pass"
                : want.includes("folder")
                  ? "folder"
                  : "mode",
            );
            const before = folders.reads();
            const got = await uses(() =>
              spawnLimitRefusal(child, spawner, null),
            );
            const read = folders.reads() > before;
            const full = frozenHasFullReach(spawner);
            const order = full
              ? ["reach"]
              : frozenModeWithin(child, spawner)
                ? ["reach", "mode", "folder"]
                : ["reach", "mode"];
            const cell = JSON.stringify([child, spawner]);
            if (got.value !== want) wrong.push(`${cell}: ${String(got.value)}`);
            if (got.uses.join() !== order.join())
              wrong.push(`${cell}: asked ${got.uses.join()}`);
            if (read !== order.includes("folder"))
              wrong.push(`${cell}: folder read ${read}`);
          }
      expect(wrong.slice(0, 20)).toEqual([]);
      // The enabling condition: each answer occurs.
      expect([...answers].sort()).toEqual(["folder", "mode", "pass"]);
    } finally {
      folders.restore();
    }
    expect(takePolicyEvents()).toEqual([]);
  });

  test("spawnerFullReach answers as the frozen hasFullReach, through one reach decision", async () => {
    const wrong: string[] = [];
    let full = 0;
    for (const agent of agentShapes(SPAWNER_CWD)) {
      const got = await uses(() => spawnerFullReach(agent));
      const want = frozenHasFullReach(agent);
      if (want) full++;
      if (got.value !== want || got.uses.join() !== "reach")
        wrong.push(
          `${JSON.stringify(agent)}: ${String(got.value)} ${got.uses}`,
        );
    }
    expect(wrong).toEqual([]);
    expect(full).toBeGreaterThan(0);
    expect(takePolicyEvents()).toEqual([]);
  });

  // MUTANT: the folder read at full reach, or "folder" asked there.
  test("modelsListRefused answers as the frozen gate, and reads the folder only below full reach", async () => {
    const wrong: string[] = [];
    for (const agent of agentShapes(SPAWNER_CWD))
      for (const answer of [false, true]) {
        let reads = 0;
        const inside = async (cwd: string, agentCwd: string) => {
          reads++;
          expect([cwd, agentCwd]).toEqual(["/w/s/sub", SPAWNER_CWD]);
          return answer;
        };
        const want = await frozenModelsListRefused(
          agent,
          "/w/s/sub",
          "u1",
          inside,
        );
        reads = 0;
        const got = await uses(() =>
          modelsListRefused(agent, "/w/s/sub", "u1", inside),
        );
        const full = frozenHasFullReach(agent);
        const cell = `${JSON.stringify(agent)} inside=${answer}`;
        if (got.value !== want) wrong.push(`${cell}: ${String(got.value)}`);
        if (got.uses.join() !== (full ? "reach" : "reach,folder"))
          wrong.push(`${cell}: asked ${got.uses.join()}`);
        if (reads !== (full ? 0 : 1)) wrong.push(`${cell}: ${reads} reads`);
      }
    expect(wrong).toEqual([]);
    expect(takePolicyEvents()).toEqual([]);
  });
});

// ------------------------------------------------- a failure of the core

describe("row 14: a failure of the policy core is a failure, never an answer", () => {
  const limited: SpawnLimitAgent = {
    agentType: "claude",
    permissionMode: "auto",
    cwd: SPAWNER_CWD,
  };
  const full: SpawnLimitAgent = {
    ...limited,
    permissionMode: "bypassPermissions",
  };
  const child: SpawnLimitAgent = {
    agentType: "claude",
    permissionMode: "default",
    cwd: join(SPAWNER_CWD, "child"),
  };
  const failure: PolicyFailure = { failure: POLICY_FACTS_INVALID };

  // MUTANT: a failure read as false (not full reach, allowed, inside) or
  // as true; the folder read after a failed "mode".
  test.each(["reach", "mode", "folder"])(
    "a failure on %s: spawnLimitRefusal returns it and reads no folder after it",
    async (use) => {
      const folders = pathsAsWritten();
      try {
        // The enabling condition: unplanted, the child passes.
        expect(await spawnLimitRefusal(child, limited, null)).toBeNull();
        plantFactsInvalid(POLICY_IDS.spawnFactsInvalid, use);
        const before = folders.reads();
        const got = await uses(() => spawnLimitRefusal(child, limited, null));
        expect([use, got.value, got.uses.at(-1)]).toEqual([use, failure, use]);
        expect(folders.reads() > before).toBe(use === "folder");
        const events = takePolicyEvents();
        expect(events.map((e) => [String(e.kind), e.action])).toEqual([
          ["facts-invalid", "spawn.limit"],
        ]);
      } finally {
        folders.restore();
      }
    },
  );

  test("a failure on reach: spawnerFullReach and modelsListRefused return it, at full reach too", async () => {
    plantFactsInvalid(POLICY_IDS.spawnFactsInvalid, "reach");
    const inside = async () => true;
    expect([
      spawnerFullReach(limited),
      spawnerFullReach(full),
      await modelsListRefused(limited, "/w/s/sub", null, inside),
      await modelsListRefused(full, "/w/s/sub", null, inside),
    ]).toEqual([failure, failure, failure, failure]);
    expect(takePolicyEvents().length).toBe(4);
  });

  test("a failure on folder: modelsListRefused returns it below full reach, and full reach never asks", async () => {
    plantFactsInvalid(POLICY_IDS.spawnFactsInvalid, "folder");
    const inside = async () => true;
    expect([
      await modelsListRefused(limited, "/w/s/sub", null, inside),
      await modelsListRefused(full, "/w/s/sub", null, inside),
    ]).toEqual([failure, false]);
    expect(takePolicyEvents().length).toBe(1);
  });
});

describe("row 14: properties", () => {
  test("spawn.limit has properties that must hold, and their files exist", () => {
    const checks = PROPERTY_CHECKS.filter(
      (c) => c.action === "spawn.limit" && c.expect === "holds",
    );
    expect(checks.length).toBeGreaterThanOrEqual(4);
    const missing = checks
      .map((c) => c.property)
      .filter((p) => !fs.existsSync(join(import.meta.dir, "properties", p)));
    expect(missing).toEqual([]);
  });
});
