// Step asks of the link kinds (task c71cb60f): the member does the step
// on the Integrations tab the ask links to. One family of
// server/step-asks.ts (STEP_FAMILY in server/step-asks-common.ts).

import type {
  ActionStepRequest,
  AskStep,
  BrowserAccessSet,
} from "../shared/types.ts";
import {
  samePicks,
  validBrowserAccess,
  type BrowserAccess,
  type BrowserSetAccessReq,
} from "../shared/browser-extension-protocol.ts";
import { msg, type LogMessage } from "../shared/i18n/log-message.ts";
import { storeOutdated } from "./browser-extension-display.ts";
import type { SecretScope } from "./secret-store.ts";
import type {
  StepAskDeps,
  StepFailure,
  StepRun,
  StepRunDeps,
} from "./step-asks.ts";
import {
  allSet,
  invalid,
  isObject,
  nameRefusal,
  notAllowed,
  unknownMember,
  type CompleteInput,
  type FamilyStep,
  type StepFamily,
} from "./step-asks-common.ts";

type S = FamilyStep<"links">;

const PROVIDER_LABELS = { claude: "Claude", codex: "Codex" } as const;

// The secrets scope of an MCP sign-in step.
function mcpScope(
  step: Extract<AskStep, { kind: "mcp-sign-in" }>,
): SecretScope | null {
  if (step.scope === "office") return { kind: "office" };
  return step.ownerUserId ? { kind: "user", userId: step.ownerUserId } : null;
}

// What the agent reads when the step is done. `target` names the agent or
// member an action step changes.
function doneLine(step: S, _target: string): LogMessage {
  switch (step.kind) {
    case "provider-sign-in":
      return step.scope === "office"
        ? msg("systemEntries.stepAsk.providerSignedInOffice", {
            provider: PROVIDER_LABELS[step.provider],
          })
        : msg("systemEntries.stepAsk.providerSignedIn", {
            provider: PROVIDER_LABELS[step.provider],
          });
    case "mcp-sign-in":
      return msg("systemEntries.stepAsk.mcpSignedIn", { name: step.name });
    case "browser-pairing":
      return msg("systemEntries.stepAsk.browserPaired");
    case "github-link":
      return msg("systemEntries.stepAsk.githubLinked");
    case "browser-access":
      return msg("systemEntries.stepAsk.browserAccessSet");
  }
}

// The keys of a browser-access step's set, with the values of the browser
// (task 09e2ea81).
function accessHolds(set: BrowserAccessSet, now: BrowserAccess): boolean {
  const { members, ...rest } = set;
  return (
    allSet(rest, { ...now }) && (!members || samePicks(members, now.members))
  );
}
const ACCESS_KEYS: ReadonlySet<string> = new Set([
  "agents",
  "members",
  "openTabs",
] satisfies (keyof BrowserAccess)[]);
const accessPath = (browserId: string) =>
  `/api/me/browser/browsers/${encodeURIComponent(browserId)}/access`;

