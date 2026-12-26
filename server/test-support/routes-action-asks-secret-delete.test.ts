// The secret-delete step (task 07fddc2a): an agent asks a member to delete
// one secret, the office's or the one of the agent's manager. Apply runs the
// route of the Integrations page as the member, and the ask closes when that
// secret is gone, by the card or by hand. The list of the secrets says what
// uses each one, for the card.

import { afterAll, afterEach, describe, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { resetStateRoot } from "./temp-state.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { getUserByName } from "../users.ts";
import { officeAuditStore } from "../audit-store.ts";
import { STATE_ROOT } from "../config.ts";
import type { AgentInfo, AskEntry } from "../../shared/types.ts";
import type { SecretWire } from "../../shared/contract-shapes.ts";

const NAME = "LINEAR_TOKEN";
const VALUE = "fake-secret-value-0000-secret-delete";
const MCP_HOST = "mcp.linear.example";

let server: TestServer | null = null;
const folders: string[] = [];
const clients: Client[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  await server?.stop();
  server = null;
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true });
});
afterAll(() => resetStateRoot(STATE_ROOT));

interface Res {
  status: number;
  body: unknown;
  text: string;
}

async function call(
  method: string,
  path: string,
  auth: { rawSessionId?: string; bearer?: string },
  body?: unknown,
): Promise<Res> {
  const response = await server!.http(path, {
    method,
    headers: {
      ...(auth.bearer ? { Authorization: `Bearer ${auth.bearer}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    rawSessionId: auth.rawSessionId,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    // A 204 has no body.
  }
  return { status: response.status, body: parsed, text };
}

const outcome = (res: Res) => ({
  status: res.status,
  code: (res.body as { error?: { code?: string } } | null)?.error?.code,
});
const refused = (status: number, code: string) => ({ status, code });

interface Person {
  name: string;
  id: string;
  auth: { rawSessionId: string };
  secrets: string;
}

// Morgan owns the office; Casey is a member of its first room. Each manages
// one agent there.
async function office() {
  const srv = await startTestServer({
    // A room linked to GitHub must not reach the network from here.
    startServer: {
      githubSyncFetch: async () => new Response("{}", { status: 503 }),
    },
  });
  server = srv;
  const person = (p: { username: string; rawSessionId: string }): Person => ({
    name: p.username,
    id: getUserByName(p.username)!.id,
    auth: { rawSessionId: p.rawSessionId },
    secrets: `/api/users/${p.username}/secrets`,
  });
  const morgan = person(await srv.seedOwner("Morgan"));
  const casey = person(await srv.seedMember("Casey"));
  const room = srv.agentManager.getRooms()[0].id;
  const access = await call(
    "PUT",
    `/api/users/${casey.name}/access`,
    morgan.auth,
    { allowedRooms: [room] },
  );
  expect(access.status).toBe(200);
  const spawn = async (name: string, manager: Person): Promise<AgentInfo> => {
    const cwd = mkdtempSync(join(tmpdir(), "secret-delete-"));
    folders.push(cwd);
    const agent = await srv.agentManager.spawn(
      name,
      cwd,
      "default",
      undefined,
      undefined,
      room,
      undefined,
      undefined,
      undefined,
      manager.name,
      "claude",
      undefined,
      manager.id,
    );
    if (!agent) throw new Error(`spawn failed: ${name}`);
    return agent;
  };
  return {
    srv,
    room,
    morgan,
    casey,
    morgansAgent: await spawn("Triage", morgan),
    caseysAgent: await spawn("Helper", casey),
  };
}

const OFFICE = "/api/office/secrets";

// Saves a secret as the page does, and returns its row.
async function save(base: string, by: Person, name = NAME) {
  const res = await call("POST", base, by.auth, {
    name,
    value: VALUE,
    hosts: [MCP_HOST],
    form: { kind: "authorization" },
  });
  expect(res.status).toBe(201);
  return (res.body as { secret: SecretWire }).secret;
}

async function rows(base: string, by: Person): Promise<SecretWire[]> {
  const res = await call("GET", base, by.auth);
  expect(res.status).toBe(200);
  return (res.body as { secrets: SecretWire[] }).secrets;
}
const names = async (base: string, by: Person) =>
  (await rows(base, by)).map((s) => s.name);

const secretStep = (over: Record<string, unknown> = {}) => ({
  kind: "secret-delete",
  name: NAME,
  ...over,
});

const ask = (agent: AgentInfo, step: unknown, member?: Person) =>
  call(
    "POST",
    `/api/agents/${agent.id}/asks`,
    { bearer: getAgentTokenRaw(agent.id)! },
    {
      text: "Please delete this secret.",
      step,
      ...(member ? { member: member.name } : {}),
    },
  );

async function opened(agent: AgentInfo, step: unknown, member?: Person) {
  const res = await ask(agent, step, member);
  expect(outcome(res)).toEqual({ status: 201, code: undefined });
  return res.body as AskEntry;
}

const apply = (askId: string, by: Person) =>
  call("POST", `/api/asks/${askId}/action`, by.auth);

async function askStatus(agent: AgentInfo, askId: string) {
  const res = await call("GET", `/api/agents/${agent.id}/asks/${askId}`, {
    bearer: getAgentTokenRaw(agent.id)!,
  });
  expect(res.status).toBe(200);
  return (
    (res.body as { closed?: { outcome: string } }).closed?.outcome ?? "open"
  );
}

async function closesAsDone(agent: AgentInfo, askId: string) {
  const deadline = Date.now() + 3000;
  while ((await askStatus(agent, askId)) !== "done") {
    if (Date.now() > deadline) throw new Error("the ask did not close as done");
    await Bun.sleep(10);
  }
}

const secretsFile = (person: Person) =>
  join(STATE_ROOT, "secrets", "users", `${person.id}.json`);

describe("a secret-delete ask at create", () => {
  it("opens on the manager's secret for the manager and for an office owner, and on an office secret for an owner; the step names the secret by its createdAt and nothing is deleted", async () => {
    const o = await office();
    const personal = await save(o.casey.secrets, o.casey);
    const shared = await save(OFFICE, o.morgan);

    const caseys = {
      kind: "secret-delete",
      name: NAME,
      scope: "personal",
      ownerUserId: o.casey.id,
      secretCreatedAt: personal.createdAt,
    };
    expect(
      (await opened(o.caseysAgent, secretStep())).step as unknown,
    ).toStrictEqual(caseys);
    expect(
      (await opened(o.caseysAgent, secretStep({ scope: "personal" }), o.morgan))
        .step as unknown,
    ).toStrictEqual(caseys);
    expect(
      (await opened(o.caseysAgent, secretStep({ scope: "office" }), o.morgan))
        .step as unknown,
    ).toStrictEqual({
      kind: "secret-delete",
      name: NAME,
      scope: "office",
      secretCreatedAt: shared.createdAt,
    });

    expect(await names(o.casey.secrets, o.casey)).toEqual([NAME]);
    expect(await names(OFFICE, o.morgan)).toEqual([NAME]);
  });

  it("refuses a member who may not delete the secret with the same answer whether it exists or not", async () => {
    const o = await office();
    await save(o.morgan.secrets, o.morgan);
    await save(OFFICE, o.morgan);
    await save(o.casey.secrets, o.casey);
    const denied = refused(403, "member_not_allowed");
    const probe = async (
      agent: AgentInfo,
      member: Person,
      over: Record<string, unknown> = {},
    ) => {
      const answers: string[] = [];
      for (const name of [NAME, "NO_SUCH_TOKEN"]) {
        const res = await ask(agent, secretStep({ ...over, name }), member);
        expect(outcome(res)).toEqual(denied);
        answers.push(res.text);
      }
      expect(answers[0]).toBe(answers[1]);
    };
    // Another member's secret, and an office secret.
    await probe(o.morgansAgent, o.casey);
    await probe(o.caseysAgent, o.casey, { scope: "office" });

    // The member's own secret, once their pack has no environment area: the
    // page refuses them too. The pack keeps the asks, which their agent needs
    // to open one.
    const packed = await call(
      "PUT",
      `/api/users/${o.casey.name}/access`,
      o.morgan.auth,
      {
        allowedRooms: [o.room],
        pack: { areas: { asks: "write" }, agentCeiling: "web" },
      },
    );
    expect(packed.status).toBe(200);
    expect(
      (await call("DELETE", `${o.casey.secrets}/NO_SUCH_TOKEN`, o.casey.auth))
        .status,
    ).toBe(403);
    await probe(o.caseysAgent, o.casey);
  });

  it("answers 422 unknown_secret for a name the scope does not have, also when the other scope has it", async () => {
    const o = await office();
    await save(OFFICE, o.morgan);
    const unknown = refused(422, "unknown_secret");
    expect(outcome(await ask(o.morgansAgent, secretStep()))).toEqual(unknown);
    expect(
      outcome(
        await ask(
          o.morgansAgent,
          secretStep({ scope: "office", name: "NO_SUCH_TOKEN" }),
        ),
      ),
    ).toEqual(unknown);
  });

  it("refuses a bad name, a bad scope and another member's name (400), and does not repeat a name that can be a pasted value", async () => {
    const o = await office();
    await save(o.morgan.secrets, o.morgan);
    const pasted = "pasted-value-in-the-wrong-field";
    for (const over of [
      { name: pasted },
      { name: "" },
      { name: 7 },
      { name: undefined },
      { scope: "room" },
      { username: o.casey.name },
      { secretCreatedAt: 1 },
    ]) {
      const res = await ask(o.morgansAgent, secretStep(over));
      expect({ over, ...outcome(res) }).toEqual({
        over,
        ...refused(400, "invalid_request"),
      });
      expect(res.text).not.toContain(pasted);
    }
    // Each refusal was about the one field: the step without it opens.
    await opened(o.morgansAgent, secretStep());
  });

  it("over /mcp, open_ask takes the step, and refuses one that names a member in place of opening an ask on the manager's secret", async () => {
    const o = await office();
    const secret = await save(o.morgan.secrets, o.morgan);
    // The access level whose agents work through /mcp.
    expect(
      (
        await call(
          "PUT",
          `/api/agents/${o.morgansAgent.id}/access`,
          o.morgan.auth,
          { access: "office" },
        )
      ).status,
    ).toBe(200);
    const client = new Client({ name: "secret-delete-test", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${o.srv.baseUrl}/mcp`), {
        requestInit: {
          headers: {
            Authorization: `Bearer ${getAgentTokenRaw(o.morgansAgent.id)}`,
          },
        },
      }),
    );
    clients.push(client);
    const open = async (step: Record<string, unknown>) => {
      const result = (await client
        .callTool({
          name: "open_ask",
          arguments: { prompt: "Please delete this secret.", step },
        })
        .catch(() => ({ isError: true }))) as {
        isError?: boolean;
        content?: Array<{ text?: string }>;
      };
      return result.isError
        ? null
        : (JSON.parse(result.content![0].text!) as AskEntry);
    };
    expect(await open(secretStep({ username: o.casey.name }))).toBe(null);
    const list = await call("GET", `/api/agents/${o.morgansAgent.id}/asks`, {
      bearer: getAgentTokenRaw(o.morgansAgent.id)!,
    });
    expect(list.status).toBe(200);
    expect(list.text).not.toContain("secret-delete");
    expect((await open(secretStep()))?.step as unknown).toEqual({
      kind: "secret-delete",
      name: NAME,
      scope: "personal",
      ownerUserId: o.morgan.id,
      secretCreatedAt: secret.createdAt,
    });
  });
});

