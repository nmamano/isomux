// The office MCP server's tool schemas as a model provider sees them (task
// 12004b3d, after PR #101). Some providers behind OpenCode refuse a whole
// request when one tool schema holds oneOf, anyOf, allOf, propertyNames, const
// or an empty {} schema. /mcp lists a simpler schema, but each call is still
// checked against the full zod schema before it reaches a route.

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startTestServer, type TestServer } from "./harness.ts";
import { getUserByName } from "../users.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import type { ApiTokenCreateRes } from "../../shared/contract-shapes.ts";
import type { AgentInfo, TaskItem } from "../../shared/types.ts";

// One office for the file: the cases share an agent below Standard, and
// the office's start would take most of a case's time budget.
let server: TestServer | null = null;
const clients: Client[] = [];
const folders: string[] = [];
let o: Office;
let agent: AgentInfo;
beforeAll(async () => {
  o = await office();
  agent = await lowAgent(o);
});
afterAll(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  await server?.stop();
  server = null;
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true });
});

type S = Record<string, unknown>;

interface Office {
  srv: TestServer;
  session: string;
  username: string;
  userId: string;
  room: string;
  dana: string;
}

async function office(): Promise<Office> {
  const srv = await startTestServer();
  server = srv;
  const owner = await srv.seedOwner("Morgan");
  const dana = await srv.seedMember("Dana");
  return {
    srv,
    session: owner.rawSessionId,
    username: owner.username,
    userId: getUserByName(owner.username)!.id,
    room: srv.agentManager.getRooms()[0].id,
    dana: dana.username,
  };
}

