// Cron attribution (agent:send-as-cron) only for a cron run.
permit (principal is CapHolder, action == Action::"capability.hold", resource is CapName)
when { resource.name != "agent:send-as-cron" || principal.kind == "cron-run" };