describe("a secret-delete ask run from the card", () => {
  it("deletes that one secret through the page's route as the member; the ask closes, the agent hears one line, one audit row names the ask, and no answer or row holds the value", async () => {
    const o = await office();
    for (const [base, by] of [
      [o.casey.secrets, o.casey],
      [OFFICE, o.morgan],
    ] as const) {
      await save(base, by);
      await save(base, by, "OTHER_TOKEN");
    }
    const lines = () =>
      o.srv.agentManager
        .getAgentLogs(o.caseysAgent.id)
        .filter((e) =>
          JSON.stringify(e).includes("systemEntries.stepAsk.secretDeleted"),
        );
    const rowsOf = (operation: string, askId: string) =>
      officeAuditStore()
        .list({ operation, limit: 1000 })
        .items.filter((r) => r.targets.includes(askId))
        .map((r) => [r.actor.kind, r.actor.id, r.targets.includes(NAME)]);

    const own = await opened(o.caseysAgent, secretStep());
    const ran = await apply(own.id, o.casey);
    expect(ran.status).toBe(204);
    await closesAsDone(o.caseysAgent, own.id);
    expect(lines()).toHaveLength(1);
    expect(rowsOf("secrets.delete", own.id)).toEqual([
      ["member", o.casey.id, true],
    ]);
    // The office's secret of the same name stays.
    expect(await names(o.casey.secrets, o.casey)).toEqual(["OTHER_TOKEN"]);
    expect(await names(OFFICE, o.morgan)).toEqual([NAME, "OTHER_TOKEN"]);

    const shared = await opened(
      o.caseysAgent,
      secretStep({ scope: "office" }),
      o.morgan,
    );
    expect((await apply(shared.id, o.morgan)).status).toBe(204);
    await closesAsDone(o.caseysAgent, shared.id);
    expect(lines()).toHaveLength(2);
    expect(rowsOf("officeSecrets.delete", shared.id)).toEqual([
      ["member", o.morgan.id, true],
    ]);
    expect(await names(OFFICE, o.morgan)).toEqual(["OTHER_TOKEN"]);

    const seen = [
      JSON.stringify([own, shared]),
      JSON.stringify(o.srv.agentManager.getAgentLogs(o.caseysAgent.id)),
      JSON.stringify(o.srv.fakeBackend.sessions.map((s) => s.sent)),
      JSON.stringify(officeAuditStore().list({ limit: 1000 }).items),
    ].join("\n");
    expect(seen).toContain(own.id);
    expect(seen).not.toContain(VALUE);
  });

  it("an owner's Apply deletes the manager's secret, not the owner's own of the same name", async () => {
    const o = await office();
    await save(o.casey.secrets, o.casey);
    await save(o.morgan.secrets, o.morgan);
    const entry = await opened(o.caseysAgent, secretStep(), o.morgan);
    expect((await apply(entry.id, o.morgan)).status).toBe(204);
    await closesAsDone(o.caseysAgent, entry.id);
    expect(await names(o.casey.secrets, o.casey)).toEqual([]);
    expect(await names(o.morgan.secrets, o.morgan)).toEqual([NAME]);
  });

  it("a new value or a new note is the same secret: the ask stays open and Apply deletes it", async () => {
    const o = await office();
    await save(o.casey.secrets, o.casey);
    const entry = await opened(o.caseysAgent, secretStep());
    // Past the millisecond of the save, so a compare of the wrong stamp shows.
    await Bun.sleep(5);
    const path = `${o.casey.secrets}/${NAME}`;
    expect(
      (
        await call("PUT", `${path}/value`, o.casey.auth, {
          value: `${VALUE}-2`,
        })
      ).status,
    ).toBe(200);
    expect(
      (await call("PATCH", path, o.casey.auth, { note: "for Linear" })).status,
    ).toBe(200);
    expect(await askStatus(o.caseysAgent, entry.id)).toBe("open");
    expect((await apply(entry.id, o.casey)).status).toBe(204);
    await closesAsDone(o.caseysAgent, entry.id);
    expect(await names(o.casey.secrets, o.casey)).toEqual([]);
  });

  it("a secret made again under the name is not deleted: 422 unknown_secret, and the ask closes at the next change", async () => {
    const o = await office();
    await save(o.casey.secrets, o.casey);
    const entry = await opened(o.caseysAgent, secretStep());
    // As a delete and a save that no hook saw, for example while the office
    // was down.
    const file = secretsFile(o.casey);
    const stored = JSON.parse(readFileSync(file, "utf8")) as {
      secrets: { createdAt: number }[];
    };
    expect(stored.secrets).toHaveLength(1);
    stored.secrets[0].createdAt += 1000;
    writeFileSync(file, JSON.stringify(stored), { mode: 0o600 });

    expect(outcome(await apply(entry.id, o.casey))).toEqual(
      refused(422, "unknown_secret"),
    );
    expect(await names(o.casey.secrets, o.casey)).toEqual([NAME]);

    // The secret the ask was about is gone, so the next hook closes the ask.
    await save(OFFICE, o.morgan);
    await closesAsDone(o.caseysAgent, entry.id);
    expect(await names(o.casey.secrets, o.casey)).toEqual([NAME]);
  });
});