async function asMember(
  o: Office,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  const res = await o.srv.http(path, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    rawSessionId: o.session,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

// An agent below Standard: /mcp is its way into the office.
async function lowAgent(o: Office): Promise<AgentInfo> {
  const folder = mkdtempSync(join(tmpdir(), "mcp-provider-schema-"));
  folders.push(folder);
  const agent = await o.srv.agentManager.spawn(
    "Triage",
    folder,
    "default",
    undefined,
    undefined,
    o.room,
    undefined,
    undefined,
    undefined,
    o.username,
    "claude",
    undefined,
    o.userId,
  );
  if (!agent) throw new Error("spawn failed");
  const lowered = await asMember(o, "PUT", `/api/agents/${agent.id}/access`, {
    access: "office",
  });
  expect(lowered.status).toBe(200);
  return agent;
}

async function connect(o: Office, token: string): Promise<Client> {
  const client = new Client({ name: "provider-schema-test", version: "0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${o.srv.baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  clients.push(client);
  return client;
}

async function agentClient(o: Office, agent: AgentInfo): Promise<Client> {
  const token = getAgentTokenRaw(agent.id);
  if (!token) throw new Error("no agent token");
  return connect(o, token);
}

interface ToolResult {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: unknown;
}

const textOf = (result: ToolResult) =>
  (result.content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text ?? "")
    .join("\n");

async function call(
  client: Client,
  name: string,
  args: S,
): Promise<ToolResult> {
  return (await client.callTool({ name, arguments: args })) as ToolResult;
}

function okJson<T>(result: ToolResult): T {
  expect({ isError: !!result.isError, text: textOf(result) }).toMatchObject({
    isError: false,
  });
  if (result.structuredContent !== undefined)
    return result.structuredContent as T;
  return JSON.parse(textOf(result)) as T;
}

const BANNED = ["oneOf", "anyOf", "allOf", "propertyNames", "const"];

// Every schema position in `node` (properties, items, additionalProperties,
// the combinators, not), with each banned keyword or empty schema it holds.
function offences(node: unknown, at: string, out: string[]): string[] {
  if (typeof node !== "object" || node === null || Array.isArray(node))
    return out;
  const schema = node as S;
  if (Object.keys(schema).length === 0) out.push(`${at}: {}`);
  for (const key of BANNED) if (key in schema) out.push(`${at}: ${key}`);
  const props = schema.properties as Record<string, unknown> | undefined;
  for (const [name, sub] of Object.entries(props ?? {}))
    offences(sub, `${at}.${name}`, out);
  for (const key of ["items", "additionalProperties", "not", "propertyNames"])
    offences(schema[key], `${at}[${key}]`, out);
  for (const key of ["oneOf", "anyOf", "allOf"])
    for (const [i, sub] of ((schema[key] as unknown[]) ?? []).entries())
      offences(sub, `${at}[${key}][${i}]`, out);
  return out;
}

// Protocol values: the step kinds an agent may send in open_ask.
const STEP_KINDS = [
  "agent-access",
  "api-token",
  "api-token-revoke",
  "app-public",
  "backup-settings",
  "browser-access",
  "company-access",
  "company-account-mark",
  "company-account-remove",
  "company-accounts-only",
  "company-sign-in",
  "discord-route",
  "email-sign-in",
  "instructions-line",
  "mail-remove",
  "mail-settings",
  "member-avatar",
  "member-email",
  "member-os-user",
  "member-pack",
  "member-preferences",
  "member-purge",
  "member-remove",
  "member-restore",
  "member-role",
  "member-room",
  "member-sessions",
  "member-view",
  "messaging-disconnect",
  "messaging-route",
  "messaging-route-delete",
  "office-access",
  "office-settings",
  "office-update",
  "provider-remove",
  "push-device-off",
  "room-order",
  "secret-delete",
  "session-revoke",
  "sign-in-link",
  "sign-in-link-extend",
  "sign-in-links-revoke",
  "storage-compress",
  "storage-prune",
  "storage-retention",
  "telegram-route",
  "whatsapp-route",
];

describe("/mcp tool schemas for a narrow provider grammar", () => {
  it("lists no oneOf, anyOf, allOf, propertyNames, const or {} in any tool, and open_ask's step still names every kind and field", async () => {
    const minted = await asMember(o, "POST", "/api/me/api-tokens", {
      name: "Claude",
      expiresInDays: 30,
    });
    expect(minted.status).toBe(201);
    const byName = new Map<string, S>();
    for (const client of [
      await agentClient(o, agent),
      await connect(o, (minted.body as ApiTokenCreateRes).token),
    ])
      for (const t of (await client.listTools()).tools)
        byName.set(t.name, t.inputSchema as S);
    // The enabling condition: the tools with today's combinators are listed.
    for (const name of ["open_ask", "edit_ask", "update_task"])
      expect({ name, listed: byName.has(name) }).toEqual({
        name,
        listed: true,
      });

    const found: string[] = [];
    for (const [name, schema] of byName) offences(schema, name, found);
    expect(found).toEqual([]);

    const step = (byName.get("open_ask")!.properties as Record<string, S>).step;
    const fields = step.properties as Record<string, S>;
    expect(step.type).toBe("object");
    expect([...(fields.kind.enum as string[])].sort()).toEqual(STEP_KINDS);
    expect(step.required).toEqual(["kind"]);
    // A field that two kinds share with different values takes both.
    expect(fields.scope.enum).toEqual(
      expect.arrayContaining([
        "agent",
        "room",
        "member",
        "channel",
        "category",
        "server",
      ]),
    );
    // A field of one kind only is listed too.
    for (const field of [
      "username",
      "role",
      "avatarColor",
      "placeName",
      "readOnly",
      "allRooms",
    ])
      expect({ field, listed: field in fields }).toEqual({
        field,
        listed: true,
      });
    expect(
      (byName.get("edit_ask")!.properties as Record<string, S>).step,
    ).toEqual(step);
    // A nullable stays nullable.
    const priority = (
      byName.get("update_task")!.properties as Record<string, S>
    ).priority;
    expect(priority.type).toEqual(expect.arrayContaining(["null"]));
    expect(priority.enum).toEqual(expect.arrayContaining(["P0", "P4", null]));
  });

  it("refuses each call the zod schema refuses before it reaches a route, and the valid calls beside them go through", async () => {
    const client = await agentClient(o, agent);
    const asks = async () =>
      (await asMember(o, "GET", "/api/asks")).body as Array<{
        id: string;
        priority?: string;
        step?: S;
      }>;

    // Valid calls: they reach the route and open or change what they name.
    const role = okJson<{ id: string }>(
      await call(client, "open_ask", {
        prompt: "Make Dana an owner?",
        priority: "P2",
        step: { kind: "member-role", username: o.dana, role: "owner" },
      }),
    );
    okJson(
      await call(client, "open_ask", {
        prompt: "Add this rule?",
        step: { kind: "instructions-line", scope: "agent", line: "Be brief." },
      }),
    );
    okJson(await call(client, "edit_ask", { askId: role.id, priority: null }));
    const opened = await asks();
    expect(opened.map((a) => a.step?.kind).sort()).toEqual([
      "instructions-line",
      "member-role",
    ]);
    expect(opened.find((a) => a.id === role.id)?.priority).toBeUndefined();
    const task = okJson<TaskItem>(
      await call(client, "create_task", { title: "Triage", priority: "P2" }),
    );
    const cleared = okJson<TaskItem>(
      await call(client, "update_task", {
        id: task.id,
        version: task.version,
        priority: null,
      }),
    );
    expect(cleared.priority ?? null).toBeNull();

    // Each of these the flattened schema shows as possible; zod refuses it.
    const refused: Array<[string, S]> = [
      [
        "open_ask",
        {
          prompt: "Role?",
          step: { kind: "member-role", username: o.dana, role: "admin" },
        },
      ],
      ["open_ask", { prompt: "Kind?", step: { kind: "nope" } }],
      // channel is a discord-route scope, not an instructions-line one.
      [
        "open_ask",
        {
          prompt: "Rule?",
          step: { kind: "instructions-line", scope: "channel", line: "x" },
        },
      ],
      [
        "open_ask",
        {
          prompt: "Email?",
          step: { kind: "member-email", username: o.dana, email: "" },
        },
      ],
      [
        "edit_ask",
        {
          askId: role.id,
          step: { kind: "member-role", username: o.dana, role: "admin" },
        },
      ],
      ["edit_ask", { askId: role.id, priority: "P9" }],
      [
        "update_task",
        { id: task.id, version: cleared.version, priority: "P9" },
      ],
    ];
    const asksBefore = await asks();
    for (const [tool, args] of refused) {
      const result = await call(client, tool, args);
      // The SDK's input check answers, not a route.
      expect({
        tool,
        args,
        isError: !!result.isError,
        byInputCheck: /input validation error/i.test(textOf(result)),
      }).toEqual({ tool, args, isError: true, byInputCheck: true });
    }
    expect(await asks()).toEqual(asksBefore);
    const now = (await asMember(o, "GET", `/api/tasks/${task.id}`))
      .body as TaskItem;
    expect(now.version).toBe(cleared.version);
  });
});
