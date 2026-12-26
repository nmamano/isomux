// The demo's webhooks and their deliveries.
import type {
  WebhookCreateReq,
  WebhookDryRunReq,
  WebhookUpdateReq,
} from "../../shared/contract-shapes.ts";
import type { WebhookDelivery, WebhookWire } from "../../shared/types.ts";
import { shimEmit } from "../ws.ts";
import { ApiError, type ApiMethod } from "../api.ts";
import {
  cronjobs,
  DEMO_WEBHOOK_BLOCK,
  DEMO_WEBHOOK_DELIVERY_ROW,
  DEMO_WEBHOOK_PR_ID,
  DEMO_WEBHOOK_RUN_ID,
} from "./schedules.ts";
import { type DemoCall, NO_ROUTE, sessionContext, users } from "./state.ts";

// Webhooks: two hooks of the demo owner, with a short delivery log each. The
// secret is a fixed, visibly fake value; the demo signs nothing.
const DEMO_WEBHOOK_DEPLOY_ID = "wh_0de0000000000002";
const DEMO_WEBHOOK_SECRET = "demo-secret-not-real";
const DEMO_WEBHOOK_ORIGIN = "https://office.example";
let demoWebhooks: WebhookWire[] = [];
// Newest first, as the deliveries route returns them.
const demoWebhookDeliveries = new Map<string, WebhookDelivery[]>();

function demoDelivery(
  over: Partial<WebhookDelivery> & Pick<WebhookDelivery, "id" | "receivedAt">,
): WebhookDelivery {
  return {
    event: "pull_request",
    deliveryId: "5e2f7c10-9a41-11f0-8c2e-1d7b3a9f0e44",
    bodyHash: `sha256:${over.id}`,
    bodySize: 18_234,
    outcome: "no_match",
    attempts: 1,
    duplicates: 0,
    lastSeenAt: over.receivedAt,
    status: 200,
    ruleIndex: null,
    args: null,
    target: null,
    detail: null,
    ...over,
  };
}

export function seedWebhooks() {
  const now = Date.now();
  const maya = users.get("maya");
  const prJob = cronjobs.find((c) => c.name === "Pull request review");
  if (!maya || !prJob) throw new Error("The demo webhooks need their seeds");
  const owner = {
    enabled: true,
    userId: maya.id,
    username: maya.name,
    createdBy: maya.name,
    createdAt: now - 3 * 86_400_000,
    signatureHeader: null,
    eventHeader: null,
    deliveryHeader: null,
    scheme: "github-hmac-sha256" as const,
    secretState: "set" as const,
    countersSince: now - 86_400_000,
  };
  demoWebhookDeliveries.set(DEMO_WEBHOOK_PR_ID, [
    demoDelivery({ id: "d_0de00003", receivedAt: now - 20 * 60_000 }),
    demoDelivery({
      id: DEMO_WEBHOOK_DELIVERY_ROW,
      receivedAt: now - 2 * 3_600_000,
      outcome: "dispatched",
      status: 202,
      duplicates: 1,
      ruleIndex: 0,
      args: { repo: "acme-labs/antifeed", pr: "42" },
      target: {
        kind: "cronjob",
        cronjobId: prJob.id,
        runId: DEMO_WEBHOOK_RUN_ID,
      },
    }),
    demoDelivery({
      id: "d_0de00001",
      receivedAt: now - 3 * 86_400_000,
      event: "ping",
      outcome: "ping",
      bodySize: 7_120,
    }),
  ]);
  const release = "demo-release";
  demoWebhookDeliveries.set(DEMO_WEBHOOK_DEPLOY_ID, [
    demoDelivery({
      id: "d_0de00005",
      receivedAt: now - 45 * 60_000,
      event: "workflow_run",
      outcome: "dispatched",
      status: 202,
      ruleIndex: 0,
      args: { repo: "acme-labs/antifeed", run: "1874" },
      target: { kind: "agent", agentId: release },
    }),
    demoDelivery({
      id: "d_0de00004",
      receivedAt: now - 5 * 3_600_000,
      event: "workflow_run",
      outcome: "target_unavailable",
      status: 503,
      attempts: 2,
      ruleIndex: 0,
      args: { repo: "acme-labs/antifeed", run: "1869" },
      target: { kind: "agent", agentId: release },
      detail: "agent stopped",
    }),
  ]);
  const last = (id: string) => {
    const row = demoWebhookDeliveries.get(id)?.[0];
    return row ? { outcome: row.outcome, receivedAt: row.receivedAt } : null;
  };
  demoWebhooks = [
    {
      ...owner,
      id: DEMO_WEBHOOK_PR_ID,
      name: "pr-review",
      url: `${DEMO_WEBHOOK_ORIGIN}/hooks/${DEMO_WEBHOOK_PR_ID}`,
      rules: [
        {
          event: "pull_request",
          match: { action: "opened", "pull_request.base.ref": "main" },
          args: {
            repo: "{{payload.repository.full_name}}",
            pr: "{{payload.pull_request.number}}",
          },
        },
      ],
      target: { kind: "cronjob", cronjobId: prJob.id },
      counters: { bad_signature: { count: 2, lastAt: now - 3 * 3_600_000 } },
      lastDelivery: last(DEMO_WEBHOOK_PR_ID),
    },
    {
      ...owner,
      id: DEMO_WEBHOOK_DEPLOY_ID,
      name: "deploy-alerts",
      url: `${DEMO_WEBHOOK_ORIGIN}/hooks/${DEMO_WEBHOOK_DEPLOY_ID}`,
      rules: [
        {
          event: "workflow_run",
          match: { action: "completed", "workflow_run.conclusion": "failure" },
          args: {
            repo: "{{payload.repository.full_name}}",
            run: "{{payload.workflow_run.run_number}}",
          },
        },
      ],
      target: {
        kind: "agent",
        agentId: release,
        note: "Find out why the deploy failed and post a summary in chat.",
      },
      counters: {},
      lastDelivery: last(DEMO_WEBHOOK_DEPLOY_ID),
    },
  ];
}

