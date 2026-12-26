import { msg, msgN } from "../shared/i18n/log-message.ts";
import {
  setAgentHostMoveWiring,
  type JudgedSchedules,
} from "./agent-host-move.ts";
import type { JudgedApp } from "./app-owner-move.ts";
import { officeAuditStore } from "./audit-store.ts";
import { appRegistry } from "./app-registry.ts";
import type { ScheduleHold, ScheduleOf } from "./cronjob-host-hold.ts";
import type { createMemberCeiling } from "./member-ceiling.ts";
import { moveLeftReason } from "./member-move-left.ts";
import { setMemberScheduleHold } from "./member-user-admin.ts";
import { setOfficeFolderLeaveWiring } from "./office-folder-leave.ts";
import { putBackAppsOf } from "./office-apps.ts";
import { officeFolderTaken } from "./office-folder-rule.ts";
import { agentManager, cronjobManager } from "./office-managers.ts";
import { getUserById } from "./users.ts";
import {
  runsInFolder,
  type AgentInfo,
  type AppRecord,
} from "../shared/types.ts";

// What the office (isomux-office.ts) builds and this wiring needs.
interface OfficeParts {
  memberCeiling: Pick<ReturnType<typeof createMemberCeiling>, "clampFor">;
  madeRecordsMove: (
    agentId: string,
    from: string | null,
  ) => {
    transfer: (
      to: { id: string; name: string },
      judged: { apps: readonly JudgedApp[]; schedules: JudgedSchedules },
    ) => void;
  };
  announceApp: (app: AppRecord) => void;
}

// A manager change between hosts (agent-host-move.ts): the agent manager's
// hold and write, and the office's clamp and records.
export function wireAgentHostMove(office: OfficeParts): void {
  wireOfficeFolderLeave(office);
  const scheduleHolds = new Map<string, ScheduleHold>();
  setMemberScheduleHold((userId) =>
    cronjobManager.holdJobs((job) => job.userId === userId),
  );
  setAgentHostMoveWiring({
    getAgent: (agentId) => agentManager.getAgent(agentId) ?? undefined,
    clampFor: (agent, toUserId) => {
      const to = getUserById(toUserId);
      return office.memberCeiling.clampFor(
        agent,
        to?.role === "member" ? to.pack : undefined,
      );
    },
    setAccess: (agentId, grant) => agentManager.setAccess(agentId, grant),
    moveAccessDown: async (agentId, grant) => {
      const moved = await agentManager.moveAccessDown(agentId, grant);
      if (moved === "engine_below_standard" || !moved)
        throw new Error(
          "the agent cannot run at the highest agent level of the new manager's permission pack",
        );
      return moved;
    },
    // Its schedules with it: their runs run on the same host.
    holdAgent: async (agentId) => {
      const from = agentManager.getAgent(agentId)?.userId ?? null;
      const schedules = cronjobManager.holdJobs(
        (job) => job.userId === from && cronjobMadeBy(job, agentId),
      );
      scheduleHolds.set(agentId, schedules);
      await schedules.ended;
      await agentManager.holdAgentForMove(agentId);
    },
    releaseAgent: (agentId) => {
      scheduleHolds.get(agentId)?.release();
      scheduleHolds.delete(agentId);
      agentManager.releaseAgentMove(agentId);
    },
    setManager: async (agentId, toUserId, manager, changedBy, hostChange) => {
      const info = await agentManager.setManager(
        agentId,
        toUserId,
        manager,
        changedBy,
        hostChange,
      );
      return typeof info === "string" ? null : info;
    },
    agentApps: (agentId, fromUserId) =>
      appRegistry
        .list()
        .filter(
          (app) =>
            app.createdByAgentId === agentId && app.userId === fromUserId,
        ),
    agentSchedules: (agentId, fromUserId) =>
      cronjobManager
        .listCronjobs()
        .filter(
          (job) => job.userId === fromUserId && cronjobMadeBy(job, agentId),
        ),
    transferMade: (agentId, fromUserId, toUserId, apps, schedules) => {
      const to = getUserById(toUserId);
      if (!to) return;
      office
        .madeRecordsMove(agentId, fromUserId)
        .transfer(to, { apps, schedules });
    },
    systemLine: (agentId, reason) =>
      agentManager.addSystemNote(
        agentId,
        msg("systemEntries.hostMove.failed", { reason }),
      ),
    leftLine: (agentId, left) => {
      const reasons = new Set(
        left.flatMap((one) =>
          one.kind === "conversation" ? [moveLeftReason(one.reason)] : [],
        ),
      );
      const count = left.reduce(
        (sum, one) => sum + ("count" in one ? one.count : 1),
        0,
      );
      agentManager.addSystemNote(
        agentId,
        msgN("systemEntries.hostMove.left", count, {
          reason: [...reasons].join("; ") || moveLeftReason("other"),
        }),
      );
    },
    // Both directions: the office's folder and menu, then a member's lists.
    refreshSkills: (agentId) => agentManager.refreshSkillMenu(agentId),
    putBackApps: putBackAppsOf,
  });
}

