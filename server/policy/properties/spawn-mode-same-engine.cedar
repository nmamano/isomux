// "mode": a child of the spawner's engine passes only with values in that
// engine's list, and never with a mode or a Codex sandbox looser than the
// spawner's. Stated as the pairs it excludes, not as the rule's ranks.
permit (principal is SpawnAgent, action == Action::"spawn.limit", resource is SpawnChild)
when {
  resource.use != "mode" || !resource.sameEngine ||
  (resource.engine == "codex" &&
   ["untrusted", "on-request", "never"].contains(resource.mode) &&
   ["untrusted", "on-request", "never"].contains(principal.mode) &&
   ["read-only", "workspace-write", "danger-full-access"]
     .contains(resource.sandbox) &&
   ["read-only", "workspace-write", "danger-full-access"]
     .contains(principal.sandbox) &&
   !(resource.mode == "never" && principal.mode != "never") &&
   !(resource.mode == "on-request" && principal.mode == "untrusted") &&
   !(resource.sandbox == "danger-full-access" &&
     principal.sandbox != "danger-full-access") &&
   !(resource.sandbox == "workspace-write" &&
     principal.sandbox == "read-only")) ||
  (resource.engine == "opencode" &&
   ["default", "bypassPermissions"].contains(resource.mode) &&
   ["default", "bypassPermissions"].contains(principal.mode) &&
   !(resource.mode == "bypassPermissions" &&
     principal.mode != "bypassPermissions")) ||
  (["claude", "other"].contains(resource.engine) &&
   ["default", "acceptEdits", "auto", "bypassPermissions"]
     .contains(resource.mode) &&
   ["default", "acceptEdits", "auto", "bypassPermissions"]
     .contains(principal.mode) &&
   !(resource.mode == "bypassPermissions" &&
     principal.mode != "bypassPermissions") &&
   !(resource.mode == "auto" &&
     ["default", "acceptEdits"].contains(principal.mode)) &&
   !(resource.mode == "acceptEdits" && principal.mode == "default"))
};
