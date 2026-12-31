// Codex at the access stops below standard. At chat and office the thread
// gets no file, shell, web or agent tools, a read-only sandbox without
// network, an empty folder the server makes, and no MCP server, skill or
// project doc of the member's except the office MCP server at office. At
// folder and web (task 25015e41) it runs in the agent's folder,
// workspace-write without network, with Isomux's file tools
// (server/folder-files.ts) and the safety hook confined to the folder
// (confine-env.ts); web adds Codex's hosted web search. Measured on codex
// 0.164.0 with gpt-5.5 (tasks e77304b1, 25015e41), again on 0.166.0 (task
// 19d0dead), 0.170.0 (task 5d6e04da), 0.172.0 (task ccf09f09), 0.179.0
// (task f4998b48) and 0.180.0 (task d95ae0f4), from 0.179.0 also with the
// other models of
// CODEX_BELOW_STANDARD_MODELS on the model catalog of
// below-standard-catalog.ts (tasks 3a33f602, 376abdba); another version or
// model runs these stops only after a new probe
// (server/backends/codex-access.live.test.ts). The real turn of the models
// after the Lunas ran at folder with an OpenAI API key; a paid ChatGPT
// sign-in was not tested.

import { join } from "path";
import {
  belowStandard,
  CODEX_BELOW_STANDARD_MODELS,
  codexBelowStandardModel,
  engineRunsAccess,
  stopHasFolder,
  type AgentAccess,
} from "../../../shared/agent-access.ts";
import type { BackendModelWire } from "../../../shared/types.ts";
import { CODEX_EMPTY_CWD_ROOT, codexEmptyCwdRoot } from "../empty-folder.ts";
import { hostForEnv } from "../../member-hosts.ts";
import { requireSafeId } from "../../safe-id.ts";
import { makeEmptyFolder } from "../empty-folder-host.ts";
import { getCodexPinnedVersion } from "../../engine-binaries.ts";

// The Codex version the probe ran on. getCodexPinnedVersion() must equal it.
export const CODEX_BELOW_STANDARD_PROVEN_VERSION = "0.180.0";

// Every feature of Codex 0.180.0 that adds a tool, a tool source or a way
// out. The ones from apps on add a tool only under a ChatGPT sign-in, and
// agent_message_board_mcp only under a host, which the live test cannot see,
// so they are named here. Codex 0.168 marks multi_agent deprecated, but on
// 0.180.0 features.multi_agent=false is still what hides the subagent tools:
// agents.enabled=false alone does not beat a member's multi_agent=true.
const FEATURES_OFF = [
  "shell_tool",
  "unified_exec",
  "view_image",
  "goals",
  "multi_agent",
  "multi_agent_v2",
  "sleep_tool",
  "apps",
  "plugins",
  "remote_plugin",
  "browser_use",
  "browser_use_external",
  "computer_use",
  "in_app_browser",
  "image_generation",
  "tool_suggest",
  "skill_mcp_dependency_install",
  "memories",
  "request_permissions_tool",
  "code_mode",
  "code_mode_only",
  "standalone_web_search",
  "agent_message_board_mcp",
  "config_tools",
  "current_time_reminder",
  "deferred_executor",
  "executor_capability_discovery_v2",
  "send_message_to_user_async",
  "token_budget",
  // Adds no tool: it takes the mcp__ prefix off the tool names, which
  // codexConfinedTools expects.
  "non_prefixed_mcp_tool_names",
];

// Features Codex reads when the App Server starts, so a thread config cannot
// turn them off: an App Server below standard starts with each one disabled
// (JsonRpcLiteClientOptions.disableFeatures). guardianv3 adds no tool: it
// sends the conversation to a second model. plugins is off for the thread
// too, but only here does it stop the catalog fetch from github.com at start.
export const CODEX_BELOW_STANDARD_LAUNCH_OFF: readonly string[] = [
  "multi_env_copy_file",
  "guardianv3",
  "plugins",
];

// The thread config keys Isomux sets below standard. Each one is set
// explicitly, so a member config.toml that turns a feature on loses key by
// key. skills.include_instructions hides the skill list on every turn, a
// skill added after the start included. No sandbox key: at chat and office
// the thread is read-only, and codexStopThreadConfig adds the
// workspace-write keys at folder and web. agents.enabled is Codex's own
// subagent switch since 0.168, set next to features.multi_agent.
export const CODEX_BELOW_STANDARD_CONFIG: Readonly<Record<string, unknown>> = {
  ...Object.fromEntries(FEATURES_OFF.map((key) => [`features.${key}`, false])),
  web_search: "disabled",
  project_doc_max_bytes: 0,
  "skills.include_instructions": false,
  "memories.use_memories": false,
  "memories.generate_memories": false,
  "agents.enabled": false,
};

