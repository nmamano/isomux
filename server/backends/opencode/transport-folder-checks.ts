// Before every prompt: the folder's MCP servers follow Isomux's list, and the
// folder must run with Isomux's settings and safety checks.
import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  OPENCODE_CRON_AGENT,
  type OpenCodeLease,
  type OpenCodeSupervisor,
} from "./supervisor.ts";
import { openCodeMcpServerConfig } from "./config-layers.ts";
import {
  openCodeConfigLayersRefusal,
  openCodeMcpCollisionRefusal,
} from "./access.ts";
import { OPENCODE_OFFICE_MCP_SERVER } from "./stop-rules.ts";
import { MCP_SERVER_PREFIX } from "../../../shared/mcp-servers.ts";
import type { AgentMcpServer } from "../../mcp-servers.ts";
import {
  openCodeConfigFilePath,
  openCodeSafetyPluginDir,
} from "./profile-paths.ts";
import { OPENCODE_SAFETY_PLUGIN_ID } from "./safety-plugin-tool.ts";
import { folderPath, OPENCODE_LIST_POLL_MS } from "./catalog.ts";
import { asRecord, listData, stringField } from "./records.ts";
import {
  OPENCODE_SAFETY_PLUGIN_MISSING_FAILURE,
  OPENCODE_SETTINGS_MISSING_FAILURE,
  OpenCodeTurnFailure,
} from "./transport-failures.ts";
import type {
  EventSink,
  OpenCodeLimitedSession,
  OpenCodeSafetyPluginDetail,
} from "./transport-types.ts";

// The MCP server configs Isomux sent, per server process, folder and name:
// a hash of url and headers, so a rotated header is sent again. Only a
// cache: after an Isomux restart it is empty, and every server is sent again.
const sentMcpServers = new WeakMap<
  OpenCodeSupervisor,
  { serverKey: string; sent: Map<string, string> }
>();

function mcpServerHash(server: AgentMcpServer): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        server.url,
        Object.entries(server.headers).sort(([a], [b]) => a.localeCompare(b)),
      ]),
    )
    .digest("hex");
}

// The folders whose Isomux top layer was found, per server process (C3).
const checkedConfigs = new WeakMap<
  OpenCodeSupervisor,
  { serverKey: string; folders: Set<string> }
>();

// What the checks of a folder take from the turn that makes them.
export interface FolderAccess {
  supervisor: OpenCodeSupervisor;
  lease: OpenCodeLease;
  cwd: string;
  limited: OpenCodeLimitedSession | undefined;
  eventStreamDeadlineMs: number;
  stopped: () => boolean;
  request: (path: string, init?: RequestInit) => Promise<Response>;
  withinDeadline: <T>(
    work: (signal: AbortSignal) => Promise<T>,
    options?: { signal?: AbortSignal; notice?: EventSink },
  ) => Promise<T>;
  pause: (ms: number, signal?: AbortSignal) => Promise<void>;
}

