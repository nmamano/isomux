// The targets of webhooks and schedules (row 16 of
// internal-docs/policy-core-design.md, task 00d83732 slice 16):
//
// - target.reach: the owner of a webhook or a schedule reaches its target
//   agent (ownerReachesAgent, use "dispatch"), and at a create or an update
//   so does the caller (agentTargetReachable, use "write").
// - target.job: the owner of a webhook runs its schedule target
//   (ownerMayRunCronjob).
//
// server/identity/target-reach.ts makes the lookups (the owner's record,
// the agent's live room, the owner's rooms, row 4's fit answer, the
// caller's rooms) and passes them here. Cedar decides the composition
// (rules/target.cedar); the TS rules it replaced are frozen in
// server/test-support/targets-frozen.ts. fits is row 4's agent.fit decision
// (identityFitsAgent returns its allow), so a failure there reads as "does
// not fit": a refusal.

import {
  decide,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  type DecisionAnswer,
  type PolicyFailure,
  type PolicyRequest,
} from "./core.ts";

export type ReachRequest = Extract<PolicyRequest, { action: "target.reach" }>;
export type JobRequest = Extract<PolicyRequest, { action: "target.job" }>;

export interface TargetReachLookups {
  use: "dispatch" | "write";
  validId: boolean;
  // The owner's record exists.
  known: boolean;
  // The agent is in a live room.
  placed: boolean;
  // Asked only for a known owner and a placed agent, in this order.
  roomAccess(): boolean;
  fits(): boolean;
  // use "write" only, asked after the owner part passes.
  callerLimited(): boolean;
  callerRoomAccess(): boolean;
}

// The facts of target.reach, with the old rule's lookup economy: an
// unsafe id reads nothing; no owner or no room reads no access; no access
// reads no fit; the caller is read only on "write" after the owner part
// passes, and its room only for a room-limited caller.
export function loadReachFacts(l: TargetReachLookups): ReachRequest {
  const validId = l.validId;
  const known = validId && l.known;
  const placed = validId && l.placed;
  const roomAccess = known && placed && l.roomAccess();
  const fits = roomAccess && l.fits();
  const callerLimited = l.use === "write" && fits && l.callerLimited();
  return {
    action: "target.reach",
    principal: { known, callerLimited },
    resource: {
      use: l.use,
      validId,
      placed,
      roomAccess,
      fits,
      callerRoomAccess: callerLimited && l.callerRoomAccess(),
    },
    context: {},
  };
}

// The answer of rules/target.cedar: true, false or a failure of the policy
// core (policy_facts_invalid, policy_engine_error).
function allowed(req: ReachRequest | JobRequest): DecisionAnswer {
  const decision = decide(req);
  if (decision.allow) return true;
  if (
    decision.code === POLICY_FACTS_INVALID ||
    decision.code === POLICY_ENGINE_ERROR
  )
    return decision.code;
  return false;
}

function failureOf(answer: DecisionAnswer): PolicyFailure | null {
  return answer === POLICY_FACTS_INVALID || answer === POLICY_ENGINE_ERROR
    ? { failure: answer }
    : null;
}

// ownerReachesAgent's answer (use "dispatch") or agentTargetReachable's
// (use "write", where any answer but "ok" refuses). A failure is the rules
// making no choice: each caller answers it on purpose.
export function targetReach(
  lookups: TargetReachLookups,
): "ok" | "invalid_id" | "unavailable" | PolicyFailure {
  const req = loadReachFacts(lookups);
  const answer = allowed(req);
  if (answer === true) return "ok";
  const failure = failureOf(answer);
  if (failure) return failure;
  return req.resource.validId ? "unavailable" : "invalid_id";
}

export interface TargetJobLookups {
  jobExists: boolean;
  // Asked only when the job exists, in this order.
  known(): boolean;
  isOfficeOwner(): boolean;
  ownsJob(): boolean;
}

// The facts of target.job, with the old rule's lookup economy: a missing
// job reads nothing more; an unknown owner reads no role and no job owner
// (a removed member who made the job is passed ownsJob false); an office
// owner reads no job owner.
export function loadJobFacts(l: TargetJobLookups): JobRequest {
  const jobExists = l.jobExists;
  const known = jobExists && l.known();
  const isOfficeOwner = known && l.isOfficeOwner();
  return {
    action: "target.job",
    principal: { known, isOfficeOwner },
    resource: {
      jobExists,
      ownsJob: known && !isOfficeOwner && l.ownsJob(),
    },
    context: {},
  };
}

// ownerMayRunCronjob's answer.
export function targetJob(
  lookups: TargetJobLookups,
): "ok" | "missing" | "forbidden" | PolicyFailure {
  const req = loadJobFacts(lookups);
  const answer = allowed(req);
  if (answer === true) return "ok";
  const failure = failureOf(answer);
  if (failure) return failure;
  return req.resource.jobExists ? "forbidden" : "missing";
}
