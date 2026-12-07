// Who revokes a sign-in link or a session, and who changes a member's role
// or access (rows 7 and 8 of internal-docs/policy-core-design.md, task
// 00d83732 slice 22): member.change, four uses.
//
// - "invite-revoke": the inviteOwnerOrSelf precondition (invites.revoke).
// - "session-revoke": the sessionOwnerOrSelf precondition (sessions.revoke).
// - "role": users.update with a role.
// - "access": users.update with a pack or room grants.
//
// The callers keep the existence checks (no user, no target). own (the link
// or session is bound to the caller) is a lookup, read only on a revoke use
// and only below office owner. The TS rules these replace are frozen in
// server/test-support/members-frozen.ts. A failure of the policy core is
// returned as its code, and each caller answers 500.

import type { Identity } from "../identity/index.ts";
import {
  decide,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  type DecisionAnswer,
  type PolicyRequest,
} from "./core.ts";

export type MemberChangeRequest = Extract<
  PolicyRequest,
  { action: "member.change" }
>;

export type MemberUse = "invite-revoke" | "session-revoke" | "role" | "access";

export interface MemberChangeInput {
  use: MemberUse;
  // The caller's identity: only its scope is read.
  identity: Pick<Identity, "scope">;
  // The caller's record role is owner (false with no record).
  isOfficeOwner: boolean;
  // The link or session is bound to the caller: read only on a revoke use
  // and only below office owner.
  own?: () => boolean;
}

const REVOKE_USES: ReadonlySet<MemberUse> = new Set([
  "invite-revoke",
  "session-revoke",
]);

export function loadMemberChangeFacts(
  input: MemberChangeInput,
): MemberChangeRequest {
  const readsOwn = REVOKE_USES.has(input.use) && !input.isOfficeOwner;
  return {
    action: "member.change",
    principal: {
      isOfficeOwner: input.isOfficeOwner,
      userScope: input.identity.scope === "user",
    },
    resource: {
      use: input.use,
      own: readsOwn && input.own !== undefined && input.own(),
    },
    context: {},
  };
}

// member.change's answer: true, false or a failure of the policy core.
export function memberChangeAllowed(req: MemberChangeRequest): DecisionAnswer {
  const decision = decide(req);
  if (decision.allow) return true;
  if (
    decision.code === POLICY_FACTS_INVALID ||
    decision.code === POLICY_ENGINE_ERROR
  )
    return decision.code;
  return false;
}

// The answer for one change: loads the facts and decides.
export function memberChange(input: MemberChangeInput): DecisionAnswer {
  return memberChangeAllowed(loadMemberChangeFacts(input));
}

export function isMemberChangeFailure(
  answer: DecisionAnswer,
): answer is typeof POLICY_FACTS_INVALID | typeof POLICY_ENGINE_ERROR {
  return answer === POLICY_FACTS_INVALID || answer === POLICY_ENGINE_ERROR;
}