describe("a secret-delete ask closed by a delete elsewhere", () => {
  it("a delete on the Integrations page closes it, in both scopes", async () => {
    const o = await office();
    for (const [base, by, scope] of [
      [o.casey.secrets, o.casey, "personal"],
      [OFFICE, o.morgan, "office"],
    ] as const) {
      await save(base, by);
      const entry = await opened(o.caseysAgent, secretStep({ scope }), by);
      expect((await call("DELETE", `${base}/${NAME}`, by.auth)).status).toBe(
        204,
      );
      await closesAsDone(o.caseysAgent, entry.id);
    }
  });

  it("the removal of the MCP server whose sign-in owns the secret closes it", async () => {
    const o = await office();
    const servers = `/api/users/${o.casey.name}/mcp-servers`;
    expect(
      (
        await call("POST", servers, o.casey.auth, {
          name: "mail",
          url: "https://mcp.mail.example/mcp",
          secret: null,
          oauth: { clientId: "pasted-client", clientSecret: VALUE },
        })
      ).status,
    ).toBe(201);
    const entry = await opened(
      o.caseysAgent,
      secretStep({ name: "MCP_MAIL_OAUTH_CLIENT" }),
    );
    expect((await call("DELETE", `${servers}/mail`, o.casey.auth)).status).toBe(
      204,
    );
    await closesAsDone(o.caseysAgent, entry.id);
  });
});

