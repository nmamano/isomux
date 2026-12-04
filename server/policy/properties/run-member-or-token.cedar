// A schedule run message is plain only from a member: at the keyboard or
// through an API token. An agent's, a run's or an app's is data.
permit (principal is Writer, action == Action::"label.run.plain", resource is Surface)
when { principal.scope == "user" || principal.scope == "api" };
