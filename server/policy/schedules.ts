// The limits on a schedule an ordinary agent made (row 14 of
// internal-docs/policy-core-design.md, task 00d83732 slice 14b):
//
// - schedule.limit: a job runs only while it reaches no more than its maker
//   (scheduleLimitBreach and scheduleLimitBreachFor).
// - schedule.maker: an agent below Standard makes none, and an agent makes
//   one only in its own room (scheduleAccessRefusal and the room arm of
//   ownScheduleMaker).
//
// server/cron-agent-limits.ts builds the facts: the reaches (agentReach,
// jobReach, one TS function each, which agentMakesSchedules also reads), the
// host and the folder geometry, called as they are. Cedar decides the
// composition (rules/schedule.cedar); the TS rules it replaced are frozen
// in server/test-support/schedules-frozen.ts.

import {
  decide,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  type DecisionAnswer,
  type PolicyFailure,
  type PolicyRequest,
  type ScheduleJobFacts,
  type ScheduleMakerFacts,
} from "./core.ts";

export type ScheduleRequest = Extract<
  PolicyRequest,
  { action: "schedule.limit" | "schedule.maker" }
>;

export const NO_SCHEDULE_JOB: ScheduleJobFacts = {
  runsInFolder: false,
  isCommand: false,
  jobReach: 0,
  sameHost: false,
  folderInside: false,
  roomGiven: false,
  sameRoom: false,
};

export function scheduleLimitRequest(
  principal: ScheduleMakerFacts,
  resource: Omit<ScheduleJobFacts, "roomGiven" | "sameRoom">,
): ScheduleRequest {
  return {
    action: "schedule.limit",
    principal,
    resource: { ...resource, roomGiven: false, sameRoom: false },
    context: {},
  };
}

export function scheduleMakerRequest(
  belowStandard: boolean,
  roomGiven: boolean,
  sameRoom: boolean,
): ScheduleRequest {
  return {
    action: "schedule.maker",
    principal: { belowStandard, agentReach: 0 },
    resource: { ...NO_SCHEDULE_JOB, roomGiven, sameRoom },
    context: {},
  };
}

// The answer of rules/schedule.cedar.
export function scheduleAllowed(req: ScheduleRequest): DecisionAnswer {
  const decision = decide(req);
  if (decision.allow) return true;
  if (
    decision.code === POLICY_FACTS_INVALID ||
    decision.code === POLICY_ENGINE_ERROR
  )
    return decision.code;
  return false;
}

// The failure of an answer, else null.
export function scheduleFailureOf(
  answer: DecisionAnswer,
): PolicyFailure | null {
  return answer === POLICY_FACTS_INVALID || answer === POLICY_ENGINE_ERROR
    ? { failure: answer }
    : null;
}

export function isPolicyFailure(value: unknown): value is PolicyFailure {
  return typeof value === "object" && value !== null && "failure" in value;
}
