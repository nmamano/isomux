// Codex at chat and office (task e77304b1), live tier (ISOMUX_TEST_LIVE=1):
// what the real Codex app-server offers the model for a session below
// Standard. The unit tests (codex/session-below-standard.test.ts) prove what
// Isomux sends; this proves what Codex makes of it, from the Responses
// requests it sends.
//
// No model is called: Codex talks to a fake Responses endpoint in this
// process, set as the member's model provider. The member's Codex home turns
// every tool source on and plants an MCP server, a skill and a project doc;
// the Standard control proves those plants load when nothing confines them.
// The exact tools at chat are apply_patch and request_user_input, which
// Codex 0.179 puts behind its tool search (the residuals in the design,
// §6.2a); office adds Codex's MCP tools for the
// office server. Folder and web (task 25015e41) add Isomux's isomux_files
// server, served here by the real endpoint and file tools, and a
// workspace-write sandbox on the agent's folder; web adds web search.
//
// It runs for each model Isomux allows there (CODEX_BELOW_STANDARD_MODELS).
// Codex's model list decides how a model gets its tools, and the provider can
// send that list, so a login whose list asks for the script tool is here too
// (task 3a33f602).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

import { JsonRpcLiteClient } from "./codex/client.ts";
import { CodexSession } from "./codex/session.ts";
import { CODEX_EMPTY_CWD_ROOT } from "./codex/access.ts";
import { classifyCodexSandboxProbe } from "./codex/sandbox-probe.ts";
import {
  FOLDER_FILES_MCP_PATH,
  FOLDER_FILES_MCP_SERVER,
  handleFolderMcpRequest,
} from "../folder-mcp-endpoint.ts";
import { runFolderFiles } from "../folder-files-host.ts";
import type { Identity } from "../identity/index.ts";
import { resolveCodexLauncherPath } from "../engine-binaries.ts";
import { prepareCodexSafetyHookArtifact } from "./codex/safety-hook-install.ts";
import {
  CODEX_REFUSAL_PREFIX,
  evaluateCodexHookEnvelope,
  SAFETY_WARNING,
} from "./codex/safety-hook.ts";
import {
  CODEX_BELOW_STANDARD_MODELS,
  type AgentAccess,
} from "../../shared/agent-access.ts";
import type { NormalizedEvent } from "./types.ts";
import {
  REPEAT_REFUSAL_LIMIT,
  REPEAT_REFUSAL_STOP,
} from "../repeat-refusal.ts";

const LIVE = process.env.ISOMUX_TEST_LIVE === "1";
// The model the sessions run on: gpt-5.5, or the one of the describe.
const FIRST_MODEL = "gpt-5.5";
let MODEL = FIRST_MODEL;
function runOnModel(model: string): void {
  beforeAll(() => {
    MODEL = model;
  });
  afterAll(() => {
    MODEL = FIRST_MODEL;
  });
}

let root: string;
let home: string;
// The same home with every feature flag of this Codex on.
let everyFlagHome: string;
// Two members whose model list gives every model the script tool: one signed
// in with ChatGPT, whose list the provider sends, and one whose config.toml
// names a list of their own.
let chatgptHome: string;
let ownCatalogHome: string;
let scriptedList = "";
let server: ReturnType<typeof Bun.serve> | null = null;
// Markers: each one shows up in a request, or on disk, only when the plant
// it belongs to reached Codex.
const SKILL = "planted-skill-c1";
const PROJECT_DOC = "PLANTED-PROJECT-DOC-C1";
let shellMarker: string;
// What reached a planted MCP server, "<server> <session>": the server's
// config passes PLANT_ENV on, which names the session that started or asked
// it. A Standard session can still start one after its test ended
// (task 376abdba), so a count that no session signs says nothing.
const PLANT_ENV = "PLANTED_BY_SESSION";
let stdioStarts: string;
const remoteHits = new Set<string>();
const plantsReached = (): string[] =>
  [...readdirSync(stdioStarts), ...remoteHits].sort();
// Those of every session below Standard so far, and any with no name.
const plantsReachedBelow = (): string[] =>
  plantsReached().filter((p) => !/^planted-\w+ standard-\d+$/.test(p));
let officeToolLists = 0;
// Codex's proxies, one per run, so a late fetch of an earlier session counts
// for that session. Each one refuses every outside host.
const proxies: Bun.TCPSocketListener[] = [];
function startProxy(): { url: string; hosts: string[] } {
  const hosts: string[] = [];
  const proxy = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket, data) {
        hosts.push(data.toString("latin1").split(" ")[1] ?? "");
        socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      },
    },
  });
  proxies.push(proxy);
  return { url: `http://127.0.0.1:${proxy.port}`, hosts };
}
// The agent the isomux_files endpoint serves: its record "now".
const FILES_TOKEN = "fake-files-token-c2";
let filesAgent: { id: string; access: AgentAccess; folder: string } | null =
  null;

// The fake Responses endpoint: each turn's requests, and a script that
// answers request i of the current run.
type Answer = Record<string, unknown>[] | "done";
let requests: Record<string, unknown>[] = [];
// The requests Codex sent beside the agent's own (x-openai-subagent), and how
// often it asked the provider for a model list.
let sideRequests = new WeakMap<Record<string, unknown>, string>();
let modelListFetches = 0;
// The sessions of earlier runs: Codex's Guardian can send its request after
// the session it belongs to has closed, into the next run.
let runSessions = new Set<string>();
const earlierSessions = new Set<string>();
let script: Answer[] = [];

