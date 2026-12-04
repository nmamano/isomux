// The same-manager labels need one manager on both sides: no manager is no
// match.
permit (
  principal is AgentSender,
  action in [
    Action::"label.agent.sameManagerPrivileged",
    Action::"label.agent.sameManager"
  ],
  resource is Receiver
)
when { principal.manager != "" && principal.manager == resource.manager };