describe("a secret-delete ask while the secrets file cannot be read", () => {
  it("the create and Apply answer 500 secrets_unreadable and the ask stays open; it closes once the file reads and the secret is deleted", async () => {
    const o = await office();
    await save(o.casey.secrets, o.casey);
    const entry = await opened(o.caseysAgent, secretStep());
    const file = secretsFile(o.casey);
    const good = readFileSync(file, "utf8");
    writeFileSync(file, "{ not json", { mode: 0o600 });

    const unreadable = refused(500, "secrets_unreadable");
    expect(outcome(await ask(o.caseysAgent, secretStep()))).toEqual(unreadable);
    expect(outcome(await apply(entry.id, o.casey))).toEqual(unreadable);
    // A change in the other scope makes the office look at every open step.
    // An ask on that secret closes, so the look was made.
    await save(OFFICE, o.morgan);
    const witness = await opened(
      o.caseysAgent,
      secretStep({ scope: "office" }),
      o.morgan,
    );
    expect(
      (await call("DELETE", `${OFFICE}/${NAME}`, o.morgan.auth)).status,
    ).toBe(204);
    await closesAsDone(o.caseysAgent, witness.id);
    expect(await askStatus(o.caseysAgent, entry.id)).toBe("open");

    writeFileSync(file, good, { mode: 0o600 });
    expect(
      (await call("DELETE", `${o.casey.secrets}/${NAME}`, o.casey.auth)).status,
    ).toBe(204);
    await closesAsDone(o.caseysAgent, entry.id);
  });
});

