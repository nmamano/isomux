// The git diff of an agent's folder (/isomux-diff and the agent's own diff
// card), run on the host of the agent's manager and tracked as the agent's
// work there (agent-host-work.ts).
import type { AgentInfo } from "../shared/types.ts";
import { AgentMovingError, type AgentHostWork } from "./agent-host-work.ts";
import type { IsomuxDiffRunResult } from "./isomux-diff.ts";
import { hostFor } from "./member-hosts.ts";

export async function agentDiff(
  // Absent: not tracked (tests).
  hostWork: Pick<AgentHostWork, "run"> | undefined,
  agent: Pick<AgentInfo, "id" | "userId" | "cwd">,
  { dir, commit }: { dir?: string; commit?: string },
): Promise<IsomuxDiffRunResult> {
  const run = () =>
    hostFor(agent.userId).isomuxDiff({ dir, agentCwd: agent.cwd, commit });
  if (!hostWork) return run();
  try {
    return await hostWork.run(agent.id, "a diff", run);
  } catch (err) {
    if (!(err instanceof AgentMovingError)) throw err;
    return { kind: "git_error", cwd: dir ?? agent.cwd, message: err.message };
  }
}
