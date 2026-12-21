import type {
  WebhookDelivery,
  WebhookRule,
  WebhookScheme,
  WebhookTarget,
  WebhookWire,
} from "../types.ts";

// The wire contract for webhooks (internal-docs/webhooks-design.md section 7).
export type { WebhookWire } from "../types.ts";

// POST /api/webhooks. `target` may be left out by an agent caller: the hook
// then messages that agent. The server generates the secret; there is no field
// for it.
export interface WebhookCreateReq {
  name: string;
  scheme: WebhookScheme;
  signatureHeader?: string | null;
  eventHeader?: string | null;
  deliveryHeader?: string | null;
  rules?: WebhookRule[];
  target?: WebhookTarget;
  enabled?: boolean;
}

// The 201 answer of POST /api/webhooks: the hook and, this once, its secret.
// No later read returns it.
export type WebhookCreateRes = WebhookWire & { secret: string };

// PATCH /api/webhooks/:id. Any subset; the server merges it into the stored
// record and validates the whole result. The scheme is fixed at create: a
// PATCH that names it gets 422.
export interface WebhookUpdateReq {
  name?: string;
  signatureHeader?: string | null;
  eventHeader?: string | null;
  deliveryHeader?: string | null;
  rules?: WebhookRule[];
  target?: WebhookTarget;
  enabled?: boolean;
}

// GET /api/webhooks/:id/deliveries, newest first.
export interface WebhookDeliveriesRes {
  deliveries: WebhookDelivery[];
}

// POST /api/webhooks/:id/dry-run. `event` is the raw event header value;
// `payload` is the JSON object the sender would post.
export interface WebhookDryRunReq {
  event: string;
  payload: unknown;
}

// What a delivery with this event and payload would do. No dispatch, no row.
export type WebhookDryRunRes =
  | { outcome: "ping" | "no_match" }
  | {
      outcome: "match";
      ruleIndex: number;
      args: Record<string, string>;
      block: string;
      // The args the block cut, in the rule's arg order.
      truncated: string[];
    };

// The two secret routes. A human session reaches both; the agent that made
// the hook also reaches the rotate route.
export interface WebhookSecretRes {
  secret: string;
}

export type WebhookErrorCode =
  | "invalid_request"
  | "invalid_name"
  | "invalid_scheme"
  | "invalid_headers"
  | "invalid_rules"
  | "invalid_target"
  | "invalid_note"
  // A match path, match value or arg template over the 1000-character bound.
  | "rule_field_too_long"
  // A PATCH that names `scheme`, even with the stored value.
  | "scheme_immutable"
  | "name_taken"
  | "webhook_limit_reached"
  | "secret_missing"
  | "registry_corrupt"
  | "persist_failed";
