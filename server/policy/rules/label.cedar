// The trust label on an agent's message to another agent (task 00d83732,
// row 5 of internal-docs/policy-core-design.md). One action per label; the
// delivered label is the most trusted one allowed, in the order
// sameManagerPrivileged, sameManager, plain, and "limited" when none is
// (core.ts agentSenderLabel). Since slice 2 they decide alone, in place of
// agentSenderTrust of server/message-queue.ts. Ranks: 4 is standard.

// No marker: a sender at Standard or above, or one with no live token
// (killed, or gone before its scheduled message fired), as before the
// policy core.
@id("label-plain")
permit (principal is AgentSender, action == Action::"label.agent.plain", resource is Receiver)
when { !principal.live || principal.stopRank >= 4 };

// Sender and receiver have the same manager.
@id("label-same-manager")
permit (principal is AgentSender, action == Action::"label.agent.sameManager", resource is Receiver)
when {
  principal.live && principal.stopRank >= 4 &&
  principal.manager != "" && principal.manager == resource.manager
};

@id("label-same-manager-privileged")
permit (principal is AgentSender, action == Action::"label.agent.sameManagerPrivileged", resource is Receiver)
when {
  principal.live && principal.stopRank >= 4 && principal.privileged &&
  principal.manager != "" && principal.manager == resource.manager
};

// Facts no office holds: a bug in the loader, never a refusal.
@id("label-facts-invalid")
forbid (principal is AgentSender, action in [Action::"label.agent.sameManagerPrivileged", Action::"label.agent.sameManager", Action::"label.agent.plain"], resource is Receiver)
unless { principal.stopRank >= 0 && principal.stopRank <= 5 };
