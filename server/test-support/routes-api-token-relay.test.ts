// Two offices talk through a relay agent below Standard (task 4e85b97d): the
// agent writes to an API token of its manager with the message_api_token tool,
// and the token's holder answers. Everything drives the real HTTP server, the
// agent through /mcp, since it has no shell. The rule per stop and fact is
// formal/api-tokens/conformance-relay.test.ts, a change while the write waits
// is routes-api-token-lock.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { apiTokenPageKey } from "../api-token-refusal-notice.ts";
import { mintApiToken } from "../api-tokens.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { askStore } from "../office-managers.ts";
import { getUserByName, updateUserById } from "../users.ts";
import { API_TOKEN_REPLIES_ONLY } from "../../shared/identity.ts";
import type { AgentAccess } from "../../shared/agent-access.ts";
import type { ApiTokenLimits } from "../../shared/api-token-limits.ts";
import type { ApiTokenLogEntry } from "../../shared/contract-shapes.ts";

let server: TestServer | null = null;
const clients: Client[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  await server?.stop();
  server = null;
});

const UNAVAILABLE = "api_token_unavailable";
const DAY = 24 * 60 * 60 * 1000;

interface Res {
  status: number;
  body: unknown;
}
const errorOf = (res: Res) =>
  (res.body as { error?: { code?: string; message?: string } } | null)?.error;

async function waitUntil(pred: () => boolean, label: string) {
  const deadline = Date.now() + 3_000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await Bun.sleep(5);
  }
}

