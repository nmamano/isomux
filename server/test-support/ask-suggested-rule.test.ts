// The agent's suggested rule (task 4898c572) through the real server. The
// agent sends the rule as it would be saved: automateText, one instructions
// line checked as an instructions-line step's, and automateScope (agent by
// default; room or member). The member wire offers it (automateRule) with
// the target as it is now and the members who may write there. A reply,
// dismiss or postpone with `rule` saves the line through the instructions
// route as the member (one audit row naming the ask), then answers; the ask
// closes with the rule. The order, the busy guard and a failed send are on
// the handler rig (server/routes/handlers/asks-suggested-rule.test.ts); the
// builder, the wire and the note in server/asks-suggested-rule.test.ts.
//
// Morgan owns the office; Casey is a member with the first room.

import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { getUserByName } from "../users.ts";
import { officeAuditStore } from "../audit-store.ts";
import { ASK_RULE_LINE_MAX } from "../asks.ts";
import type {
  AgentInfo,
  AskEntry,
  AskMemberWire,
  AskRef,
} from "../../shared/types.ts";

let server: TestServer | null = null;
const folders: string[] = [];
const clients: Client[] = [];
const sockets: { close(): void }[] = [];
afterEach(async () => {
  for (const s of sockets.splice(0)) s.close();
  for (const c of clients.splice(0)) await c.close().catch(() => {});
  await server?.stop();
  server = null;
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true });
});

interface Res {
  status: number;
  body: unknown;
}

async function office() {
  const srv = await startTestServer({
    fakeBackend: new FakeBackend({
      storedSessionState: "durable",
      session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
    }),
  });
  server = srv;
  const morgan = await srv.seedOwner("Morgan");
  const casey = await srv.seedMember("Casey");
  const room = srv.agentManager.getRooms()[0].id;
  const o = {
    srv,
    room,
    morgan: morgan.rawSessionId,
    morganName: morgan.username,
    morganId: getUserByName(morgan.username)!.id,
    casey: casey.rawSessionId,
    caseyName: casey.username,
    caseyId: getUserByName(casey.username)!.id,
  };
  expect(
    (
      await asSession(o, o.morgan, "PUT", `/api/users/${o.caseyName}/access`, {
        allowedRooms: [room],
      })
    ).status,
  ).toBe(200);
  return o;
}
type Office = Awaited<ReturnType<typeof office>>;

async function spawn(
  o: Office,
  name: string,
  manager: "Morgan" | "Casey" | null = "Morgan",
): Promise<AgentInfo> {
  const cwd = mkdtempSync(join(tmpdir(), "ask-suggested-rule-"));
  folders.push(cwd);
  const [username, userId] =
    manager === null
      ? [undefined, null]
      : manager === "Morgan"
        ? [o.morganName, o.morganId]
        : [o.caseyName, o.caseyId];
  const agent = await o.srv.agentManager.spawn(
    name,
    cwd,
    "default",
    undefined,
    undefined,
    o.room,
    undefined,
    undefined,
    undefined,
    username,
    "claude",
    undefined,
    userId as string,
  );
  if (!agent) throw new Error(`spawn failed: ${name}`);
  return agent;
}

async function read(res: Response): Promise<Res> {
  return { status: res.status, body: await res.json().catch(() => null) };
}

function asSession(
  o: Pick<Office, "srv">,
  session: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<Res> {
  return o.srv
    .http(path, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      rawSessionId: session,
    })
    .then(read);
}

function asAgent(
  o: Office,
  agentId: string,
  method: string,
  path: string,
  body?: unknown,
  contentType = "application/json",
): Promise<Res> {
  return o.srv
    .http(path, {
      method,
      headers: {
        Authorization: `Bearer ${getAgentTokenRaw(agentId)!}`,
        ...(body === undefined ? {} : { "Content-Type": contentType }),
      },
      body:
        body === undefined
          ? undefined
          : typeof body === "string"
            ? body
            : JSON.stringify(body),
    })
    .then(read);
}

const codeOf = (res: Res) =>
  (res.body as { error?: { code?: string } } | null)?.error?.code;
const outcome = (res: Res) => ({ status: res.status, code: codeOf(res) });

const LINE = "Tab order and copy changes: go with your pick, tell me after.";
type Scope = "agent" | "room" | "member";
const SCOPES: Scope[] = ["agent", "room", "member"];