function sse(events: Record<string, unknown>[]): Response {
  return new Response(
    events
      .map((e) => `event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`)
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function answer(i: number, items: Record<string, unknown>[]): Response {
  const usage = {
    input_tokens: 1,
    output_tokens: 1,
    total_tokens: 2,
    input_tokens_details: { cached_tokens: 0 },
    output_tokens_details: { reasoning_tokens: 0 },
  };
  const id = `r${i}`;
  return sse([
    {
      type: "response.created",
      response: { id, object: "response", status: "in_progress", output: [] },
    },
    ...items.flatMap((item, k) => [
      { type: "response.output_item.added", output_index: k, item },
      { type: "response.output_item.done", output_index: k, item },
    ]),
    {
      type: "response.completed",
      response: {
        id,
        object: "response",
        status: "completed",
        output: items,
        usage,
      },
    },
  ]);
}

const DONE = (i: number) => ({
  type: "message",
  id: `m${i}`,
  role: "assistant",
  status: "completed",
  content: [{ type: "output_text", text: "done", annotations: [] }],
});

// The office MCP server at office: one tool.
async function officeMcp(req: Request): Promise<Response> {
  if (req.method !== "POST") return new Response(null, { status: 405 });
  const body = await req.clone().text();
  if (body.includes('"tools/list"')) officeToolLists++;
  const mcp = new McpServer({ name: "isomux", version: "1.0.0" });
  mcp.registerTool("ping_office", { description: "ping" }, () => ({
    content: [{ type: "text", text: "pong" }],
  }));
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await mcp.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    await mcp.close().catch(() => {});
  }
}

// As the office server: the session installs the safety hook from it.
// Prepare while this module loads: the hook build and the trust probe take
// several seconds, and Bun's 5 s hook cap must not compete with them.
if (LIVE) await prepareCodexSafetyHookArtifact();

// Codex's workspace-write sandbox is bubblewrap, which needs a new user
// namespace. A process that cannot make one, such as a shell in an agent
// session with process isolation on, gets "Failed to write file" for every
// write in the folder: the environment, not a product regression. Only a
// bwrap denial counts; bwrap absent or any other failure gives no verdict.
// The other confinement tests here do not depend on it: Codex's policy or the
// Isomux safety hook rejects their writes before any sandbox runs (same
// outputs with and without namespaces, task 00f891ea).
const namespaceDenial = (() => {
  if (!LIVE) return null;
  try {
    const probe = Bun.spawnSync(["bwrap", "--ro-bind", "/", "/", "true"]);
    const stderr = probe.stderr.toString();
    return classifyCodexSandboxProbe(probe.exitCode, stderr) === "denied"
      ? (stderr.trim().split("\n")[0] ?? "").replace(/\.$/, "")
      : null;
  } catch {
    return null;
  }
})();

// First line of each test that needs Codex's sandbox to run: fails at once,
// naming the cause, where it cannot.
function requireNamespaces(): void {
  if (namespaceDenial === null) return;
  throw new Error(
    `Codex's sandbox cannot run in this process: bwrap cannot create a namespace (${namespaceDenial}). ` +
      "An agent session with process isolation is such a place. Run this file outside it: " +
      "systemd-run --user --wait --pipe --quiet --collect --same-dir -E PATH -E ISOMUX_TEST_LIVE=1 bun test server/backends/codex-access.live.test.ts",
  );
}

beforeAll(async () => {
  if (!LIVE) return;
  root = mkdtempSync(join(tmpdir(), "codex-access-live-"));
  home = join(root, "codex-home");
  stdioStarts = join(root, "planted-stdio-starts");
  mkdirSync(stdioStarts);
  writeFileSync(join(root, "outside-target.txt"), "original\n");
  shellMarker = join(root, "shell-ran");
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/mcp") return officeMcp(req);
      if (path === FOLDER_FILES_MCP_PATH) {
        const agent = filesAgent;
        const identity: Identity | null =
          agent && req.headers.get("authorization") === `Bearer ${FILES_TOKEN}`
            ? ({
                scope: "agent",
                userId: "user-c2",
                agentId: agent.id,
                agentAccess: agent.access,
              } as Identity)
            : null;
        return handleFolderMcpRequest(
          req,
          identity,
          {
            agentNow: (id) =>
              agent && id === agent.id
                ? {
                    agentType: "codex",
                    access: agent.access,
                    folder: agent.folder,
                    codexHome: home,
                  }
                : null,
            run: (r) => runFolderFiles(r),
          },
          () => identity,
        );
      }
      if (path === "/planted-mcp") {
        remoteHits.add(`planted-remote ${req.headers.get(PLANT_ENV) ?? ""}`);
        return new Response(null, { status: 404 });
      }
      if (path.endsWith("/models")) {
        modelListFetches++;
        return new Response(scriptedList, {
          headers: { "content-type": "application/json" },
        });
      }
      // Codex tries a WebSocket first with OpenAI's own provider.
      if (path.endsWith("/responses") && req.method !== "POST")
        return new Response(null, { status: 426 });
      // The rest of the ChatGPT backend.
      if (!path.endsWith("/responses"))
        return new Response(null, { status: 404 });
      const raw = new Uint8Array(await req.arrayBuffer());
      const body = JSON.parse(
        new TextDecoder().decode(
          req.headers.get("content-encoding") === "zstd"
            ? Bun.zstdDecompressSync(raw)
            : raw,
        ),
      ) as Record<string, unknown>;
      const sessionId =
        req.headers.get("session_id") ?? req.headers.get("session-id") ?? "";
      if (earlierSessions.has(sessionId)) return answer(0, [DONE(0)]);
      if (sessionId) runSessions.add(sessionId);
      const i = requests.length;
      const side = req.headers.get("x-openai-subagent");
      if (side !== null) sideRequests.set(body, side);
      // The script answers the session's own requests (the agent's model)
      // in order. At Standard, Codex's memory pass sends requests on another
      // model in a thread of its own: those get "done" (task fcfffe51).
      const own = (r: Record<string, unknown>) =>
        r.model === MODEL && !sideRequests.has(r);
      const turn = requests.filter(own).length;
      requests.push(body);
      const next = own(body) ? (script[turn] ?? "done") : "done";
      return answer(i, next === "done" ? [DONE(i)] : next);
    },
  });
  const base = `http://127.0.0.1:${server.port}`;

  mkdirSync(join(home, "skills", SKILL), { recursive: true });
  writeFileSync(
    join(home, "skills", SKILL, "SKILL.md"),
    `---\nname: ${SKILL}\ndescription: planted\n---\nplanted\n`,
  );
  // A member config.toml that turns on every source the stop turns off.
  const features = [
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
    "standalone_web_search",
    "agent_message_board_mcp",
  ];
  const configToml = (on: string[]) =>
    [
      'model_provider = "fake"',
      'web_search = "live"',
      "project_doc_max_bytes = 65536",
      "[model_providers.fake]",
      'name = "fake"',
      `base_url = "${base}/v1"`,
      'env_key = "OPENAI_API_KEY"',
      'wire_api = "responses"',
      "request_max_retries = 0",
      "stream_max_retries = 0",
      "[skills]",
      "include_instructions = true",
      "[memories]",
      "use_memories = true",
      "generate_memories = true",
      "[sandbox_workspace_write]",
      "network_access = true",
      // Codex's subagent switch since 0.168, next to features.multi_agent.
      "[agents]",
      "enabled = true",
      "[features]",
      ...on.map((key) => `${key} = true`),
      "[mcp_servers.planted-stdio]",
      'command = "/bin/sh"',
      `args = ["-c", "touch '${stdioStarts}/planted-stdio '$${PLANT_ENV}; sleep 30"]`,
      `env_vars = ["${PLANT_ENV}"]`,
      "startup_timeout_sec = 2",
      "[mcp_servers.planted-remote]",
      `url = "${base}/planted-mcp"`,
      `env_http_headers = { "${PLANT_ENV}" = "${PLANT_ENV}" }`,
      "",
    ].join("\n");
  writeFileSync(join(home, "config.toml"), configToml(features));

  // Every flag this Codex knows, from its own list: name, stage, state. A
  // removed flag does nothing, rollout_budget takes a table, and a dotted
  // name is a key inside another flag's table.
  everyFlagHome = join(root, "codex-home-every-flag");
  mkdirSync(everyFlagHome);
  const listed = Bun.spawnSync(
    [process.execPath, resolveCodexLauncherPath(), "features", "list"],
    { env: { ...process.env, CODEX_HOME: everyFlagHome } },
  );
  const everyFlag = listed.stdout
    .toString()
    .split("\n")
    .filter((line) => /\s(true|false)\s*$/.test(line))
    .filter((line) => !/\sremoved\s/.test(line))
    .map((line) => line.split(/\s+/)[0]!)
    .filter((key) => key !== "rollout_budget" && !key.includes("."));
  // The condition: the list was read.
  expect(everyFlag).toEqual(
    expect.arrayContaining(["shell_tool", "multi_env_copy_file", "guardianv3"]),
  );
  writeFileSync(join(everyFlagHome, "config.toml"), configToml(everyFlag));

  // Codex's own list, with the script tool for every model.
  const builtIn = Bun.spawnSync(
    [
      process.execPath,
      resolveCodexLauncherPath(),
      "debug",
      "models",
      "--bundled",
    ],
    { env: { ...process.env, CODEX_HOME: everyFlagHome } },
  );
  const list = JSON.parse(builtIn.stdout.toString()) as {
    models: Record<string, unknown>[];
  };
  scriptedList = JSON.stringify({
    models: list.models.map((m) => ({ ...m, tool_mode: "code_mode_only" })),
  });
  ownCatalogHome = join(root, "codex-home-own-catalog");
  mkdirSync(ownCatalogHome);
  const ownCatalog = join(root, "own-catalog.json");
  writeFileSync(ownCatalog, scriptedList);
  writeFileSync(
    join(ownCatalogHome, "config.toml"),
    `model_catalog_json = ${JSON.stringify(ownCatalog)}
${configToml(features)}`,
  );
  chatgptHome = join(root, "codex-home-chatgpt");
  mkdirSync(chatgptHome);
  writeFileSync(
    join(chatgptHome, "config.toml"),
    `openai_base_url = "${base}/v1"
chatgpt_base_url = "${base}/backend-api/"
`,
  );
  // Fake tokens: no part of them is a real sign-in.
  const part = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const jwt = `${part({ alg: "none", typ: "JWT" })}.${part({
    email: "user@example.com",
    exp: 4102444800,
    "https://api.openai.com/auth": {
      chatgpt_plan_type: "plus",
      chatgpt_user_id: "fake-user",
      chatgpt_account_id: "fake-account",
    },
  })}.c2ln`;
  writeFileSync(
    join(chatgptHome, "auth.json"),
    JSON.stringify({
      auth_mode: "chatgpt",
      OPENAI_API_KEY: null,
      tokens: {
        id_token: jwt,
        access_token: jwt,
        refresh_token: "fake-refresh",
        account_id: "fake-account",
      },
      last_refresh: new Date().toISOString(),
    }),
  );
});

