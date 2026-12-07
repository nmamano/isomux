// The capability sets as main's TS gave them before slice 23 of task
// 00d83732 (server/identity/index.ts at 0896b7df), copied byte for byte, so
// the Cedar rules of capability.hold (server/policy/rules/capability.cedar)
// can be compared with them. Not imported by any production path. Do not
// edit: a change to a capability set changes the rules and this copy's
// header together, in a task that says so.

import type { Capability } from "../identity/index.ts";

export const FROZEN_USER_CAPABILITIES: readonly Capability[] = [
  "audit:read",
  "office:read",
  "chat:members",
  "chat:room",
  "agent:manage",
  "agent:converse",
  "agent:privilege",
  "room:manage",
  "view:manage",
  "user:self",
  "user:env",
  "device:manage",
  "integration:manage",
  "user:admin",
  "user:pins",
  "office:admin",
  "office:settings",
  "office:rescue",
  "invite:manage",
  "secret:show",
  "session:manage",
  "cron:read",
  "cron:manage",
  "editor:use",
  "file:upload",
  "terminal:use",
  "task:read",
  "task:write",
  "memory:read",
  "memory:write",
  "log:read",
  "app:read",
  "app:write",
  "pager:read",
  "pager:write",
  "webhook:read",
  "webhook:write",
  "voice:use",
];
export const FROZEN_AGENT_CAPABILITIES: readonly Capability[] = [
  "agent:spawn",
  "chat:room",
  "agent:send-as-self",
  "agent:send-to-api-token",
  "task:read",
  "task:write",
  "memory:read",
  "memory:write",
  "log:read",
  "app:read",
  "app:write",
  "webhook:read",
  "webhook:write",
  "cron:own",
  "self:affordance",
  "pager:raise",
  "pager:read",
  "pager:write",
  "voice:use",
  "office:rescue",
  "device:manage",
];
export const FROZEN_PRIVILEGED_AGENT_CAPABILITIES: readonly Capability[] = [
  ...FROZEN_AGENT_CAPABILITIES,
  "audit:read",
  "agent:converse",
  "office:read",
  "chat:members",
  "agent:manage",
  "room:manage",
  "editor:use",
  "file:upload",
  "cron:read",
  "cron:manage",
  "user:create",
  "user:prompt",
  "user:rename",
  "user:pins",
  "integration:manage",
  "office:settings",
];

// The capability set an AGENT-scope token resolves to, by its privileged flag.
// The ONE place that maps the persisted/minted flag to a capability set, so the
// token store (resolveToken) and any future caller agree.
export function frozenAgentCapabilities(
  privileged: boolean,
): readonly Capability[] {
  return privileged
    ? FROZEN_PRIVILEGED_AGENT_CAPABILITIES
    : FROZEN_AGENT_CAPABILITIES;
}
export const FROZEN_RUN_CAPABILITIES: readonly Capability[] = [
  "self:affordance",
  "agent:send-as-cron",
  "task:read",
  "task:write",
];
export const FROZEN_APP_CAPABILITIES: readonly Capability[] = [
  "app:message",
  "app:ask",
  "pager:raise",
];
export const FROZEN_APP_NEVER_INHERITED: readonly Capability[] = [
  "agent:spawn",
  "self:affordance",
  "agent:send-as-self",
  "agent:send-to-api-token",
  "chat:members",
  "chat:room",
  "secret:show",
  "office:rescue",
  "device:manage",
];

// An app's set when its owner agent holds ownerSet: the owner's set minus
// APP_NEVER_INHERITED, plus the app's own two.
export function frozenAppCapabilities(
  ownerSet: readonly Capability[],
): readonly Capability[] {
  return [
    ...new Set([
      ...ownerSet.filter((cap) => !FROZEN_APP_NEVER_INHERITED.includes(cap)),
      ...FROZEN_APP_CAPABILITIES,
    ]),
  ];
}
export const FROZEN_API_CAPABILITIES: readonly Capability[] = [
  "audit:read",
  "user:env",
  "integration:manage",
  "office:settings",
  "user:prompt",
  "user:pins",
  "secret:show",
  "api:discover-agents",
  "api:send-message",
  "api:drain-inbox",
  "office:read",
  "chat:members",
  "chat:room",
  "agent:manage",
  "agent:converse",
  "room:manage",
  "editor:use",
  "file:upload",
  "cron:read",
  "cron:manage",
  "user:create",
  "task:read",
  "task:write",
  "memory:read",
  "memory:write",
  "log:read",
  "app:read",
  "app:write",
  "pager:read",
  "pager:write",
  "webhook:read",
  "webhook:write",
  "voice:use",
];
