// An agent below Standard reads text from strangers: its messages carry the
// limited label, whatever its manager, also after it was killed.
permit (
  principal is AgentSender,
  action in [
    Action::"label.agent.sameManagerPrivileged",
    Action::"label.agent.sameManager",
    Action::"label.agent.plain"
  ],
  resource is Receiver
)
when { principal.stopRank >= 4 };