const create = (o: Office, agentId: string, json: Record<string, unknown>) =>
  asAgent(o, agentId, "POST", `/api/agents/${agentId}/asks`, {
    text: "Who takes the import bug?",
    ...json,
  });

async function opened(
  o: Office,
  agentId: string,
  json: Record<string, unknown>,
): Promise<AskEntry> {
  const res = await create(o, agentId, json);
  expect(outcome(res)).toEqual({ status: 201, code: undefined });
  return res.body as AskEntry;
}

const patch = (o: Office, agentId: string, id: string, json: unknown) =>
  asAgent(o, agentId, "PATCH", `/api/agents/${agentId}/asks/${id}`, json);

async function stored(o: Office, agentId: string, id: string) {
  const res = await asAgent(
    o,
    agentId,
    "GET",
    `/api/agents/${agentId}/asks/${id}`,
  );
  expect(res.status).toBe(200);
  return res.body as AskEntry & {
    closed?: { outcome: string; rule?: string };
  };
}

async function listed(o: Office, session: string, id: string) {
  const res = await asSession(o, session, "GET", "/api/asks");
  expect(res.status).toBe(200);
  return (res.body as AskMemberWire[]).find((e) => e.id === id) ?? null;
}

const answer = (
  o: Office,
  session: string,
  id: string,
  verb: string,
  json: unknown,
) => asSession(o, session, "POST", `/api/asks/${id}/${verb}`, json);

function scopePath(o: Office, agent: AgentInfo, scope: Scope): string {
  if (scope === "agent") return `/api/agents/${agent.id}/instructions`;
  if (scope === "room") return `/api/rooms/${o.room}/instructions`;
  const manager = agent.userId === o.caseyId ? o.caseyName : o.morganName;
  return `/api/users/${manager}/instructions`;
}

async function instructionsOf(o: Office, agent: AgentInfo, scope: Scope) {
  const res = await asSession(o, o.morgan, "GET", scopePath(o, agent, scope));
  expect(res.status).toBe(200);
  return res.body as { instructions: string | null; version: string };
}

async function writeByHand(
  o: Office,
  agent: AgentInfo,
  scope: Scope,
  instructions: string,
) {
  const { version } = await instructionsOf(o, agent, scope);
  const res = await asSession(o, o.morgan, "PUT", scopePath(o, agent, scope), {
    instructions,
    version,
  });
  expect(res.status).toBe(200);
}

const auditRows = (operation: string, askId: string) =>
  officeAuditStore()
    .list({ operation, limit: 1000 })
    .items.filter((r) => r.targets.includes(askId))
    .map((r) => [r.actor.kind, r.actor.id]);

// The ask ref of each logged member message, without the session.
const loggedRefs = (o: Office, agentId: string) =>
  o.srv.agentManager
    .getAgentLogs(agentId)
    .filter((e) => e.kind === "user_message")
    .map((e) => {
      const { sessionId: _s, ...ref } = (e.metadata?.ask ?? {}) as Record<
        string,
        unknown
      >;
      return ref as unknown as AskRef;
    });

async function waitUntil(pred: () => Promise<boolean>, label: string) {
  const deadline = Date.now() + 3000;
  while (!(await pred())) {
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await Bun.sleep(10);
  }
}

