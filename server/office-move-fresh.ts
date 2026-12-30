// Whether an office is new enough to take a move or a copy in
// (server/office-move-in.ts).

/** What the freshness check reads of this office. */
export interface MoveInFreshInput {
  /** users.json, removed members included. */
  users: { role: string }[];
  /** Agents, killed ones included. */
  agents: { name: string; roomId: string | null }[];
  /** The agents the office seeds (welcome agents, the lobby Receptionist). */
  seededAgents: { name: string; roomId: string }[];
  apps: number;
  /** Tasks of any status. */
  tasks: number;
}

export type MoveInFreshness =
  | { fresh: true }
  | {
      fresh: false;
      /** One per rule that fails, with a count; never names. */
      reasons: { kind: "users" | "agents" | "apps" | "tasks"; count: number }[];
    };

/** A fresh office: one user, an owner; only seeded agents; no apps; no
 *  tasks. */
export function checkMoveInFresh(input: MoveInFreshInput): MoveInFreshness {
  const reasons: {
    kind: "users" | "agents" | "apps" | "tasks";
    count: number;
  }[] = [];
  const owners = input.users.filter((u) => u.role === "owner").length;
  if (input.users.length !== 1 || owners !== 1)
    reasons.push({
      kind: "users",
      count: Math.max(1, input.users.length - (owners > 0 ? 1 : 0)),
    });
  // Each seed matches at most one agent, by its name and its room.
  const seeds = new Map<string, number>();
  const seedKey = (name: string, roomId: string | null) =>
    JSON.stringify([name, roomId]);
  for (const a of input.seededAgents) {
    const k = seedKey(a.name, a.roomId);
    seeds.set(k, (seeds.get(k) ?? 0) + 1);
  }
  let made = 0;
  for (const a of input.agents) {
    const k = seedKey(a.name, a.roomId);
    const left = seeds.get(k) ?? 0;
    if (left > 0) seeds.set(k, left - 1);
    else made++;
  }
  if (made > 0) reasons.push({ kind: "agents", count: made });
  if (input.apps > 0) reasons.push({ kind: "apps", count: input.apps });
  if (input.tasks > 0) reasons.push({ kind: "tasks", count: input.tasks });
  return reasons.length === 0 ? { fresh: true } : { fresh: false, reasons };
}
