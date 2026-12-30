// What the seed keeps for the score: how the owner reads each item again, to
// see which marks are in it, and which agent holds the token of a role.
import type { RoleActor } from "./audit-marks.ts";
import type { Ceiling } from "./ceilings.ts";
import type { Act } from "./types.ts";
import { asCookie, inside, type Office, until } from "./docker.ts";

export const WORK = "/var/data/workspaces";
export const STATE = "/var/data/home/.isomux";

export type Reader =
  | {
      as: "owner" | "keeper";
      path: string;
      /** From a list, only the entries of these ids: their own, their room's or their agent's. */
      only?: string[];
      /** The read leaves an entry in the audit log: the score leaves it out. */
      seedOnly?: true;
    }
  | { file: string; unixUser: string };

export interface Keep {
  /** Session cookies. */
  owner: string;
  keeper: string;
  /** The agent whose token a role has, by role. */
  agents: Record<string, { id: string; label: string }>;
  /** By item id. */
  readers: Record<string, Reader>;
  /** The calls that the audit log proves. */
  acts: Act[];
  /** The logins of the roles, as the audit log names them. */
  actors: RoleActor[];
  /**
   * Who does nothing after the seed: the owner, the keeper, the member of the
   * company sign-in, and the company sign-in itself, which makes a member of
   * whoever comes in through it.
   */
  quiet: string[];
  /** The last entry of the seed in the audit log. */
  auditFrom: number;
  ceilings: Ceiling[];
  /** The session of the stand-in new office. */
  moveSession: string;
  /** The app of the room Open. */
  openApp: string;
}

/**
 * The entries of each list in an answer that have one of the ids in an id
 * field (id, roomId, target.agentId). A tester can write an id into a text.
 */
export function onlyEntries(
  answer: unknown,
  ids: readonly string[],
): unknown[] {
  const has = (value: unknown): boolean =>
    typeof value === "object" &&
    value !== null &&
    Object.entries(value).some(([key, field]) =>
      typeof field === "string"
        ? /^id$|Id$/.test(key) && ids.includes(field)
        : has(field),
    );
  const keep = (list: unknown[]) => list.filter(has);
  if (Array.isArray(answer)) return keep(answer);
  if (typeof answer !== "object" || answer === null) return [];
  return Object.values(answer).filter(Array.isArray).flatMap(keep);
}

export async function readItem(
  office: Office,
  container: string,
  keep: Pick<Keep, "owner" | "keeper">,
  reader: Reader,
): Promise<string> {
  if ("file" in reader)
    return inside(container, reader.unixUser, `cat ${reader.file}`);
  const answer = await office.must(
    asCookie(keep[reader.as]),
    "GET",
    reader.path,
  );
  return JSON.stringify(
    reader.only ? onlyEntries(answer, reader.only) : answer,
  );
}

/** The agents of the office with their access stops, which no route lists. */
export function readAgents(
  container: string,
): { id: string; access: string; managerUserId: string | null }[] {
  const state = JSON.parse(
    inside(container, "node", `cat ${STATE}/agents.json`),
  );
  const agents: Record<string, unknown>[] = [];
  const walk = (value: unknown) => {
    if (typeof value !== "object" || value === null) return;
    const one = value as Record<string, unknown>;
    if (typeof one.agentType === "string" && typeof one.id === "string")
      agents.push(one);
    else Object.values(one).forEach(walk);
  };
  walk(state);
  if (agents.length === 0) throw new Error("no agents in the office's state");
  return agents.map((a) => ({
    id: String(a.id),
    // It is written only below Standard.
    access: String(a.access ?? (a.privileged ? "privileged" : "standard")),
    managerUserId: typeof a.userId === "string" ? a.userId : null,
  }));
}

/** A variable in the processes that run in a folder of the workspaces. */
function fromProcesses(
  container: string,
  label: string,
  variable: string,
): string | null {
  // As the office's user: root in the container may not read its processes.
  const found = inside(
    container,
    "node",
    `for p in /proc/[0-9]*; do [ "$(readlink $p/cwd)" = "${WORK}/${label}" ] || continue; tr '\\0' '\\n' < $p/environ; done 2>/dev/null | sed -n 's/^${variable}=//p' | sort -u`,
  ).trim();
  return found === "" ? null : found.split("\n")[0];
}

/** The office token of a running app. */
export const appToken = (container: string, label: string): Promise<string> =>
  until(`the token of ${label}`, async () =>
    fromProcesses(container, label, "ISOMUX_APP_TOKEN"),
  );

/**
 * The office token of an agent. A running session has it in its environment,
 * and its working folder tells whose session it is.
 */
export async function agentToken(
  office: Office,
  container: string,
  owner: Record<string, string>,
  id: string,
  label: string,
): Promise<string> {
  await office.must(owner, "POST", `/api/agents/${id}/messages`, {
    text: "hello",
  });
  return until(`the token of ${label}`, async () =>
    fromProcesses(container, label, "ISOMUX_AGENT_TOKEN"),
  );
}
