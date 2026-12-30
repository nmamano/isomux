// A member's whole message log is read only by an agent at Standard or above
// that the member manages: never by an app, a schedule's run, an API token or
// an agent of another member.
permit (
  principal is RecordActor,
  action == Action::"record.messages.read",
  resource is Record
)
when {
  principal.scope == "agent" &&
  principal.stopRank >= 4 &&
  principal.userId != "" &&
  resource.userId == principal.userId
};
