// A message of an API token that an agent refuses tells the token's member
// (task f02fee1f), through the real server: the send routes, the member's
// asks, a revoke and a member delete. Which refusal counts and the texts are
// in ../api-token-refusal-notice.test.ts, the once-a-day claim and its restart
// in ../api-tokens.test.ts, a refusal inside the token store lock in
// routes-api-token-lock.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { apiTokenPageKey } from "../api-token-refusal-notice.ts";
import { askStore } from "../office-managers.ts";
import { getUserByName, updateUserById } from "../users.ts";
import { API_TOKEN_PRESETS } from "../../shared/api-token-limits.ts";
import type { ApiTokenCreateRes } from "../../shared/contract-shapes.ts";

let server: TestServer | null = null;
const clients: Client[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  await server?.stop();
  server = null;
});

const NOT_FIT = { status: 403, code: "agent_does_not_fit" };
const SECRET_TEXT = "the-note-itself";

// Owner Morgan and member Mia, who reaches Alpha and not Beta. An agent at
// Standard in each room: no Talk to agents token fits it.
async function office() {
  const srv = await startTestServer({
    fakeBackend: new FakeBackend({
      session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
    }),
  });
  server = srv;
  const owner = (await srv.seedOwner("Morgan")).rawSessionId;
  const mia = (await srv.seedMember("Mia")).rawSessionId;
  const miaId = getUserByName("Mia")!.id;
  const alpha = srv.agentManager.createRoom("Alpha");
  const beta = srv.agentManager.createRoom("Beta");
  expect(updateUserById(miaId, { allowedRooms: [alpha] }).ok).toBe(true);
  const spawn = async (name: string, roomId: string) => {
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
      "Morgan",
      "claude",
      undefined,
      getUserByName("Morgan")!.id,
    );
    if (!agent) throw new Error(`spawn failed: ${name}`);
    return agent;
  };
  const call = async (
    method: string,
    path: string,
    auth: { session?: string; bearer?: string },
    body?: unknown,
  ) => {
    const text = typeof body === "string";
    const res = await srv.http(path, {
      method,
      headers: {
        ...(auth.bearer ? { Authorization: `Bearer ${auth.bearer}` } : {}),
        ...(body === undefined
          ? {}
          : { "Content-Type": text ? "text/plain" : "application/json" }),
      },
      rawSessionId: auth.session,
      ...(body === undefined
        ? {}
        : { body: text ? body : JSON.stringify(body) }),
    });
    const parsed = (await res.json().catch(() => null)) as {
      error?: { code?: string };
    } | null;
    return { status: res.status, body: parsed, code: parsed?.error?.code };
  };
  const mint = async (
    name: string,
    limits: unknown = API_TOKEN_PRESETS.talkToAgents,
  ) => {
    const res = await call(
      "POST",
      "/api/me/api-tokens",
      { session: mia },
      { name, expiresInDays: 30, limits },
    );
    expect(res.status).toBe(201);
    const made = res.body as unknown as ApiTokenCreateRes;
    return { bearer: made.token, id: made.apiToken.id };
  };
  const send = async (
    bearer: string,
    agentId: string,
    body: unknown = { text: SECRET_TEXT },
  ) => {
    const { status, code } = await call(
      "POST",
      `/api/agents/${agentId}/messages`,
      { bearer },
      body,
    );
    return { status, code };
  };
  return {
    srv,
    owner,
    mia,
    miaId,
    call,
    mint,
    send,
    scribe: await spawn("Scribe", alpha),
    hidden: await spawn("Hidden", beta),
    alpha,
  };
}

// Every ask that the API tokens feature holds open.
const tokenAsks = () =>
  askStore!.listAll().filter((e) => e.office?.feature === "apiTokens");
const askOf = (userId: string, tokenId: string) =>
  askStore!.openPaged(
    { kind: "office", feature: "apiTokens", memberUserId: userId },
    apiTokenPageKey(tokenId),
  );

