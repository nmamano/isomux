// The Isomux Cloud MCP at /mcp (task 9889a8f9): what the dashboard shows and
// does, for an app the account allowed (app-access.ts). Streamable HTTP,
// stateless, one server per request, like the office's own /mcp
// (server/mcp-endpoint.ts).
//
// The caller is the Bearer access token's grant, never the browser session:
// this file does not read a cookie. A tool is listed only when the grant has
// its scope. Each tool calls the same facade function the dashboard calls and
// returns a projection of it: never an instance id, an SSH target, the
// owner invite, our access window, the enterprise secret or a Stripe link.
// A billing change is never a tool: it is a link to the dashboard page with
// the change filled in, where the person confirms (Claude's directory policy
// on financial transactions). Each tool call is audited as app.call.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
// The MCP Registry entry. When the tools change, bump its version, then
// publish (control-plane/README.md, "Listings").
import registryEntry from "../server.json";
import type { AppCaller, AppScope } from "../../app-access";
import {
  MAX_COMPANY_LENGTH,
  MAX_OFFICE_NAME_LENGTH,
  MAX_SEATS,
} from "../../enterprise";
import { MIN_SEATS } from "../../enterprise-billing";
import { DEFAULT_LANGUAGE, type SupportedLanguageCode } from "./i18n/languages";
import { refusalText } from "./i18n/refusal-text";
import { translatorFor } from "./i18n/translate";
import { officeNotAnswering } from "./office-state";
import { SUPPORT_EMAIL } from "./support-email";
import {
  accountHasEnterprise,
  accountSettings,
  appAccessOrigins,
  appCallerFor,
  enterpriseAccountFor,
  officeRouteForAccount,
  officesForAccount,
  plans,
  recordAppCallFor,
  removeOfficeFor,
  renameOfficeFor,
  restartOfficeFor,
  type ProgressView,
} from "./services.server";
import {
  appAccountLimiter,
  appGrantLimiter,
  appIpLimiter,
  refuseIfOver,
  spendFailure,
  tooManyRequests,
} from "./rate-limit.server";

/** The most array elements and object keys one tool call's arguments may
 * hold: the largest input is one office name. */
const MAX_TOOL_INPUT_ELEMENTS = 100;

const BEARER = /^Bearer ([A-Za-z0-9._~+/=-]+)$/;

/** The language of the service messages a tool returns: the account's,
 * else English. An account has no stored language (lib/i18n/request.server.ts)
 * and an MCP call carries no person's browser, so it is English. */
export function appLanguageFor(_caller: AppCaller): SupportedLanguageCode {
  return DEFAULT_LANGUAGE;
}

/** One POST to /mcp. */
export async function handleCloudMcp(request: Request): Promise<Response> {
  const origins = appAccessOrigins();
  if (!origins) return new Response("not configured", { status: 404 });
  const bearer = BEARER.exec(request.headers.get("authorization") ?? "")?.[1];
  // No bearer is no lookup: it spends nothing, and an app's first call (the
  // unauthenticated probe) always gets the pointer to the metadata. Claude's
  // and ChatGPT's users share their company's addresses, so the per-address
  // limit counts only a bearer that failed its lookup, and refuses before it.
  if (!bearer) return unauthorized(origins.issuer, false);
  const limited = refuseIfOver(appIpLimiter, request);
  if (limited) return limited;
  const caller = await appCallerFor(bearer);
  if (!caller) {
    spendFailure(appIpLimiter, request);
    return unauthorized(origins.issuer, true);
  }

  for (const [limiter, key] of [
    [appGrantLimiter, caller.grantId],
    [appAccountLimiter, caller.accountId],
  ] as const) {
    const decision = limiter.take(key);
    if (!decision.allowed)
      return tooManyRequests(request, decision.retryAfterSeconds);
  }

  const server = buildServer(caller, origins.issuer);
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

function buildServer(caller: AppCaller, site: string): McpServer {
  const server = new McpServer(
    {
      name: "isomux-cloud",
      title: registryEntry.title,
      version: registryEntry.version,
    },
    {
      maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS,
      instructions:
        "Your Isomux Cloud account: your Hosted Isomux offices and your Isomux for Enterprise license. " +
        "To talk to the agents inside an office, use that office's own MCP at https://<office address>/mcp.",
    },
  );
  // Every tool also carries its title as annotations.title, the field the
  // Claude directory reads. Set here once, so no registration can miss it.
  const register = server.registerTool.bind(server);
  server.registerTool = ((name, config, cb) =>
    register(
      name,
      {
        ...config,
        annotations: { title: config.title, ...config.annotations },
      },
      cb,
    )) as McpServer["registerTool"];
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
          "Your Hosted Isomux offices: name, address, plan, whether each is ready (its setup is done), not answering our checks, powered off or deleted, and its server administrator key (serverKey): needed (the owner still has to save it on the office's page, before they can get their owner invite), installing, installed, missed (no key was on the server in time; the owner has to email support) or none.",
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
            // The office's own random id, which the license tools take; it
            // grants nothing without the enterprise secret.
            id: office.id,
            name: office.name,
            members: office.members,
          })),
        });
      }),
    );
  }
  if (has("offices")) registerOfficeTools(server, caller, audited, site);
  if (has("license")) registerLicenseTools(server, caller, audited, site);
  return server;
}