// 1010dd4b: the folder's Isomux MCP servers become the supervisor's
// current list before every prompt, so a change reaches the next turn
// without a new server. 2.1.4 keeps a run-time add per folder until the
// server stops, above any config layer's server of that name
// (config/plugin/mcp.ts:51-53). Removal reads the folder's list and is
// stateless, so it holds across an Isomux restart that adopted the
// server: every name with Isomux's prefix (shared/mcp-servers.ts) that
// the list lacks is Isomux's to remove. A PUT answers before the server
// connects (probe, 2026-10-25), so a slow MCP server does not hold the
// turn.
export async function syncMcpServers(
  folder: FolderAccess,
  signal: AbortSignal,
  notice: EventSink,
): Promise<void> {
  // Below standard the session's own servers: the office one carries this
  // agent's token, so it never goes in the server's list every folder gets.
  const servers = folder.limited
    ? folder.limited.mcpServers
    : folder.lease.mcpServers;
  const body: unknown = await folder.withinDeadline(
    (bounded) =>
      folder
        .request(folderPath("/api/mcp", folder.cwd), {
          signal: bounded,
        })
        .then((r) => r.json()),
    { signal, notice },
  );
  const serverKey = folder.lease.serverKey;
  let kept = sentMcpServers.get(folder.supervisor);
  if (!kept || kept.serverKey !== serverKey) {
    kept = { serverKey, sent: new Map() };
    sentMcpServers.set(folder.supervisor, kept);
  }
  const sent = kept.sent;
  const key = (name: string) => `${folder.cwd}\0${name}`;
  const wanted = new Set(servers.map((server) => server.name));
  const listed = new Set<string>();
  const path = (name: string) =>
    folderPath(`/api/experimental/mcp/${encodeURIComponent(name)}`, folder.cwd);
  // Every request names its own server, and OpenCode 2.2.5 applies each
  // under its reconcile lock (core/src/mcp/index.ts), so they all go out
  // together. allSettled: none outlives the sync, and the first failure in
  // the old order (removals in list order, then adds) is the one thrown.
  const requests: Promise<void>[] = [];
  for (const row of listData(body).map(asRecord)) {
    const name = stringField(row, "name");
    if (!name) continue;
    listed.add(name);
    // Isomux's: the member's connections (prefix), and below standard the
    // office server a run at another stop left in this folder.
    const isomuxs =
      name.startsWith(MCP_SERVER_PREFIX) ||
      (folder.limited !== undefined && name === OPENCODE_OFFICE_MCP_SERVER);
    if (!isomuxs || wanted.has(name)) continue;
    sent.delete(key(name));
    requests.push(
      folder.request(path(name), { method: "DELETE", signal }).then(
        () => {},
        (error: unknown) => {
          // Another turn in the folder removed it first.
          if (asRecord(error).statusCode !== 404) throw error;
        },
      ),
    );
  }
  for (const server of servers) {
    const hash = mcpServerHash(server);
    // A server the folder still lists with the config Isomux sent: a
    // repeated PUT costs up to 0.94 s (probe, 2026-10-25) and changes
    // nothing. One OpenCode marks failed stays listed; OpenCode retries it.
    if (listed.has(server.name) && sent.get(key(server.name)) === hash)
      continue;
    sent.delete(key(server.name));
    requests.push(
      folder
        .request(path(server.name), {
          method: "PUT",
          signal,
          body: JSON.stringify({ config: openCodeMcpServerConfig(server) }),
        })
        .then(() => {
          sent.set(key(server.name), hash);
        }),
    );
  }
  const failed = (await Promise.allSettled(requests)).find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (failed) throw failed.reason;
}

// C3: 2.1.4 drops a malformed OPENCODE_CONFIG_CONTENT with only a
// warning, and the folder then runs without Isomux's rules. Isomux's top
// layer is the document without a path that defines the cron agent: a
// well-known remote document has no path either. Once per server process
// and folder; only a pass is kept.
export async function requireIsomuxConfig(
  folder: FolderAccess,
  signal: AbortSignal,
  notice: EventSink,
): Promise<void> {
  const serverKey = folder.lease.serverKey;
  let kept = checkedConfigs.get(folder.supervisor);
  if (!kept || kept.serverKey !== serverKey) {
    kept = { serverKey, folders: new Set() };
    checkedConfigs.set(folder.supervisor, kept);
  }
  if (kept.folders.has(folder.cwd)) return;
  const body: unknown = await folder.withinDeadline(
    (bounded) =>
      folder
        .request(folderPath("/api/config", folder.cwd), {
          signal: bounded,
        })
        .then((r) => r.json()),
    { signal, notice },
  );
  const entries = Array.isArray(body) ? body.map(asRecord) : [];
  const loaded = entries.some((entry) => {
    if (entry.type !== "document" || entry.path !== undefined) return false;
    const agent = asRecord(asRecord(entry.info).agents)[OPENCODE_CRON_AGENT];
    return typeof agent === "object" && agent !== null;
  });
  if (!loaded) throw new OpenCodeTurnFailure(OPENCODE_SETTINGS_MISSING_FAILURE);
  kept.folders.add(folder.cwd);
}

