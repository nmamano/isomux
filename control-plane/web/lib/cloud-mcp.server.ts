// The Isomux Cloud MCP at /mcp (task 9889a8f9): what the dashboard shows,
// for an app the account allowed (app-access.ts). Streamable HTTP, stateless,
// one server per request, like the office's own /mcp (server/mcp-endpoint.ts).
//
// The caller is the Bearer access token's grant, never the browser session:
// this file does not read a cookie. A tool is listed only when the grant has
// its scope. Each tool calls the same facade read the dashboard calls and
// returns a projection of it: never an instance id, an SSH target, the
// owner invite, our access window, the enterprise secret or a Stripe link.
// Each tool call is audited as app.call.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { AppCaller, AppScope } from "../../app-access";
import {
  accountHasEnterprise,
  accountSettings,
  appAccessOrigins,
  appCallerFor,
  enterpriseAccountFor,
  officeRouteForAccount,
  officesForAccount,
  recordAppCallFor,
  type ProgressView,
} from "./services.server";
import {
  appAccountLimiter,
  appGrantLimiter,
  appIpLimiter,
  limitRequest,
  tooManyRequests,
} from "./rate-limit.server";

/** The most array elements and object keys one tool call's arguments may
 * hold: the largest input is one office name. */
const MAX_TOOL_INPUT_ELEMENTS = 100;

const BEARER = /^Bearer ([A-Za-z0-9._~+/=-]+)$/;

/** One POST to /mcp. */
export async function handleCloudMcp(request: Request): Promise<Response> {
  const limited = limitRequest(appIpLimiter, request);
  if (limited) return limited;
  const origins = appAccessOrigins();
  if (!origins) return new Response("not configured", { status: 404 });
  const bearer = BEARER.exec(request.headers.get("authorization") ?? "")?.[1];
  const caller = bearer ? await appCallerFor(bearer) : null;
  if (!caller) return unauthorized(origins.issuer, bearer !== undefined);

  for (const [limiter, key] of [
    [appGrantLimiter, caller.grantId],
    [appAccountLimiter, caller.accountId],
  ] as const) {
    const decision = limiter.take(key);
    if (!decision.allowed)
      return tooManyRequests(request, decision.retryAfterSeconds);
  }

  const server = buildServer(caller);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  try {
    await server.connect(transport);
    return await transport.handleRequest(request);
  } finally {
    await server.close().catch(() => {});
  }
}

/** GET and DELETE: a stateless server has no stream and no session. */
export function methodNotAllowed(): Response {
  return Response.json(
    { error: { code: "method_not_allowed", message: "Use POST." } },
    { status: 405, headers: { allow: "POST" } },
  );
}

/** RFC 6750 3 and RFC 9728 5.1: the 401 names the metadata document. */
function unauthorized(issuer: string, tokenSent: boolean): Response {
  const metadata = `${issuer}/.well-known/oauth-protected-resource/mcp`;
  const challenge = tokenSent
    ? `Bearer error="invalid_token", resource_metadata="${metadata}"`
    : `Bearer resource_metadata="${metadata}"`;
  return Response.json(
    { error: "invalid_token" },
    { status: 401, headers: { "www-authenticate": challenge } },
  );
}

