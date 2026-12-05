// A member DM message is edited or deleted only by the member who wrote
// it: a non-empty user id equal to the caller's.
permit (
  principal is RecordActor,
  action == Action::"record.dm.change",
  resource is Record
)
when { principal.userId != "" && resource.userId == principal.userId };
