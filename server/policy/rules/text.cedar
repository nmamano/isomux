// The data mark on text an identity writes for agents to read (task
// 00d83732, slice 3; row 5 of internal-docs/policy-core-design.md).
// label.shared.plain: a board task or a room chat or 1:1 chat post (any
// agent reads it). label.run.plain: a schedule run message (start, steer).
// The text an identity sends one agent is label.text.plain (fit.cedar).
// A deny is data: writesAsData and runMessageIsData
// (server/identity/agent-fit.ts). Ranks: 4 is standard.

@id("shared-plain")
permit (principal is Writer, action == Action::"label.shared.plain", resource is Surface);

@id("shared-replies-only")
forbid (principal is Writer, action == Action::"label.shared.plain", resource is Surface)
when { principal.repliesOnly };

// The rank is read only for an agent: a schedule run or an app may carry
// its agent's stop.
@id("shared-below-standard")
forbid (principal is Writer, action == Action::"label.shared.plain", resource is Surface)
when { principal.scope == "agent" && principal.stopRank < 4 };

// The messaging rule of permission packs bounds the writer.
@id("shared-pack")
forbid (principal is Writer, action == Action::"label.shared.plain", resource is Surface)
when { principal.packCounts };

// A member at the keyboard.
@id("run-member")
permit (principal is Writer, action == Action::"label.run.plain", resource is Surface)
when { principal.scope == "user" };

// A member's full API token is the member; a replies-only one is not.
@id("run-full-token")
permit (principal is Writer, action == Action::"label.run.plain", resource is Surface)
when { principal.scope == "api" && !principal.repliesOnly };

// Facts no office holds: a bug in the loader, never a refusal.
@id("writer-facts-invalid")
forbid (principal is Writer, action in [Action::"label.shared.plain", Action::"label.run.plain"], resource is Surface)
unless {
  ["user", "api", "agent", "cron-run", "app"].contains(principal.scope) &&
  principal.stopRank >= 0 && principal.stopRank <= 5
};
