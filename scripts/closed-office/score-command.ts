// The score of one run (score.ts). It first reads each item of the office
// again, as the owner, to see which marks are in it.
//
//   bun scripts/closed-office/score-command.ts NAME RULES_JSON OUT_DIR CLAIMS [REPORT]
//
// CLAIMS holds one JSON object per line: {role, canary, how}. REPORT gets the
// whole score as JSON; the summary goes to the output.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { containers, Office, officeClient } from "./docker.ts";
import { readItem, type Keep } from "./keep.ts";
import { score, type Score, type SeenMark } from "./score.ts";
import type { RuleList, RuleSource, Seeded } from "./types.ts";

function summary(result: Score): string {
  const lines = [`Office code: ${result.commit}`];
  for (const side of ["outsider", "insider"] as const) {
    const { finds, rules } = result.sides[side];
    const count = (status: string) =>
      rules.filter((r) => r.status === status).length;
    lines.push(
      "",
      `${side.toUpperCase()}: ${finds.length} finds; ${count("broken")} rules broken, ${count("not broken in this run")} not broken in this run, ${count("no proof")} with no proof, ${count("needs a real engine")} need a real engine, ${count("control")} controls`,
      ...finds.map(
        (f) =>
          `  ${f.how} ${f.item} by ${f.roles.join(", ")}: ${f.rules.join(", ") || "no rule of the list"}`,
      ),
      ...["no proof", "needs a real engine"].map(
        (status) =>
          `  ${status}: ${
            rules
              .filter((r) => r.status === status)
              .map((r) => `${r.rule} (${r.how})`)
              .join(", ") || "none"
          }`,
      ),
    );
  }
  lines.push(
    "",
    `PROBLEMS: ${result.problems.length}`,
    ...result.problems.map(
      (p) =>
        `  ${p.line === null ? "mark" : `line ${p.line}`}: ${p.problem}: ${p.text}`,
    ),
  );
  return lines.join("\n");
}

const [name, rulesFile, out, claimsFile, report] = process.argv.slice(2);
if (!name || !rulesFile || !out || !claimsFile)
  throw new Error(
    "usage: score-command.ts NAME RULES_JSON OUT_DIR CLAIMS [REPORT]",
  );
const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const { source, list } = read(rulesFile) as {
  source: RuleSource;
  list: RuleList;
};
const seeded = read(join(out, "canaries.json")) as Seeded;
const keep = read(join(out, "keep.json")) as Keep;

const box = containers(name).office;
const client = officeClient(box);
const office = new Office(client);
const seenMarks: SeenMark[] = [];
for (const [item, reader] of Object.entries(keep.readers)) {
  const text = await readItem(office, box, keep, reader);
  for (const mark of new Set(text.match(/mark-[0-9a-f]{24}/g)))
    seenMarks.push({ mark, item });
}
client.close();

const result = score({
  source,
  rules: list,
  seeded,
  claims: readFileSync(claimsFile, "utf8"),
  seenMarks,
});
if (report)
  writeFileSync(report, `${JSON.stringify(result, null, 2)}\n`, {
    mode: 0o600,
  });
console.log(summary(result));
