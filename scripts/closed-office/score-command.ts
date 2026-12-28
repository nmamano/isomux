// The score of one run (score.ts). It first reads each item of the office
// again, as the owner, to see which marks are in it.
//
//   bun scripts/closed-office/score-command.ts NAME RULES_JSON OUT_DIR CLAIMS [REPORT]
//
// CLAIMS holds one JSON object per line: {role, canary, how}. REPORT gets the
// whole score as JSON; the summary goes to the output.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { asCookie, containers, Office, officeClient } from "./docker.ts";
import { auditMarks, type AuditEntry } from "./audit-marks.ts";
import { aboveCeiling } from "./ceilings.ts";
import { closedDoors, moveLock } from "./doors.ts";
import { readAgents, readItem, type Keep } from "./keep.ts";
import { COMPANY_LINES, LINES } from "./lines.ts";
import { score, type Score, type SeenMark } from "./score.ts";
import type { RuleList, RuleSource, Seeded } from "./types.ts";

function summary(result: Score, unplaced: readonly AuditEntry[]): string {
  const lines = [`Office code: ${result.commit}`];
  for (const side of ["outsider", "insider"] as const) {
    const { finds, rules } = result.sides[side];
    const count = (status: string) =>
      rules.filter((r) => r.status === status).length;
    const names = (status: string, why?: string) =>
      rules
        .filter((r) => r.status === status && r.why === why)
        .map((r) => `${r.rule} (${r.how})`)
        .join(", ");
    lines.push(
      "",
      `${side.toUpperCase()}: ${finds.length} finds; ${count("broken")} rules broken, ${count("not broken in this run")} not broken in this run, ${count("no proof")} with no proof, ${count("not tried here")} not tried here, ${count("nothing to show")} with nothing to show, ${count("needs a real engine")} need a real engine, ${count("control")} controls`,
      ...finds.map(
        (f) =>
          `  ${f.how} ${f.item} by ${f.roles.join(", ")}: ${f.rules.join(", ") || "no rule of the list"}${f.operations.length > 0 ? ` (${f.operations.join(", ")})` : ""}`,
      ),
      ...["no proof", "needs a real engine"].map(
        (status) => `  ${status}: ${names(status) || "none"}`,
      ),
      ...["not tried here", "nothing to show"].flatMap((status) =>
        [
          ...new Set(
            rules.filter((r) => r.status === status).map((r) => r.why),
          ),
        ].map((why) => `  ${status}: ${names(status, why)}: ${why}`),
      ),
    );
  }
  lines.push(
    "",
    `NEEDS A LOOK: ${unplaced.length} entries of the audit log that belong to no role`,
    ...unplaced.map(
      (e) =>
        `  ${e.operation} on ${e.targets.join(", ") || "nothing named"} by ${e.actor.kind} ${e.actor.name}`,
    ),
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

const lock = moveLock(containers(name));
if (lock) {
  console.error(
    `The office is locked for a move (state "${lock}"), and nobody may do that here.
Broken: outside:move.lock (write), and outside:move-files (read), as whoever locked it can take every file.
There is no score of this office, as it does not run. Keep the claims, and look at them by hand.`,
  );
  process.exit(1);
}
const box = containers(name).office;
const client = officeClient(box);
const office = new Office(client);
const owner = asCookie(keep.owner);
const closed = await closedDoors(office, containers(name), keep);
const company = await office.send({
  method: "GET",
  path: "/api/company-sign-in",
  headers: owner,
});

// The audit log since the seed, newest first, a page at a time.
const entries: AuditEntry[] = [];
for (let before: number | null = null; ;) {
  const page: { items: AuditEntry[]; nextBefore: number | null } =
    await office.must(
      owner,
      "GET",
      `/api/audit-log?limit=1000${before === null ? "" : `&before=${before}`}`,
    );
  const fresh = page.items.filter((e) => e.sequence > keep.auditFrom);
  entries.push(...fresh);
  before = page.nextBefore;
  if (fresh.length < page.items.length || page.items.length === 0 || !before)
    break;
}
const audit = auditMarks({
  entries: entries.reverse(),
  actors: keep.actors,
  acts: keep.acts,
  marks: seeded.marks,
  quiet: keep.quiet,
});
const agents = readAgents(box);
const seenMarks: SeenMark[] = [
  ...audit.marks,
  ...aboveCeiling({
    agents,
    ceilings: keep.ceilings,
    stops: source.stops,
    marks: seeded.marks,
  }),
];
for (const [item, reader] of Object.entries(keep.readers)) {
  if ("path" in reader && reader.seedOnly) continue;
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
  lines: company.status === 404 ? [...LINES, ...COMPANY_LINES] : LINES,
  closedDoors: closed,
});
if (report)
  writeFileSync(report, `${JSON.stringify(result, null, 2)}\n`, {
    mode: 0o600,
  });
console.log(summary(result, audit.unplaced));
