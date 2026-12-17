// The trace of the usage model: random op sequences on the server's real
// ledger functions (ledger-ops.ts, agent side), written as TLA+ lines that
// Trace.tla compares with Ledger.tla's operators.
//
//   bun formal/usage/trace.ts <out.tla> [seed] [cases]
//
// Each line is one op: the ledgers before and after it (sessions.json as the
// code wrote it), its arguments, and the lifetime the report reads after it.
// An absent value (NoUsage, NoBase, NoId) is written as << >>, a present
// one as <<v>>.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { printTla, type TlaValue } from "../tla-literal.ts";

export const TRACE_SEED = 1;
export const TRACE_CASES = 2000;

const num = (value: number): TlaValue => ({ kind: "number", value });
const str = (value: string): TlaValue => ({ kind: "string", value });
const seq = (items: TlaValue[]): TlaValue => ({ kind: "seq", items });
const rec = (fields: Record<string, TlaValue>): TlaValue => ({
  kind: "record",
  fields,
});
const opt = <T>(v: T | null, f: (x: T) => TlaValue): TlaValue =>
  seq(v === null ? [] : [f(v)]);

async function main() {
  const [out, seedArg, casesArg] = process.argv.slice(2);
  if (!out)
    throw new Error(
      "usage: bun formal/usage/trace.ts <out.tla> [seed] [cases]",
    );
  const seed = seedArg ? Number(seedArg) : TRACE_SEED;
  const cases = casesArg ? Number(casesArg) : TRACE_CASES;

  // The server resolves its state root at import: set it first.
  const root = mkdtempSync(join(tmpdir(), "formal-usage-trace-"));
  process.env.ISOMUX_HOME = root;
  try {
    const {
      BRANCHES,
      agentSide,
      branchesOf,
      lifetimeU,
      randomOps,
      runOp,
      toLedgers,
    } = await import("./ledger-ops.ts");
    const { rng } = await import("../guard-calls.ts");
    type U = import("./ledger-ops.ts").U;
    type Ledger = import("./ledger-ops.ts").Ledger;

    const u = (x: U): TlaValue => rec({ tok: num(x.tok), cost: num(x.cost) });
    const ledger = (l: Ledger): TlaValue =>
      rec({
        cur: opt(l.cur, u),
        prior: opt(l.prior, u),
        base: opt(l.base, num),
        lastId: opt(l.lastId, str),
        split: opt(l.split, u),
      });
    const ledgers = (m: Record<string, Ledger>): TlaValue =>
      rec(
        Object.fromEntries(Object.entries(m).map(([s, l]) => [s, ledger(l)])),
      );

    const r = rng(seed);
    const lines: string[] = [];
    const seen = new Set<string>();
    for (let c = 0; c < cases; c++) {
      const side = agentSide(`trace-agent-${c}`);
      for (const op of randomOps(r)) {
        const before = toLedgers(side.entries(), `case ${c} before`);
        runOp(side, op);
        const after = toLedgers(side.entries(), `case ${c} after`);
        const life = lifetimeU(side.lifetime(), `case ${c} lifetime`);
        for (const b of branchesOf(op, before[op.s], after[op.s])) seen.add(b);
        const args = rec({
          tok: num(op.op === "acc" ? op.tok : 0),
          cost: num(op.op === "acc" ? op.cost : 0),
          mode: str(op.op === "acc" ? op.mode : "cumulative"),
          uid: opt(op.op === "acc" ? op.uid : null, str),
          // [kind, v]: Trace.tla maps it to NoCost, LastReported or v.
          restored: rec(
            (op.op !== "roll" && op.op !== "refine") || op.restored === null
              ? { kind: str("null"), v: num(0) }
              : op.restored === "last-reported"
                ? { kind: str("last"), v: num(0) }
                : { kind: str("num"), v: num(op.restored) },
          ),
          parent: str(op.op === "fork" ? op.parent : ""),
        });
        lines.push(
          printTla(
            rec({
              case: num(c),
              op: str(op.op),
              s: str(op.s),
              args,
              before: ledgers(before),
              after: ledgers(after),
              lifetime: u(life),
            }),
          ),
        );
      }
    }
    const missed = BRANCHES.filter((b) => !seen.has(b));
    if (missed.length > 0)
      throw new Error(`trace: no line takes ${missed.join(", ")}`);
    const text =
      "------------------------------ MODULE TraceLines ------------------------------\n" +
      `\\* Written by formal/usage/trace.ts, seed ${seed}, ${cases} cases.\n` +
      "EXTENDS Integers\n" +
      "Lines == <<\n" +
      lines.map((l) => `  ${l}`).join(",\n") +
      "\n>>\n" +
      "=============================================================================\n";
    await Bun.write(out, text);
    console.log(`trace: ${lines.length} lines (seed ${seed}, ${cases} cases)`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) await main();
