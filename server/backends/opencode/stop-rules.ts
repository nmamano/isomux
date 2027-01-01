// The rules of OpenCode's stop agents below standard (task e77304b1), and
// the tools a session's rule list allows. No server imports: the safety
// plugin bundle (safety-plugin.ts) reads the same functions.

import {
  belowStandard,
  stopHasFolder,
  stopHasPack,
  type AgentAccess,
} from "../../../shared/agent-access.ts";

// One OpenCode permission rule.
export type OpenCodeRule = {
  action: string;
  resource: string;
  effect: "allow" | "ask" | "deny";
};

// The Isomux agent of each stop below standard.
export const OPENCODE_STOP_AGENTS = {
  chat: "isomux-chat",
  office: "isomux-office",
  folder: "isomux-folder",
  web: "isomux-web",
} as const;

type StopBelow = keyof typeof OPENCODE_STOP_AGENTS;

// The office MCP server's name in OpenCode. Its tools are "isomux_<tool>".
export const OPENCODE_OFFICE_MCP_SERVER = "isomux";

// The built-in tools each stop adds, as OpenCode permission names. edit covers
// write and patch. external_directory is denied at every stop: a path
// outside the folder is refused, not asked about.
const FOLDER_PERMISSIONS = ["read", "glob", "grep", "edit"];
const WEB_PERMISSIONS = ["webfetch", "websearch"];

// The tools one permission name covers (write and patch check edit).
const PERMISSION_TOOLS: Readonly<Record<string, readonly string[]>> = {
  edit: ["edit", "write", "patch"],
};

// Chat and Office list OpenCode's read tool, which opens nothing there:
// OpenCode's free models refuse a request without it as a usage limit
// (measured on 2.6.6). The rule allows one path that does not exist, so
// OpenCode lists the tool and denies every real file, and the safety plugin
// refuses each call (openCodeAllowedTools).
const LISTED_READ: OpenCodeRule = {
  action: "read",
  resource: "/isomux-no-file",
  effect: "allow",
};

const rule = (
  action: string,
  effect: OpenCodeRule["effect"],
): OpenCodeRule => ({
  action,
  resource: "*",
  effect,
});

function stopBelow(access: AgentAccess): StopBelow | null {
  return belowStandard(access) ? (access as StopBelow) : null;
}

// The Isomux agent for `access`, or null at standard and privileged.
export function openCodeStopAgent(access: AgentAccess): string | null {
  const stop = stopBelow(access);
  return stop ? OPENCODE_STOP_AGENTS[stop] : null;
}

// The stop a session agent stands for, or null for any other agent.
export function openCodeAgentStop(agent: string): AgentAccess | null {
  for (const [stop, name] of Object.entries(OPENCODE_STOP_AGENTS))
    if (name === agent) return stop as AgentAccess;
  return null;
}

function builtInPermissions(access: AgentAccess): string[] {
  return [
    ...(stopHasFolder(access) ? FOLDER_PERMISSIONS : []),
    ...(access === "web" ? WEB_PERMISSIONS : []),
  ];
}

// The rules of a stop's built-in tools, by exact name.
function builtInRules(access: AgentAccess): OpenCodeRule[] {
  return [
    ...builtInPermissions(access).map((name) => rule(name, "allow")),
    ...(stopHasFolder(access) ? [] : [LISTED_READ]),
  ];
}

// The full rule list of a session below standard: deny every tool, then
// allow the stop's tools by exact name (and LISTED_READ). officeTools: the
// office MCP server's tool names for this agent ("send_message"), allowed as
// "isomux_<name>" at office and above. Throws at standard and privileged.
export function openCodeStopRules(
  access: AgentAccess,
  officeTools: readonly string[],
): OpenCodeRule[] {
  if (!stopBelow(access))
    throw new Error(
      `OpenCode stop rules are for a stop below standard, not ${access}.`,
    );
  const office = stopHasPack(access)
    ? officeTools.map((tool) => `${OPENCODE_OFFICE_MCP_SERVER}_${tool}`)
    : [];
  return [
    rule("*", "deny"),
    ...office.map((name) => rule(name, "allow")),
    ...builtInRules(access),
    rule("external_directory", "deny"),
  ];
}

// The rules of a stop's agent block in Isomux's config: the stop's built-in
// tools, no office tool (the session adds the exact names).
export function openCodeStopAgentRules(access: AgentAccess): OpenCodeRule[] {
  return [
    rule("*", "deny"),
    ...builtInRules(access),
    rule("external_directory", "deny"),
  ];
}

// OpenCode matches an action as a pattern: "*" stands for any run of
// characters.
function actionMatches(action: string, permission: string): boolean {
  if (!action.includes("*")) return action === permission;
  const pattern = action
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${pattern}$`).test(permission);
}

// The tool names a session's rule list allows by exact name: each allow
// rule for every resource ("*") whose action has no wildcard and that no
// later rule overrides, with OpenCode's permission names mapped to the tools
// they cover (edit: edit, write and patch). A wildcard allow adds nothing, nor
// does an allow of one path (LISTED_READ); an unreadable list allows nothing.
export function openCodeAllowedTools(rules: unknown): string[] {
  if (!Array.isArray(rules)) return [];
  const list: { action: string; resource: unknown; effect: unknown }[] = [];
  for (const entry of rules as unknown[]) {
    const { action, resource, effect } = (entry ?? {}) as {
      [key in keyof OpenCodeRule]?: unknown;
    };
    if (typeof action !== "string") return [];
    list.push({ action, resource, effect });
  }
  const allowed = new Set<string>();
  list.forEach(({ action, resource, effect }, index) => {
    if (effect !== "allow" || resource !== "*") return;
    if (/[*?[\]{}]/.test(action)) return;
    const later = list.slice(index + 1);
    if (later.some((next) => actionMatches(next.action, action))) return;
    for (const tool of PERMISSION_TOOLS[action] ?? [action]) allowed.add(tool);
  });
  return [...allowed];
}