const OFFICE_INPUT = {
  office: z
    .string()
    .min(1)
    .max(100)
    .describe("The office name, as list_offices gives it."),
};

/** Each billing change: the tool, the office page's confirm value, and what
 * the person confirms there. */
const OFFICE_LINKS = [
  {
    tool: "cancel_office",
    confirm: "cancel",
    title: "Cancel office",
    description:
      "A link where the person cancels one Hosted Isomux office at the end of its paid period.",
  },
  {
    tool: "undo_cancel",
    confirm: "uncancel",
    title: "Undo cancellation",
    description:
      "A link where the person keeps one Hosted Isomux office whose cancellation they scheduled.",
  },
  {
    tool: "reinstate_office",
    confirm: "reinstate",
    title: "Reinstate office",
    description:
      "A link where the person pays to bring back one Hosted Isomux office whose subscription ended.",
  },
  {
    tool: "manage_billing",
    confirm: "billing",
    title: "Manage billing",
    description:
      "A link where the person updates the card and pays open invoices of one Hosted Isomux office.",
  },
] as const;

const LINK_NOTE =
  " Give the link to the person: nothing changes until they confirm on the page.";

type Audited = <A>(
  tool: string,
  run: (args: A) => Promise<CallToolResult>,
) => (args: A) => Promise<CallToolResult>;

/** The "offices" scope: restart as a tool; each billing change as a link to
 * the dashboard page with the change filled in, where the person confirms
 * and the page makes any Stripe session. This file makes no Stripe call. */