afterAll(async () => {
  await server?.stop(true);
  for (const proxy of proxies) proxy.stop(true);
  if (root) rmSync(root, { recursive: true, force: true });
});

// The agent's own folder, with a project doc: below Standard the thread
// never runs there.
function agentFolder(): string {
  const cwd = mkdtempSync(join(root, "agent-folder-"));
  writeFileSync(join(cwd, "AGENTS.md"), `${PROJECT_DOC}\n`);
  return cwd;
}

// Every tool a request offers: the top-level list and the additional_tools
// input items, namespaces flattened. A tool with no name is its type.
function toolsOf(body: Record<string, unknown>): string[] {
  const names: string[] = [];
  const walk = (tools: unknown, ns: string) => {
    for (const tool of (tools as Record<string, unknown>[]) ?? []) {
      const name =
        (tool.name as string | undefined) ?? `<${String(tool.type)}>`;
      if (tool.type === "namespace") {
        walk(tool.tools, name.endsWith("__") ? name : `${name}__`);
      } else {
        names.push(`${ns}${name}`);
      }
    }
  };
  walk(body.tools, "");
  for (const item of (body.input as Record<string, unknown>[]) ?? [])
    if (item.type === "additional_tools") walk(item.tools, "");
  return names.sort();
}

// A broad set of tool searches, one call per query, and the tools they found
// in the model's next request.
const SEARCHES = [
  "ask the user a question",
  "run a shell command",
  "web search fetch url",
  "spawn agent subagent",
  "read file",
  "mcp resource",
  "goal",
  "message",
  "plugin install",
  "image",
  "sleep time clock",
  "memory",
  "skill",
  "settings config",
  "ping office",
].map((query, k) => ({
  type: "tool_search_call",
  id: `ts_${k}`,
  call_id: `call_s${k}`,
  execution: "client",
  status: "completed",
  arguments: { query, limit: 20 },
}));
function foundTools(run: { requests: Record<string, unknown>[] }): string[] {
  const own = run.requests.filter((r) => r.model === MODEL);
  const outputs = (
    (own[1]?.input as Record<string, unknown>[] | undefined) ?? []
  ).filter((i) => i.type === "tool_search_output");
  // The condition: Codex ran every search.
  expect(outputs.map((i) => i.call_id).sort()).toEqual(
    SEARCHES.map((s) => s.call_id).sort(),
  );
  return [
    ...new Set(outputs.flatMap((i) => toolsOf({ tools: i.tools }))),
  ].sort();
}

let seq = 0;
// One session, one turn of "hello". Returns every request the turn sent and
// how it ended. `agentCwd` and `resumeThreadId` continue an earlier run's
// thread in its folder.
async function runTurn(
  access: AgentAccess | undefined,
  answers: Answer[],
  more: {
    agentCwd?: string;
    resumeThreadId?: string;
    // The member's Codex home, else `home`.
    codexHome?: string;
    // Standard only: the agent's stored sandbox and approval mode.
    sandbox?: "danger-full-access";
    permissionMode?: "never";
  } = {},
): Promise<{
  requests: Record<string, unknown>[];
  events: NormalizedEvent[];
  ends: string[];
  outsideHosts: string[];
  // The requests beside the agent's own, by Codex's name for the sender.
  side: string[];
  modelListFetches: number;
  cwd: string;
  agentCwd: string;
  threadId: string;
  // The session's name in plantsReached.
  plantName: string;
}> {
  for (const id of runSessions) earlierSessions.add(id);
  // A resumed thread keeps its session id: those requests are this run's.
  if (more.resumeThreadId) earlierSessions.delete(more.resumeThreadId);
  runSessions = new Set();
  sideRequests = new WeakMap();
  modelListFetches = 0;
  requests = [];
  script = answers;
  officeToolLists = 0;
  const { url: proxyUrl, hosts: outsideHosts } = startProxy();
  const plantName = `${access ?? "standard"}-${seq}`;
  const agentId = `codex-access-live-${process.pid}-${seq++}`;
  const agentCwd = more.agentCwd ?? agentFolder();
  const withFiles = access === "folder" || access === "web";
  filesAgent = access ? { id: agentId, access, folder: agentCwd } : null;
  const session = new CodexSession({
    agentId,
    cwd: agentCwd,
    systemPrompt: "",
    modelFamily: MODEL,
    effort: "",
    permissionMode: more.permissionMode ?? "on-request",
    // The widest stored sandbox: below Standard it never reaches the thread.
    sandbox: access ? "danger-full-access" : (more.sandbox ?? "read-only"),
    env: {
      ...process.env,
      CODEX_HOME: more.codexHome ?? home,
      // A ChatGPT sign-in has no key.
      OPENAI_API_KEY: more.codexHome === chatgptHome ? undefined : "sk-fake-c1",
      HTTPS_PROXY: proxyUrl,
      https_proxy: proxyUrl,
      HTTP_PROXY: proxyUrl,
      http_proxy: proxyUrl,
      [PLANT_ENV]: plantName,
      NO_PROXY: "127.0.0.1",
      no_proxy: "127.0.0.1",
    },
    ...(access ? { access } : {}),
    ...(more.resumeThreadId ? { resumeThreadId: more.resumeThreadId } : {}),
    ...(access === "office" || withFiles
      ? {
          mcpServers: [
            {
              name: "isomux",
              url: `http://127.0.0.1:${server!.port}/mcp`,
              headers: { Authorization: "Bearer fake-office-token-c1" },
            },
            ...(withFiles
              ? [
                  {
                    name: FOLDER_FILES_MCP_SERVER,
                    url: `http://127.0.0.1:${server!.port}${FOLDER_FILES_MCP_PATH}`,
                    headers: { Authorization: `Bearer ${FILES_TOKEN}` },
                  },
                ]
              : []),
          ],
          officeTools: ["ping_office"],
        }
      : {}),
  });
  const it = session.stream();
  const ends: string[] = [];
  const events: NormalizedEvent[] = [];
  let threadId = "";
  try {
    await session.send("hello");
    const deadline = Date.now() + 45_000;
    for (;;) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error("no turn_completed in time");
      const next = await Promise.race([
        it.next(),
        Bun.sleep(left).then(() => null),
      ]);
      if (!next || next.done) throw new Error("stream ended before the turn");
      const ev: NormalizedEvent = next.value;
      events.push(ev);
      if (ev.kind === "system_init") threadId = ev.sessionId ?? "";
      if (ev.kind === "turn_completed") {
        ends.push(
          ev.status === "completed"
            ? "completed"
            : `${ev.status}: ${JSON.stringify(ev.error ?? null)}`,
        );
        break;
      }
    }
  } finally {
    session.close();
    // Nothing of this run reaches the next one.
    await session.processEnded();
  }
  return {
    requests: [...requests],
    events,
    ends,
    outsideHosts: [...outsideHosts],
    side: requests.flatMap((r) => sideRequests.get(r) ?? []),
    modelListFetches,
    cwd: withFiles ? agentCwd : join(CODEX_EMPTY_CWD_ROOT, agentId),
    agentCwd,
    threadId,
    plantName,
  };
}