// Whether this server's Codex may run `access`: at a stop below standard,
// the pinned version is the proven one. The engine and model rule is
// engineRunsAccess.
export function codexRunsBelowStandard(access: AgentAccess): boolean {
  if (!belowStandard(access)) return true;
  return getCodexPinnedVersion() === CODEX_BELOW_STANDARD_PROVEN_VERSION;
}

// Why Codex with `model` may not run `access` on this server, else null.
export function codexBelowStandardRefusal(
  access: AgentAccess,
  model: string,
): string | null {
  if (!engineRunsAccess("codex", access, model))
    return `Codex runs an agent below Standard only with ${orList(CODEX_BELOW_STANDARD_MODELS)}. Change the model or the access level.`;
  if (!codexRunsBelowStandard(access))
    return "This Codex version cannot run an agent below Standard yet. Move the agent to Standard, or use Claude.";
  return null;
}

// Why the login's model list keeps a Codex agent with `model` from running
// `access`, else null. `models`: the list with hidden models, or null when it
// could not be read, which refuses only a request that names no model (null).
export function codexListRefusal(
  access: AgentAccess,
  model: string | null,
  models: BackendModelWire[] | null,
): string | null {
  if (!belowStandard(access)) return null;
  if (!models)
    return model
      ? null
      : `Isomux could not read the model list of this Codex login. Name a model that runs below Standard: ${orList(CODEX_BELOW_STANDARD_MODELS)}.`;
  if (
    model ? models.some((m) => m.id === model) : codexBelowStandardModel(models)
  )
    return null;
  const works = CODEX_BELOW_STANDARD_MODELS.filter((id) =>
    models.some((m) => m.id === id),
  );
  if (works.length === 0)
    return "This Codex login has no model that runs below Standard. Use an OpenAI API key, Claude or OpenCode.";
  return model
    ? `This Codex login does not have ${model}. Below Standard, use ${orList(works)}.`
    : `Name a model that runs below Standard: ${orList(works)}.`;
}

// "a, b or c".
function orList(items: readonly string[]): string {
  return items.length < 2
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;
}

// The thread config keys of the stop on top of CODEX_BELOW_STANDARD_CONFIG.
// At folder and web the thread runs in the agent's folder, workspace-write:
// the sandbox keys are set so a member or project config.toml loses, and
// web adds Codex's hosted web search. Chat and office: none.
export function codexStopThreadConfig(
  access: AgentAccess,
): Record<string, unknown> {
  if (!belowStandard(access) || !stopHasFolder(access)) return {};
  return {
    "sandbox_workspace_write.network_access": false,
    "sandbox_workspace_write.writable_roots": [],
    "sandbox_workspace_write.exclude_tmpdir_env_var": true,
    "sandbox_workspace_write.exclude_slash_tmp": true,
    ...(access === "web" ? { web_search: "live" } : {}),
  };
}