describe("a message that an agent refuses", () => {
  it("opens one ask for the token's member that rings nobody, and no second one the same day", async () => {
    const o = await office();
    const token = await o.mint("Phone notes");
    expect(await o.send(token.bearer, o.scribe.id)).toEqual(NOT_FIT);
    const ask = askOf(o.miaId, token.id);
    expect(ask).not.toBeNull();
    expect(ask).toMatchObject({ priority: "P2", agentId: "" });
    // One send record per member it rings.
    expect(Object.keys(ask!.page!.delivery)).toEqual([]);
    expect(ask!.prompt).toContain("Phone notes");
    expect(ask!.prompt).toContain("Scribe");
    expect(ask!.prompt).not.toContain(SECRET_TEXT);

    // Dismissed, then refused again: the day's one notice is used.
    askStore!.remove(ask!.id, { outcome: "dismissed" });
    expect(await o.send(token.bearer, o.scribe.id)).toEqual(NOT_FIT);
    expect(tokenAsks()).toHaveLength(0);
    // Another token has its own.
    const second = await o.mint("Laptop");
    expect(await o.send(second.bearer, o.scribe.id)).toEqual(NOT_FIT);
    expect(askOf(o.miaId, second.id)).not.toBeNull();
    expect(tokenAsks()).toHaveLength(1);
  });

  it("counts as plain text and as a tool call of the MCP endpoint too", async () => {
    const o = await office();
    const text = await o.mint("Shortcut");
    expect(await o.send(text.bearer, o.scribe.id, SECRET_TEXT)).toEqual(
      NOT_FIT,
    );
    expect(askOf(o.miaId, text.id)).not.toBeNull();

    const mcp = await o.mint("Desk app");
    const client = new Client({ name: "refusal-test", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${o.srv.baseUrl}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${mcp.bearer}` } },
      }),
    );
    clients.push(client);
    const result = (await client.callTool({
      name: "send_message",
      arguments: { agentId: o.scribe.id, text: SECRET_TEXT },
    })) as { isError?: boolean; content?: { text?: string }[] };
    expect(result.isError).toBe(true);
    expect(result.content?.[0]?.text).toStartWith(NOT_FIT.code);
    expect(askOf(o.miaId, mcp.id)).not.toBeNull();
  });

  it("opens none for a refusal of another kind, and that one does not use up the day", async () => {
    const o = await office();
    const token = await o.mint("Phone notes");
    // A room the member cannot reach.
    const wrongRoom = await o.send(token.bearer, o.hidden.id);
    expect(wrongRoom.status).toBeGreaterThanOrEqual(400);
    expect(wrongRoom.code).not.toBe(NOT_FIT.code);
    // A stop meets the same rule, and is no message.
    const stop = await o.call(
      "POST",
      `/api/agents/${o.scribe.id}/abort`,
      { bearer: token.bearer },
      {},
    );
    expect({ status: stop.status, code: stop.code }).toEqual(NOT_FIT);
    // Replies only: refused before the rule.
    const replies = await o.mint("Replies", API_TOKEN_PRESETS.repliesOnly);
    expect(await o.send(replies.bearer, o.scribe.id)).toEqual({
      status: 403,
      code: "forbidden",
    });
    // A token that no longer works.
    const gone = await o.mint("Gone");
    expect(
      (
        await o.call("DELETE", `/api/me/api-tokens/${gone.id}`, {
          session: o.mia,
        })
      ).status,
    ).toBeLessThan(300);
    expect((await o.send(gone.bearer, o.scribe.id)).status).toBe(401);
    expect(tokenAsks()).toHaveLength(0);

    // The control: the first token still has its notice.
    expect(await o.send(token.bearer, o.scribe.id)).toEqual(NOT_FIT);
    expect(askOf(o.miaId, token.id)).not.toBeNull();
  });

  it("the ask closes when its token is revoked, and when its member is removed", async () => {
    const o = await office();
    const [one, two] = [await o.mint("One"), await o.mint("Two")];
    for (const token of [one, two])
      expect(await o.send(token.bearer, o.scribe.id)).toEqual(NOT_FIT);
    expect(tokenAsks()).toHaveLength(2);
    const revoked = await o.call("DELETE", `/api/me/api-tokens/${one.id}`, {
      session: o.mia,
    });
    expect(revoked.status).toBeLessThan(300);
    expect(askOf(o.miaId, one.id)).toBeNull();
    expect(askOf(o.miaId, two.id)).not.toBeNull();

    const removed = await o.call("DELETE", "/api/users/Mia", {
      session: o.owner,
    });
    expect(removed.status).toBeLessThan(300);
    expect(askOf(o.miaId, two.id)).toBeNull();
  });
});