describe("what uses a secret, in the list", () => {
  const usedBy = async (base: string, by: Person) =>
    Object.fromEntries((await rows(base, by)).map((s) => [s.name, s.usedBy]));

  // An office secret that an MCP server and two rooms' GitHub links use, one
  // that nothing uses, and Casey's secret of the first one's name.
  async function used() {
    const o = await office();
    await save(OFFICE, o.morgan);
    await save(OFFICE, o.morgan, "IDLE_TOKEN");
    await save(o.casey.secrets, o.casey);
    const addServer = async (base: string, by: Person, name: string) =>
      expect(
        (
          await call("POST", base, by.auth, {
            name,
            url: `https://${MCP_HOST}/mcp`,
            secret: NAME,
          })
        ).status,
      ).toBe(201);
    await addServer("/api/office/mcp-servers", o.morgan, "linear");
    await addServer(
      `/api/users/${o.casey.name}/mcp-servers`,
      o.casey,
      "linear-casey",
    );
    const closed = o.srv.agentManager.createRoom("Closed");
    for (const [roomId, repo] of [
      [o.room, "acme/widgets"],
      [closed, "acme/gadgets"],
    ])
      expect(
        (
          await call("PUT", `/api/rooms/${roomId}/github-link`, o.morgan.auth, {
            repo,
            labels: ["isomux"],
            secretName: NAME,
          })
        ).status,
      ).toBe(200);
    return { ...o, closed };
  }

  it("names the MCP servers of the same scope, the ones a sign-in owns included, and the open rooms whose GitHub link reads it", async () => {
    const o = await used();
    expect(
      (
        await call("POST", "/api/office/mcp-servers", o.morgan.auth, {
          name: "mail",
          url: "https://mcp.mail.example/mcp",
          secret: null,
          oauth: { clientId: "pasted-client", clientSecret: VALUE },
        })
      ).status,
    ).toBe(201);
    const both = (await usedBy(OFFICE, o.morgan))[NAME];
    expect(both?.roomIds.toSorted()).toEqual([o.room, o.closed].toSorted());

    expect(o.srv.agentManager.closeRoom(o.closed)).toBe(true);
    expect(await usedBy(OFFICE, o.morgan)).toEqual({
      [NAME]: { mcpServers: ["linear"], roomIds: [o.room] },
      IDLE_TOKEN: { mcpServers: [], roomIds: [] },
      MCP_MAIL_OAUTH_CLIENT: { mcpServers: ["mail"], roomIds: [] },
    });
    expect(await usedBy(o.casey.secrets, o.casey)).toEqual({
      [NAME]: { mcpServers: ["linear-casey"], roomIds: [] },
    });
  });

  it("is not in the summary a member reads of the office secrets", async () => {
    const o = await used();
    for (const row of await rows(OFFICE, o.morgan))
      expect(row).toHaveProperty("usedBy");
    const summary = await rows(OFFICE, o.casey);
    expect(summary).toHaveLength(2);
    for (const row of summary)
      expect(Object.keys(row).sort()).toEqual(["hosts", "name", "note"]);
  });

  it("is left out whole when the MCP servers cannot be read, and the list still answers", async () => {
    const o = await used();
    for (const row of await rows(OFFICE, o.morgan))
      expect(row).toHaveProperty("usedBy");
    const dir = join(STATE_ROOT, "mcp-servers");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "office.json"), "{ not json", { mode: 0o600 });
    const list = await rows(OFFICE, o.morgan);
    expect(list.map((s) => s.name)).toEqual(["IDLE_TOKEN", NAME]);
    for (const row of list) expect(row).not.toHaveProperty("usedBy");
  });
});
