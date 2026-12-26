// The end of a member's own OS user (disable, member-user-admin.ts): what
// they have runs as the office user from here on, so each agent, app and
// schedule whose folder that user may not use (office-folder-rule.ts) gets
// the office user's home (internal-docs/member-os-user-design.md 2.3).

import { agentHome } from "./agent-folder.ts";
import { officeFolderTaken, type TakenFolder } from "./office-folder-rule.ts";
import { errMessage } from "../shared/errors.ts";

export interface OfficeFolderLeaveWiring {
  agents: (userId: string) => { id: string; name: string; cwd: string }[];
  // AgentManager.leaveFolder.
  leaveFolder: (agentId: string, to: string, why: TakenFolder) => Promise<void>;
  // `madeBy`: the agent of the member that made it.
  apps: (userId: string) => { name: string; cwd: string; madeBy?: string }[];
  // The app is stopped. It gets the folder, and is not meant to run.
  leaveAppFolder: (name: string, to: string) => void;
  // CronjobManager.leaveFolders: the schedules that changed. `off`: it runs
  // in a folder, so it is off now.
  leaveScheduleFolders: (
    userId: string,
    to: string,
  ) => { name: string; off: boolean; why: TakenFolder; madeBy?: string }[];
  // The chat line of an agent whose apps and schedules `names` are off.
  madeOff: (
    agentId: string,
    why: TakenFolder,
    to: string,
    names: string[],
  ) => void;
}

let wiring: OfficeFolderLeaveWiring | null = null;

export function setOfficeFolderLeaveWiring(
  next: OfficeFolderLeaveWiring | null,
): void {
  wiring = next;
}

export interface LeftFolders {
  // For the answer of the disable.
  warnings: string[];
  // The apps that may not keep their folder, also one whose record could not
  // be changed: none of them starts.
  appsOff: string[];
}

const CAUSES: Record<TakenFolder, string> = {
  foreign: "a part of the folder belongs to another member's OS user",
  unchecked: "Isomux could not check who owns the folder",
};

// Call it in the step that forgets the member's OS user, with their agents,
// apps and schedules held or stopped: every folder is written before the
// first await, so only a kill between these file writes can leave something
// in a folder that it may not use. Resolves when the conversations of the
// agents followed. Never rejects: one that fails is named.
export async function leaveOfficeFolders(userId: string): Promise<LeftFolders> {
  const w = wiring;
  if (!w) return { warnings: [], appsOff: [] };
  const to = agentHome(null);
  const failures: string[] = [];
  const appsOff: string[] = [];
  const left: {
    kind: "agents" | "apps" | "schedules";
    name: string;
    why: TakenFolder;
  }[] = [];
  // The apps and schedules that are off now, of the agents that made them.
  const off: { name: string; why: TakenFolder; madeBy?: string }[] = [];
  const attempt = <T>(what: string, step: () => T): T | undefined => {
    try {
      return step();
    } catch (error) {
      failures.push(`cannot change ${what}: ${errMessage(error)}`);
      return undefined;
    }
  };

  const moves: Promise<void>[] = [];
  for (const { id, name, cwd } of attempt("the folders of the agents", () =>
    w.agents(userId),
  ) ?? []) {
    const why = officeFolderTaken(cwd, userId);
    if (!why) continue;
    left.push({ kind: "agents", name, why });
    moves.push(
      w.leaveFolder(id, to, why).catch((error: unknown) => {
        failures.push(
          `the agent ${name} may not go on well in its new folder: ${errMessage(error)}`,
        );
      }),
    );
  }
  for (const { name, cwd, madeBy } of attempt("the folders of the apps", () =>
    w.apps(userId),
  ) ?? []) {
    const why = officeFolderTaken(cwd, userId);
    if (!why) continue;
    appsOff.push(name);
    attempt(`the folder of the app ${name}`, () => {
      w.leaveAppFolder(name, to);
      left.push({ kind: "apps", name: `${name} (stopped)`, why });
      off.push({ name, why, madeBy });
    });
  }
  for (const job of attempt("the folders of the schedules", () =>
    w.leaveScheduleFolders(userId, to),
  ) ?? []) {
    left.push({
      kind: "schedules",
      name: job.off ? `${job.name} (off)` : job.name,
      why: job.why,
    });
    if (job.off) off.push(job);
  }

  await Promise.all(moves);
  // After the new conversations, which clear the chats.
  const causes = ["foreign", "unchecked"] as const;
  for (const agentId of new Set(off.map((one) => one.madeBy)))
    for (const why of causes) {
      const names = off
        .filter((one) => one.madeBy === agentId && one.why === why)
        .map((one) => one.name);
      if (agentId !== undefined && names.length > 0)
        attempt("the chat of an agent", () =>
          w.madeOff(agentId, why, to, names),
        );
    }

  const warnings = causes.flatMap((why) => {
    const groups = (["agents", "apps", "schedules"] as const).flatMap(
      (kind) => {
        const names = left.filter(
          (one) => one.why === why && one.kind === kind,
        );
        return names.length > 0
          ? [`${kind} ${names.map((one) => one.name).join(", ")}`]
          : [];
      },
    );
    return groups.length > 0
      ? [`${CAUSES[why]}, so these work in ${to} now: ${groups.join("; ")}`]
      : [];
  });
  return { warnings: [...warnings, ...failures], appsOff };
}