// The end of a member's OS user (office-folder-leave.ts): their agents, apps
// and schedules.
function wireOfficeFolderLeave(office: OfficeParts): void {
  setOfficeFolderLeaveWiring({
    agents: agentManager.memberAgents,
    leaveFolder: agentManager.leaveFolder,
    apps: (userId) => {
      const ids = new Set(agentManager.memberAgents(userId).map((a) => a.id));
      return appRegistry
        .list()
        .filter((app) => app.userId === userId)
        .map(({ name, cwd, createdByAgentId: maker }) => ({
          name,
          cwd,
          ...(maker && ids.has(maker) ? { madeBy: maker } : {}),
        }));
    },
    leaveAppFolder: (name, to) => {
      const app = appRegistry.update(name, { cwd: to, shouldRun: false });
      if (app) office.announceApp(app);
    },
    leaveScheduleFolders: (userId, to) =>
      cronjobManager.leaveFolders(userId, to).map(({ job, why }) => {
        const maker = agentManager
          .memberAgents(userId)
          .find((agent) => cronjobMadeBy(job, agent.id));
        return {
          name: job.name,
          off: runsInFolder(job),
          why,
          ...(maker ? { madeBy: maker.id } : {}),
        };
      }),
    madeOff: (agentId, why, to, names) =>
      agentManager.addSystemNote(
        agentId,
        msg(
          why === "foreign"
            ? "systemEntries.officeFolder.madeOff"
            : "systemEntries.officeFolder.madeOffUnchecked",
          { to, names: names.join(", ") },
        ),
      ),
  });
}

// Whether the agent, or an app or a schedule it made that goes with it, may
// not keep its folder under the new manager (office-folder-rule.ts).
export function leavesOfficeFolder(
  agent: AgentInfo,
  toUserId: string,
): boolean {
  const { id: agentId, userId: from } = agent;
  const folders = [agent.cwd];
  try {
    for (const app of appRegistry.list())
      if (app.createdByAgentId === agentId && app.userId === from)
        folders.push(app.cwd);
  } catch {
    // Then no app moves (madeRecordsMove).
  }
  for (const job of cronjobManager.listCronjobs())
    if (job.userId === from && cronjobMadeBy(job, agentId))
      folders.push(job.cwd);
  return folders.some((cwd) => officeFolderTaken(cwd, toUserId) !== null);
}

// Whether `agentId` made the job. An old job has only the audit log's
// cron.create row, matched on the time too: a deleted job's id can come back.
export function cronjobMadeBy(job: ScheduleOf, agentId: string): boolean {
  if (job.createdByAgentId !== undefined)
    return job.createdByAgentId === agentId;
  try {
    return (
      officeAuditStore().list({
        operation: "cron.create",
        actorKind: "agent",
        actorId: agentId,
        targetId: job.id,
        from: job.createdAt - CRON_AUDIT_MATCH_MS,
        to: job.createdAt + CRON_AUDIT_MATCH_MS,
        limit: 1,
      }).items.length > 0
    );
  } catch (err) {
    console.error("[manager] the audit log could not be read:", err);
    return false;
  }
}
const CRON_AUDIT_MATCH_MS = 10_000;
