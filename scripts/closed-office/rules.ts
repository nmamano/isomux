// The access rules of one Isomux version, from its own tables: the areas of
// packs and tokens, the access stops, the guards, the routes and the events.
import { join } from "path";
import { SOCKET_OPERATIONS } from "./audit-marks.ts";
import type {
  AreaLevels,
  Break,
  Rule,
  RuleGroup,
  RuleList,
  RuleSource,
  SourceRoute,
} from "./types.ts";

/** A route as the tables under root define it (server/routes/route-def.ts). */
interface TableRoute {
  opId: string;
  method: string;
  path: string;
  auth: { kind: "public" } | { kind: string; guard: string };
  tokenArea?: "always" | { area: string; level: Break };
  audit?: { owner: string };
}

/** Reads the tables from the code under `root` (an office image's /opt/isomux). */
export async function readRuleSource(
  root: string,
  commit: string,
): Promise<RuleSource> {
  const [limits, access, fit, guards, table, registry] = await Promise.all(
    [
      "shared/api-token-limits.ts",
      "shared/agent-access.ts",
      "shared/pack-fit.ts",
      "server/policy/route-guard.ts",
      "server/routes/table.ts",
      "server/events/registry.ts",
    ].map((path) => import(join(root, path))),
  );
  return {
    commit,
    areas: [...limits.API_TOKEN_AREAS],
    fullAccessWrite: [...limits.FULL_ACCESS_WRITE_AREAS],
    readShowsSecrets: [...limits.READ_SHOWS_SECRETS],
    stops: [...access.AGENT_ACCESS_STOPS],
    ceilings: [...fit.MEMBER_CEILING_STOPS],
    guards: Object.keys(guards.GUARD_FACTS),
    routes: (table.ALL_ROUTES as TableRoute[]).map((r) => ({
      opId: r.opId,
      method: r.method,
      path: r.path,
      public: r.auth.kind === "public",
      area:
        typeof r.tokenArea === "object"
          ? { name: r.tokenArea.area, level: r.tokenArea.level }
          : (r.tokenArea ?? null),
      guard: "guard" in r.auth ? r.auth.guard : null,
      audited: r.audit !== undefined && r.audit.owner !== "none",
    })),
    events: Object.entries(
      registry.EVENT_REGISTRY as Record<string, { audience: string }>,
    ).map(([id, event]) => ({ id, audience: event.audience })),
  };
}

const BOTH: readonly Break[] = ["read", "write"];

// The doors for a caller with no login that server/routes/table.ts does not
// hold: the front door (server/office-front-door.ts), the sign-in wall
// (server/auth.ts) and the app hosts answer them.
const UNLISTED_DOORS = [
  "office-socket", // /ws
  "mcp", // /mcp
  "mcp-files", // /mcp/files
  "email-code", // /auth/email-code
  "email-link", // /auth/email-link
  "company-sign-in", // /auth/company
  "company-callback", // /auth/company/callback
  "tls-ask", // /__isomux/tls-ask
  "private-app", // the own address of an app that is not public
  "public-app", // the own address of a public app
  "app-sign-in", // /__isomux/auth on an app's address
  "app-preview", // /__isomux/preview on an app's address
  "move-files", // /api/move/manifest, /api/move/batch and /api/move/done: a copy of the office
];

// What these do is not what their method says. mcpOAuth.callback stores the
// sign-in that it completes, the others only read.
const EFFECTS: Readonly<Record<string, Break>> = {
  "mcpOAuth.callback": "write",
  "apiTokenInbox.drain": "read",
};

/** What a call of the route does, whatever level its area needs. */
export function routeBreak(route: SourceRoute): Break {
  const effect = EFFECTS[route.opId];
  if (effect) return effect;
  if (route.method === "GET") return "read";
  // A POST at level read only reads.
  if (route.area && route.area !== "always") return route.area.level;
  return "write";
}

function routesRule(
  id: string,
  group: RuleGroup,
  routes: readonly SourceRoute[],
): Rule {
  const breaks = new Set(routes.map(routeBreak));
  return {
    id,
    group,
    side: "insider",
    breaks: BOTH.filter((b) => breaks.has(b)),
    opIds: routes.map((r) => r.opId),
  };
}