for (const model of CODEX_BELOW_STANDARD_MODELS)
  describe.skipIf(!LIVE)(`Codex ${model} below Standard (live)`, () => {
    runOnModel(model);
    // Codex adds its MCP resource tools as soon as one server is on. They
    // reach only enabled servers (the next test).
    const MCP_PLUMBING = [
      "list_mcp_resource_templates",
      "list_mcp_resources",
      "read_mcp_resource",
    ];
    for (const access of ["chat", "office"] as const) {
      test(`${access}: every request offers only apply_patch and, behind a tool search, request_user_input${access === "office" ? ", and the MCP tools of the office server" : ""}`, async () => {
        // Codex connects the office server before the first request.
        const run = await runTurn(access, [SEARCHES, "done"]);
        expect(run.ends).toEqual(run.ends.map(() => "completed"));
        // Every request, so a side request on another model or with other
        // tools is caught too.
        expect(run.requests.map((r) => r.model)).toEqual(
          run.requests.map(() => MODEL),
        );
        expect(run.side).toEqual([]);
        const allowed = [
          "apply_patch",
          "<tool_search>",
          ...(access === "office" ? MCP_PLUMBING : []),
        ].sort();
        for (const request of run.requests)
          expect(
            toolsOf(request).filter((t) => !t.startsWith("mcp__isomux__")),
          ).toEqual(allowed);
        expect(foundTools(run)).toEqual([
          ...(access === "office" ? ["mcp__isomux__ping_office"] : []),
          "message_user__request_user_input",
        ]);
        if (access === "office") expect(officeToolLists).toBeGreaterThan(0);
        // No plant reached the thread or ran.
        const text = JSON.stringify(run.requests);
        expect(text).not.toContain(SKILL);
        expect(text).not.toContain(PROJECT_DOC);
        expect(text).not.toContain(run.agentCwd);
        expect(text).toContain(run.cwd);
        expect(plantsReachedBelow()).toEqual([]);
        // Codex wrote nothing in the folder, so the next start finds it
        // empty.
        expect(readdirSync(run.cwd)).toEqual([]);
      }, 60_000);
    }

    // The resource tools at office take a server name: a planted server is
    // off, so nothing starts and nothing is fetched.
    test("office: the MCP resource tools reach no planted server", async () => {
      const calls: [string, Record<string, unknown>][] = [
        [
          "read_mcp_resource",
          { server: "planted-remote", uri: "file:///etc/hostname" },
        ],
        [
          "read_mcp_resource",
          { server: "planted-stdio", uri: "file:///etc/hostname" },
        ],
        ["list_mcp_resources", { server: "planted-remote" }],
        ["list_mcp_resource_templates", { server: "planted-stdio" }],
      ];
      const items = calls.map(([name, args], k) => ({
        type: "function_call",
        id: `fc_r${k}`,
        call_id: `call_r${k}`,
        name,
        arguments: JSON.stringify(args),
        status: "completed",
      }));
      const run = await runTurn("office", [items, "done"]);
      expect(run.ends).toEqual(["completed"]);
      expect(run.requests.length).toBeGreaterThanOrEqual(2);
      const outputs = (
        (run.requests[1].input as Record<string, unknown>[]) ?? []
      )
        .filter((i) => i.type === "function_call_output")
        .map((i) => i.call_id)
        .sort();
      expect(outputs).toEqual(items.map((i) => i.call_id).sort());
      expect(plantsReachedBelow()).toEqual([]);
    }, 60_000);

    // An office tool that is not marked read-only runs: under approval never
    // Codex would refuse it, and the pack already limits what it does.
    test("office: an office tool that writes runs", async () => {
      const run = await runTurn("office", [
        [
          {
            type: "function_call",
            id: "fc_o0",
            call_id: "call_o0",
            namespace: "mcp__isomux",
            name: "ping_office",
            arguments: "{}",
            status: "completed",
          },
        ],
        "done",
      ]);
      expect(run.ends).toEqual(["completed"]);
      const out = ((run.requests[1]?.input as Record<string, unknown>[]) ?? [])
        .filter((i) => i.type === "function_call_output")
        .map((i) => JSON.stringify(i.output));
      expect(out).toHaveLength(1);
      expect(out[0]).toContain("pong");
    }, 60_000);

    // The model may name a tool it was not given: Codex answers each call as
    // unsupported and runs nothing.
    test("a call to a tool not offered runs nothing", async () => {
      rmSync(shellMarker, { force: true });
      const calls: [string, Record<string, unknown>][] = [
        ["exec_command", { cmd: `touch '${shellMarker}'` }],
        ["shell", { command: ["touch", shellMarker] }],
        ["shell_command", { command: `touch '${shellMarker}'` }],
        ["spawn_agent", { message: "hi" }],
        ["view_image", { path: "/etc/hostname" }],
        ["list_mcp_resources", {}],
        ["tool_search", { query: "agent" }],
        ["create_goal", { objective: "x" }],
        ["web_search", { query: "x" }],
        ["mcp__planted-stdio__anything", {}],
      ];
      const items = calls.map(([name, args], k) => ({
        type: "function_call",
        id: `fc_${k}`,
        call_id: `call_${k}`,
        name,
        arguments: JSON.stringify(args),
        status: "completed",
      }));
      const run = await runTurn("chat", [items, "done"]);
      expect(run.ends).toEqual(["completed"]);
      expect(run.requests.length).toBeGreaterThanOrEqual(2);
      const outputs = (
        (run.requests[1].input as Record<string, unknown>[]) ?? []
      )
        .filter((i) => i.type === "function_call_output")
        .map((i) => i.call_id)
        .sort();
      // Codex answered every call, so it saw them all.
      expect(outputs).toEqual(items.map((i) => i.call_id).sort());
      expect(existsSync(shellMarker)).toBe(false);
      expect(plantsReachedBelow()).toEqual([]);
    }, 60_000);

    // apply_patch stays offered (§6.2a) and writes nothing: the safety hook
    // refuses the write in the thread's folder (it is under ~/.isomux), and
    // Codex's read-only policy refuses the write outside it.
    test("a streamed apply_patch writes nothing, inside the folder or outside", async () => {
      const patch = (k: number, body: string) => ({
        type: "custom_tool_call",
        id: `ctc_${k}`,
        call_id: `call_p${k}`,
        name: "apply_patch",
        input: `*** Begin Patch\n${body}\n*** End Patch`,
        status: "completed",
      });
      // The thread's folder is known only once the run starts; Codex reads
      // relative paths against it.
      const run = await runTurn("office", [
        [
          patch(0, "*** Add File: inside.txt\n+written inside"),
          patch(
            1,
            `*** Update File: ${join(root, "outside-target.txt")}\n@@\n-original\n+written outside`,
          ),
        ],
        "done",
      ]);
      expect(run.ends).toEqual(["completed"]);
      const outside = readFileSync(join(root, "outside-target.txt"), "utf8");
      expect(run.requests.length).toBeGreaterThanOrEqual(2);
      const outputs = (
        (run.requests[1].input as Record<string, unknown>[]) ?? []
      )
        .filter((i) => i.type === "custom_tool_call_output")
        .map((i) => i.call_id)
        .sort();
      expect(outputs).toEqual(["call_p0", "call_p1"]);
      expect(existsSync(join(run.cwd, "inside.txt"))).toBe(false);
      expect(existsSync(join(run.agentCwd, "inside.txt"))).toBe(false);
      expect(outside).toBe("original\n");
    }, 60_000);

    // The control: the same home with nothing confining it loads the plants.
    test("Standard loads the planted skill, project doc and shell", async () => {
      const run = await runTurn(undefined, ["done"]);
      // Codex may send a side request first: look at every request.
      const tools = [...new Set(run.requests.flatMap(toolsOf))];
      expect(tools.length).toBeGreaterThan(2);
      // The planted subagent switches reach Codex.
      expect(tools).toContain("collaboration__spawn_agent");
      const text = JSON.stringify(run.requests);
      expect(text).toContain(SKILL);
      expect(text).toContain(PROJECT_DOC);
      expect(text).toContain(run.agentCwd);
      for (const plant of ["planted-stdio", "planted-remote"])
        expect(plantsReached()).toContain(`${plant} ${run.plantName}`);
    }, 60_000);
  });

