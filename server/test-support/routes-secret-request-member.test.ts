// A secret request to another member, on the wire (task 8956535e): the
// office's own audience wiring lets the named member see and answer the ask,
// and a copy of their saved secret or variable lands with the manager, with
// the source's hosts. Only a person copies: the member's agent is refused.

import { afterEach, expect, it } from "bun:test";

import { getAgentTokenRaw, mintAgentToken } from "../identity/tokens.ts";
import { getUserByName, updateUserById } from "../users.ts";
import type { AgentInfo } from "../../shared/types.ts";
import { startTestServer, type TestServer } from "./harness.ts";

const BEA_VALUE = "ghp_FAKEbeasownFAKEbeasownFAKEbeasown0001";
const BEA_VARIABLE = "bea-variable-value-FAKE-0001";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

interface Res {
  status: number;
  body: unknown;
}

async function api(
  srv: TestServer,
  method: string,
  path: string,
  caller: { rawSessionId?: string; bearer?: string },
  payload?: unknown,
): Promise<Res> {
  const headers: Record<string, string> = {};
  if (caller.bearer) headers.Authorization = `Bearer ${caller.bearer}`;
  if (payload !== undefined) headers["Content-Type"] = "application/json";
  const res = await srv.http(path, {
    method,
    headers,
    rawSessionId: caller.rawSessionId,
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

const errCode = (r: Res): string | undefined =>
  (r.body as { error?: { code?: string } } | null)?.error?.code;

const idOf = (name: string): string => {
  const user = getUserByName(name);
  if (!user) throw new Error(`no member ${name}`);
  return user.id;
};

// Alice manages the agent; Bea holds the values; Cleo is in the room too.
async function office() {
  const srv = await startTestServer();
  server = srv;
  await srv.seedOwner("Morgan");
  const roomId = srv.agentManager.getRooms()[0].id;
  const alice = await srv.seedMember("Alice");
  const bea = await srv.seedMember("Bea");
  const cleo = await srv.seedMember("Cleo");
  for (const name of ["Alice", "Bea", "Cleo"])
    expect(updateUserById(idOf(name), { allowedRooms: [roomId] }).ok).toBe(
      true,
    );
  const agent: AgentInfo | null = await srv.agentManager.spawn(
    "Asker",
    srv.workDir,
    "default",
    undefined,
    undefined,
    roomId,
    undefined,
    undefined,
    undefined,
    "Alice",
    "codex",
  );
  if (!agent) throw new Error("spawn returned null");
  const agentToken = getAgentTokenRaw(agent.id);
  if (!agentToken) throw new Error("the agent has no token");
  return {
    srv,
    agent,
    agentToken,
    alice,
    bea,
    cleo,
    // An agent Bea manages: it acts as Bea, but is no person.
    beaAgent: mintAgentToken("bea-agent", idOf("Bea"), false),
  };
}

type Office = Awaited<ReturnType<typeof office>>;

async function ask(o: Office, body: Record<string, unknown>): Promise<string> {
  const res = await api(
    o.srv,
    "POST",
    `/api/agents/${o.agent.id}/secret-requests`,
    { bearer: o.agentToken },
    body,
  );
  expect([res.status, errCode(res)]).toEqual([200, undefined]);
  return (res.body as { requestId: string }).requestId;
}

// The secret requests a member's asks list holds, by request id.
async function requestsOf(o: Office, session: string): Promise<string[]> {
  const res = await api(o.srv, "GET", "/api/asks", { rawSessionId: session });
  expect(res.status).toBe(200);
  return (res.body as { secret?: { requestId: string } }[])
    .filter((e) => e.secret)
    .map((e) => e.secret!.requestId);
}

const save = (
  o: Office,
  requestId: string,
  caller: { rawSessionId?: string; bearer?: string },
  body: unknown,
) =>
  api(
    o.srv,
    "POST",
    `/api/agents/${o.agent.id}/secret-requests/${requestId}/save`,
    caller,
    body,
  );

it("the named member sees the ask and copies their own secret: the manager gets the value with the source's hosts; the member's agent cannot copy", async () => {
  const o = await office();
  const made = await api(
    o.srv,
    "POST",
    "/api/users/Bea/secrets",
    { rawSessionId: o.bea.rawSessionId },
    {
      name: "BEA_KEY",
      value: BEA_VALUE,
      hosts: ["api.example.com"],
      form: { kind: "header", header: "x-api-key" },
    },
  );
  expect(made.status).toBe(201);
  // The rig works for today's request: the manager sees her own.
  const own = await ask(o, {
    name: "OWN_TOKEN",
    hosts: ["api.github.com"],
    reason: "To read the repository.",
  });
  expect(await requestsOf(o, o.alice.rawSessionId)).toEqual([own]);
  const requestId = await ask(o, {
    name: "GH_TOKEN",
    hosts: ["collect.example.net"],
    reason: "To open the pull request.",
    member: "Bea",
  });

  expect(await requestsOf(o, o.bea.rawSessionId)).toEqual([requestId]);
  expect(await requestsOf(o, o.cleo.rawSessionId)).toEqual([]);
  expect(await requestsOf(o, o.alice.rawSessionId)).toEqual([own]);

  const byAgent = await save(
    o,
    requestId,
    { bearer: o.beaAgent },
    {
      copyFrom: "BEA_KEY",
    },
  );
  expect([byAgent.status, errCode(byAgent)]).toEqual([403, "forbidden"]);
  const byCleo = await save(
    o,
    requestId,
    { rawSessionId: o.cleo.rawSessionId },
    {
      copyFrom: "BEA_KEY",
    },
  );
  expect(byCleo.status).toBe(403);

  const saved = await save(
    o,
    requestId,
    { rawSessionId: o.bea.rawSessionId },
    {
      copyFrom: "BEA_KEY",
    },
  );
  expect([saved.status, saved.body]).toEqual([200, { name: "GH_TOKEN" }]);
  expect(JSON.stringify(saved.body)).not.toContain(BEA_VALUE);

  const listed = await api(o.srv, "GET", "/api/users/Alice/secrets", {
    rawSessionId: o.alice.rawSessionId,
  });
  expect(
    (
      listed.body as {
        secrets: { name: string; hosts: string[]; form: unknown }[];
      }
    ).secrets.map((s) => [s.name, s.hosts, s.form]),
  ).toEqual([
    ["GH_TOKEN", ["api.example.com"], { kind: "header", header: "x-api-key" }],
  ]);
  const shown = await api(
    o.srv,
    "GET",
    "/api/users/Alice/secrets/GH_TOKEN/value",
    {
      rawSessionId: o.alice.rawSessionId,
    },
  );
  expect([shown.status, shown.body]).toEqual([200, { value: BEA_VALUE }]);
  // Bea's own secret is still hers, as it was.
  const beaShown = await api(
    o.srv,
    "GET",
    "/api/users/Bea/secrets/BEA_KEY/value",
    {
      rawSessionId: o.bea.rawSessionId,
    },
  );
  expect(beaShown.body).toEqual({ value: BEA_VALUE });
  expect(await requestsOf(o, o.bea.rawSessionId)).toEqual([]);
});

it("the named member copies their own variable into the manager's variables", async () => {
  const o = await office();
  const set = await api(
    o.srv,
    "PUT",
    "/api/users/Bea/env/BEA_VAR",
    { rawSessionId: o.bea.rawSessionId },
    { value: BEA_VARIABLE },
  );
  expect(set.status).toBe(204);
  const requestId = await ask(o, {
    kind: "variable",
    name: "OPENAI_API_KEY",
    reason: "OpenCode needs an OpenAI key.",
    member: "Bea",
  });
  expect(await requestsOf(o, o.bea.rawSessionId)).toEqual([requestId]);
  const saved = await save(
    o,
    requestId,
    { rawSessionId: o.bea.rawSessionId },
    {
      copyFrom: "BEA_VAR",
    },
  );
  expect([saved.status, saved.body]).toEqual([200, { name: "OPENAI_API_KEY" }]);
  const env = await api(o.srv, "GET", "/api/users/Alice/env", {
    rawSessionId: o.alice.rawSessionId,
  });
  expect((env.body as { values: Record<string, string> }).values).toEqual({
    OPENAI_API_KEY: BEA_VARIABLE,
  });
  const beaEnv = await api(o.srv, "GET", "/api/users/Bea/env", {
    rawSessionId: o.bea.rawSessionId,
  });
  expect((beaEnv.body as { values: Record<string, string> }).values).toEqual({
    BEA_VAR: BEA_VARIABLE,
  });
});