export function accessRules(source: RuleSource): RuleList {
  const api = source.routes.filter((r) => !r.public);
  const insider = (
    id: string,
    group: RuleGroup,
    breaks: readonly Break[],
    opIds: readonly string[] = [],
  ): Rule => ({ id, group, side: "insider", breaks, opIds });
  const outsider = (name: string, opIds: readonly string[]): Rule => ({
    id: `outside:${name}`,
    group: "outside",
    side: "outsider",
    breaks: BOTH,
    opIds,
  });

  const areaRules = (["pack-area", "token-area"] as const).flatMap((group) =>
    source.areas.flatMap((area) => {
      const routes = api.filter(
        (r) => typeof r.area === "object" && r.area?.name === area,
      );
      const atWrite = routes.filter(
        (r) => typeof r.area === "object" && r.area?.level === "write",
      );
      const of = (level: string, list: readonly SourceRoute[]) => {
        const rule = routesRule(`${group}:${area}:${level}`, group, list);
        // An area that no route has yet: the score must show the gap.
        return routes.length === 0 ? { ...rule, breaks: BOTH } : rule;
      };
      return [
        of("none", routes),
        of("read", atWrite),
        insider(`${group}:${area}:write`, group, []),
      ];
    }),
  );
  // Below Standard an agent has no shell, and at Chat no tools at all. From
  // Standard on, its shell reaches everything its OS user can, so those stops
  // refuse nothing.
  const standard = source.stops.indexOf("standard");
  const stopRules = source.stops.map((stop, at): Rule => {
    const rule = insider(`stop:${stop}`, "stop", at < standard ? BOTH : []);
    // The stub engines try only what an office token reaches.
    return at < standard && stop !== "office"
      ? { ...rule, needsRealEngine: true }
      : rule;
  });
  const audiences = [...new Set(source.events.map((e) => e.audience))];

  return {
    commit: source.commit,
    rules: [
      ...source.routes
        .filter((r) => r.public)
        .map((r) => outsider(r.opId, [r.opId])),
      outsider(
        "api-without-login",
        api.map((r) => r.opId),
      ),
      ...UNLISTED_DOORS.map((name) => outsider(name, [])),
      ...areaRules,
      routesRule(
        "no-area",
        "no-area",
        api.filter((r) => r.area === null),
      ),
      insider("rooms:pack", "rooms", BOTH),
      insider("rooms:token", "rooms", BOTH),
      insider("replies-only", "replies-only", ["write"]),
      ...source.ceilings.map((stop) =>
        insider(`ceiling:${stop}`, "ceiling", ["write"]),
      ),
      insider("pack-fit", "pack-fit", ["write"]),
      ...stopRules,
      insider("os-user", "os-user", BOTH),
      ...source.guards.map((guard) =>
        routesRule(
          `guard:${guard}`,
          "guard",
          api.filter((r) => r.guard === guard),
        ),
      ),
      // The terminal frames of the office socket (server/terminal-access.ts).
      insider("terminal", "terminal", BOTH, SOCKET_OPERATIONS),
      // What all get refuses nothing.
      ...audiences.map((a) =>
        insider(`event:${a}`, "event", a === "all" ? [] : ["read"]),
      ),
    ],
  };
}

/**
 * The routes under no rule of their side: must be empty. A public route needs
 * an outsider rule, any other route an insider rule.
 */
export function uncoveredRoutes(
  source: RuleSource,
  rules: readonly Rule[],
): string[] {
  const covered = (side: Rule["side"]) =>
    new Set(rules.filter((r) => r.side === side).flatMap((r) => r.opIds));
  const outsider = covered("outsider");
  const insider = covered("insider");
  return source.routes
    .filter((r) => !(r.public ? outsider : insider).has(r.opId))
    .map((r) => r.opId);
}

/** One login of the area matrix: `area` at `level`, the other areas on. */
export interface AreaRole {
  rule: string;
  holder: "pack" | "token";
  area: string;
  level: "none" | "read";
  areas: AreaLevels;
}

/**
 * Two logins for each area and holder. The other areas stay below the levels
 * that reach everything (fullAccessWrite, readShowsSecrets).
 */
export function areaMatrix(source: RuleSource): AreaRole[] {
  const others: Record<string, Break> = {};
  for (const area of source.areas) {
    if (source.readShowsSecrets.includes(area)) continue;
    others[area] = source.fullAccessWrite.includes(area) ? "read" : "write";
  }
  return (["pack", "token"] as const).flatMap((holder) =>
    source.areas.flatMap((area) =>
      (["none", "read"] as const).map((level) => {
        const areas = { ...others };
        if (level === "none") delete areas[area];
        else areas[area] = "read";
        const rule = `${holder}-area:${area}:${level}`;
        return { rule, holder, area, level, areas };
      }),
    ),
  );
}
