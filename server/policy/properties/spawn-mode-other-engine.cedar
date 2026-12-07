// "mode": a child of another engine passes only in that engine's strictest
// mode, and never with an unknown mode or sandbox.
permit (principal is SpawnAgent, action == Action::"spawn.limit", resource is SpawnChild)
when {
  resource.use != "mode" || resource.sameEngine ||
  (resource.mode != "other" && resource.sandbox != "other" &&
   (if resource.engine == "codex"
    then resource.mode == "untrusted" && resource.sandbox == "read-only"
    else resource.mode == "default" && resource.sandbox == ""))
};
