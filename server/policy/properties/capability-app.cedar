// An app never holds what an app never inherits from its owner agent, and
// only an app holds app:message and app:ask.
permit (principal is CapHolder, action == Action::"capability.hold", resource is CapName)
when {
  (principal.kind != "app" ||
   !["agent:send-as-self", "agent:send-to-api-token", "agent:spawn",
     "chat:members", "chat:room", "device:manage", "office:rescue",
     "secret:show", "self:affordance"].contains(resource.name)) &&
  (!["app:message", "app:ask"].contains(resource.name) ||
   principal.kind == "app")
};
