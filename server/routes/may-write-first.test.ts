// What mayWriteFirst says when the message rule itself has no answer, or is
// not all that decides. That it follows a real send, for each kind of agent, is
// in server/test-support/routes-gmail.test.ts.

import { describe, expect, it } from "bun:test";
import { grantAt, type AgentAccess } from "../../shared/agent-access.ts";
import type { ApiTokenLimits } from "../../shared/api-token-limits.ts";
import type { GuardDeps } from "../identity/guards.ts";
import type { Identity } from "../identity/index.ts";
import {
  mintAgentToken,
  resolveToken,
  revokeAgentToken,
} from "../identity/tokens.ts";
import { takePolicyEvents } from "../policy/policy-events.ts";
import { isPolicyFailure } from "../policy/schedules.ts";
import { mayWriteFirst } from "./may-write-first.ts";

// The identity that an agent's token at this access gives.
function identityAt(access: AgentAccess): Identity {
  const raw = mintAgentToken("from", "u-1", grantAt(access));
  const identity = resolveToken(raw);
  revokeAgentToken("from");
  if (!identity) throw new Error("no identity");
  return identity;
}

// Every agent exists, in room r1, and is at Chat: the one target that the pack
// rule allows to every sender.
const ask = (identity: Identity | null) =>
  mayWriteFirst("from", "to", {
    identityNow: (id) => (id === "from" ? identity : null),
    agentExists: () => true,
    guardDeps: () =>
      ({
        hasRoomAccess: () => true,
        roomIdForAgent: () => "r1",
        agentFitTarget: () => ({ ...grantAt("chat"), roomId: "r1" }),
        agentHeardFrom: () => false,
        apiTokenHeardFrom: () => false,
        isOfficeOwnerUserId: () => false,
        agentManagerUserId: () => "u-1",
      }) as unknown as GuardDeps,
  });
const limited = (areas: Record<string, string>): Identity => ({
  ...identityAt("office"),
  apiTokenLimits: { areas } as ApiTokenLimits,
});

describe("may write first", () => {
  it("only with a live token whose limits let it write to agents", () => {
    for (const [name, identity, want] of [
      ["standard", identityAt("standard"), true],
      ["office", identityAt("office"), true],
      ["agents to read only", limited({ agents: "read" }), false],
      ["no area", limited({}), false],
      ["no live token", null, false],
    ] as const)
      expect([name, ask(identity)]).toEqual([name, want]);
  });

  it("a rule that could not be checked is the failure, not a no", () => {
    // A level that no token has.
    const got = ask(limited({ agents: "everything" }));
    expect(takePolicyEvents().map((e) => e.action)).toEqual(["route.call"]);
    expect([got, isPolicyFailure(got)]).toEqual([expect.anything(), true]);
  });
});
