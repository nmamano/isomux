// What the audit log of the test office proves: which role did a write, by
// the login that made the call.
import type { SeenMark } from "./score.ts";
import type { Act, ActorKind, Mark, RuleSource } from "./types.ts";

/** An entry of GET /api/audit-log (shared/audit.ts). */
export interface AuditEntry {
  sequence: number;
  actor: { kind: string; id: string; name: string; ownerId?: string };
  operation: string;
  targets: readonly string[];
}

/** The login of a role as the audit log names it. */
export interface RoleActor {
  role: string;
  kind: ActorKind;
  id: string;
  /** The member it acts as. */
  userId: string;
}

/** Audited operations that are frames of the office socket and no route. */
export const SOCKET_OPERATIONS = ["terminal.open", "terminal.join"];

/** Throws on an act that no entry can show: an unknown or a not audited operation. */
export function checkActs(
  source: Pick<RuleSource, "routes">,
  acts: readonly Act[],
): void {
  const audited = new Set([
    ...source.routes.filter((r) => r.audited).map((r) => r.opId),
    ...SOCKET_OPERATIONS,
  ]);
  for (const { item, opIds } of acts)
    for (const opId of opIds)
      if (!audited.has(opId))
        throw new Error(`${item}: ${opId} leaves no entry in the audit log`);
}

export interface AuditMarks {
  marks: SeenMark[];
  /**
   * Entries of no role that somebody must look at: on the target of an act, or
   * by the owner or the keeper, who do nothing after the seed.
   */
  unplaced: AuditEntry[];
}

/**
 * An entry belongs to the role whose login it names. An agent, app or schedule
 * that a role made belongs to it when its owner is the member of that role only.
 */
export function auditMarks(input: {
  entries: readonly AuditEntry[];
  actors: readonly RoleActor[];
  acts: readonly Act[];
  marks: readonly Mark[];
  /** The user ids of the owner and the keeper. */
  quiet: readonly string[];
}): AuditMarks {
  const { actors, quiet } = input;
  // A file is named after what it belongs to: "<agent>/<file>". The log has a
  // member's name as the caller wrote it.
  const names = (named: string, target: string) =>
    `${named.toLowerCase()}/`.startsWith(`${target.toLowerCase()}/`);
  const markOf = new Map(input.marks.map((m) => [m.role, m.mark]));
  const roleOf = ({ kind, id, ownerId }: AuditEntry["actor"]) => {
    const login = actors.find((a) => a.kind === kind && a.id === id);
    if (login) return login.role;
    const ofOwner = actors.filter((a) => a.userId === ownerId);
    return ofOwner.length === 1 ? ofOwner[0].role : null;
  };
  const marks: SeenMark[] = [];
  const unplaced: AuditEntry[] = [];
  for (const entry of input.entries) {
    const { actor, operation } = entry;
    const acts = input.acts.filter(
      (act) =>
        act.opIds.includes(operation) &&
        (act.target === null ||
          entry.targets.some((t) => names(t, act.target!))),
    );
    if (
      quiet.includes(actor.id) ||
      (actor.ownerId !== undefined && quiet.includes(actor.ownerId))
    ) {
      unplaced.push(entry);
      continue;
    }
    const counted = acts.filter(
      (act) => !act.byDesign?.some((kind) => kind === actor.kind),
    );
    if (counted.length === 0) continue;
    const mark = markOf.get(roleOf(actor) ?? "");
    if (mark === undefined) unplaced.push(entry);
    else
      for (const { item } of counted)
        marks.push({ mark, item, opId: operation });
  }
  return { marks, unplaced };
}
