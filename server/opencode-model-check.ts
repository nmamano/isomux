// The check of each OpenCode agent's model against the model list OpenCode
// reports (the list the model picker reads), at boot and once a day (task
// 73951c9f). It only flags: a member chose the model, so nothing switches it.
import { openCodePaidModelsHidden } from "./backends/opencode/transport-failures.ts";

export interface OpenCodeModelCheckAgent {
  id: string;
  userId: string | null;
  cwd: string;
  modelFamily: string;
  // The office seeded the agent on this model as a free one.
  knownFree?: boolean;
}

interface ListedModel {
  id: string;
  isFree?: boolean;
}

// "unknown": the listing cannot say that the model is gone. It failed, it has
// no model of the agent's provider (the provider is not connected now), or
// OpenCode hides the provider's paid models (no key, or one that cannot pay)
// and the agent's model is not known to be free.
export type OpenCodeModelStatus = "listed" | "gone" | "unknown";

// Above the OpenCode server's start limit (60 s). A catalog load that takes
// longer goes on.
export const OPENCODE_MODEL_LISTING_LIMIT_MS = 3 * 60_000;

// The listing holds only connected providers' models, so a model is gone only
// when the listing has a model of its provider and not this id, and could
// list it (openCodePaidModelsHidden). A listing is what the OpenCode server of
// the agent's environment lists now. One at a time, so a boot check does not
// start every environment's OpenCode server at once.
export async function checkOpenCodeModels(
  agents: readonly OpenCodeModelCheckAgent[],
  listModels: (
    userId: string | null,
    cwd: string,
  ) => Promise<readonly ListedModel[]>,
): Promise<Map<string, OpenCodeModelStatus>> {
  const groups = new Map<
    string,
    { userId: string | null; cwd: string; agents: OpenCodeModelCheckAgent[] }
  >();
  for (const agent of agents) {
    const key = JSON.stringify([agent.userId, agent.cwd]);
    const group = groups.get(key);
    if (group) group.agents.push(agent);
    else
      groups.set(key, {
        userId: agent.userId,
        cwd: agent.cwd,
        agents: [agent],
      });
  }
  const result = new Map<string, OpenCodeModelStatus>();
  for (const group of groups.values()) {
    let listed: readonly ListedModel[] | null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // A listing that never answers would stall every group after it.
      listed = await Promise.race([
        listModels(group.userId, group.cwd),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("OpenCode model listing timed out.")),
            OPENCODE_MODEL_LISTING_LIMIT_MS,
          );
        }),
      ]);
    } catch {
      listed = null;
    } finally {
      clearTimeout(timer);
    }
    for (const agent of group.agents)
      result.set(agent.id, modelStatus(agent, listed));
  }
  return result;
}

function modelStatus(
  { modelFamily: model, knownFree }: OpenCodeModelCheckAgent,
  listed: readonly ListedModel[] | null,
): OpenCodeModelStatus {
  if (listed === null) return "unknown";
  if (listed.some((row) => row.id === model)) return "listed";
  const slash = model.indexOf("/");
  if (slash <= 0) return "unknown";
  const prefix = model.slice(0, slash + 1);
  if (!listed.some((row) => row.id.startsWith(prefix))) return "unknown";
  return !knownFree && openCodePaidModelsHidden(model, listed)
    ? "unknown"
    : "gone";
}

// What the check says about a model for all of a member's agents and schedules
// on it, which can be in many folders: gone when one folder lost it, listed
// only when every folder has it.
export interface OpenCodeModelFinding {
  userId: string | null;
  model: string;
  status: "listed" | "gone";
}

export function modelFindings(
  items: readonly { id: string; userId: string | null; modelFamily: string }[],
  statuses: ReadonlyMap<string, OpenCodeModelStatus>,
): OpenCodeModelFinding[] {
  const found = new Map<
    string,
    { userId: string | null; model: string; status: OpenCodeModelStatus }
  >();
  for (const { id, userId, modelFamily: model } of items) {
    const status = statuses.get(id) ?? "unknown";
    const key = JSON.stringify([userId, model]);
    const finding = found.get(key);
    if (!finding) found.set(key, { userId, model, status });
    else if (finding.status !== "gone" && status !== "listed")
      finding.status = status;
  }
  return [...found.values()].flatMap(({ status, ...finding }) =>
    status === "unknown" ? [] : [{ ...finding, status }],
  );
}

// What the check does with an agent's mark (AgentInfo.goneModel).
// markAtStart: the mark when the check started. A mark that came during the
// check is from a failed turn, which can be newer than the check's list.
export function goneMarkChange(
  status: OpenCodeModelStatus | undefined,
  markAtStart: string | null,
): "set" | "clear" | null {
  if (status === "gone") return "set";
  return status === "listed" && markAtStart !== null ? "clear" : null;
}