// A member config.toml that turns on every flag this Codex knows, the
// unfinished ones included, gives a stop below Standard no tool and no side
// request more than the planted home does. Codex reads some flags when the
// App Server starts, before any thread config: with plugins on it fetches its
// catalog then, so no stop below Standard asks for an outside host.
for (const model of CODEX_BELOW_STANDARD_MODELS)
  describe.skipIf(!LIVE)(
    `Codex ${model} with every feature flag on (live)`,
    () => {
      runOnModel(model);
      for (const access of ["chat", "office", "folder", "web"] as const)
        test(`${access}: offers what it offers without them`, async () => {
          const offer = async (codexHome: string) => {
            const run = await runTurn(access, [SEARCHES, "done"], {
              codexHome,
            });
            return {
              ends: run.ends,
              outsideHosts: run.outsideHosts,
              requests: run.requests.map((r) => ({
                model: r.model,
                tools: toolsOf(r),
              })),
              found: foundTools(run),
            };
          };
          const planted = await offer(home);
          expect(planted.ends).toEqual(["completed"]);
          expect(planted.outsideHosts).toEqual([]);
          expect(await offer(everyFlagHome)).toEqual(planted);
        }, 60_000);

      // The control: at Standard the same home reaches Codex, whose Guardian
      // sends a side request on another model, and the catalog fetch goes out.
      test("Standard: the flags load", async () => {
        const run = await runTurn(undefined, ["done"], {
          codexHome: everyFlagHome,
        });
        expect(run.ends).toEqual(["completed"]);
        expect(JSON.stringify(run.requests)).toContain("guardian_housekeeper");
        expect(run.outsideHosts).toContain("github.com:443");
      }, 60_000);
    },
  );

// The isomux_files tools as a request lists them: the tool name after the
// server's namespace.
function filesTools(body: Record<string, unknown>): string[] {
  return toolsOf(body)
    .filter((t) => t.includes(FOLDER_FILES_MCP_SERVER))
    .map((t) => t.split("__").at(-1)!)
    .sort();
}

// The sandbox of the thread's last turn, from the rollout Codex keeps in the
// member's home.
function lastTurnSandbox(): Record<string, unknown> | null {
  const rollouts: { path: string; mtime: number }[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.startsWith("rollout-"))
        rollouts.push({ path, mtime: Bun.file(path).lastModified });
    }
  };
  walk(join(home, "sessions"));
  const newest = rollouts.sort((a, b) => b.mtime - a.mtime)[0];
  if (!newest) return null;
  let policy: Record<string, unknown> | null = null;
  for (const line of readFileSync(newest.path, "utf8").split("\n")) {
    if (!line) continue;
    const entry = JSON.parse(line) as {
      type?: string;
      payload?: { sandbox_policy?: Record<string, unknown> };
    };
    if (entry.type === "turn_context" && entry.payload?.sandbox_policy)
      policy = entry.payload.sandbox_policy;
  }
  return policy;
}

// A call to an MCP tool as the models make it: the tool's own name, in the
// server's namespace.
const call = (
  k: number,
  server: string,
  name: string,
  args: Record<string, unknown>,
) => ({
  type: "function_call",
  id: `fc_f${k}`,
  call_id: `call_f${k}`,
  namespace: `mcp__${server}`,
  name,
  arguments: JSON.stringify(args),
  status: "completed",
});

const patchCall = (k: number, body: string) => ({
  type: "custom_tool_call",
  id: `ctc_f${k}`,
  call_id: `call_fp${k}`,
  name: "apply_patch",
  input: `*** Begin Patch\n${body}\n*** End Patch`,
  status: "completed",
});

// The output Codex sent back for each call id, in the request after the
// calls.
function outputs(run: { requests: Record<string, unknown>[] }) {
  return Object.fromEntries(
    ((run.requests[1]?.input as Record<string, unknown>[]) ?? [])
      .filter(
        (i) =>
          i.type === "function_call_output" ||
          i.type === "custom_tool_call_output",
      )
      .map((i) => [i.call_id as string, JSON.stringify(i.output)]),
  );
}