// Below standard, before every prompt (task e77304b1): the folder loads
// no config layer but Isomux's and the member's config dir (the limited
// server runs with project config off; this fails closed if a later
// OpenCode ignores that), and no MCP server but ours is named like the
// office one. Config layers name a server before /api/mcp lists it.
export async function requireLimitedFolder(
  folder: FolderAccess,
  signal: AbortSignal,
  notice: EventSink,
): Promise<void> {
  const read = (path: string): Promise<unknown> =>
    folder.withinDeadline(
      (bounded) =>
        folder
          .request(folderPath(path, folder.cwd), { signal: bounded })
          .then((r) => r.json()),
      { signal, notice },
    );
  const config = await read("/api/config");
  const refusal =
    openCodeConfigLayersRefusal(
      config,
      folder.lease.configDir,
      openCodeConfigFilePath(folder.lease.profileDir),
    ) ??
    openCodeMcpCollisionRefusal(
      config,
      await read("/api/mcp"),
      (folder.limited?.mcpServers ?? []).map((server) => server.name),
    );
  if (refusal) throw new OpenCodeTurnFailure(refusal);
}

// S2: OpenCode loads plugins fail-open, lazily per folder, and a project
// plugin with the same id displaces Isomux's, so before every prompt the
// folder's plugin rows must show the Isomux plugin active and alone with
// its id. 2.1.4 named an active row by the plugin's entry file and a failed
// one by the folder (gate sp-p3, 2026-10-25); 2.2.5 names both by the
// folder.
export async function requireSafetyPlugin(
  folder: FolderAccess,
  signal: AbortSignal,
  notice: EventSink,
): Promise<void> {
  const dir = openCodeSafetyPluginDir(folder.lease.profileDir);
  const ours = (row: Record<string, unknown>): boolean => {
    const source = asRecord(row.source);
    return (
      source.type === "local" &&
      (source.path === dir || source.path === join(dir, "index.js"))
    );
  };
  const refuse = (detail: OpenCodeSafetyPluginDetail) =>
    new OpenCodeTurnFailure(OPENCODE_SAFETY_PLUGIN_MISSING_FAILURE, {
      detail,
    });
  for (let waited = 0; ; waited += OPENCODE_LIST_POLL_MS) {
    const body: unknown = await folder.withinDeadline(
      (bounded) =>
        folder
          .request(folderPath("/api/plugin", folder.cwd), {
            signal: bounded,
          })
          .then((r) => r.json()),
      { signal, notice },
    );
    const rows = listData(body).map(asRecord);
    const claimants = rows.filter(
      (row) => row.id === OPENCODE_SAFETY_PLUGIN_ID,
    );
    const own = rows.filter(ours);
    // Another row with the plugin's id, or two of them: an impostor.
    if (claimants.some((row) => !ours(row)) || claimants.length > 1)
      throw refuse("safety_plugin:impostor");
    const failed = own.find((row) => {
      const status = asRecord(row.state).status;
      return status !== "active" && status !== "loading";
    });
    if (failed) {
      // 2.1.4 gives a failed module load a ref, which names its line in
      // the OpenCode log (plugin/supervisor.ts:61).
      const ref = asRecord(failed.state).ref;
      const id =
        typeof ref === "string" ? /^err_([0-9a-f]{8})$/.exec(ref)?.[1] : null;
      throw refuse(
        id ? `safety_plugin:failed:err_${id}` : "safety_plugin:failed",
      );
    }
    if (
      own.some(
        (row) =>
          asRecord(row.state).status === "active" &&
          row.id === OPENCODE_SAFETY_PLUGIN_ID,
      )
    )
      return;
    // An empty list, our row loading, or no row of ours yet: the folder's
    // plugins still load (active after 357-1842 ms in 20 new folders,
    // 2026-10-25).
    // The log names what the last poll saw.
    if (waited >= folder.eventStreamDeadlineMs)
      throw refuse(
        own.some((row) => asRecord(row.state).status === "loading")
          ? "safety_plugin:timeout:ours_loading"
          : own.length > 0
            ? "safety_plugin:timeout:ours_active_unnamed"
            : rows.length > 0
              ? "safety_plugin:timeout:not_listed"
              : "safety_plugin:timeout:empty",
      );
    await folder.pause(OPENCODE_LIST_POLL_MS, signal);
    if (signal.aborted || folder.stopped()) return;
  }
}
