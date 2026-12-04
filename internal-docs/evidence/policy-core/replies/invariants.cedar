// The facts' invariants: levels are 0 (none), 1 (read) or 2 (write).
@id("facts-invalid")
forbid (principal is ApiToken, action, resource is Agent)
unless { principal.agents >= 0 && principal.agents <= 2 && principal.memory >= 0 && principal.memory <= 2 };