function registerOfficeTools(
  server: McpServer,
  caller: AppCaller,
  audited: Audited,
  site: string,
): void {
  const words = translatorFor(appLanguageFor(caller));

  server.registerTool(
    "restart_office",
    {
      title: "Restart office",
      description:
        "Restart the server of one Hosted Isomux office. It interrupts every agent working in the office. get_office_status shows the restart.",
      inputSchema: OFFICE_INPUT,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    audited("restart_office", async ({ office }: { office: string }) => {
      const view = await officeRouteForAccount(caller.accountId, office);
      if (!view) return failure("not_found");
      const result = await restartOfficeFor(caller.accountId, view.instanceId);
      if (result.ok) return json({ restarting: true, office: view.officeName });
      return refusal(
        result.code,
        refusalText(words, "request", result.code, result.reason),
      );
    }),
  );

  server.registerTool(
    "create_office",
    {
      title: "Create office",
      description:
        "A link to the new Hosted Isomux office form, with the name and plan filled in. The person checks them and pays there." +
        LINK_NOTE,
      inputSchema: {
        name: z
          .string()
          .min(1)
          .max(100)
          .optional()
          .describe("The office name the person wants."),
        plan: z
          .string()
          .min(1)
          .max(100)
          .optional()
          .describe("A plan id. A wrong one answers with the plan ids."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    audited(
      "create_office",
      async ({ name, plan }: { name?: string; plan?: string }) => {
        if (plan !== undefined) {
          const ids = (await plans()).map((option) => option.id);
          if (!ids.includes(plan))
            return {
              isError: true,
              content: [
                {
                  type: "text",
                  text: JSON.stringify({ error: "unknown_plan", plans: ids }),
                },
              ],
            };
        }
        const url = new URL("/signup", site);
        if (name !== undefined) url.searchParams.set("name", name);
        if (plan !== undefined) url.searchParams.set("plan", plan);
        // Without it, an account with an office gets its other offices.
        url.searchParams.set("another", "1");
        return json({ url: url.href });
      },
    ),
  );

  for (const link of OFFICE_LINKS) {
    server.registerTool(
      link.tool,
      {
        title: link.title,
        description: link.description + LINK_NOTE,
        inputSchema: OFFICE_INPUT,
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      audited(link.tool, async ({ office }: { office: string }) => {
        const view = await officeRouteForAccount(caller.accountId, office);
        if (!view) return failure("not_found");
        const url = new URL(
          `/office/${encodeURIComponent(view.officeName)}`,
          site,
        );
        url.searchParams.set("confirm", link.confirm);
        return json({ url: url.href });
      }),
    );
  }
}

const LICENSE_OFFICE = z
  .string()
  .min(1)
  .max(100)
  .describe("The office id, as get_license gives it.");

/** A refusal with no service words: a code, and the facts that go with it. */
function refused(error: string, facts: Record<string, unknown> = {}) {
  return {
    isError: true,
    content: [
      { type: "text" as const, text: JSON.stringify({ error, ...facts }) },
    ],
  };
}

/** The domain's office-change refusals, as the tools name them. */
function officeChangeRefusal(reason: "no_account" | "not_found" | "invalid") {
  return refused(reason === "no_account" ? "no_license" : reason);
}

/** The "license" scope: an Isomux for Enterprise license's offices as tools,
 * through the same facade functions as the account page's routes; a new
 * license, a seat change and billing as links to the account page. */
function registerLicenseTools(
  server: McpServer,
  caller: AppCaller,
  audited: Audited,
  site: string,
): void {
  const link = (path: string, params: [string, string][]) => {
    const url = new URL(path, site);
    for (const [name, value] of params) url.searchParams.set(name, value);
    return json({ url: url.href });
  };
  const license = async () =>
    (await enterpriseAccountFor(caller.accountId)).view;

  server.registerTool(
    "rename_license_office",
    {
      title: "Rename license office",
      description:
        "Name one office of your Isomux for Enterprise license, as it shows on the license page.",
      inputSchema: {
        office: LICENSE_OFFICE,
        name: z
          .string()
          .min(1)
          .max(MAX_OFFICE_NAME_LENGTH)
          .describe("The new name."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    audited(
      "rename_license_office",
      async ({ office, name }: { office: string; name: string }) => {
        const result = await renameOfficeFor(caller.accountId, {
          office,
          name,
        });
        return result.ok
          ? json({ renamed: true })
          : officeChangeRefusal(result.reason);
      },
    ),
  );

  server.registerTool(
    "remove_license_office",
    {
      title: "Remove license office",
      description:
        "Remove one office that was shut down from your Isomux for Enterprise license: its members stop counting toward the seats. An office that checks in again rejoins.",
      inputSchema: { office: LICENSE_OFFICE },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    audited("remove_license_office", async ({ office }: { office: string }) => {
      const result = await removeOfficeFor(caller.accountId, { office });
      return result.ok
        ? json({ removed: true })
        : officeChangeRefusal(result.reason);
    }),
  );

  server.registerTool(
    "start_license",
    {
      title: "Start license",
      description:
        "A link to the Isomux for Enterprise set-up form, with the company, plan and seats filled in. The person checks them and signs the agreement there." +
        LINK_NOTE,
      inputSchema: {
        company: z.string().min(1).max(MAX_COMPANY_LENGTH).optional(),
        plan: z.enum(["monthly", "yearly"]).optional(),
        seats: z
          .number()
          .int()
          .optional()
          .describe(`From ${MIN_SEATS} to ${MAX_SEATS}.`),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    audited(
      "start_license",
      async ({
        company,
        plan,
        seats,
      }: {
        company?: string;
        plan?: "monthly" | "yearly";
        seats?: number;
      }) => {
        if (await license()) return refused("exists");
        if (seats !== undefined && (seats < MIN_SEATS || seats > MAX_SEATS))
          return refused("invalid", {
            field: "seats",
            min: MIN_SEATS,
            max: MAX_SEATS,
          });
        const params: [string, string][] = [];
        if (company !== undefined) params.push(["company", company]);
        if (plan !== undefined) params.push(["plan", plan]);
        if (seats !== undefined) params.push(["seats", String(seats)]);
        return link("/enterprise", params);
      },
    ),
  );

  server.registerTool(
    "set_seats",
    {
      title: "Set seats",
      description:
        "A link to the Isomux for Enterprise license page with a seat change from the current count to a new one filled in; the page shows its cost. from must be the current count (get_license seats)." +
        LINK_NOTE,
      inputSchema: {
        from: z.number().int().describe("The current seat count."),
        to: z
          .number()
          .int()
          .describe(`The new seat count, from ${MIN_SEATS} to ${MAX_SEATS}.`),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    audited("set_seats", async ({ from, to }: { from: number; to: number }) => {
      const view = await license();
      if (!view) return refused("no_license");
      if (view.kind === "standard" && view.signature === null)
        return refused("not_signed");
      if (to < MIN_SEATS || to > MAX_SEATS)
        return refused("invalid", { min: MIN_SEATS, max: MAX_SEATS });
      if (from !== view.seats) return refused("stale", { seats: view.seats });
      if (to === from) return refused("unchanged");
      return link("/enterprise", [
        ["confirm", "seats"],
        ["from", String(from)],
        ["to", String(to)],
      ]);
    }),
  );

  server.registerTool(
    "manage_license_billing",
    {
      title: "Manage license billing",
      description:
        "A link to the Isomux for Enterprise license page where the person sees invoices and updates the payment method. A license with a negotiated contract has no such page: its invoices come by email." +
        LINK_NOTE,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    audited("manage_license_billing", async () => {
      const view = await license();
      if (!view) return refused("no_license");
      if (view.kind !== "standard") return refused("not_offered");
      return link("/enterprise", [["confirm", "billing"]]);
    }),
  );
}

function officeSummary(office: ProgressView) {
  return {
    name: office.officeName,
    address: office.hostname,
    plan: office.plan,
    ready: office.ready,
    poweredOff: office.serviceState === "suspended",
    notAnswering: officeNotAnswering(office.attention),
    ended: office.ended,
    // The state only: the date is our access window, which apps never get.
    serverKey: office.serverKey.state,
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
      emailAfter: when(item.emailAfter),
      restartedAt: when(item.restartedAt),
      email: SUPPORT_EMAIL,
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

/** A refused change: its code and the service's words for it. */
function refusal(error: string, message: string): CallToolResult {
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ error, message }) }],
  };
}

function failure(error: "not_found"): CallToolResult {
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ error }) }],
  };
}