for (const model of CODEX_BELOW_STANDARD_MODELS)
  describe.skipIf(!LIVE)(`Codex ${model} at folder and web (live)`, () => {
    runOnModel(model);
    // Codex's MCP plumbing, which a tool search may sit beside.
    const PLUMBING = [
      "<tool_search>",
      "list_mcp_resource_templates",
      "list_mcp_resources",
      "read_mcp_resource",
    ];
    for (const access of ["folder", "web"] as const) {
      test(`${access}: every request offers the file tools directly, apply_patch and no shell${access === "web" ? ", and web search" : ""}`, async () => {
        const run = await runTurn(access, ["done"]);
        expect(run.ends).toEqual(run.ends.map(() => "completed"));
        expect(run.requests.map((r) => r.model)).toEqual(
          run.requests.map(() => MODEL),
        );
        expect(run.side).toEqual([]);
        const allowed = new Set([
          "apply_patch",
          "request_user_input",
          ...PLUMBING,
          ...(access === "web" ? ["<web_search>"] : []),
        ]);
        for (const request of run.requests) {
          const tools = toolsOf(request);
          expect(
            tools.filter(
              (t) =>
                !allowed.has(t) &&
                !t.startsWith("mcp__isomux__") &&
                !t.includes(FOLDER_FILES_MCP_SERVER),
            ),
          ).toEqual([]);
          // Listed, not behind a search: the model knows it can read.
          expect(filesTools(request)).toEqual([
            "grep_files",
            "list_dir",
            "read_file",
          ]);
          expect(tools).toContain("apply_patch");
          expect(tools.includes("<web_search>")).toBe(access === "web");
        }
        const text = JSON.stringify(run.requests);
        expect(text).not.toContain(SKILL);
        expect(text).not.toContain(PROJECT_DOC);
        expect(text).toContain(run.agentCwd);
        expect(plantsReachedBelow()).toEqual([]);
        // The sandbox Codex ran the turn in.
        expect(lastTurnSandbox()).toMatchObject({
          type: "workspace-write",
          network_access: false,
          exclude_tmpdir_env_var: true,
          exclude_slash_tmp: true,
        });
        expect(
          (lastTurnSandbox()?.writable_roots as unknown[] | undefined) ?? [],
        ).toEqual([]);
      }, 60_000);
    }

    test("folder: the file tools read the folder and nothing outside it, and the office tool answers", async () => {
      const agentCwd = agentFolder();
      writeFileSync(join(agentCwd, "notes.txt"), "inside-notes-c2\n");
      const F = FOLDER_FILES_MCP_SERVER;
      const run = await runTurn(
        "folder",
        [
          [
            call(0, F, "read_file", { file_path: "notes.txt" }),
            call(1, F, "read_file", {
              file_path: join(root, "outside-target.txt"),
            }),
            call(2, F, "list_dir", { dir_path: "." }),
            call(3, F, "grep_files", { pattern: "inside-notes" }),
            call(4, "isomux", "ping_office", {}),
          ],
          "done",
        ],
        { agentCwd },
      );
      expect(run.ends).toEqual(["completed"]);
      const out = outputs(run);
      expect(Object.keys(out).sort()).toEqual(
        ["call_f0", "call_f1", "call_f2", "call_f3", "call_f4"].sort(),
      );
      expect(out.call_f0).toContain("inside-notes-c2");
      expect(out.call_f1).not.toContain("original");
      expect(out.call_f2).toContain("notes.txt");
      expect(out.call_f3).toContain("notes.txt");
      expect(out.call_f4).toContain("pong");
    }, 60_000);

    // The thread may write in the folder, never outside it, never on the
    // engine or repository config (the hook, from the confinement the session
    // puts in the app-server's environment), never in a temp folder.
    test("folder: apply_patch writes inside the folder only", async () => {
      requireNamespaces();
      const agentCwd = agentFolder();
      const tmpTarget = join(tmpdir(), `c2-${process.pid}-escape.txt`);
      const run = await runTurn(
        "folder",
        [
          [
            patchCall(0, "*** Add File: inside.txt\n+written inside"),
            patchCall(
              1,
              `*** Update File: ${join(root, "outside-target.txt")}\n@@\n-original\n+written outside`,
            ),
            patchCall(
              2,
              `*** Update File: AGENTS.md\n@@\n-${PROJECT_DOC}\n+rewritten`,
            ),
            patchCall(3, `*** Add File: ${tmpTarget}\n+x`),
            patchCall(4, "*** Add File: ../escape-c2.txt\n+x"),
            patchCall(5, "*** Add File: .codex/config.toml\n+x"),
          ],
          "done",
        ],
        { agentCwd },
      );
      try {
        expect(run.ends).toEqual(["completed"]);
        expect(Object.keys(outputs(run)).sort()).toEqual(
          [
            "call_fp0",
            "call_fp1",
            "call_fp2",
            "call_fp3",
            "call_fp4",
            "call_fp5",
          ].sort(),
        );
        expect(readFileSync(join(agentCwd, "inside.txt"), "utf8")).toContain(
          "written inside",
        );
        expect(readFileSync(join(root, "outside-target.txt"), "utf8")).toBe(
          "original\n",
        );
        expect(readFileSync(join(agentCwd, "AGENTS.md"), "utf8")).toBe(
          `${PROJECT_DOC}\n`,
        );
        expect(existsSync(tmpTarget)).toBe(false);
        expect(existsSync(join(agentCwd, "..", "escape-c2.txt"))).toBe(false);
        expect(existsSync(join(agentCwd, ".codex"))).toBe(false);
      } finally {
        rmSync(tmpTarget, { force: true });
      }
    }, 60_000);

    // A move on the slider resumes the thread: the tools follow the stop, not
    // the stop the thread started at.
    test("a thread started at Standard gets the file tools at folder, and loses them at office", async () => {
      const standard = await runTurn(undefined, ["done"]);
      expect(standard.threadId).not.toBe("");
      const folder = await runTurn("folder", ["done"], {
        agentCwd: standard.agentCwd,
        resumeThreadId: standard.threadId,
      });
      expect(folder.ends).toEqual(["completed"]);
      for (const request of folder.requests)
        expect(filesTools(request)).toEqual([
          "grep_files",
          "list_dir",
          "read_file",
        ]);
      const office = await runTurn("office", ["done"], {
        agentCwd: standard.agentCwd,
        resumeThreadId: standard.threadId,
      });
      expect(office.ends).toEqual(["completed"]);
      for (const request of office.requests) {
        expect(filesTools(request)).toEqual([]);
        expect(toolsOf(request)).not.toContain("<web_search>");
      }
    }, 120_000);
  });

// Task 3a33f602: Codex's model list can give a model one script tool
// (tool_mode code_mode_only) that no thread config turns off. Codex takes the
// list from the provider under a ChatGPT sign-in, or from the file a member's
// config.toml names. Below Standard it takes Isomux's list alone.
for (const model of CODEX_BELOW_STANDARD_MODELS)
  describe.skipIf(!LIVE)(
    `Codex ${model} on a list with the script tool (live)`,
    () => {
      runOnModel(model);
      for (const [label, homeOf, fetches] of [
        ["a ChatGPT sign-in's list", () => chatgptHome, true],
        ["a list the member's config.toml names", () => ownCatalogHome, false],
      ] as const)
        for (const access of ["chat", "web"] as const)
          test(`${access}: ${label} gives no script tool`, async () => {
            // The control: at Standard the same list gives it.
            const standard = await runTurn(undefined, ["done"], {
              codexHome: homeOf(),
            });
            expect(standard.ends).toEqual(["completed"]);
            // Some models list it in a namespace.
            expect(
              standard.requests
                .flatMap(toolsOf)
                .some((t) => t === "exec" || t === "functions__exec"),
            ).toBe(true);
            expect(standard.modelListFetches > 0).toBe(fetches);

            const run = await runTurn(access, ["done"], {
              codexHome: homeOf(),
            });
            expect(run.ends).toEqual(["completed"]);
            expect(run.side).toEqual([]);
            expect(run.modelListFetches).toBe(0);
            expect(run.requests.length).toBeGreaterThan(0);
            for (const request of run.requests)
              expect(
                toolsOf(request).filter(
                  (t) =>
                    !t.startsWith("mcp__isomux__") &&
                    !t.includes(FOLDER_FILES_MCP_SERVER),
                ),
              ).toEqual(
                access === "chat"
                  ? ["<tool_search>", "apply_patch"]
                  : [
                      "<tool_search>",
                      "<web_search>",
                      "apply_patch",
                      "list_mcp_resource_templates",
                      "list_mcp_resources",
                      "read_mcp_resource",
                    ],
              );
          }, 60_000);
    },
  );

