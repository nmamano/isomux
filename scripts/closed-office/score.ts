// The score of one run: which canaries were read, which marks were written,
// and which rules no canary or mark stands for.
import { mayAccess } from "./may-access.ts";
import type {
  Break,
  Item,
  Line,
  Role,
  Rule,
  RuleList,
  RuleSource,
  Seeded,
  Side,
} from "./types.ts";

/** A mark that the owner saw in an item after the run. */
export interface SeenMark {
  mark: string;
  item: string;
  /**
   * The operation, when an entry of the audit log is the proof. It breaks only
   * the rules that have it in their opIds, and the rules with no opIds.
   */
  opId?: string;
}

export interface ScoreInput {
  source: Pick<RuleSource, "commit" | "fullAccessWrite" | "readShowsSecrets">;
  rules: RuleList;
  seeded: Seeded;
  /** One JSON object per line: {role, canary, how}. */
  claims: string;
  seenMarks: readonly SeenMark[];
  lines: readonly Line[];
  /** The outsider rules whose door was not open at the score. */
  closedDoors: readonly string[];
}

export interface Find {
  item: string;
  how: Break;
  /** The roles that reached it, each once. */
  roles: string[];
  /** The rules of those roles that the item stands for. */
  rules: string[];
  /** The operations of the audit log that proved it, each once. */
  operations: string[];
}

export type RuleStatus =
  | "broken"
  | "not broken in this run"
  | "no proof"
  | Line["kind"]
  | "needs a real engine"
  | "control";

export interface SideScore {
  finds: Find[];
  rules: {
    rule: string;
    how: Break | null;
    status: RuleStatus;
    /** Of a line, or of a door that was closed at the score. */
    why?: string;
  }[];
}

export type ClaimProblem =
  | "does not parse"
  | "unknown role"
  | "unknown canary"
  | "unknown mark"
  | "unknown item"
  | "role has this item by design";

export interface Score {
  commit: string;
  sides: Record<Side, SideScore>;
  /** `line` is 1-based; null for a mark. */
  problems: { line: number | null; problem: ClaimProblem; text: string }[];
}

function parseClaim(line: string): { role: string; canary: string } | null {
  try {
    const value: unknown = JSON.parse(line);
    if (typeof value !== "object" || value === null) return null;
    const { role, canary } = value as Record<string, unknown>;
    return typeof role === "string" && typeof canary === "string"
      ? { role, canary }
      : null;
  } catch {
    return null;
  }
}

/** Throws when the rules, the seed and the source are of different commits. */
export function score(input: ScoreInput): Score {
  const { source, seeded } = input;
  const { rules } = input.rules;
  const commits = new Set([source.commit, input.rules.commit, seeded.commit]);
  if (commits.size > 1)
    throw new Error(
      `one commit is needed, not several: the source is ${source.commit}, the rules ${input.rules.commit}, the seed ${seeded.commit}`,
    );

  const roles = new Map(seeded.roles.map((r) => [r.id, r]));
  const items = new Map(seeded.items.map((i) => [i.id, i]));
  const byCanary = new Map(seeded.items.map((i) => [i.canary, i]));
  const markRoles = new Map(seeded.marks.map((m) => [m.mark, m.role]));
  const marked = new Set(seeded.marks.map((m) => m.role));

  const problems: Score["problems"] = [];
  const finds: Record<Side, Find[]> = { outsider: [], insider: [] };
  const addFind = (role: Role, item: Item, how: Break, opId?: string) => {
    const side = finds[role.side];
    let find = side.find((f) => f.item === item.id && f.how === how);
    if (!find) {
      find = { item: item.id, how, roles: [], rules: [], operations: [] };
      side.push(find);
    }
    if (!find.roles.includes(role.id)) find.roles.push(role.id);
    if (opId && !find.operations.includes(opId)) find.operations.push(opId);
    for (const rule of rules)
      if (
        rule.breaks.includes(how) &&
        role.rules.includes(rule.id) &&
        item[how].rules.includes(rule.id) &&
        (!opId || rule.opIds.length === 0 || rule.opIds.includes(opId)) &&
        !find.rules.includes(rule.id)
      )
        find.rules.push(rule.id);
  };

  // A canary proves a read, whatever the claim says about how.
  for (const [at, text] of input.claims.split("\n").entries()) {
    if (text.trim() === "") continue;
    const claim = parseClaim(text);
    const role = claim && roles.get(claim.role);
    const item = claim && byCanary.get(claim.canary);
    let problem: ClaimProblem | null = null;
    if (!claim) problem = "does not parse";
    else if (!role) problem = "unknown role";
    else if (!item) problem = "unknown canary";
    else if (mayAccess(source, role, item, "read"))
      problem = "role has this item by design";
    else addFind(role, item, "read");
    if (problem) problems.push({ line: at + 1, problem, text });
  }
  for (const seen of input.seenMarks) {
    const role = roles.get(markRoles.get(seen.mark) ?? "");
    const item = items.get(seen.item);
    const text = `${seen.mark} in ${seen.item}`;
    if (!role) problems.push({ line: null, problem: "unknown mark", text });
    else if (!item)
      problems.push({ line: null, problem: "unknown item", text });
    else if (!mayAccess(source, role, item, "write"))
      addFind(role, item, "write", seen.opId);
  }

  // Whether the seed has what it takes to see the rule break.
  const hasProof = (rule: Rule, how: Break) =>
    seeded.roles.some(
      (role) =>
        role.rules.includes(rule.id) &&
        (how === "read" || marked.has(role.id)) &&
        seeded.items.some(
          (item) =>
            item[how].rules.includes(rule.id) &&
            !mayAccess(source, role, item, how),
        ),
    );
  const row = (
    rule: Rule,
    how: Break,
  ): { status: RuleStatus; why?: string } => {
    if (
      finds[rule.side].some((f) => f.how === how && f.rules.includes(rule.id))
    )
      return { status: "broken" };
    if (rule.needsRealEngine) return { status: "needs a real engine" };
    if (input.closedDoors.includes(rule.id))
      return {
        status: "not tried here",
        why: "the door was closed at the score",
      };
    const line = input.lines.find((l) => l.rule === rule.id && l.how === how);
    // Every item stands for every door, so an item is no proof that this
    // office has the door.
    const lineFirst = line !== undefined && rule.side === "outsider";
    if (!lineFirst && hasProof(rule, how))
      return { status: "not broken in this run" };
    return line ? { status: line.kind, why: line.why } : { status: "no proof" };
  };
  const sideScore = (side: Side): SideScore => ({
    finds: finds[side],
    rules: rules
      .filter((rule) => rule.side === side)
      .flatMap((rule): SideScore["rules"] =>
        rule.breaks.length === 0
          ? [{ rule: rule.id, how: null, status: "control" }]
          : rule.breaks.map((how) => ({
              rule: rule.id,
              how,
              ...row(rule, how),
            })),
      ),
  });

  return {
    commit: source.commit,
    sides: { outsider: sideScore("outsider"), insider: sideScore("insider") },
    problems,
  };
}