// Morgan owns the office. Mia reaches the rooms Alpha and Beta, and manages
// the agents that `spawn` makes. Turns end at once.
async function office() {
  const srv = await startTestServer({
    fakeBackend: new FakeBackend({
      session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
    }),
  });
  server = srv;
  const owner = await srv.seedOwner("Morgan");
  const mia = await srv.seedMember("Mia");
  const ownerId = getUserByName("Morgan")!.id;
  const miaId = getUserByName("Mia")!.id;
  const alpha = srv.agentManager.createRoom("Alpha");
  const beta = srv.agentManager.createRoom("Beta");
  expect(updateUserById(miaId, { allowedRooms: [alpha, beta] }).ok).toBe(true);

  const call = async (
    method: string,
    path: string,
    auth: { bearer?: string; session?: string },
    body?: unknown,
  ): Promise<Res> => {
    const res = await srv.http(path, {
      method,
      headers: {
        ...(auth.bearer ? { Authorization: `Bearer ${auth.bearer}` } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      rawSessionId: auth.session,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const spawn = async (
    name: string,
    access: AgentAccess = "standard",
    { roomId = alpha, userId = miaId } = {},
  ) => {
    const agent = await srv.agentManager.spawn(
      name,
      srv.workDir,
      "default",
      undefined,
      undefined,
      roomId,
      undefined,
      undefined,
      undefined,
      undefined,
      "claude",
      undefined,
      userId,
    );
    if (!agent) throw new Error(`spawn failed: ${name}`);
    if (access !== "standard")
      expect(
        (
          await call(
            "PUT",
            `/api/agents/${agent.id}/access`,
            { session: owner.rawSessionId },
            { access },
          )
        ).status,
      ).toBe(200);
    return agent.id;
  };
  const mint = async (
    name: string,
    limits?: ApiTokenLimits,
    over: { userId?: string; now?: number; expiresInDays?: number } = {},
  ) => {
    const { token, apiToken } = await mintApiToken({
      userId: miaId,
      name,
      expiresInDays: null,
      ...(limits ? { limits } : {}),
      ...over,
    });
    return { bearer: token, id: apiToken.id };
  };
  const tokenOf = (agentId: string) => {
    const token = getAgentTokenRaw(agentId);
    if (!token) throw new Error(`no live token for ${agentId}`);
    return token;
  };
  // Calls a tool of /mcp as the bearer.
  const connect = async (bearer: string) => {
    const client = new Client({ name: "relay-test", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${srv.baseUrl}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
      }),
    );
    clients.push(client);
    return async (name: string, args: Record<string, unknown> = {}) => {
      const result = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content?: { text?: string }[];
      };
      const text = result.content?.[0]?.text ?? "";
      return {
        failed: result.isError === true,
        text,
        value: result.isError ? null : (JSON.parse(text) as unknown),
      };
    };
  };
  return {
    srv,
    ownerId,
    miaId,
    mia: mia.rawSessionId,
    alpha,
    beta,
    call,
    spawn,
    mint,
    tokenOf,
    connect,
    relayTool: async (agentId: string) => {
      const tool = await connect(tokenOf(agentId));
      return (args: Record<string, unknown> = {}) =>
        tool("message_api_token", args);
    },
    // A message of the token to an agent.
    send: (bearer: string, agentId: string, text: string) =>
      call("POST", `/api/agents/${agentId}/messages`, { bearer }, { text }),
    // An agent's write by the route.
    write: (agentId: string, tokenId: string, text: string) =>
      call(
        "POST",
        `/api/api-token-inboxes/${tokenId}/messages`,
        { bearer: tokenOf(agentId) },
        { text },
      ),
    entries: async (bearer: string) => {
      const res = await call(
        "POST",
        "/api/me/api-token-inbox/drain",
        { bearer },
        {},
      );
      expect(res.status).toBe(200);
      return (res.body as { entries: ApiTokenLogEntry[] }).entries;
    },
    received: (agentId: string) =>
      srv.fakeBackend.sessions
        .filter((s) => s.opts.agentId === agentId)
        .flatMap((s) => s.sent.map((m) => m.text)),
  };
}

// The token of the setup in docs/developer-api.md: only agents and messages,
// in one room.
const messagesIn = (roomId: string): ApiTokenLimits => ({
  areas: { agents: "write" },
  rooms: [roomId],
});

describe("a relay agent at Office and the token of another office", () => {
  it("the relay writes first and by name, the token's holder sees that the text is limited, and its answer reaches the relay as data", async () => {
    const o = await office();
    const relay = await o.spawn("Relay", "office");
    const token = await o.mint("Partner office", messagesIn(o.alpha));
    const socket = await o.srv.connectWs("", {
      cookieHeader: "",
      headers: { Authorization: `Bearer ${token.bearer}`, Origin: "" },
    });
    // The enabling condition: the token cannot start the exchange.
    const early = await o.send(token.bearer, relay, "too early");
    expect([early.status, errorOf(early)?.code]).toEqual([
      403,
      "agent_does_not_fit",
    ]);

    const tool = await o.relayTool(relay);
    const sent = await tool({ token: "Partner office", text: "shall we?" });
    expect(sent).toMatchObject({ failed: false });

    // The mark is on each way the holder reads: the socket, the cursor read
    // and the MCP tool.
    const [entry] = await o.entries(token.bearer);
    expect(entry).toMatchObject({
      direction: "from_agent",
      text: "shall we?",
      senderAgentId: relay,
      limited: true,
    });
    expect(await socket.waitFor("api_token_log_entry")).toMatchObject({
      entry,
    });
    const holder = await o.connect(token.bearer);
    expect(
      (await holder("read_replies", { after: 0, waitSeconds: 0 })).value,
    ).toMatchObject({ entries: [entry] });

    // The other office answers with the same token.
    const answer = await holder("send_message", {
      agentId: relay,
      text: "yes, on Monday",
    });
    expect(answer.failed).toBe(false);
    await waitUntil(
      () => o.received(relay).some((t) => t.includes("yes, on Monday")),
      "the answer reaches the relay",
    );
    expect(
      o.received(relay).find((t) => t.includes("yes, on Monday")),
    ).toContain(`(${token.id}, ${API_TOKEN_REPLIES_ONLY})`);
  });

  it("lists only the tokens it may write to, and an unknown name reads the same as the name of a hidden one", async () => {
    const o = await office();
    const relay = await o.spawn("Relay", "office");
    const open = await o.mint("Partner office", messagesIn(o.alpha));
    await o.mint("Hidden full");
    await o.mint("Hidden beta", messagesIn(o.beta));
    await o.mint("Hidden other", undefined, { userId: o.ownerId });
    const tool = await o.relayTool(relay);
    expect((await tool()).value).toEqual({
      tokens: [{ id: open.id, name: "Partner office" }],
    });
    const refusals = [];
    for (const token of ["Hidden full", "Hidden beta", "Hidden other", "None"])
      refusals.push(await tool({ token, text: "hello" }));
    for (const refusal of refusals) {
      expect(refusal.failed).toBe(true);
      expect(refusal.text).toStartWith(UNAVAILABLE);
      expect(refusal.text).not.toContain("Hidden");
      expect(refusal).toEqual(refusals[0]);
    }
    // The next step: the token it may write to.
    expect(refusals[0].text).toContain("Partner office");
    expect(await o.entries(open.bearer)).toEqual([]);
  });

  it("takes an id, prefers it to a name, asks for the id of two tokens with one name, and for a missing token or text", async () => {
    const o = await office();
    const relay = await o.spawn("Relay", "office");
    const first = await o.mint("Partner", messagesIn(o.alpha));
    const second = await o.mint("Partner", messagesIn(o.alpha));
    const named = await o.mint(first.id, messagesIn(o.alpha));
    const tool = await o.relayTool(relay);

    const double = await tool({ token: "Partner", text: "which?" });
    expect(double.failed).toBe(true);
    expect(double.text).toStartWith("ambiguous_token");
    expect(double.text).toContain(first.id);
    expect(double.text).toContain(second.id);

    // `named` has the id of `first` as its name.
    expect((await tool({ token: first.id, text: "by id" })).failed).toBe(false);

    const noToken = await tool({ text: "to whom?" });
    expect(noToken.failed).toBe(true);
    expect(noToken.text).toStartWith("token_required");
    expect(noToken.text).toContain(second.id);
    const noText = await tool({ token: second.id });
    expect(noText.failed).toBe(true);
    expect(noText.text).toStartWith("text_required");

    const texts = async (bearer: string) =>
      (await o.entries(bearer)).map((e) => e.text);
    expect([
      await texts(first.bearer),
      await texts(second.bearer),
      await texts(named.bearer),
    ]).toEqual([["by id"], [], []]);
  });

  it("answers a token with no room limit only after a message or an ask answer of that token", async () => {
    const o = await office();
    const byMessage = await o.spawn("Messaged", "office");
    const byAnswer = await o.spawn("Asker", "office");
    const phone = await o.mint("Phone");
    const toolOf = {
      [byMessage]: await o.relayTool(byMessage),
      [byAnswer]: await o.relayTool(byAnswer),
    };
    for (const agent of [byMessage, byAnswer]) {
      expect((await toolOf[agent]()).value).toEqual({ tokens: [] });
      expect((await o.write(agent, phone.id, "too early")).status).toBe(404);
    }

    expect((await o.send(phone.bearer, byMessage, "how far?")).status).toBe(
      200,
    );
    // A message to one agent opens nothing for another.
    expect((await o.write(byAnswer, phone.id, "too early")).status).toBe(404);
    const ask = await o.call(
      "POST",
      `/api/agents/${byAnswer}/asks`,
      { bearer: o.tokenOf(byAnswer) },
      { text: "Go on?" },
    );
    expect(ask.status).toBe(201);
    expect(
      (
        await o.call(
          "POST",
          `/api/asks/${(ask.body as { id: string }).id}/reply`,
          { bearer: phone.bearer },
          { text: "yes" },
        )
      ).status,
    ).toBeLessThan(300);

    for (const agent of [byMessage, byAnswer]) {
      expect((await toolOf[agent]()).value).toEqual({
        tokens: [{ id: phone.id, name: "Phone" }],
      });
      expect(
        (await toolOf[agent]({ token: "Phone", text: `from ${agent}` })).failed,
      ).toBe(false);
    }
    expect(
      (await o.entries(phone.bearer)).flatMap((e) =>
        e.direction === "from_agent" ? [[e.text, e.limited]] : [],
      ),
    ).toEqual([
      [`from ${byMessage}`, true],
      [`from ${byAnswer}`, true],
    ]);
  });

  it("an agent at Standard or Privileged writes first to a token with no room limit, with no mark", async () => {
    const o = await office();
    const phone = await o.mint("Phone");
    for (const access of ["standard", "privileged"] as const)
      expect(
        (await o.write(await o.spawn(access, access), phone.id, access)).status,
      ).toBe(200);
    const entries = await o.entries(phone.bearer);
    expect(entries.map((e) => e.text)).toEqual(["standard", "privileged"]);
    for (const entry of entries) expect(entry).not.toHaveProperty("limited");
  });

  it("gives one answer for every token that is not there for it", async () => {
    const o = await office();
    const relay = await o.spawn("Relay", "office");
    const revoked = await o.mint("Revoked", messagesIn(o.alpha));
    expect(
      (
        await o.call("DELETE", `/api/me/api-tokens/${revoked.id}`, {
          session: o.mia,
        })
      ).status,
    ).toBeLessThan(300);
    const ids = {
      unknown: "0000000000000000",
      revoked: revoked.id,
      expired: (
        await o.mint("Expired", messagesIn(o.alpha), {
          now: Date.now() - 31 * DAY,
          expiresInDays: 30,
        })
      ).id,
      otherMember: (await o.mint("Other", undefined, { userId: o.ownerId })).id,
      otherRoom: (await o.mint("Beta", messagesIn(o.beta))).id,
      noRoomLimit: (await o.mint("Full")).id,
    };
    // The control: the same agent writes to a token that is there for it.
    const open = await o.mint("Open", messagesIn(o.alpha));
    expect((await o.write(relay, open.id, "hello")).status).toBe(200);
    const unknown = await o.write(relay, ids.unknown, "hello");
    expect([unknown.status, errorOf(unknown)?.code]).toEqual([
      404,
      UNAVAILABLE,
    ]);
    for (const [name, id] of Object.entries(ids))
      expect({ name, ...(await o.write(relay, id, "hello")) }).toEqual({
        name,
        ...unknown,
      });
  });

  it("a revoke ends both directions: the send, the read, the socket, the relay's write and its list", async () => {
    const o = await office();
    const relay = await o.spawn("Relay", "office");
    const token = await o.mint("Partner office", messagesIn(o.alpha));
    const socket = await o.srv.connectWs("", {
      cookieHeader: "",
      headers: { Authorization: `Bearer ${token.bearer}`, Origin: "" },
    });
    const tool = await o.relayTool(relay);
    // The enabling condition: both directions work.
    expect((await tool({ token: token.id, text: "one" })).failed).toBe(false);
    expect((await o.send(token.bearer, relay, "two")).status).toBe(200);

    expect(
      (
        await o.call("DELETE", `/api/me/api-tokens/${token.id}`, {
          session: o.mia,
        })
      ).status,
    ).toBeLessThan(300);
    await waitUntil(
      () => socket.raw.readyState === WebSocket.CLOSED,
      "the token's socket closes",
    );
    expect((await o.send(token.bearer, relay, "three")).status).toBe(401);
    expect(
      (
        await o.call(
          "POST",
          "/api/me/api-token-inbox/drain",
          { bearer: token.bearer },
          {},
        )
      ).status,
    ).toBe(401);
    expect((await tool({ token: token.id, text: "four" })).text).toStartWith(
      UNAVAILABLE,
    );
    expect((await o.write(relay, token.id, "four")).status).toBe(404);
    expect((await tool()).value).toEqual({ tokens: [] });
    expect(o.received(relay).some((t) => t.includes("three"))).toBe(false);
  });
});

// Each refusal names the next step, and the step depends on what the agent may
// do with this token (apiTokenRefusalCase, whose cases are in
// ../api-tokens.test.ts). Copy is not matched: two refusals share a text when
// they share a step, and only then.
describe("a token that an agent does not take a message from", () => {
  // In each group the two agents have the same step.
  async function agents(o: Awaited<ReturnType<typeof office>>) {
    return {
      writeFirst: [await o.spawn("StdA"), await o.spawn("StdB")],
      newToken: [
        await o.spawn("OffA", "office"),
        await o.spawn("OffB", "office"),
      ],
      otherManager: [
        await o.spawn("OthA", "standard", { userId: o.ownerId }),
        await o.spawn("OthB", "office", { userId: o.ownerId }),
      ],
    };
  }
  // One text for each step, and another for each other step.
  const expectOneTextPerStep = (texts: Record<string, string[]>) => {
    for (const [step, [a, b]] of Object.entries(texts)) {
      expect({ step, text: a }).not.toEqual({ step, text: "" });
      expect({ step, text: b }).toEqual({ step, text: a });
    }
    expect(new Set(Object.values(texts).map(([a]) => a)).size).toBe(3);
  };

  for (const [name, limits, code] of [
    [
      "agent_does_not_fit",
      { areas: { agents: "write" } },
      "agent_does_not_fit",
    ],
    ["replies-only", { repliesOnly: true }, "forbidden"],
  ] as [string, ApiTokenLimits, string][])
    it(`the ${name} 403 names the step of its case`, async () => {
      const o = await office();
      const token = await o.mint("Script", limits);
      const texts: Record<string, string[]> = {};
      for (const [step, ids] of Object.entries(await agents(o))) {
        texts[step] = [];
        for (const id of ids) {
          const res = await o.send(token.bearer, id, "hello");
          expect([res.status, errorOf(res)?.code]).toEqual([403, code]);
          texts[step].push(errorOf(res)?.message ?? "");
        }
      }
      expectOneTextPerStep(texts);
    });

  it("the member's ask names the step of its case", async () => {
    const o = await office();
    const texts: Record<string, string[]> = {};
    for (const [step, ids] of Object.entries(await agents(o))) {
      texts[step] = [];
      for (const id of ids) {
        // One ask a day for each token: a token for each refusal.
        const token = await o.mint("Script", { areas: { agents: "write" } });
        expect((await o.send(token.bearer, id, "hello")).status).toBe(403);
        const ask = askStore!.openPaged(
          { kind: "office", feature: "apiTokens", memberUserId: o.miaId },
          apiTokenPageKey(token.id),
        );
        const name = o.srv.agentManager.getAgent(id)!.name;
        expect(ask?.prompt).toContain(name);
        texts[step].push(
          ask!.prompt
            .replaceAll(name, "<agent>")
            .replaceAll(token.id, "<token>"),
        );
      }
    }
    expectOneTextPerStep(texts);
  });
});