function buildServer(caller: AppCaller): McpServer {
  const server = new McpServer(
    { name: "isomux-cloud", title: "Isomux Cloud", version: "1.0.0" },
    {
      maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS,
      instructions:
        "Your Isomux Cloud account: your Hosted Isomux offices and your Isomux for Enterprise license. " +
        "To talk to the agents inside an office, use that office's own MCP at https://<office address>/mcp.",
    },
  );
  // The SDK answers tools/list only once a tool was registered: a grant
  // without a tool then gets an empty list rather than "method not found".
  server.registerTool("placeholder", {}, () => json(null)).remove();
  const has = (scope: AppScope) => caller.scopes.includes(scope);
  const audited =
    <A>(tool: string, run: (args: A) => Promise<CallToolResult>) =>
    async (args: A): Promise<CallToolResult> => {
      let result: CallToolResult | null = null;
      try {
        result = await run(args);
        return result;
      } finally {
        await recordAppCallFor(
          caller,
          tool,
          result && !result.isError ? "succeeded" : "failed",
        );
      }
    };

  if (has("read")) {
    server.registerTool(
      "get_account",
      {
        title: "Get account",
        description:
          "Your Isomux Cloud account: its email, whether Google sign-in is on, how many Hosted offices it has, and whether it has an Isomux for Enterprise license.",
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      audited("get_account", async () => {
        const [settings, offices, license] = await Promise.all([
          accountSettings(caller.accountId),
          officesForAccount(caller.accountId),
          accountHasEnterprise(caller.accountId),
        ]);
        if (!settings) return failure("not_found");
        return json({
          email: settings.email,
          googleSignIn: settings.google,
          offices: offices.length,
          license,
        });
      }),
    );

    server.registerTool(
      "list_offices",
      {
        title: "List offices",
        description:
          "Your Hosted Isomux offices: name, address, plan, and whether each is ready, powered off or deleted.",
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      audited("list_offices", async () => {
        const offices = await officesForAccount(caller.accountId);
        return json(offices.map(officeSummary));
      }),
    );

    server.registerTool(
      "get_office_status",
      {
        title: "Get office status",
        description:
          "One Hosted Isomux office by name: its setup steps, whether its server answers, a restart in progress, its subscription and, after a cancellation, its end dates.",
        inputSchema: {
          office: z
            .string()
            .min(1)
            .max(100)
            .describe("The office name, as list_offices gives it."),
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      audited("get_office_status", async ({ office }: { office: string }) => {
        const view = await officeRouteForAccount(caller.accountId, office);
        if (!view) return failure("not_found");
        return json(officeStatus(view));
      }),
    );

    server.registerTool(
      "get_license",
      {
        title: "Get license",
        description:
          "Your Isomux for Enterprise license: company, plan, seats and seats in use, whether the agreement is signed, the contract start, the next invoice and the offices that use it. Null when the account has none.",
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      audited("get_license", async () => {
        const { view } = await enterpriseAccountFor(caller.accountId);
        if (!view) return json(null);
        return json({
          company: view.company,
          plan: view.plan,
          kind: view.kind,
          seats: view.seats,
          inUse: view.inUse,
          signed: view.signature !== null,
          contractStart: when(view.contractStart),
          nextInvoice: view.nextInvoice
            ? {
                issuedAt: when(view.nextInvoice.issuedAt),
                amountCents: view.nextInvoice.amountCents,
              }
            : null,
          offices: view.offices.map((office) => ({
            name: office.name,
            members: office.members,
          })),
        });
      }),
    );
  }
  return server;
}

function officeSummary(office: ProgressView) {
  return {
    name: office.officeName,
    address: office.hostname,
    plan: office.plan,
    ready: office.ready,
    poweredOff: office.serviceState === "suspended",
    ended: office.ended,
  };
}

function officeStatus(office: ProgressView) {
  const subscription = office.subscription;
  const lifecycle = office.lifecycle;
  return {
    ...officeSummary(office),
    serviceState: office.serviceState,
    setup: office.steps.map((step) => ({
      step: step.label,
      state: step.state,
      detail: step.detail,
    })),
    server: office.liveness
      ? {
          state: office.liveness.rung,
          words: office.liveness.words,
          unreachable: office.liveness.unreachable,
          checkedAt: when(office.liveness.checkedAt),
        }
      : null,
    restart: {
      state: office.restart.state,
      active: office.restart.active,
      lastRequestedAt: when(office.restart.lastRequestedAt),
    },
    subscription: subscription
      ? {
          status: subscription.status,
          periodEnd: when(subscription.currentPeriodEnd),
          cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
          endedAt: when(subscription.endedAt),
        }
      : null,
    end: lifecycle
      ? {
          phase: lifecycle.phase,
          graceEnd: when(lifecycle.graceEnd),
          retentionEnd: when(lifecycle.retentionEnd),
          canReinstate: lifecycle.reinstate.allowed,
        }
      : null,
    attention: office.attention.map((item) => ({
      summary: item.summary,
      severity: item.severity,
      since: when(item.raisedAt),
    })),
  };
}

/** An instant as ISO 8601, or null. */
function when(ms: number | null | undefined): string | null {
  return typeof ms === "number" && Number.isFinite(ms)
    ? new Date(ms).toISOString()
    : null;
}

function json(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function failure(error: "not_found"): CallToolResult {
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ error }) }],
  };
}
