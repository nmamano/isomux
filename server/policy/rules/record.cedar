// The record checks inside handlers (task 00d83732 slice 9, row 8 of
// internal-docs/policy-core-design.md): the handler decides on the stored
// record it then changes. Facts: server/policy/records.ts. Ranks: 4 is
// standard.
// Since slice 9 they decide alone, in place of the TS rules (frozen in
// server/test-support/records-frozen.ts). Every id comparison asks for a
// non-empty id: an agent with no manager posts with userId "", which no
// caller owns. Room-bound: an agent that is not privileged.

// tasks.update, claim, done, delete: an agent below Standard, or an app of
// one, changes only the tasks that agent created.
@id("record-task-standard")
permit (principal is RecordActor, action == Action::"record.task.change", resource is Record)
when {
  !(["agent", "app"].contains(principal.scope) && principal.stopRank < 4)
};

@id("record-task-own")
permit (principal is RecordActor, action == Action::"record.task.change", resource is Record)
when {
  principal.reachAgentId != "" &&
  resource.createdByAgentId == principal.reachAgentId
};

// A room chat post's writer: a room-bound agent by its agent id, any other
// identity by its user id.
@id("record-chat-own-agent")
permit (principal is RecordActor, action in [Action::"record.chat.edit", Action::"record.chat.delete"], resource is Record)
when {
  principal.scope == "agent" && !principal.privileged &&
  principal.agentId != "" && resource.agentId == principal.agentId
};

@id("record-chat-own-user")
permit (principal is RecordActor, action in [Action::"record.chat.edit", Action::"record.chat.delete"], resource is Record)
when {
  !(principal.scope == "agent" && !principal.privileged) &&
  principal.userId != "" && resource.userId == principal.userId
};

// An office owner deletes any post, but not as a room-bound agent.
@id("record-chat-owner-delete")
permit (principal is RecordActor, action == Action::"record.chat.delete", resource is Record)
when {
  !(principal.scope == "agent" && !principal.privileged) && principal.officeOwner
};

// A room-bound agent would move its manager's read pointer.
@id("record-chat-mark-read")
permit (principal is RecordActor, action == Action::"record.chat.markRead", resource is Record)
when {
  !(principal.scope == "agent" && !principal.privileged) && principal.userId != ""
};

// A member DM message: only the member who wrote it edits or deletes it.
@id("record-dm-own")
permit (principal is RecordActor, action == Action::"record.dm.change", resource is Record)
when { principal.userId != "" && resource.userId == principal.userId };

// A member's whole message log: an agent of that member at Standard or above.
// Any other agent reads its own rows, with no decision here.
@id("record-messages-manager")
permit (principal is RecordActor, action == Action::"record.messages.read", resource is Record)
when {
  principal.scope == "agent" && principal.stopRank >= 4 &&
  principal.userId != "" && resource.userId == principal.userId
};

// Facts no office holds: a bug in the loader, never a refusal. An agent
// identity always carries its agent id (mintAgentToken) as its reach, only
// an app has another agent's reach, an app below Standard has its owner
// agent's, and only an agent is privileged. The owner answer is looked up
// only for a chat delete by an identity that is not room-bound.
@id("record-facts-invalid")
forbid (principal is RecordActor, action in [Action::"record.task.change", Action::"record.chat.edit", Action::"record.chat.delete", Action::"record.chat.markRead", Action::"record.dm.change", Action::"record.messages.read"], resource is Record)
unless {
  ["user", "api", "agent", "cron-run", "app"].contains(principal.scope) &&
  principal.stopRank >= 0 && principal.stopRank <= 5 &&
  (principal.scope == "agent") == (principal.agentId != "") &&
  (principal.scope != "agent" || principal.reachAgentId == principal.agentId) &&
  (principal.reachAgentId == "" || ["agent", "app"].contains(principal.scope)) &&
  (principal.scope != "app" || principal.stopRank >= 4 ||
    principal.reachAgentId != "") &&
  (!principal.privileged || principal.scope == "agent") &&
  (!principal.officeOwner ||
    (action == Action::"record.chat.delete" &&
      (principal.scope != "agent" || principal.privileged)))
};
