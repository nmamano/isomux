// "reach" passes only at full reach: bypassPermissions for any engine but
// Codex, never with danger-full-access for Codex.
permit (principal is SpawnAgent, action == Action::"spawn.limit", resource is SpawnChild)
when {
  resource.use != "reach" ||
  (principal.engine != "codex" && principal.mode == "bypassPermissions") ||
  (principal.engine == "codex" && principal.mode == "never" &&
   principal.sandbox == "danger-full-access")
};
