// Webhook resource handlers (opIds webhooks.{list,get,create,update,delete,
// deliveries,dryRun,readSecret,rotateSecret}) and the webhookTargetAllowed
// precondition. The public delivery route is server/webhooks/ingress.ts. See
// internal-docs/webhooks-design.md sections 2, 4 and 7.
//
// [ownership] userId/username/createdBy come from the TOKEN identity, never the
// body, as for apps: the hook belongs to the caller's user, so it outlives the
// agent that created it.
//
// [the secret] Only the create answer, readSecret and rotateSecret put it in
// a response (task 37b2876b: the creator gets it once). webhookToWire is the
// one place a record becomes wire, and the record has no secret field.
//
// [reads] get, deliveries and dryRun reach every caller and check the hook's
// visibility here (server/webhook-visibility.ts): the members of the hook's
// room read it, as for cronjobs. A hook the caller cannot see answers the
// same 403 as an unknown id. Writes and the secret keep the owner guard.
//
// LEAF over the executor, the registry and the S1 core. Live office state
// arrives through the injected deps.

import type { VisibilityMemo } from "../../policy/visibility.ts";
import {
  ok,
  created,
  noContent,
  fail,
  type HandlerErrorStatus,
  type HandlerResult,
  type PreconditionFn,
  type RouteHandler,
  type RouteHandlerContext,
  memberIdOf,
  refusalAfterWait,
} from "../executor.ts";
import {
  WEBHOOK_DELIVERY_LOG_MAX,
  WebhookRegistryError,
  validateWebhookFields,
  type WebhookFields,
  type WebhookRegistry,
} from "../../webhooks/registry.ts";
import { isWebhookPing, planWebhookDelivery } from "../../webhooks/ingress.ts";
import { cronOwnOnly, type Identity } from "../../identity/index.ts";
import {
  scheduleAccessRefusal,
  type ScheduleLimitAgent,
} from "../../cron-agent-limits.ts";
import type { GuardDeps } from "../../identity/guards.ts";
import { guardAllows } from "../../policy/route-guard.ts";
import type { DecisionAnswer, PolicyFailure } from "../../policy/core.ts";
import { isPolicyFailure } from "../../policy/schedules.ts";
import type {
  WebhookRecord,
  WebhookTarget,
  WebhookWire,
} from "../../../shared/types.ts";
import type {
  WebhookDryRunRes,
  WebhookErrorCode,
} from "../../../shared/contract-shapes.ts";

export const WEBHOOK_DELIVERIES_DEFAULT_LIMIT = 50;

export interface WebhooksDeps {
  registry: WebhookRegistry;
  attributionFor(identity: Identity): {
    createdBy: string;
    username: string | undefined;
  };
  // May this caller see the hook, its rules and its delivery log? memo: the
  // answers of one list (server/policy/visibility.ts).
  visibleTo(
    identity: Identity,
    record: WebhookRecord,
    memo?: VisibilityMemo,
  ): boolean;
  // The public origin; the hook URL is `${origin}/hooks/${id}`.
  publicOrigin(): string;
  // Pre-verify counters (design section 6). In memory, from ingress.
  counters(id: string): Pick<WebhookWire, "counters" | "countersSince">;
  // Drop ingress's in-memory state (counters, limits, the log's index) of a
  // deleted hook. Called after the delete commits.
  forget(id: string): void;
  // An update turned the hook off (server/webhooks/refusals.ts settled).
  turnedOff?(id: string): void;
  // Tell the sockets that can see the hook, and on an update the ones that
  // could see it before. Called only after a committed change, with the same
  // wire object the response carries. `before` is null for a new hook.
  announce(wire: WebhookWire, before: WebhookRecord | null): void;
  announceRemoved(record: WebhookRecord): void;
}

// Live lookups for webhookTargetAllowed.
export interface WebhookTargetDeps {
  get(id: string): WebhookRecord | null;
  // The hook owner (not the calling agent) reaches the agent's room.
  // A PolicyFailure: the rules made no choice (a 500).
  agentReachableByUser(
    userId: string | null,
    agentId: string,
  ): "ok" | "invalid_id" | "unavailable" | PolicyFailure;
  // The hook owner reaches the agent, and so does the caller (a room-limited
  // API token reaches only its rooms): target-reach.ts agentTargetReachable.
  agentTargetReachable(
    identity: Identity,
    ownerUserId: string | null,
    agentId: string,
  ): "ok" | "invalid_id" | "unavailable" | PolicyFailure;
  cronjobExists(cronjobId: string): boolean;
  guardDeps(): GuardDeps;
  // The settings of the agent whose reach an ordinary agent's caller has, or
  // null when it is gone (cron handlers' ownScheduleLimits).
  ownScheduleLimits(
    identity: Identity,
  ): Pick<ScheduleLimitAgent, "access"> | null;
  // An ordinary agent's own job is still within its limits, as for its Run
  // now: its mode and folder (async).
  // true within, false over, or a policy core failure code (a 500).
  ownJobWithinLimits(
    identity: Identity,
    cronjobId: string,
  ): Promise<DecisionAnswer>;
  // The hook owner created the cronjob or is an office owner: the rule each
  // dispatch checks again. true, false, or a policy core failure code.
  userMayRunCronjob(userId: string | null, cronjobId: string): DecisionAnswer;
}