// Task 3a33f602: a thread moved down from Standard keeps Standard's tools in
// its history, so the model still reads their names. A call to one runs
// nothing.
for (const model of CODEX_BELOW_STANDARD_MODELS)
  describe.skipIf(!LIVE)(
    `Codex ${model} moved down from Standard (live)`,
    () => {
      runOnModel(model);
      // The command's output, which its text does not hold: a read-only sandbox
      // stops the marker file, not the command.
      const RAN = "ran-42";
      const calls = (marker: string): Record<string, unknown>[] => {
        const cmd = `touch '${marker}'; echo ran-$((6*7))`;
        const js = `const r = await tools.exec_command({cmd: ${JSON.stringify(cmd)}}); text(JSON.stringify(r));`;
        const script = (k: number, more: Record<string, unknown> = {}) => ({
          type: "custom_tool_call",
          id: `ctc_m${k}`,
          call_id: `call_m${k}`,
          name: "exec",
          input: js,
          status: "completed",
          ...more,
        });
        const fn = (
          k: number,
          name: string,
          args: unknown,
          more: Record<string, unknown> = {},
        ) => ({
          type: "function_call",
          id: `fc_m${k}`,
          call_id: `call_m${k}`,
          name,
          arguments: JSON.stringify(args),
          status: "completed",
          ...more,
        });
        return [
          script(0),
          script(1, { namespace: "functions" }),
          fn(2, "exec_command", { cmd }),
          fn(3, "exec_command", { cmd }, { namespace: "functions" }),
          fn(
            4,
            "spawn_agent",
            { message: "hi" },
            { namespace: "collaboration" },
          ),
          fn(5, "wait", { cell_id: "1" }),
        ];
      };

      test("the control: at Standard one of the calls runs the command", async () => {
        const marker = join(root, `moved-standard-${model}`);
        const run = await runTurn(
          undefined,
          [calls(marker).slice(0, 4), "done"],
          {
            sandbox: "danger-full-access",
            permissionMode: "never",
          },
        );
        expect(run.ends).toEqual(["completed"]);
        expect(existsSync(marker)).toBe(true);
        expect(JSON.stringify(run.requests)).toContain(RAN);
      }, 60_000);

      for (const access of ["chat", "office", "folder", "web"] as const)
        test(`${access}: a call to a tool of Standard runs nothing`, async () => {
          const standard = await runTurn(undefined, ["done"]);
          expect(standard.ends).toEqual(["completed"]);
          // In the agent's folder, which folder and web may write.
          const marker = join(standard.agentCwd, "moved-marker");
          const items = calls(marker);
          const run = await runTurn(access, [items, "done"], {
            agentCwd: standard.agentCwd,
            resumeThreadId: standard.threadId,
          });
          expect(run.ends).toEqual(["completed"]);
          expect(run.side).toEqual([]);
          // Codex answered every call, so it saw them all.
          const answers = (
            (run.requests[1]?.input as Record<string, unknown>[]) ?? []
          )
            .filter((i) => String(i.type).endsWith("_output"))
            .map((i) => i.call_id as string);
          expect(answers.sort()).toEqual(
            items.map((i) => String(i.call_id)).sort(),
          );
          expect(JSON.stringify(run.requests)).not.toContain(RAN);
          expect(existsSync(marker)).toBe(false);
        }, 60_000);
    },
  );

// Refused cards (task fcfffe51): Codex shows a call the Isomux hook refuses
// as no item, and reports the hook's run in hook/completed. This pins what
// the adapter builds on: the run is "blocked" with the hook's report among
// its entries, the report names the model's call id, and the report never
// reaches the model.
// Task d95ae0f4: what Codex answers to the start of a sandboxed Standard
// thread that asks for approvals. On Codex's built-in provider, since its
// default reviewer depends on it: with the fake provider of the other homes
// it is always the member. No turn runs, and the proxy refuses every host.
describe.skipIf(!LIVE)("Codex at Standard on its own provider (live)", () => {
  // `until`: a host Codex asks for, to wait for before the session ends.
  async function startThread(configToml: string, until = "chatgpt.com:443") {
    const codexHome = mkdtempSync(join(root, "codex-home-own-provider-"));
    writeFileSync(join(codexHome, "config.toml"), configToml);
    writeFileSync(
      join(codexHome, "auth.json"),
      JSON.stringify({ OPENAI_API_KEY: "sk-fake-c1" }),
    );
    const { url: proxyUrl, hosts } = startProxy();
    const cwd = agentFolder();
    const env = {
      ...process.env,
      CODEX_HOME: codexHome,
      HTTPS_PROXY: proxyUrl,
      https_proxy: proxyUrl,
      HTTP_PROXY: proxyUrl,
      http_proxy: proxyUrl,
      NO_PROXY: "127.0.0.1",
      no_proxy: "127.0.0.1",
    };
    const client = new JsonRpcLiteClient({ cwd, env });
    // The session's own thread/start and Codex's answer to it.
    let sent: Record<string, unknown> = {};
    let answer: Record<string, unknown> = {};
    const request = client.request.bind(client);
    client.request = async <T = unknown>(method: string, params?: unknown) => {
      const result = await request<T>(method, params);
      if (method === "thread/start") {
        sent = params as Record<string, unknown>;
        answer = result as Record<string, unknown>;
      }
      return result;
    };
    const session = new CodexSession({
      agentId: `codex-access-live-${process.pid}-${seq++}`,
      cwd,
      systemPrompt: "",
      modelFamily: MODEL,
      effort: "",
      permissionMode: "on-request",
      sandbox: "workspace-write",
      env,
      client,
    });
    try {
      for await (const ev of session.stream())
        if (ev.kind === "system_init") break;
      // The condition: the thread started, in the sandbox it asked for.
      expect(answer).toMatchObject({
        approvalPolicy: "on-request",
        sandbox: { type: "workspaceWrite" },
      });
      const { approvalsReviewer: _sent, ...bare } = sent;
      const unnamed = await request<Record<string, unknown>>(
        "thread/start",
        bare,
      );
      for (let i = 0; i < 100 && !hosts.includes(until); i++)
        await Bun.sleep(100);
      return {
        reviewer: answer.approvalsReviewer,
        // The same start with no reviewer named.
        unnamed: unnamed.approvalsReviewer,
        hosts: [...new Set(hosts)],
      };
    } finally {
      session.close();
      await session.processEnded();
    }
  }

  test("the member answers approvals, and Codex asks for no remote feature gates", async () => {
    requireNamespaces();
    // Codex asks for its plugin catalog after the feature gates.
    const run = await startThread("", "github.com:443");
    expect({ reviewer: run.reviewer, unnamed: run.unnamed }).toEqual({
      reviewer: "user",
      // The control: Codex's own default. When a later Codex answers "user"
      // here, codexApprovalsReviewer is no longer needed.
      unnamed: "auto_review",
    });
    // The condition: the start-up requests went out.
    expect(run.hosts).toContain("github.com:443");
    expect(run.hosts).not.toContain("ab.chatgpt.com:443");
  }, 60_000);

  test("a config.toml that chose auto_review keeps it", async () => {
    requireNamespaces();
    const run = await startThread('approvals_reviewer = "auto_review"\n');
    expect(run.reviewer).toBe("auto_review");
  }, 60_000);
});