// The hooks this demo viewer manages: an office owner sees every hook.
function demoVisibleWebhooks(): WebhookWire[] {
  if (sessionContext?.role === "owner") return demoWebhooks;
  return demoWebhooks.filter((w) => w.userId === sessionContext?.userId);
}

function demoWebhookOr404(id: string): WebhookWire {
  const hook = demoVisibleWebhooks().find((w) => w.id === id);
  if (!hook) throw new ApiError(404, "not_found", "No such webhook.");
  return hook;
}

function demoWebhookSet(id: string, patch: Partial<WebhookWire>): WebhookWire {
  const i = demoWebhooks.findIndex((w) => w.id === id);
  if (i === -1) throw new ApiError(404, "not_found", "No such webhook.");
  demoWebhooks[i] = { ...demoWebhooks[i], ...patch };
  shimEmit({ type: "webhook_upserted", webhook: demoWebhooks[i] });
  return demoWebhooks[i];
}

export function webhookRoutes(call: DemoCall): unknown {
  const { method, path, pathname, body } = call;
  if (pathname === "/api/webhooks" || pathname.startsWith("/api/webhooks/")) {
    return demoWebhookRoute(method, pathname, path, body);
  }
  return NO_ROUTE;
}

// The webhook routes (design section 7), enough for the Webhooks tab. The dry
// run checks the event only; the real server matches the payload too.
function demoWebhookRoute(
  method: ApiMethod,
  pathname: string,
  path: string,
  body: unknown,
): unknown {
  if (pathname === "/api/webhooks") {
    if (method === "GET") return [...demoVisibleWebhooks()];
    if (method === "POST") {
      const b = (body ?? {}) as WebhookCreateReq;
      if (!b.target) {
        throw new ApiError(400, "invalid_target", "target is required");
      }
      const maya = users.get("maya")!;
      const id = `wh_${Array.from({ length: 16 }, () =>
        Math.floor(Math.random() * 16).toString(16),
      ).join("")}`;
      const hook: WebhookWire = {
        id,
        name: b.name,
        scheme: b.scheme,
        signatureHeader: b.signatureHeader ?? null,
        eventHeader: b.eventHeader ?? null,
        deliveryHeader: b.deliveryHeader ?? null,
        rules: b.rules ?? [],
        target: b.target,
        enabled: b.enabled ?? true,
        userId: maya.id,
        username: maya.name,
        createdBy: maya.name,
        createdAt: Date.now(),
        url: `${DEMO_WEBHOOK_ORIGIN}/hooks/${id}`,
        secretState: "set",
        counters: {},
        countersSince: Date.now(),
        lastDelivery: null,
      };
      demoWebhooks.push(hook);
      shimEmit({ type: "webhook_upserted", webhook: hook });
      return hook;
    }
  }
  const match =
    /^\/api\/webhooks\/([^/]+)(?:\/(deliveries|dry-run|secret))?$/.exec(
      pathname,
    );
  if (!match) throw new ApiError(404, "not_found", "No such route.");
  const hook = demoWebhookOr404(decodeURIComponent(match[1]));
  const sub = match[2];
  if (sub === undefined) {
    if (method === "GET") return hook;
    if (method === "PATCH") {
      const patch = (body ?? {}) as WebhookUpdateReq;
      return demoWebhookSet(hook.id, patch);
    }
    if (method === "DELETE") {
      demoWebhooks = demoWebhooks.filter((w) => w.id !== hook.id);
      demoWebhookDeliveries.delete(hook.id);
      shimEmit({ type: "webhook_deleted", id: hook.id });
      return undefined;
    }
  }
  if (sub === "deliveries" && method === "GET") {
    const limit = Number(
      new URLSearchParams(path.split("?")[1] ?? "").get("limit") ?? 50,
    );
    return {
      deliveries: (demoWebhookDeliveries.get(hook.id) ?? []).slice(0, limit),
    };
  }
  if (sub === "dry-run" && method === "POST") {
    const { event } = (body ?? {}) as WebhookDryRunReq;
    if (event === "ping") return { outcome: "ping" };
    const ruleIndex = hook.rules.findIndex(
      (rule) => rule.event === "*" || rule.event === event,
    );
    if (ruleIndex === -1) return { outcome: "no_match" };
    const args = { repo: "acme-labs/antifeed", pr: "42" };
    return {
      outcome: "match",
      ruleIndex,
      args,
      block: DEMO_WEBHOOK_BLOCK.replace("pr-review", hook.name),
      truncated: [],
    };
  }
  if (sub === "secret" && (method === "GET" || method === "POST")) {
    if (method === "POST") demoWebhookSet(hook.id, { secretState: "set" });
    return { secret: DEMO_WEBHOOK_SECRET };
  }
  throw new ApiError(404, "not_found", "No such route.");
}