describe("the agent's suggested rule on create and edit", () => {
  it("keeps automateText and automateScope; absent scope stays absent; a line of exactly ASK_RULE_LINE_MAX characters is fine", async () => {
    const o = await office();
    const asker = await spawn(o, "Asker");
    for (const scope of SCOPES) {
      const made = await opened(o, asker.id, {
        automateText: LINE,
        automateScope: scope,
      });
      expect([
        made.automateScope,
        (await stored(o, asker.id, made.id)).automateScope,
      ]).toEqual([scope, scope]);
    }
    const bare = await opened(o, asker.id, { automateText: LINE });
    expect("automateScope" in (await stored(o, asker.id, bare.id))).toBe(false);
    await opened(o, asker.id, {
      automateText: "x".repeat(ASK_RULE_LINE_MAX),
    });
  });

  it("refuses with 422 invalid_automate and opens nothing: a line that is not one instructions line, a scope without the line, an unknown scope, member scope on an agent with no manager", async () => {
    const o = await office();
    const asker = await spawn(o, "Asker");
    const bad: Record<string, unknown>[] = [
      { automateText: "Go with your pick.\nTell me after." },
      { automateText: "Go with your pick.\rTell me after." },
      { automateText: "x".repeat(ASK_RULE_LINE_MAX + 1) },
      { automateText: "Go with\u200B your pick" },
      { automateText: "Go with your pick\u202E.retfa em llet" },
      { automateScope: "room" },
      { automateText: LINE, automateScope: "office" },
      { automateText: LINE, automateScope: 5 },
    ];
    for (const json of bad)
      expect({ json, ...outcome(await create(o, asker.id, json)) }).toEqual({
        json,
        status: 422,
        code: "invalid_automate",
      });
    const unowned = await spawn(o, "Nobody", null);
    // The condition: the agent has no manager, and it can open an ask for
    // a member it names.
    expect(unowned.userId ?? null).toBe(null);
    await opened(o, unowned.id, {
      automateText: LINE,
      automateScope: "room",
      member: o.morganName,
    });
    expect(
      outcome(
        await create(o, unowned.id, {
          automateText: LINE,
          automateScope: "member",
          member: o.morganName,
        }),
      ),
    ).toEqual({ status: 422, code: "invalid_automate" });
    const all = await asSession(o, o.morgan, "GET", "/api/asks");
    expect((all.body as unknown[]).length).toBe(1);
  });

  it("on edit: a scope alone needs the line, sent or kept; automateText '' removes both; a bad one changes nothing", async () => {
    const o = await office();
    const asker = await spawn(o, "Asker");
    const made = await opened(o, asker.id, { automateText: LINE });
    expect(
      (await patch(o, asker.id, made.id, { automateScope: "room" })).status,
    ).toBe(200);
    expect((await stored(o, asker.id, made.id)).automateScope).toBe("room");
    for (const json of [
      { automateScope: "office" },
      { automateText: "a\nb" },
      { automateText: "x".repeat(ASK_RULE_LINE_MAX + 1) },
    ])
      expect({
        json,
        ...outcome(await patch(o, asker.id, made.id, json)),
      }).toEqual({ json, status: 422, code: "invalid_automate" });
    const kept = await stored(o, asker.id, made.id);
    expect([kept.automateText, kept.automateScope]).toEqual([LINE, "room"]);
    expect(
      (await patch(o, asker.id, made.id, { automateText: "" })).status,
    ).toBe(200);
    const gone = await stored(o, asker.id, made.id);
    expect(["automateText" in gone, "automateScope" in gone]).toEqual([
      false,
      false,
    ]);
    // No line now, and none sent with the scope.
    expect(
      outcome(await patch(o, asker.id, made.id, { automateScope: "agent" })),
    ).toEqual({ status: 422, code: "invalid_automate" });
    // Both in one edit.
    expect(
      (
        await patch(o, asker.id, made.id, {
          automateText: LINE,
          automateScope: "member",
        })
      ).status,
    ).toBe(200);
    expect((await stored(o, asker.id, made.id)).automateScope).toBe("member");
  });

  it("member scope on edit of an agent with no manager is 422 invalid_automate", async () => {
    const o = await office();
    const unowned = await spawn(o, "Nobody", null);
    expect(unowned.userId ?? null).toBe(null);
    const made = await opened(o, unowned.id, {
      automateText: LINE,
      member: o.morganName,
    });
    expect(
      outcome(await patch(o, unowned.id, made.id, { automateScope: "member" })),
    ).toEqual({ status: 422, code: "invalid_automate" });
    expect("automateScope" in (await stored(o, unowned.id, made.id))).toBe(
      false,
    );
  });

  it("as text/plain, the query takes automateScope", async () => {
    const o = await office();
    const asker = await spawn(o, "Asker");
    const res = await asAgent(
      o,
      asker.id,
      "POST",
      `/api/agents/${asker.id}/asks?automateText=${encodeURIComponent(LINE)}&automateScope=room`,
      "Who takes the import bug?\n",
      "text/plain",
    );
    expect(res.status).toBe(201);
    expect(
      (await stored(o, asker.id, (res.body as AskEntry).id)).automateScope,
    ).toBe("room");
  });

  it("through /mcp: open_ask and edit_ask take automateScope", async () => {
    const o = await office();
    const asker = await spawn(o, "Asker");
    expect(
      (
        await asSession(o, o.morgan, "PUT", `/api/agents/${asker.id}/access`, {
          access: "office",
        })
      ).status,
    ).toBe(200);
    const client = new Client({ name: "suggested-rule", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${o.srv.baseUrl}/mcp`), {
        requestInit: {
          headers: { Authorization: `Bearer ${getAgentTokenRaw(asker.id)}` },
        },
      }),
    );
    clients.push(client);
    const tool = async (name: string, args: Record<string, unknown>) => {
      const r = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content?: Array<{ type: string; text?: string }>;
        structuredContent?: unknown;
      };
      const text = (r.content ?? []).map((p) => p.text ?? "").join("\n");
      expect({ isError: !!r.isError, text }).toMatchObject({ isError: false });
      return (r.structuredContent ?? JSON.parse(text)) as AskEntry;
    };
    const made = await tool("open_ask", {
      prompt: "Who takes the import bug?",
      automateText: LINE,
      automateScope: "room",
    });
    expect((await stored(o, asker.id, made.id)).automateScope).toBe("room");
    await tool("edit_ask", { askId: made.id, automateScope: "member" });
    expect((await stored(o, asker.id, made.id)).automateScope).toBe("member");
  });
});

describe("the member wire's automateRule", () => {
  it("names the target as it is now for each scope, and the owner as a saver", async () => {
    const o = await office();
    const asker = await spawn(o, "Asker");
    const want: Record<Scope, string> = {
      agent: asker.id,
      room: o.room,
      member: o.morganId,
    };
    for (const scope of SCOPES) {
      const made = await opened(o, asker.id, {
        automateText: LINE,
        automateScope: scope,
      });
      expect((await listed(o, o.morgan, made.id))?.automateRule).toEqual({
        scope,
        targetId: want[scope],
        savers: [o.morganName],
      });
    }
  });

  it("leaves out a member who cannot write those instructions, and the save as that member is refused with nothing written or sent", async () => {
    const o = await office();
    const morgans = await spawn(o, "Asker");
    // The condition: Casey cannot write Morgan's instructions.
    expect(
      (
        await asSession(
          o,
          o.casey,
          "PUT",
          `/api/users/${o.morganName}/instructions`,
          { instructions: "x", version: "v" },
        )
      ).status,
    ).toBe(403);
    const made = await opened(o, morgans.id, {
      automateText: LINE,
      automateScope: "member",
      member: o.caseyName,
    });
    const wire = await listed(o, o.casey, made.id);
    expect(wire?.automateRule?.targetId).toBe(o.morganId);
    expect(wire?.automateRule?.savers ?? []).not.toContain(o.caseyName);
    const before = loggedRefs(o, morgans.id).length;
    const res = await answer(o, o.casey, made.id, "reply", {
      text: "Jim",
      rule: { scope: "member", targetId: o.morganId, line: LINE },
    });
    expect(res.status).toBe(403);
    expect(
      (await instructionsOf(o, morgans, "member")).instructions ?? "",
    ).toBe("");
    expect(loggedRefs(o, morgans.id).length).toBe(before);
    expect((await stored(o, morgans.id, made.id)).closed).toBeUndefined();
    // A member's own instructions are theirs to write.
    const caseys = await spawn(o, "Helper", "Casey");
    const own = await opened(o, caseys.id, {
      automateText: LINE,
      automateScope: "member",
    });
    expect((await listed(o, o.casey, own.id))?.automateRule).toEqual({
      scope: "member",
      targetId: o.caseyId,
      savers: [o.caseyName],
    });
  });

  it("is gone once the ask is at its rule stage", async () => {
    const o = await office();
    const asker = await spawn(o, "Asker");
    const made = await opened(o, asker.id, { automateText: LINE });
    expect((await listed(o, o.morgan, made.id))?.automateRule).toBeDefined();
    const res = await answer(o, o.morgan, made.id, "reply", {
      text: "Jim",
      automate: "",
    });
    expect(res.status).toBe(204);
    await waitUntil(
      async () =>
        (await listed(o, o.morgan, made.id))?.automateRequest?.answer !==
        undefined,
      "the rule stage",
    );
    expect((await listed(o, o.morgan, made.id))?.automateRule).toBeUndefined();
  });
});

describe("an answer that saves the suggested rule", () => {
  it("adds the line to each scope's instructions as the member, with one audit row naming the ask, then answers with ruleSaved; the ask closes with the rule", async () => {
    const o = await office();
    const asker = await spawn(o, "Asker");
    const ops: Record<Scope, string> = {
      agent: "agents.setInstructions",
      room: "rooms.setInstructions",
      member: "users.setInstructions",
    };
    await writeByHand(o, asker, "member", "Keep it short.");
    const cases: [Scope, string, Record<string, unknown>, string, string][] = [
      ["agent", "reply", { text: "Jim" }, "replied", LINE],
      ["room", "dismiss", {}, "dismissed", LINE],
      [
        "member",
        "postpone",
        { text: "Next week" },
        "postponed",
        `Keep it short.\n${LINE}`,
      ],
    ];
    for (const [scope, verb, body, closedAs, after] of cases) {
      const made = await opened(o, asker.id, {
        automateText: LINE,
        automateScope: scope,
      });
      const rule = (await listed(o, o.morgan, made.id))?.automateRule;
      expect(rule).toBeDefined();
      const res = await answer(o, o.morgan, made.id, verb, {
        ...body,
        rule: { scope, targetId: rule!.targetId, line: LINE },
      });
      expect({ scope, status: res.status }).toEqual({ scope, status: 204 });
      expect({
        scope,
        text: (await instructionsOf(o, asker, scope)).instructions,
      }).toEqual({ scope, text: after });
      expect(auditRows(ops[scope], made.id)).toEqual([["member", o.morganId]]);
      await waitUntil(
        async () => (await stored(o, asker.id, made.id)).closed !== undefined,
        "the ask closes",
      );
      const closed = (await stored(o, asker.id, made.id)).closed;
      expect([closed?.outcome, closed?.rule]).toEqual([closedAs, LINE]);
      expect(
        loggedRefs(o, asker.id)
          .filter((r) => r.id === made.id)
          .map((r) => r.ruleSaved),
      ).toEqual([{ scope, line: LINE }]);
    }
  });

  it("a line the instructions already hold is not written again; the answer goes and the ask closes with the rule", async () => {
    const o = await office();
    const asker = await spawn(o, "Asker");
    const before = `First rule.\n  ${LINE}  \nLast rule.`;
    await writeByHand(o, asker, "agent", before);
    const made = await opened(o, asker.id, { automateText: LINE });
    const res = await answer(o, o.morgan, made.id, "reply", {
      text: "Jim",
      rule: { scope: "agent", targetId: asker.id, line: LINE },
    });
    expect(res.status).toBe(204);
    expect((await instructionsOf(o, asker, "agent")).instructions).toBe(before);
    expect(auditRows("agents.setInstructions", made.id)).toEqual([]);
    await waitUntil(
      async () => (await stored(o, asker.id, made.id)).closed !== undefined,
      "the ask closes",
    );
    expect((await stored(o, asker.id, made.id)).closed?.rule).toBe(LINE);
  });

  it("after the agent moved rooms, the card's room rule is 409 rule_changed with nothing written, and the member's socket gets the ask again with the new room", async () => {
    const o = await office();
    const asker = await spawn(o, "Asker");
    const elsewhere = o.srv.agentManager.createRoom("Elsewhere");
    const made = await opened(o, asker.id, {
      automateText: LINE,
      automateScope: "room",
    });
    expect((await listed(o, o.morgan, made.id))?.automateRule?.targetId).toBe(
      o.room,
    );
    const ws = await o.srv.connectWs(o.morgan);
    sockets.push(ws);
    expect(
      (
        await asSession(o, o.morgan, "POST", `/api/agents/${asker.id}/move`, {
          targetRoomId: elsewhere,
        })
      ).status,
    ).toBeLessThan(300);
    const frames = () =>
      (ws.messages as Array<Record<string, unknown>>).filter(
        (m) =>
          m.type === "ask_upserted" &&
          (m.entry as AskMemberWire | undefined)?.id === made.id,
      ) as Array<{ entry: AskMemberWire }>;
    const seen = frames().length;
    const res = await answer(o, o.morgan, made.id, "reply", {
      text: "Jim",
      rule: { scope: "room", targetId: o.room, line: LINE },
    });
    expect(outcome(res)).toEqual({ status: 409, code: "rule_changed" });
    expect((await instructionsOf(o, asker, "room")).instructions ?? "").toBe(
      "",
    );
    expect((await stored(o, asker.id, made.id)).closed).toBeUndefined();
    await waitUntil(async () => frames().length > seen, "the ask is pushed");
    expect(frames().at(-1)?.entry.automateRule?.targetId).toBe(elsewhere);
  });
});
