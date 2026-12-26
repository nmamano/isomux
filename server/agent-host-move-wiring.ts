import type { Cronjob } from "../shared/types.ts";
import { msg, msgN } from "../shared/i18n/log-message.ts";
import {
  setAgentHostMoveWiring,
  type JudgedSchedules,
} from "./agent-host-move.ts";
import type { JudgedApp } from "./app-owner-move.ts";
import { appRegistry } from "./app-registry.ts";
import type { ScheduleHold } from "./cronjob-host-hold.ts";
import type { createMemberCeiling } from "./member-ceiling.ts";
import { moveLeftReason } from "./member-move-left.ts";
import { setMemberScheduleHold } from "./member-user-admin.ts";
import { agentManager, cronjobManager } from "./office-managers.ts";
import { getUserById } from "./users.ts";

// What the office (isomux-office.ts) builds and this wiring needs.
interface OfficeParts {
  memberCeiling: Pick<ReturnType<typeof createMemberCeiling>, "clampFor">;
  cronjobMadeBy: (job: Cronjob, agentId: string) => boolean;
  madeRecordsMove: (
    agentId: string,
    from: string | null,
  ) => {
    transfer: (
      to: { id: string; name: string },
      judged: { apps: readonly JudgedApp[]; schedules: JudgedSchedules },
    ) => void;
  };
}

// A manager change between hosts (agent-host-move.ts): the agent manager's
// hold and write, and the office's clamp and records.
export function wireAgentHostMove(office: OfficeParts): void {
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
        (job) => job.userId === from && office.cronjobMadeBy(job, agentId),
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
          (job) =>
            job.userId === fromUserId && office.cronjobMadeBy(job, agentId),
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
  });
}