const STATUS_BY_CODE: Record<WebhookErrorCode, HandlerErrorStatus> = {
  invalid_request: 400,
  invalid_name: 400,
  invalid_scheme: 400,
  invalid_headers: 400,
  invalid_rules: 400,
  invalid_target: 400,
  invalid_note: 400,
  rule_field_too_long: 422,
  scheme_immutable: 422,
  name_taken: 409,
  webhook_limit_reached: 409,
  secret_missing: 409,
  registry_corrupt: 500,
  persist_failed: 500,
};

function renderRegistryError(err: unknown): HandlerResult {
  if (err instanceof WebhookRegistryError) {
    return fail(STATUS_BY_CODE[err.code], err.code, err.message);
  }
  throw err;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const MUTABLE_FIELDS = [
  "name",
  "signatureHeader",
  "eventHeader",
  "deliveryHeader",
  "rules",
  "target",
  "enabled",
] as const;

const invalid = (code: WebhookErrorCode, message: string) =>
  new WebhookRegistryError(code, message);

// The whole field set a request asks for. Create: the body over the defaults;
// an agent that names no target gets itself. Update: the body merged into the
// stored record. Throws WebhookRegistryError. The precondition and the handler
// both call this, so they judge the same record.
export function resolveWebhookFields(
  identity: Identity,
  body: unknown,
  before: WebhookRecord | null,
): WebhookFields {
  if (!isPlainObject(body)) {
    throw invalid("invalid_request", "the body must be a JSON object");
  }
  if (before === null) {
    let target = body.target;
    if (target === undefined) {
      if (identity.scope !== "agent" || !identity.agentId) {
        throw invalid("invalid_target", "target is required");
      }
      target = { kind: "agent", agentId: identity.agentId };
    }
    return validateWebhookFields({
      name: body.name,
      scheme: body.scheme,
      signatureHeader: body.signatureHeader ?? null,
      eventHeader: body.eventHeader ?? null,
      deliveryHeader: body.deliveryHeader ?? null,
      rules: body.rules ?? [],
      target,
      enabled: body.enabled ?? true,
    });
  }
  // Any PATCH that names the scheme, even with the stored value (PM ruling).
  if (Object.hasOwn(body, "scheme")) {
    throw invalid(
      "scheme_immutable",
      "a webhook's scheme cannot be changed; leave it out, or create a new webhook",
    );
  }
  if (!MUTABLE_FIELDS.some((field) => Object.hasOwn(body, field))) {
    throw invalid(
      "invalid_request",
      `the request changes nothing; send one or more of ${MUTABLE_FIELDS.join(", ")}`,
    );
  }
  const merged: Record<string, unknown> = {
    name: before.name,
    scheme: before.scheme,
    signatureHeader: before.signatureHeader,
    eventHeader: before.eventHeader,
    deliveryHeader: before.deliveryHeader,
    rules: before.rules,
    target: before.target,
    enabled: before.enabled,
  };
  for (const field of MUTABLE_FIELDS) {
    if (Object.hasOwn(body, field)) merged[field] = body[field];
  }
  return validateWebhookFields(
    merged as Parameters<typeof validateWebhookFields>[0],
  );
}

// Whether a webhook may target the schedule: it exists, the caller manages it
// (the cronjobOwnerOrOfficeOwner(id) guard), an ordinary agent's caller still has its agent
// and that agent is not below Standard, and the hook owner may run it. The
// precondition then checks the mode and folder of an ordinary agent's job
// (async).
export function webhookCronjobTargetAllowed(
  identity: Identity,
  ownerUserId: string | null,
  cronjobId: string,
  deps: Pick<
    WebhookTargetDeps,
    "cronjobExists" | "guardDeps" | "userMayRunCronjob" | "ownScheduleLimits"
  >,
): DecisionAnswer {
  if (!deps.cronjobExists(cronjobId)) return false;
  const manages = guardAllows(
    "cronjobOwnerOrOfficeOwner(id)",
    identity,
    { id: cronjobId },
    undefined,
    deps.guardDeps(),
  );
  if (!manages) return false;
  if (cronOwnOnly(identity)) {
    const limits = deps.ownScheduleLimits(identity);
    if (!limits) return false;
    const access = scheduleAccessRefusal(limits);
    if (isPolicyFailure(access)) return access.failure;
    if (access !== null) return false;
  }
  return deps.userMayRunCronjob(ownerUserId, cronjobId);
}

// webhookTargetAllowed. Runs on the whole resolved record, so a PATCH that
// edits only rules, note or enabled cannot keep a target the caller could not
// set. A hidden agent and a missing one get the same 403.
export function webhookTargetPrecondition(
  deps: WebhookTargetDeps,
): PreconditionFn {
  return async (ctx: RouteHandlerContext) => {
    const id = ctx.params.id;
    const before = id === undefined ? null : deps.get(id);
    // An update of an unknown id: the handler answers 404.
    if (id !== undefined && before === null) return null;
    let target: WebhookTarget;
    try {
      target = resolveWebhookFields(ctx.identity, ctx.body, before).target;
    } catch (err) {
      return renderRegistryError(err);
    }
    const ownerUserId = before === null ? ctx.identity.userId : before.userId;
    if (target.kind === "agent") {
      const reach = deps.agentReachableByUser(ownerUserId, target.agentId);
      // A policy core failure on either check is a 500 with the code.
      if (isPolicyFailure(reach)) return fail(500, reach.failure);
      if (reach === "invalid_id") {
        return fail(400, "invalid_target", "target.agentId is not an agent id");
      }
      const written =
        reach === "ok"
          ? deps.agentTargetReachable(ctx.identity, ownerUserId, target.agentId)
          : reach;
      if (isPolicyFailure(written)) return fail(500, written.failure);
      return written === "ok"
        ? null
        : fail(
            403,
            "forbidden",
            "target.agentId must name a live agent in a room the hook owner can access",
          );
    }
    // A policy core failure on either check is a 500 with the code.
    let allowed = webhookCronjobTargetAllowed(
      ctx.identity,
      ownerUserId,
      target.cronjobId,
      deps,
    );
    if (allowed === true && cronOwnOnly(ctx.identity))
      allowed = await deps.ownJobWithinLimits(ctx.identity, target.cronjobId);
    if (allowed !== true && allowed !== false) return fail(500, allowed);
    return allowed
      ? null
      : fail(
          403,
          "forbidden",
          "target.cronjobId must name a schedule that you manage and that the hook owner created",
        );
  };
}

// The ONE place a record becomes wire. The record type has no secret field.
export function webhookToWire(
  deps: Pick<WebhooksDeps, "registry" | "publicOrigin" | "counters">,
  record: WebhookRecord,
): WebhookWire {
  const latest = deps.registry.readDeliveries(record.id, 1)[0];
  return {
    ...record,
    url: `${deps.publicOrigin()}/hooks/${record.id}`,
    secretState: deps.registry.secretState(record.id),
    ...deps.counters(record.id),
    lastDelivery: latest
      ? { outcome: latest.outcome, receivedAt: latest.receivedAt }
      : null,
  };
}

export function webhooksHandlers(
  deps: WebhooksDeps,
): Record<string, RouteHandler> {
  const { registry } = deps;

  const toWire = (record: WebhookRecord) => webhookToWire(deps, record);

  // Every handler wraps its registry access, so a corrupt registry answers
  // with its own code on a read as well as a write.
  const guarded =
    (handler: RouteHandler): RouteHandler =>
    async (ctx) => {
      try {
        return await handler(ctx);
      } catch (err) {
        return renderRegistryError(err);
      }
    };

  // A failed announce must not turn a committed change into an error answer.
  const announced = (send: () => void) => {
    try {
      send();
    } catch (err) {
      console.error("[webhooks] could not announce a change:", err);
    }
  };

  // The owner guard has run on :id, so a miss here is a genuine unknown.
  const recordOr404 = (id: string) => registry.get(id);
  // A read route has no guard on :id: an unknown hook and one the caller
  // cannot see are the same null, answered with the guard's 403.
  const readable = (ctx: RouteHandlerContext) => {
    const record = registry.get(ctx.params.id);
    return record && deps.visibleTo(ctx.identity, record) ? record : null;
  };

  return {
    "webhooks.list": guarded((ctx) => {
      const memo: VisibilityMemo = new Map();
      return ok(
        registry
          .list()
          .filter((hook) => deps.visibleTo(ctx.identity, hook, memo))
          .map(toWire),
      );
    }),

    "webhooks.get": guarded((ctx) => {
      const record = readable(ctx);
      return record ? ok(toWire(record)) : fail(403, "forbidden");
    }),

    "webhooks.create": guarded((ctx) => {
      const userId = memberIdOf(ctx);
      const fields = resolveWebhookFields(ctx.identity, ctx.body, null);
      const { createdBy, username } = deps.attributionFor(ctx.identity);
      const record = registry.create({
        fields,
        userId,
        username: username ?? null,
        createdBy,
        ...(ctx.identity.scope === "agent" && ctx.identity.agentId
          ? { createdByAgentId: ctx.identity.agentId }
          : {}),
      });
      const wire = toWire(record);
      announced(() => deps.announce(wire, null));
      // The creator gets the secret once; the announce keeps the plain wire.
      const secret = registry.readSecret(record.id);
      if (secret === null) {
        throw new WebhookRegistryError(
          "persist_failed",
          "the webhook has no secret after its create; inspect server logs and rotate it",
        );
      }
      return created({ ...wire, secret });
    }),

    "webhooks.update": guarded((ctx) => {
      const before = recordOr404(ctx.params.id);
      if (!before) return fail(404, "not_found");
      // The precondition can wait, and the hook pass to another owner.
      const late = refusalAfterWait(ctx);
      if (late) return late;
      const fields = resolveWebhookFields(ctx.identity, ctx.body, before);
      const record = registry.update(before.id, fields);
      if (!record) return fail(404, "not_found");
      if (before.enabled && !record.enabled) deps.turnedOff?.(record.id);
      const wire = toWire(record);
      announced(() => deps.announce(wire, before));
      return ok(wire);
    }),

    "webhooks.delete": guarded((ctx) => {
      const record = registry.remove(ctx.params.id);
      if (!record) return fail(404, "not_found");
      announced(() => deps.forget(record.id));
      announced(() => deps.announceRemoved(record));
      return noContent();
    }),

    "webhooks.deliveries": guarded((ctx) => {
      const record = readable(ctx);
      if (!record) return fail(403, "forbidden");
      const raw = ctx.query.get("limit");
      const limit =
        raw === null ? WEBHOOK_DELIVERIES_DEFAULT_LIMIT : Number(raw);
      if (
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > WEBHOOK_DELIVERY_LOG_MAX
      ) {
        return fail(
          400,
          "invalid_request",
          `limit must be an integer from 1 to ${WEBHOOK_DELIVERY_LOG_MAX}`,
        );
      }
      return ok({ deliveries: registry.readDeliveries(record.id, limit) });
    }),

    // What a delivery would do, by the stages after the signature check
    // (design section 1, stages 8 and 10). No dispatch, no row. The event is
    // the raw header value: rules match it exactly, and the block reduces it
    // for display. Ingress runs the same two functions on the same raw value.
    "webhooks.dryRun": guarded((ctx) => {
      const record = readable(ctx);
      if (!record) return fail(403, "forbidden");
      const body = ctx.body;
      if (
        !isPlainObject(body) ||
        typeof body.event !== "string" ||
        !isPlainObject(body.payload)
      ) {
        return fail(
          400,
          "invalid_request",
          "send {event, payload}: the event name and the JSON object payload",
        );
      }
      const event = body.event;
      let result: WebhookDryRunRes;
      if (isWebhookPing(record, event)) {
        result = { outcome: "ping" };
      } else {
        const plan = planWebhookDelivery(record, event, body.payload, "");
        result =
          plan.kind === "no_match"
            ? { outcome: "no_match" }
            : {
                outcome: "match",
                ruleIndex: plan.ruleIndex,
                args: plan.args,
                block: plan.block,
                truncated: plan.truncated,
              };
      }
      return ok(result);
    }),

    "webhooks.readSecret": guarded((ctx) => {
      const record = recordOr404(ctx.params.id);
      if (!record) return fail(404, "not_found");
      const secret = registry.readSecret(record.id);
      return secret === null
        ? fail(
            409,
            "secret_missing",
            "this webhook has no secret (backups do not hold secrets); rotate it to make a new one",
          )
        : ok({ secret });
    }),

    "webhooks.rotateSecret": guarded((ctx) => {
      const record = recordOr404(ctx.params.id);
      if (!record) return fail(404, "not_found");
      const secret = registry.rotateSecret(record.id);
      if (secret === null) return fail(404, "not_found");
      // The secret changed, so the caller must get it even if the announce
      // (which reads the registry again) fails.
      announced(() => deps.announce(toWire(record), record));
      return ok({ secret });
    }),
  };
}
