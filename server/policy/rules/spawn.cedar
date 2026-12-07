// The limits on an agent that a limited agent spawns (task 00d83732 slice
// 21, row 14 of internal-docs/policy-core-design.md). Facts:
// server/policy/spawns.ts; the folder geometry is cron-agent-limits.ts
// (folderInsideFor), a fact.

// spawn.limit, three uses, asked in this order:
// - "reach": the spawner has full reach (Codex: never with
//   danger-full-access; any other engine: bypassPermissions);
// - "mode", only below full reach: the child's mode and sandbox are within
//   the spawner's;
// - "folder", only below full reach: the child's folder is inside the
//   spawner's.
//
// "mode", same engine: the child's value is in the child engine's list and
// at or below the spawner's value in the same list, each list from the
// strictest value to the loosest. Codex compares its approval and its
// sandbox apart (untrusted < on-request < never; read-only <
// workspace-write < danger-full-access); OpenCode: default <
// bypassPermissions; Claude and any other engine: default < acceptEdits <
// auto < bypassPermissions. "mode", another engine: the child's strictest
// mode (Codex: untrusted with read-only; any other engine: default). An
// unknown mode or sandbox ("other") is in no list, so it never passes.
@id("spawn-limit")
permit (principal is SpawnAgent, action == Action::"spawn.limit", resource is SpawnChild)
when {
  (resource.use == "reach" &&
   (if principal.engine == "codex"
    then principal.mode == "never" &&
         principal.sandbox == "danger-full-access"
    else principal.mode == "bypassPermissions")) ||
  (resource.use == "folder" && resource.folderInside) ||
  (resource.use == "mode" && !resource.sameEngine &&
   (if resource.engine == "codex"
    then resource.mode == "untrusted" && resource.sandbox == "read-only"
    else resource.mode == "default")) ||
  (resource.use == "mode" && resource.sameEngine &&
   resource.engine == "codex" &&
   ((resource.mode == "untrusted" &&
     ["untrusted", "on-request", "never"].contains(principal.mode)) ||
    (resource.mode == "on-request" &&
     ["on-request", "never"].contains(principal.mode)) ||
    (resource.mode == "never" && principal.mode == "never")) &&
   ((resource.sandbox == "read-only" &&
     ["read-only", "workspace-write", "danger-full-access"]
       .contains(principal.sandbox)) ||
    (resource.sandbox == "workspace-write" &&
     ["workspace-write", "danger-full-access"].contains(principal.sandbox)) ||
    (resource.sandbox == "danger-full-access" &&
     principal.sandbox == "danger-full-access"))) ||
  (resource.use == "mode" && resource.sameEngine &&
   resource.engine == "opencode" &&
   ((resource.mode == "default" &&
     ["default", "bypassPermissions"].contains(principal.mode)) ||
    (resource.mode == "bypassPermissions" &&
     principal.mode == "bypassPermissions"))) ||
  (resource.use == "mode" && resource.sameEngine &&
   ["claude", "other"].contains(resource.engine) &&
   ((resource.mode == "default" &&
     ["default", "acceptEdits", "auto", "bypassPermissions"]
       .contains(principal.mode)) ||
    (resource.mode == "acceptEdits" &&
     ["acceptEdits", "auto", "bypassPermissions"].contains(principal.mode)) ||
    (resource.mode == "auto" &&
     ["auto", "bypassPermissions"].contains(principal.mode)) ||
    (resource.mode == "bypassPermissions" &&
     principal.mode == "bypassPermissions")))
};

// Facts no spawner or child can have: a bug in the loader, never a
// refusal. Every class is in its set; only a codex agent has a sandbox;
// sameEngine (the raw engines are equal) needs equal classes; "reach"
// reads no child fact; "mode" and "folder" are asked only below full
// reach; "mode" reads no folder; "folder" reads no child mode.
@id("spawn-facts-invalid")
forbid (principal is SpawnAgent, action == Action::"spawn.limit", resource is SpawnChild)
unless {
  ["reach", "mode", "folder"].contains(resource.use) &&
  ["claude", "codex", "opencode", "other"].contains(principal.engine) &&
  ["default", "acceptEdits", "auto", "bypassPermissions", "untrusted",
   "on-request", "never", "other"].contains(principal.mode) &&
  (if principal.engine == "codex"
   then ["read-only", "workspace-write", "danger-full-access", "other"]
          .contains(principal.sandbox)
   else principal.sandbox == "") &&
  (if resource.use == "mode"
   then
     ["claude", "codex", "opencode", "other"].contains(resource.engine) &&
     ["default", "acceptEdits", "auto", "bypassPermissions", "untrusted",
      "on-request", "never", "other"].contains(resource.mode) &&
     (if resource.engine == "codex"
      then ["read-only", "workspace-write", "danger-full-access", "other"]
             .contains(resource.sandbox)
      else resource.sandbox == "") &&
     (!resource.sameEngine || resource.engine == principal.engine) &&
     !resource.folderInside
   else
     resource.engine == "" && resource.mode == "" &&
     resource.sandbox == "" && !resource.sameEngine) &&
  (resource.use != "reach" || !resource.folderInside) &&
  (resource.use == "reach" ||
   !(if principal.engine == "codex"
     then principal.mode == "never" &&
          principal.sandbox == "danger-full-access"
     else principal.mode == "bypassPermissions"))
};