// Why a thread at the folder or web stop may not start in its folder, else
// null: the config/read result (with layers) from the folder holds a project
// layer Codex loads (no disabledReason: 0.164 leaves the key out), a .codex
// folder it would take settings and hooks from. Codex lists an untrusted one
// with the reason it is off. A shape this code cannot read is a refusal.
export function codexProjectLayerRefusal(configRead: unknown): string | null {
  const unreadable =
    "Isomux could not check this agent's Codex settings, so the agent did not start. Try again, or move the agent to Standard.";
  if (!isPlainObject(configRead) || !Array.isArray(configRead.layers))
    return unreadable;
  for (const layer of configRead.layers as unknown[]) {
    if (
      !isPlainObject(layer) ||
      !isPlainObject(layer.name) ||
      typeof layer.name.type !== "string" ||
      (layer.disabledReason !== undefined &&
        layer.disabledReason !== null &&
        typeof layer.disabledReason !== "string")
    )
      return unreadable;
    if (
      layer.name.type === "project" &&
      (layer.disabledReason === undefined || layer.disabledReason === null)
    ) {
      const folder =
        typeof layer.name.dotCodexFolder === "string"
          ? layer.name.dotCodexFolder
          : "a .codex folder";
      return `Codex would load settings from ${folder}, so the agent did not start. Remove that folder, or move the agent to Standard.`;
    }
  }
  return null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// The names of the MCP servers in a config/read result (the effective
// config, every layer merged). null: a shape this code cannot read. Codex
// sends an empty table when there is no server.
export function codexConfigMcpServerNames(result: unknown): string[] | null {
  if (!isPlainObject(result) || !isPlainObject(result.config)) return null;
  const servers = result.config.mcp_servers;
  return isPlainObject(servers) ? Object.keys(servers) : null;
}

// The SKILL.md paths in a skills/list result for one cwd. null: a shape this
// code cannot read, or no entry for the cwd. A skill in the entry's errors
// is ignored: Codex does not load it.
export function codexSkillPaths(result: unknown, cwd: string): string[] | null {
  if (!isPlainObject(result) || !Array.isArray(result.data)) return null;
  const entry: unknown = (result.data as unknown[]).find(
    (item) => isPlainObject(item) && item.cwd === cwd,
  );
  if (!isPlainObject(entry) || !Array.isArray(entry.skills)) return null;
  const paths: string[] = [];
  for (const skill of entry.skills as unknown[]) {
    if (!isPlainObject(skill) || typeof skill.path !== "string") return null;
    paths.push(skill.path);
  }
  return paths;
}

// The thread config below standard: CODEX_BELOW_STANDARD_CONFIG, every
// MCP server in `mcpServerNames` off except the ones in `keep`, and every
// skill in `skillPaths` off (a skill named in a message loads otherwise).
// The servers go as one nested table: Codex splits a dotted key at every
// dot, and a server name may hold one.
export function codexBelowStandardThreadConfig(
  mcpServerNames: string[],
  skillPaths: string[],
  keep: string[],
): Record<string, unknown> {
  const config: Record<string, unknown> = { ...CODEX_BELOW_STANDARD_CONFIG };
  const off = mcpServerNames.filter((name) => !keep.includes(name));
  if (off.length > 0)
    config.mcp_servers = Object.fromEntries(
      off.map((name) => [name, { enabled: false }]),
    );
  if (skillPaths.length > 0)
    config["skills.config"] = skillPaths.map((path) => ({
      path,
      enabled: false,
    }));
  return config;
}

// The part of the app-server client discovery uses.
interface CodexRequester {
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
}

// Asks the app-server for the member's MCP servers and skills as Codex sees
// them from `cwd`, and returns the thread config that turns them off (the
// servers in `keep` stay), with the keys of `access` (codexStopThreadConfig).
// Throws when either answer cannot be read, and at folder and web when the
// folder has a project layer Codex loads.
export async function codexBelowStandardDiscovery(
  client: CodexRequester,
  cwd: string,
  keep: string[],
  access: AgentAccess = "office",
): Promise<Record<string, unknown>> {
  const inFolder = stopHasFolder(access);
  const fail = (detail: string) =>
    new Error(
      `Isomux could not check this agent's Codex MCP servers and skills (${detail}), so the agent did not start. Try again, or move the agent to Standard.`,
    );
  let configRead: unknown;
  try {
    configRead = await client.request("config/read", {
      cwd,
      includeLayers: inFolder,
    });
  } catch (err) {
    throw fail(`config/read: ${(err as Error).message}`);
  }
  if (inFolder) {
    const refusal = codexProjectLayerRefusal(configRead);
    if (refusal) throw new Error(refusal);
  }
  const names = codexConfigMcpServerNames(configRead);
  if (!names) throw fail("config/read gave an unknown answer");
  let paths: string[] | null;
  try {
    paths = codexSkillPaths(
      await client.request("skills/list", { cwds: [cwd], forceReload: true }),
      cwd,
    );
  } catch (err) {
    throw fail(`skills/list: ${(err as Error).message}`);
  }
  if (!paths) throw fail("skills/list gave an unknown answer");
  return {
    ...codexBelowStandardThreadConfig(names, paths, keep),
    ...codexStopThreadConfig(access),
  };
}

// The parent of the empty folders, in agent space (split mode).
export { CODEX_EMPTY_CWD_ROOT };

// The empty folder a thread at chat or office runs in,
// CODEX_EMPTY_CWD_ROOT/<agentId>: made for the agent by the server in agent
// space, mode 0700, outside the agent's own data. Throws when it holds
// anything.
// An isolated member's env: in their agent space, made by their runner.
export async function codexEmptyCwd(
  agentId: string,
  env?: object,
): Promise<string> {
  const host = hostForEnv(env);
  return makeEmptyFolder(
    join(codexEmptyCwdRoot(host.agentRoot()), requireSafeId(agentId)),
    host,
  );
}
