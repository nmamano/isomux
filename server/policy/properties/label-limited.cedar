// A live agent below Standard reads text from strangers: its messages carry
// the limited label, whatever its manager.
permit (
  principal is AgentSender,
  action in [
    Action::"label.agent.sameManagerPrivileged",
    Action::"label.agent.sameManager",
    Action::"label.agent.plain"
  ],
  resource is Receiver
)
when { !principal.live || principal.stopRank >= 4 };