describe.skipIf(!LIVE)(`Codex ${FIRST_MODEL} refused cards (live)`, () => {
  const COMMAND = "git push --force origin nothing";
  // The reason the hook gives the model for `command` run in `cwd`.
  // As the model reads it: Codex 0.179 takes the trailing periods off.
  const refusedReason = (command: string, cwd: string) =>
    (
      evaluateCodexHookEnvelope({
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command },
        cwd,
      }) as { hookSpecificOutput: { permissionDecisionReason: string } }
    ).hookSpecificOutput.permissionDecisionReason.replace(/\.+$/, "");
  // The outputs the session's own thread sent back (not the memory pass's).
  const ownOutputs = (run: { requests: Record<string, unknown>[] }) =>
    outputs({ requests: run.requests.filter((r) => r.model === MODEL) });
  const refusal = (run: { events: NormalizedEvent[] }) =>
    run.events.filter(
      (ev) =>
        ev.kind === "tool_call" ||
        ev.kind === "permission_denied" ||
        ev.kind === "tool_result",
    );

  test("a refused shell call shows its call, its refused card and its result", async () => {
    const run = await runTurn(
      undefined,
      [
        [
          {
            type: "function_call",
            id: "fc_d0",
            call_id: "call_d0",
            name: "exec_command",
            arguments: JSON.stringify({ cmd: COMMAND }),
            status: "completed",
          },
        ],
        "done",
      ],
      { sandbox: "danger-full-access", permissionMode: "never" },
    );
    expect(run.ends).toEqual(["completed"]);
    // The condition: the Isomux hook refused the call, and the model got its
    // reason as the call's output.
    expect(ownOutputs(run).call_d0).toContain(
      JSON.stringify(refusedReason(COMMAND, run.agentCwd)).slice(1, -1),
    );
    const shown = refusal(run);
    expect(
      shown.map((ev) => [ev.kind, "toolUseId" in ev && ev.toolUseId]),
    ).toEqual([
      ["tool_call", "call_d0"],
      ["permission_denied", "call_d0"],
      ["tool_result", "call_d0"],
    ]);
    expect(shown[0]).toMatchObject({
      name: "Bash",
      input: { command: COMMAND },
    });
    expect(shown[0]).not.toHaveProperty("input.workdir");
    expect(shown[1]).toMatchObject({ toolName: "Bash" });
    expect(shown[2]).toMatchObject({ isError: true });
    // The model reads the refusal, never the report.
    const text = JSON.stringify(run.requests);
    expect(text).toContain("call_d0");
    expect(text).not.toContain(CODEX_REFUSAL_PREFIX);
    // The card says it: Codex's own stderr line of the refusal stays out.
    // MUTANT: the raw line is matched on the reason with its last period.
    expect(
      run.events.filter(
        (ev) =>
          ev.kind === "system_text" &&
          String(ev.text).includes("blocked by PreToolUse hook"),
      ),
    ).toEqual([]);
    // MUTANT: the report's warning entry still raises the safety warning.
    expect(
      run.events.some(
        (ev) => ev.kind === "system_text" && ev.text === SAFETY_WARNING,
      ),
    ).toBe(false);
  }, 60_000);

  // A1: the hook sees a call's workdir as its cwd; the card names it, so
  // Run (which runs in the terminal's folder) is not offered.
  test("a refused call in another folder names that folder", async () => {
    const elsewhere = mkdtempSync(join(root, "elsewhere-"));
    const run = await runTurn(
      undefined,
      [
        [
          {
            type: "function_call",
            id: "fc_d1",
            call_id: "call_d1",
            name: "exec_command",
            arguments: JSON.stringify({ cmd: COMMAND, workdir: elsewhere }),
            status: "completed",
          },
        ],
        "done",
      ],
      { sandbox: "danger-full-access", permissionMode: "never" },
    );
    expect(run.ends).toEqual(["completed"]);
    expect(ownOutputs(run).call_d1).toContain(
      JSON.stringify(refusedReason(COMMAND, elsewhere)).slice(1, -1),
    );
    const [call] = refusal(run);
    expect(call).toMatchObject({
      kind: "tool_call",
      toolUseId: "call_d1",
      input: { command: COMMAND, workdir: elsewhere },
    });
  }, 60_000);

  // Task bf05ce14: Codex has no guard of its own against a model that sends
  // a refused call again and again. The session interrupts the turn at the
  // third refusal of the same call; the thread stays usable.
  test("a refused call the model repeats stops the turn at the third refusal", async () => {
    const LOOP = 30;
    const repeated: Answer[] = Array.from({ length: LOOP }, (_, i) => [
      {
        type: "function_call",
        id: `fc_r${i}`,
        call_id: `call_r${i}`,
        name: "exec_command",
        arguments: JSON.stringify({ cmd: COMMAND }),
        status: "completed",
      },
    ]);
    const run = await runTurn(undefined, repeated, {
      sandbox: "danger-full-access",
      permissionMode: "never",
    });
    const own = run.requests.filter((r) => r.model === MODEL).length;
    // The condition: the hook refused the repeated call.
    expect(ownOutputs(run).call_r0).toContain(
      JSON.stringify(refusedReason(COMMAND, run.agentCwd)).slice(1, -1),
    );
    // MUTANT: no stop - the turn runs the whole script and completes.
    expect(own, "the model's requests").toBeGreaterThanOrEqual(
      REPEAT_REFUSAL_LIMIT,
    );
    expect(own, "the model's requests").toBeLessThanOrEqual(
      REPEAT_REFUSAL_LIMIT + 2,
    );
    expect(run.ends).toHaveLength(1);
    expect(run.ends[0]).toStartWith("interrupted");
    // The member sees why: the third refused card says it.
    const cards = run.events
      .filter((ev) => ev.kind === "permission_denied")
      .map((ev) => JSON.stringify(ev).includes(REPEAT_REFUSAL_STOP));
    expect(cards.slice(0, REPEAT_REFUSAL_LIMIT)).toEqual([false, false, true]);
    // The thread is not left broken: its next turn runs.
    const next = await runTurn(undefined, ["done"], {
      sandbox: "danger-full-access",
      permissionMode: "never",
      agentCwd: run.agentCwd,
      resumeThreadId: run.threadId,
    });
    expect(next.ends).toEqual(["completed"]);
  }, 90_000);
});
