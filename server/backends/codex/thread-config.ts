// The config and the turn sandbox policy of a Codex thread.

import { FOLDER_FILES_MCP_SERVER } from "../../folder-files.ts";
import type { AgentMcpServer } from "../../mcp-servers.ts";

// Per-thread config overrides, sent with every thread/start and
// thread/resume (the `config` map takes dotted keys, same as `-c`). A
// per-thread override beats editing the shared config.toml under CODEX_HOME
// (no file mutation, and it holds for a per-user CODEX_HOME too), and it wins
// over the same key in config.toml. Codex type-checks these keys (a
// non-boolean is rejected at thread/start) but ignores an unknown key
// silently, so session-bootstrap.test.ts pins the exact spelling.
// - Memories: backend-native memory is off in every isomux launch: isomux
//   memory is the only memory an office agent has, so it carries over when
//   the agent's backend changes. Codex 0.144 ships a memories feature whose
//   keys upstream documents as defaulting to true; pinning both keeps a
//   default flip from turning it on.
// - Network: Codex's sandbox blocks all network, loopback included, so a
//   sandboxed agent could not reach the office API. Codex applies this key
//   only in workspace-write, and it overrides a member's config.toml
//   `network_access = false` (Nil's ruling, 2026-10-25: the sandbox limits
//   files, not network). Read-only has no config key; its network goes on
//   every turn/start (codexTurnSandboxPolicy).
export const CODEX_THREAD_CONFIG_OVERRIDES: Readonly<Record<string, boolean>> =
  {
    "memories.use_memories": false,
    "memories.generate_memories": false,
    "sandbox_workspace_write.network_access": true,
  };

// The turn-level sandbox policy for a thread's sandbox mode, else null. Codex
// 0.164 has no config key for read-only network access, only this turn/start
// field. Codex keeps it for later turns, but thread/resume resets the thread
// to the plain mode, so every turn/start sends it. Below standard the thread
// has no network.
export function codexTurnSandboxPolicy(
  sandbox: string,
  belowStandard = false,
): { type: "readOnly"; networkAccess: boolean } | null {
  return sandbox === "read-only"
    ? { type: "readOnly", networkAccess: !belowStandard }
    : null;
}

// The thread config of an agent session: the pins above and the remote MCP
// servers Isomux registers (server/mcp-servers.ts) as `mcp_servers.<name>`
// with `url` and `http_headers`. This map goes over the app-server's stdin;
// `-c` (argv), `env_http_headers` and `bearer_token_env_var` (environment)
// would expose the header. Codex merges it with config.toml per key, so the
// names carry Isomux's reserved prefix.
export function codexThreadConfig(
  mcpServers: AgentMcpServer[] | undefined,
): Record<string, unknown> {
  return {
    ...CODEX_THREAD_CONFIG_OVERRIDES,
    ...codexMcpServerConfig(mcpServers),
  };
}

// The `mcp_servers.<name>` keys of Isomux's own servers.
function codexMcpServerConfig(
  mcpServers: AgentMcpServer[] | undefined,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(codexMcpServerEntries(mcpServers)).map(([name, entry]) => [
      `mcp_servers.${name}`,
      entry,
    ]),
  );
}

// Isomux's own servers as entries of the mcp_servers table, by name.
export function codexMcpServerEntries(
  mcpServers: AgentMcpServer[] | undefined,
  belowStandard = false,
): Record<string, unknown> {
  const entries: Record<string, unknown> = {};
  for (const server of mcpServers ?? []) {
    entries[server.name] = {
      url: server.url,
      http_headers: { ...server.headers },
      ...(belowStandard ? isomuxServerKeys(server.name) : {}),
    };
  }
  return entries;
}

// Below standard every server is Isomux's own (the office one, and the files
// one at folder and web). Codex 0.164 asks for approval before an MCP tool
// that is not marked read-only, and with no approvals it refuses the call:
// "approve" runs them, as the agent's token already limits what the office
// tools do. The file tools are kept off Codex's tool search, which gpt-5.5
// has and which would hide every MCP tool behind it: the model would not see
// that it can read (core/src/tools/spec_plan.rs, omit_tools_from).
function isomuxServerKeys(name: string): Record<string, unknown> {
  return {
    default_tools_approval_mode: "approve",
    ...(name === FOLDER_FILES_MCP_SERVER
      ? { omit_tools_from: ["deferred"] }
      : {}),
  };
}

// Who answers the approval requests of a thread, as a key of thread/start and
// thread/resume. When nothing names a reviewer, Codex 0.180 gives the requests
// of a workspace-write "on-request" thread to a second model (auto review),
// and a resumed thread keeps the reviewer it was stored with. Isomux names the
// member, unless their config.toml chose another reviewer: that choice stands.
// A read that fails, or that this code cannot read, names the member too.
export async function codexApprovalsReviewer(
  client: { request<T>(method: string, params?: unknown): Promise<T> },
  cwd: string,
  approvalPolicy: string,
): Promise<{ approvalsReviewer?: "user" }> {
  // Nothing asks for approval.
  if (approvalPolicy === "never") return {};
  let chosen: unknown;
  try {
    const answer = await client.request<{
      config?: { approvals_reviewer?: unknown };
    } | null>("config/read", { cwd, includeLayers: false });
    chosen = answer?.config?.approvals_reviewer;
  } catch {
    chosen = null;
  }
  return typeof chosen === "string" && chosen !== "user"
    ? {}
    : { approvalsReviewer: "user" };
}
