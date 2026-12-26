// Webhooks. The delivery route is public: public.ts.

import { resourceTargets } from "../audit.ts";
import type {
  WebhookCreateReq,
  WebhookCreateRes,
  WebhookDeliveriesRes,
  WebhookDryRunReq,
  WebhookDryRunRes,
  WebhookSecretRes,
  WebhookUpdateReq,
  WebhookWire,
} from "../../../shared/contract-shapes.ts";
import {
  type RouteDef,
  defineRoute,
  cap,
  member,
  type NoContent,
} from "../route-def.ts";

export const WEBHOOK_ROUTES: readonly RouteDef[] = [
  // Webhooks (internal-docs/webhooks-design.md section 7). Ownership is the
  // USER's, as for apps. The reads (list, get, deliveries, dry-run) follow the
  // hook's room, as for cronjobs, and are checked per caller in the handler
  // (server/webhook-visibility.ts). Writes stay with the owner and office
  // owners. Create and update also check the target against live state
  // (webhookTargetAllowed). Create answers with the secret once, to every
  // creator. The read secret route admits a human session only; the rotate
  // route also admits the agent that made the hook (webhookMakerAgent).
  defineRoute<void, WebhookWire[]>({
    opId: "webhooks.list",
    method: "GET",
    path: "/api/webhooks",
    auth: cap("webhook:read", "operationalAuthenticated"),
    tokenArea: { area: "webhooks", level: "read" },
    emits: [],
  }),
  defineRoute<void, WebhookWire>({
    opId: "webhooks.get",
    method: "GET",
    path: "/api/webhooks/:id",
    auth: cap("webhook:read", "operationalAuthenticated"),
    tokenArea: { area: "webhooks", level: "read" },
    emits: [],
  }),
  defineRoute<WebhookCreateReq, WebhookCreateRes>({
    opId: "webhooks.create",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/webhooks",
    auth: member(
      cap("webhook:write", "and(operationalAuthenticated,hasOwningUser)"),
    ),
    tokenArea: { area: "webhooks", level: "write" },
    emits: ["webhook_upserted"],
    preconditions: ["webhookTargetAllowed"],
  }),
  defineRoute<WebhookUpdateReq, WebhookWire>({
    opId: "webhooks.update",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PATCH",
    path: "/api/webhooks/:id",
    auth: cap("webhook:write", "webhookOwnerOrOfficeOwner(id)"),
    tokenArea: { area: "webhooks", level: "write" },
    emits: ["webhook_upserted"],
    preconditions: ["webhookTargetAllowed"],
  }),
  defineRoute<void, NoContent>({
    opId: "webhooks.delete",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/webhooks/:id",
    auth: cap("webhook:write", "webhookOwnerOrOfficeOwner(id)"),
    tokenArea: { area: "webhooks", level: "write" },
    emits: ["webhook_deleted"],
  }),
  defineRoute<void, WebhookDeliveriesRes>({
    opId: "webhooks.deliveries",
    method: "GET",
    path: "/api/webhooks/:id/deliveries",
    query: ["limit"],
    auth: cap("webhook:read", "operationalAuthenticated"),
    tokenArea: { area: "webhooks", level: "read" },
    emits: [],
  }),
  defineRoute<WebhookDryRunReq, WebhookDryRunRes>({
    opId: "webhooks.dryRun",
    audit: {
      owner: "none",
      reason: "Plans a delivery without dispatch or persistence.",
    },
    method: "POST",
    path: "/api/webhooks/:id/dry-run",
    auth: cap("webhook:read", "operationalAuthenticated"),
    tokenArea: { area: "webhooks", level: "read" },
    emits: [],
  }),
  defineRoute<void, WebhookSecretRes>({
    opId: "webhooks.readSecret",
    method: "GET",
    path: "/api/webhooks/:id/secret",
    auth: cap("webhook:write", "and(userScope,webhookOwnerOrOfficeOwner(id))"),
    tokenArea: { area: "webhooks", level: "write" },
    emits: [],
  }),
  defineRoute<void, WebhookSecretRes>({
    opId: "webhooks.rotateSecret",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/webhooks/:id/secret",
    auth: cap(
      "webhook:write",
      "and(or(userScope,webhookMakerAgent(id)),webhookOwnerOrOfficeOwner(id))",
    ),
    tokenArea: { area: "webhooks", level: "write" },
    emits: ["webhook_upserted"],
  }),
];