export function createLinkSteps(deps: StepAskDeps): StepFamily<S> {
  // Whether the step is done now, for the member the ask is for (isDone in
  // server/step-asks.ts).
  async function isDone(
    step: S,
    memberUserId: string,
    _since: number | null,
  ): Promise<boolean> {
    switch (step.kind) {
      case "provider-sign-in":
        return deps.providerConnected(memberUserId, step.provider, step.scope);
      case "mcp-sign-in": {
        const scope = mcpScope(step);
        return !!scope && !!deps.mcpServer(scope, step.name)?.signedIn;
      }
      case "browser-pairing":
        return deps.browserPaired(memberUserId);
      case "github-link":
        return deps.roomLinked(step.roomId);
      case "browser-access": {
        const now = deps.runs?.browser(memberUserId, step.browserId)?.access;
        return !!now && accessHolds(step.set, now);
      }
    }
  }

  // The step as the agent sent it, completed, or why it is refused. The
  // core checked its kind, its keys and its scope.
  function complete(
    body: Record<string, unknown>,
    kind: S["kind"],
    input: CompleteInput,
  ): { ok: true; step: AskStep } | StepFailure {
    const { memberUserId, managerUserId, scope } = input;
    const isOfficeOwner = () => deps.isOfficeOwner(memberUserId);
    switch (kind) {
      case "provider-sign-in": {
        const provider = body.provider;
        if (provider !== "claude" && provider !== "codex")
          return invalid("step.provider is claude or codex");
        // A personal sign-in is the manager's own: the agent runs on it.
        const refused = nameRefusal(
          {
            kind,
            scope: scope === "personal" ? "personal" : "office",
            memberUserId,
            managerUserId,
            isOfficeOwner,
          },
          () =>
            scope === "personal"
              ? invalid(
                  "a personal sign-in is the manager's own: ask your manager",
                )
              : notAllowed("only an office owner can sign in the office"),
        );
        if (refused) return refused;
        return {
          ok: true,
          step: { kind, provider, scope: scope as "personal" | "office" },
        };
      }
      case "mcp-sign-in": {
        if (typeof body.name !== "string" || body.name === "")
          return invalid("step.name is an MCP server name");
        if (scope === "office") {
          const refused = nameRefusal(
            { kind, scope: "office", memberUserId, isOfficeOwner },
            () =>
              notAllowed(
                "only an office owner can sign in to an office MCP server",
              ),
          );
          if (refused) return refused;
          return {
            ok: true,
            step: { kind, name: body.name, scope: "office" },
          };
        }
        if (!managerUserId)
          return {
            ok: false,
            status: 409,
            code: "no_manager",
            message:
              "this agent has no manager, so it has no personal MCP servers",
          };
        const refused = nameRefusal(
          {
            kind,
            scope: "personal",
            memberUserId,
            managerUserId,
            isOfficeOwner,
          },
          () =>
            notAllowed(
              "only the manager or an office owner can sign in to the manager's MCP server",
            ),
        );
        if (refused) return refused;
        return {
          ok: true,
          step: {
            kind,
            name: body.name,
            scope: "personal",
            ownerUserId: managerUserId,
          },
        };
      }
      case "browser-pairing": {
        // The agent uses its manager's paired Chrome.
        const refused = nameRefusal(
          { kind, memberUserId, managerUserId, isOfficeOwner },
          () => invalid("the browser is the manager's: ask your manager"),
        );
        if (refused) return refused;
        return { ok: true, step: { kind } };
      }
      case "github-link": {
        const refused = nameRefusal({ kind, memberUserId, isOfficeOwner }, () =>
          notAllowed("only an office owner can link a room to GitHub"),
        );
        if (refused) return refused;
        return { ok: true, step: { kind, roomId: input.roomId } };
      }
      case "browser-access": {
        // The rule of browser-pairing: the browser is the manager's.
        const refused = nameRefusal(
          {
            kind: "browser-pairing",
            memberUserId,
            managerUserId,
            isOfficeOwner,
          },
          () => invalid("the browser is the manager's: ask your manager"),
        );
        if (refused) return refused;
        const { browserId, set } = body;
        if (typeof browserId !== "string" || browserId === "")
          return invalid("step.browserId is the id of a paired browser");
        if (
          !isObject(set) ||
          Object.keys(set).length === 0 ||
          !Object.keys(set).every((key) => ACCESS_KEYS.has(key)) ||
          !validBrowserAccess({
            agents: "mine",
            members: [],
            openTabs: false,
            ...set,
          })
        )
          return invalid(
            "step.set holds one or more of agents (mine, members or office), members (a list of members) and openTabs (true or false)",
          );
        const runs = deps.runs;
        if (!runs) return invalid("this office runs no action steps");
        if (!runs.browser(memberUserId, browserId))
          return {
            ok: false,
            status: 422,
            code: "unknown_browser",
            message: "your manager has no paired browser with this id",
          };
        const asked = set as BrowserAccessSet;
        if (!asked.members)
          return { ok: true, step: { kind, browserId, set: asked } };
        // Each member by username or id, stored by id.
        const members = new Set<string>();
        for (const name of asked.members) {
          const id =
            runs.memberIdByName(name) ?? (runs.member(name) ? name : null);
          if (!id) return unknownMember();
          members.add(id);
        }
        return {
          ok: true,
          step: { kind, browserId, set: { ...asked, members: [...members] } },
        };
      }
    }
  }

  // The create's check right after the step is completed: an MCP
  // sign-in names a server of the scope that signs in with OAuth.
  function afterComplete(step: S): StepFailure | null {
    if (step.kind === "mcp-sign-in") {
      const scope = mcpScope(step);
      const server = scope ? deps.mcpServer(scope, step.name) : null;
      if (!server)
        return {
          ok: false,
          status: 422,
          code: "unknown_mcp_server",
          message: "no MCP server of this name in that scope",
        };
      if (!server.oauth)
        return {
          ok: false,
          status: 409,
          code: "not_oauth",
          message: "this MCP server does not sign in with OAuth",
        };
    }
    return null;
  }

  // The route a browser-access step runs (task 09e2ea81): PUT
  // /api/me/browser/browsers/:id/access with the access the card showed
  // (`pick`, a BrowserAccessStepRun) and that access with `set` applied.
  function routeOf(
    step: S,
    _memberUserId: string,
    _callerSessionIdHash?: string,
    pick?: unknown,
  ): StepRun | null {
    if (step.kind !== "browser-access") return null;
    const from = isObject(pick) ? pick.from : undefined;
    if (!validBrowserAccess(from))
      return invalid("from is the browser's setting as the card shows it");
    const body: BrowserSetAccessReq = {
      from,
      access: { ...from, ...step.set },
    };
    return {
      ok: true,
      routes: [{ method: "PUT", path: accessPath(step.browserId), body }],
    };
  }

  // Why the member could not run a browser-access step now.
  function actionRefusal(
    step: Extract<ActionStepRequest, S>,
    _askingAgentId: string | undefined,
    memberUserId: string,
    runs: StepRunDeps,
  ): StepFailure | null {
    const refused = runs.authorizeAs(memberUserId, {
      method: "PUT",
      path: accessPath(step.browserId),
    });
    if (refused) return notAllowed("this member cannot change this browser");
    const now = runs.browser(memberUserId, step.browserId);
    const conflict = (code: string, message: string): StepFailure => ({
      ok: false,
      status: 409,
      code,
      message,
    });
    if (!now?.online)
      return conflict("browser_offline", "the browser is not connected");
    if (!now.setAccess)
      return conflict(
        "extension_outdated",
        now.store
          ? `${storeOutdated(now.name)} Until then, your manager can change the setting in the extension popup on that computer.`
          : "the browser's Isomux extension is too old for this: your manager must update it first",
      );
    // Just connected: whether the step is done is not known yet.
    if (!now.access)
      return conflict(
        "browser_not_ready",
        "the browser has not told its setting yet: try again in a moment",
      );
    return null;
  }

  return {
    doneLine,
    isDone,
    complete,
    afterComplete,
    routeOf,
    actionRefusal,
  };
}
