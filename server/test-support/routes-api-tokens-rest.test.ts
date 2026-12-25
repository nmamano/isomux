// Personal API-token CRUD, authorization, legacy-wall reachability, and
// off-office message attribution. All requests drive the real HTTP server.

import { afterEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { enqueueApiTokenInboxMessage } from "../api-tokens.ts";
import { getUserByName, setUserRoleById } from "../users.ts";
import type { ApiTokenCreateRes } from "../../shared/contract-shapes.ts";
import type { Attachment } from "../../shared/types.ts";
import { blockAtomicFileReplacement } from "./temp-state.ts";
import { mintAgentToken } from "../identity/tokens.ts";
import { APP_MESSAGE_MAX_CHARS } from "../app-message-limits.ts";
import { redactLogEntry } from "../log-redaction.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

async function spawn(
  srv: TestServer,
  name: string,
  roomId: string,
  desk = 0,
  username?: string,
  userId?: string,
) {
  const agent = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    desk,
    undefined,
    roomId,
    undefined,
    undefined,
    undefined,
    username,
    "claude",
    undefined,
    userId,
  );
  if (!agent) throw new Error(`spawn failed: ${name}`);
  return agent;
}

async function mintThroughApi(
  srv: TestServer,
  session: string,
  name = "Laptop",
  expiresInDays: number | null = 30,
) {
  const response = await srv.http("/api/me/api-tokens", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, expiresInDays }),
    rawSessionId: session,
  });
  const body = (await response.json()) as ApiTokenCreateRes;
  return { response, body };
}

function bearer(
  srv: TestServer,
  token: string,
  path: string,
  init: RequestInit = {},
) {
  return fetch(`${srv.baseUrl}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.headers ?? {}),
    },
  });
}

async function waitFor(predicate: () => boolean) {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("wait timed out");
    await Bun.sleep(5);
  }
}

describe("personal API tokens", () => {
  it("accepts agent replies, logs them on the agent, and retains them after reads", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const ownerId = getUserByName(owner.username)!.id;
    const room = srv.agentManager.getRooms()[0].id;
    const sender = await spawn(srv, "Worker", room, 0, owner.username, ownerId);
    const agentToken = mintAgentToken(sender.id, ownerId);
    const minted = await mintThroughApi(
      srv,
      owner.rawSessionId,
      'Remote\n"Morgan',
      null,
    );
    srv.agentManager.setTopic(sender.id, "Current work");
    const stateBeforeReply = srv.agentManager.getAgent(sender.id)!.state;
    const path = `/api/api-token-inboxes/${minted.body.apiToken.id}/messages`;
    const sent = await bearer(srv, agentToken, path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "result ready" }),
    });
    expect(sent.status).toBe(200);
    const ack = await sent.json();
    expect(ack.lastDrainedAt).toBeNull();
    expect(ack.messageId).toBeString();
    const outbound = srv.agentManager.getAgentLogs(sender.id).at(-1);
    expect(outbound).toMatchObject({
      kind: "api_token_outbound",
      // The recipient lives in metadata, not the text: the UI renders it as
      // the card header, so baking it into content would double it.
      content: "result ready",
      metadata: { recipient_api_token_name: "Remote 'Morgan" },
    });
    expect(srv.agentManager.getAgent(sender.id)).toMatchObject({
      state: stateBeforeReply,
      topicState: null,
      turnMemberIds: [],
    });

    const first = await bearer(
      srv,
      minted.body.token,
      "/api/me/api-token-inbox/drain",
      { method: "POST" },
    );
    expect(first.status).toBe(200);
    const drained = await first.json();
    expect(drained.previouslyDrainedAt).toBeNull();
    expect(drained.entries).toHaveLength(1);
    expect(drained.entries[0]).toMatchObject({
      id: ack.messageId,
      text: "result ready",
      senderAgentId: sender.id,
      senderAgentName: "Worker",
    });
    const second = await bearer(
      srv,
      minted.body.token,
      "/api/me/api-token-inbox/drain",
      { method: "POST" },
    );
    expect((await second.json()).entries).toEqual(drained.entries);
    const cursorRead = await bearer(
      srv,
      minted.body.token,
      "/api/me/api-token-inbox/drain",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ after: drained.entries[0].sequence }),
      },
    );
    expect((await cursorRead.json()).entries).toEqual([]);

    const another = await bearer(srv, agentToken, path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "another reply" }),
    });
    expect(another.status).toBe(200);

    const tooLong = await bearer(srv, agentToken, path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "x".repeat(APP_MESSAGE_MAX_CHARS + 1) }),
    });
    expect(tooLong.status).toBe(400);
    expect((await tooLong.json()).error.code).toBe("text_too_long");

    await srv.http(`/api/me/api-tokens/${minted.body.apiToken.id}`, {
      method: "DELETE",
      rawSessionId: owner.rawSessionId,
    });
    const unavailable = await bearer(srv, agentToken, path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "late" }),
    });
    expect(unavailable.status).toBe(404);
    expect((await unavailable.json()).error.code).toBe("api_token_unavailable");
  });

  it("mints, lists, sends as the human, and revokes through cookie-only routes", async () => {
    const srv = await startTestServer({
      fakeBackend: new FakeBackend({ session: { manualSend: true } }),
    });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const room = srv.agentManager.getRooms()[0].id;
    const target = await spawn(srv, "Target", room);
    const minted = await mintThroughApi(
      srv,
      owner.rawSessionId,
      'Phone "alerts',
    );
    expect(minted.response.status).toBe(201);
    expect(minted.body.token).toStartWith("isomux_pat_");

    const list = await srv.http("/api/me/api-tokens", {
      rawSessionId: owner.rawSessionId,
    });
    const listed = (await list.json()) as {
      apiTokens: Array<{ id: string; lastUsedAt: number | null }>;
    };
    expect(listed.apiTokens.map((token) => token.id)).toEqual([
      minted.body.apiToken.id,
    ]);

    const manifest = await bearer(srv, minted.body.token, "/agents");
    expect(manifest.status).toBe(200);
    expect(((await manifest.json()) as Array<{ id: string }>)[0].id).toBe(
      target.id,
    );
    const sentPromise = bearer(
      srv,
      minted.body.token,
      `/api/agents/${target.id}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "off-office alert" }),
      },
    );
    await waitFor(
      () => (srv.fakeBackend.sessionForAgent(target.id)?.sent.length ?? 0) > 0,
    );
    const sent = await sentPromise;
    expect(sent.status).toBe(200);
    const accepted = await sent.json();
    expect(accepted.messageId).toMatch(/^[a-f0-9]{16}$/);
    const log = await bearer(
      srv,
      minted.body.token,
      "/api/me/api-token-inbox/drain",
      { method: "POST" },
    );
    expect((await log.json()).entries).toMatchObject([
      {
        direction: "to_agent",
        id: accepted.messageId,
        targetAgentId: target.id,
        text: "off-office alert",
      },
    ]);
    expect(srv.fakeBackend.sessionForAgent(target.id)!.sent[0].text).toContain(
      `[Morgan (API token "Phone 'alerts" (${minted.body.apiToken.id}))] off-office alert`,
    );
    srv.fakeBackend.sessionForAgent(target.id)!.releaseSends();
    srv.fakeBackend.sessionForAgent(target.id)!.completeTurn();
    const used = await srv.http("/api/me/api-tokens", {
      rawSessionId: owner.rawSessionId,
    });
    expect(
      (
        (await used.json()) as {
          apiTokens: Array<{ lastUsedAt: number | null }>;
        }
      ).apiTokens[0].lastUsedAt,
    ).toBeNumber();

    expect(
      (await bearer(srv, minted.body.token, "/api/me/api-tokens")).status,
    ).toBe(403);
    const revoked = await srv.http(
      `/api/me/api-tokens/${minted.body.apiToken.id}`,
      { method: "DELETE", rawSessionId: owner.rawSessionId },
    );
    expect(revoked.status).toBe(204);
    expect((await bearer(srv, minted.body.token, "/agents")).status).toBe(401);
  });

  it("masks secrets in the token log while the agent receives the full text", async () => {
    const srv = await startTestServer({
      fakeBackend: new FakeBackend({ session: { manualSend: true } }),
    });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const ownerId = getUserByName(owner.username)!.id;
    const room = srv.agentManager.getRooms()[0].id;
    const target = await spawn(srv, "Target", room, 0, owner.username, ownerId);
    const minted = await mintThroughApi(srv, owner.rawSessionId);
    const secret = "sk-ant-api03-" + "A1b2C3d4".repeat(4);
    const text = `deploy with ${secret}`;
    const masked = redactLogEntry({ text }).text;
    expect(masked).not.toContain(secret);

    const sentPromise = bearer(
      srv,
      minted.body.token,
      `/api/agents/${target.id}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      },
    );
    await waitFor(
      () => (srv.fakeBackend.sessionForAgent(target.id)?.sent.length ?? 0) > 0,
    );
    expect((await sentPromise).status).toBe(200);
    expect(srv.fakeBackend.sessionForAgent(target.id)!.sent[0].text).toContain(
      secret,
    );
    srv.fakeBackend.sessionForAgent(target.id)!.releaseSends();
    srv.fakeBackend.sessionForAgent(target.id)!.completeTurn();

    const reply = await bearer(
      srv,
      mintAgentToken(target.id, ownerId),
      `/api/api-token-inboxes/${minted.body.apiToken.id}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      },
    );
    expect(reply.status).toBe(200);

    const drained = await bearer(
      srv,
      minted.body.token,
      "/api/me/api-token-inbox/drain",
      { method: "POST" },
    );
    expect(
      ((await drained.json()) as { entries: Array<{ text: string }> }).entries,
    ).toMatchObject([{ text: masked }, { text: masked }]);
  });

  it("lets an office owner list and revoke one member's tokens, with self-revoke's effect", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const ownerId = getUserByName(owner.username)!.id;
    const member = await srv.seedMember("Mia");
    const other = await srv.seedMember("Otto");
    const room = srv.agentManager.getRooms()[0].id;
    const agent = await spawn(srv, "Worker", room, 0, owner.username, ownerId);
    const memberToken = (
      await mintThroughApi(srv, member.rawSessionId, "Phone")
    ).body;
    const otherToken = (await mintThroughApi(srv, other.rawSessionId, "Laptop"))
      .body;
    const ownerToken = (await mintThroughApi(srv, owner.rawSessionId, "Mine"))
      .body;
    const listPath = `/api/users/${encodeURIComponent(member.username)}/api-tokens`;
    const revokePath = (username: string, id: string) =>
      `/api/users/${encodeURIComponent(username)}/api-tokens/${id}`;

    const listed = await srv.http(listPath, {
      rawSessionId: owner.rawSessionId,
    });
    expect(listed.status).toBe(200);
    const body = await listed.text();
    const tokens = (JSON.parse(body) as { apiTokens: Array<{ id: string }> })
      .apiTokens;
    expect(tokens.map((token) => token.id)).toEqual([memberToken.apiToken.id]);
    expect(tokens[0]).toEqual(memberToken.apiToken);
    expect(body).not.toContain(memberToken.token);
    expect(body).not.toContain("tokenHash");

    // Every caller but an owner's browser session is refused, for both routes.
    const denied: Array<
      [string, (path: string, method: string) => Promise<Response>]
    > = [
      [
        "member cookie",
        (path, method) =>
          srv.http(path, { method, rawSessionId: member.rawSessionId }),
      ],
      [
        "owner API token",
        (path, method) => bearer(srv, ownerToken.token, path, { method }),
      ],
      [
        "agent token",
        (path, method) =>
          bearer(srv, mintAgentToken(agent.id, ownerId), path, { method }),
      ],
      [
        "privileged agent token",
        (path, method) =>
          bearer(srv, mintAgentToken(agent.id, ownerId, true), path, {
            method,
          }),
      ],
    ];
    for (const [caller, call] of denied) {
      for (const [path, method] of [
        [listPath, "GET"],
        [revokePath(member.username, memberToken.apiToken.id), "DELETE"],
      ]) {
        const response = await call(path, method);
        expect({ caller, method, status: response.status }).toEqual({
          caller,
          method,
          status: 403,
        });
      }
    }

    for (const [path, method] of [
      ["/api/users/nobody/api-tokens", "GET"],
      [revokePath("nobody", memberToken.apiToken.id), "DELETE"],
    ]) {
      const response = await srv.http(path, {
        method,
        rawSessionId: owner.rawSessionId,
      });
      expect(response.status).toBe(404);
      expect((await response.json()).error.code).toBe("not_found");
    }
    // A token is revoked only through its own member.
    for (const id of [otherToken.apiToken.id, "0000000000000000"]) {
      const response = await srv.http(revokePath(member.username, id), {
        method: "DELETE",
        rawSessionId: owner.rawSessionId,
      });
      expect(response.status).toBe(404);
      expect((await response.json()).error.code).toBe("api_token_not_found");
    }
    expect((await bearer(srv, otherToken.token, "/agents")).status).toBe(200);
    expect((await bearer(srv, memberToken.token, "/agents")).status).toBe(200);

    const socket = await srv.connectWs("", {
      headers: { Authorization: `Bearer ${memberToken.token}`, Origin: "" },
    });
    const revoked = await srv.http(
      revokePath(member.username, memberToken.apiToken.id),
      { method: "DELETE", rawSessionId: owner.rawSessionId },
    );
    expect(revoked.status).toBe(204);
    await waitFor(() => socket.raw.readyState === WebSocket.CLOSED);
    expect((await bearer(srv, memberToken.token, "/agents")).status).toBe(401);
    const after = await srv.http("/api/me/api-tokens", {
      rawSessionId: member.rawSessionId,
    });
    expect((await after.json()).apiTokens).toEqual([]);
    expect((await bearer(srv, otherToken.token, "/agents")).status).toBe(200);
    expect((await bearer(srv, ownerToken.token, "/agents")).status).toBe(200);
  });

  it("returns the enqueue failure status instead of acknowledging success", async () => {
    const srv = await startTestServer({
      fakeBackend: new FakeBackend({ session: { manualSend: true } }),
    });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const room = srv.agentManager.getRooms()[0].id;
    const target = await spawn(srv, "Target", room);
    const minted = await mintThroughApi(srv, owner.rawSessionId);
    const send = (text: string) =>
      bearer(srv, minted.body.token, `/api/agents/${target.id}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });

    const first = await send("hold the turn");
    expect(first.status).toBe(200);
    await waitFor(
      () => (srv.fakeBackend.sessionForAgent(target.id)?.sent.length ?? 0) > 0,
    );

    const store = join(srv.stateRoot, "message-queues.json");
    blockAtomicFileReplacement(store);
    const persistFailed = await send("cannot persist");
    expect(persistFailed.status).toBe(500);
    expect((await persistFailed.json()).error.code).toBe("persist_failed");
    rmSync(store, { recursive: true, force: true });

    for (let i = 0; i < 50; i++) {
      expect((await send(`queued ${i}`)).status).toBe(200);
    }
    const queueFull = await send("one too many");
    expect(queueFull.status).toBe(429);
    expect((await queueFull.json()).error.code).toBe("queue_full");

    srv.fakeBackend.sessionForAgent(target.id)!.releaseSends();
    srv.fakeBackend.sessionForAgent(target.id)!.completeTurn();
  });

  it("allows both agent manifests while legacy file and UI surfaces stay blocked", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const minted = await mintThroughApi(srv, owner.rawSessionId);
    const token = minted.body.token;
    const roomId = srv.agentManager.getRooms()[0].id;
    const createdTask = await srv.http("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      rawSessionId: owner.rawSessionId,
      body: JSON.stringify({ title: "Room work", roomId }),
    });
    expect(createdTask.status).toBe(201);

    expect((await bearer(srv, token, "/agents")).status).toBe(200);
    expect((await bearer(srv, token, "/agents?killed=1")).status).toBe(200);
    for (const path of [
      "/api/files/agent-x/file.txt",
      "/api/images/agent-x/file.png",
      "/",
    ]) {
      expect((await bearer(srv, token, path)).status).toBe(403);
    }
    expect(
      (await bearer(srv, token, "/api/upload/agent-x", { method: "POST" }))
        .status,
    ).toBe(403);
    const tasks = await bearer(srv, token, "/api/tasks");
    expect(tasks.status).toBe(200);
    expect(
      ((await tasks.json()) as Array<{ title: string; roomId?: string }>).some(
        (task) => task.title === "Room work" && task.roomId === roomId,
      ),
    ).toBe(true);
    const createdRoom = await bearer(srv, token, "/api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Remote room" }),
    });
    expect(createdRoom.status).toBe(201);
    const validCwd = await bearer(srv, token, "/api/validate/cwd", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: srv.workDir }),
    });
    expect(validCwd.status).toBe(200);
    expect(
      (
        await bearer(srv, token, "/api/sessions/current", {
          method: "DELETE",
        })
      ).status,
    ).toBe(403);
  });

  it("accepts a never-expiring mint and rejects retired expiry presets", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const unlimited = await mintThroughApi(
      srv,
      owner.rawSessionId,
      "Keep",
      null,
    );
    expect(unlimited.response.status).toBe(201);
    expect(unlimited.body.apiToken.expiresAt).toBeNull();
    expect((await bearer(srv, unlimited.body.token, "/agents")).status).toBe(
      200,
    );
    // A client of the interim build still sends ackMode; nothing reads it.
    const withAckMode = await srv.http("/api/me/api-tokens", {
      method: "POST",
      rawSessionId: owner.rawSessionId,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Extra",
        expiresInDays: null,
        ackMode: true,
      }),
    });
    expect(withAckMode.status).toBe(201);
    const retired = await mintThroughApi(srv, owner.rawSessionId, "Old", 90);
    expect(retired.response.status).toBe(422);
    const missing = await srv.http("/api/me/api-tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "NoExpiryField" }),
      rawSessionId: owner.rawSessionId,
    });
    expect(missing.status).toBe(422);
  });

  it("mints a limited token that keeps its limits in both lists and is refused outside them", async () => {
    // Task 23339bea. The route check itself is pinned in
    // route-executor.test.ts; this is the mint, the lists and the live wiring
    // from the stored record to the executor.
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const member = await srv.seedMember("Mia");
    const room = srv.agentManager.getRooms()[0].id;
    const target = await spawn(srv, "Target", room);
    const mint = (session: string, body: Record<string, unknown>) =>
      srv.http("/api/me/api-tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Reader", expiresInDays: 30, ...body }),
        rawSessionId: session,
      });

    for (const limits of [
      { areas: { bogus: "read" } },
      { areas: { agents: "admin" } },
      { areas: {}, extra: true },
      "readOnly",
    ]) {
      const refused = await mint(member.rawSessionId, { limits });
      expect({ limits, status: refused.status }).toEqual({
        limits,
        status: 422,
      });
      expect((await refused.json()).error.code).toBe("invalid_limits");
    }
    const none = await srv.http("/api/me/api-tokens", {
      rawSessionId: member.rawSessionId,
    });
    expect((await none.json()).apiTokens).toEqual([]);

    const limits = { areas: { agents: "read" as const } };
    const minted = await mint(member.rawSessionId, { limits });
    expect(minted.status).toBe(201);
    const created = (await minted.json()) as ApiTokenCreateRes;
    expect(created.apiToken.limits).toEqual(limits);
    const own = await srv.http("/api/me/api-tokens", {
      rawSessionId: member.rawSessionId,
    });
    expect((await own.json()).apiTokens).toEqual([created.apiToken]);
    const admin = await srv.http(
      `/api/users/${encodeURIComponent(member.username)}/api-tokens`,
      { rawSessionId: owner.rawSessionId },
    );
    expect((await admin.json()).apiTokens).toEqual([created.apiToken]);

    // agents read: the directory answers, a send is refused before any guard.
    const logsBefore = srv.agentManager.getAgentLogs(target.id).length;
    const directory = await bearer(srv, created.token, "/agents");
    expect(directory.status).toBe(200);
    const send = await bearer(
      srv,
      created.token,
      `/api/agents/${target.id}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "do something" }),
      },
    );
    expect(send.status).toBe(403);
    expect((await send.json()).error).toMatchObject({
      code: "forbidden",
      area: "agents",
      level: "write",
    });
    expect(srv.agentManager.getAgentLogs(target.id)).toHaveLength(logsBefore);
    // Outside its areas entirely, and its own inbox stays open.
    const tasks = await bearer(srv, created.token, "/api/tasks");
    expect(tasks.status).toBe(403);
    expect((await tasks.json()).error).toMatchObject({
      code: "forbidden",
      area: "tasks",
      level: "read",
    });
    expect(
      (
        await bearer(srv, created.token, "/api/me/api-token-inbox/drain", {
          method: "POST",
        })
      ).status,
    ).toBe(200);
  });

  // Expired, invalid and leaked-prefix values: server/api-tokens.test.ts.
  it("rejects API-attribution and delivery fields on a send, each with its code", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const room = srv.agentManager.getRooms()[0].id;
    const target = await spawn(srv, "Target", room);

    const valid = await mintThroughApi(srv, owner.rawSessionId);
    for (const [body, code] of [
      [{ text: "x", device: "forged" }, "api_attribution_not_supported"],
      [
        { text: "x", senderAgentId: target.id },
        "api_attribution_not_supported",
      ],
      [{ text: "x", sendNow: true }, "send_now_not_supported"],
      [{ text: "x", steer: true }, "steer_not_supported"],
      [{ text: "x", call: true }, "call_not_supported"],
      [
        { text: "x", deliverAt: "2027-01-01T00:00:00Z" },
        "deliver_at_not_supported",
      ],
    ] as const) {
      const response = await bearer(
        srv,
        valid.body.token,
        `/api/agents/${target.id}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      expect({
        body,
        status: response.status,
        code: (await response.json()).error?.code,
      }).toEqual({ body, status: 400, code });
    }
  });

  // An attachment names a file in the receiver's own store, which the same
  // token can upload to: it is not attribution, so the token may send it.
  it("hands a file it uploaded to the agent with the message", async () => {
    const srv = await startTestServer({
      fakeBackend: new FakeBackend({ session: { manualSend: true } }),
    });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const room = srv.agentManager.getRooms()[0].id;
    const target = await spawn(srv, "Target", room);
    const minted = await mintThroughApi(srv, owner.rawSessionId);

    const form = new FormData();
    form.append(
      "file",
      new File(["line one"], "transcript.txt", { type: "text/plain" }),
    );
    const uploaded = await bearer(
      srv,
      minted.body.token,
      `/api/agents/${target.id}/uploads`,
      { method: "POST", body: form },
    );
    expect(uploaded.status).toBe(200);
    const { attachments } = (await uploaded.json()) as {
      attachments: Attachment[];
    };
    expect(attachments).toHaveLength(1);
    expect(attachments[0].originalName).toBe("transcript.txt");

    const sent = await bearer(
      srv,
      minted.body.token,
      `/api/agents/${target.id}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "read this", attachments }),
      },
    );
    expect({ status: sent.status, body: await sent.json() }).toMatchObject({
      status: 200,
      body: { messageId: expect.any(String) },
    });
    await waitFor(
      () => (srv.fakeBackend.sessionForAgent(target.id)?.sent.length ?? 0) > 0,
    );
    const session = srv.fakeBackend.sessionForAgent(target.id)!;
    expect(session.sent).toHaveLength(1);
    expect(session.sent[0].text).toContain(
      `(${minted.body.apiToken.id}))] read this`,
    );
    expect(session.sent[0].attachments).toEqual(attachments);
    const logged = srv.agentManager
      .getAgentLogs(target.id)
      .filter((entry) => entry.kind === "user_message");
    expect(logged).toHaveLength(1);
    expect(logged[0].attachments).toEqual(attachments);
    session.releaseSends();
    session.completeTurn();
  });

  it("uses accessible rooms despite view hiding and loses access on demotion or deletion", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const member = await srv.seedMember("Member");
    const memberId = getUserByName(member.username)!.id;
    const hiddenRoom = srv.agentManager.createRoom("Hidden by preference");
    const target = await spawn(srv, "HiddenRoomTarget", hiddenRoom);
    const grant = await srv.http(`/api/users/${member.username}/access`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ allowedRooms: [hiddenRoom] }),
      rawSessionId: owner.rawSessionId,
    });
    expect(grant.status).toBe(200);
    const hide = await srv.http("/api/me/view/shown", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shown: [] }),
      rawSessionId: member.rawSessionId,
    });
    expect(hide.status).toBe(204);
    const memberToken = await mintThroughApi(srv, member.rawSessionId);
    expect(
      (
        await bearer(
          srv,
          memberToken.body.token,
          `/api/agents/${target.id}/messages`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: "hidden but accessible" }),
          },
        )
      ).status,
    ).toBe(200);

    const ownerToken = await mintThroughApi(srv, owner.rawSessionId, "Owner");
    expect(setUserRoleById(memberId, "owner")).toBe(true);
    expect(setUserRoleById(getUserByName(owner.username)!.id, "member")).toBe(
      true,
    );
    expect(
      (
        await bearer(
          srv,
          ownerToken.body.token,
          `/api/agents/${target.id}/messages`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: "after demotion" }),
          },
        )
      ).status,
    ).toBe(403);

    const deleted = await srv.http(
      `/api/users/${encodeURIComponent(owner.username)}`,
      { method: "DELETE", rawSessionId: member.rawSessionId },
    );
    expect(deleted.status).toBe(204);
    expect((await bearer(srv, ownerToken.body.token, "/agents")).status).toBe(
      401,
    );
  });
});

describe("API token channel contract", () => {
  it("validates cursors, retains replies and replays a drain", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const userId = getUserByName(owner.username)!.id;
    const minted = await mintThroughApi(srv, owner.rawSessionId, "Ack", null);
    expect(minted.response.status).toBe(201);
    expect(minted.body.apiToken).not.toHaveProperty("ackMode");
    const path = "/api/me/api-token-inbox/drain";
    const send = (text: string) =>
      enqueueApiTokenInboxMessage({
        tokenId: minted.body.apiToken.id,
        text,
        senderAgentId: "a1",
        sender: () => ({ userId, name: "Worker", roomName: "Lab" }),
      });
    const drain = (body: unknown, key?: string) =>
      bearer(srv, minted.body.token, path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(key ? { "Idempotency-Key": key } : {}),
        },
        body: JSON.stringify(body),
      });
    await send("one");
    await send("two");
    for (const after of [-1, 0.5, "1", null, Number.MAX_SAFE_INTEGER + 1]) {
      const invalid = await drain({ after });
      expect(invalid.status).toBe(400);
      expect((await invalid.json()).error.code).toBe("invalid_after");
    }
    const first = await drain({});
    expect(await first.json()).toMatchObject({
      firstSequence: 1,
      latestSequence: 2,
    });
    const partial = await drain({ after: 1 }, "ack-one");
    const body = await partial.json();
    expect(body.entries.map((m: { sequence: number }) => m.sequence)).toEqual([
      2,
    ]);
    await send("three");
    const replay = await drain({ after: 1 }, "ack-one");
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect(await replay.json()).toEqual(body);
    const fresh = await drain({});
    expect(
      (await fresh.json()).entries.map((m: { sequence: number }) => m.sequence),
    ).toEqual([1, 2, 3]);

    const zero = await drain({ after: 0 });
    expect(
      (await zero.json()).entries.map((m: { sequence: number }) => m.sequence),
    ).toEqual([1, 2, 3]);
  });

  it("records token sends and replies once when the send is replayed", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const target = await spawn(
      srv,
      "Target",
      srv.agentManager.getRooms()[0].id,
      0,
      owner.username,
      getUserByName(owner.username)!.id,
    );
    const minted = await mintThroughApi(srv, owner.rawSessionId);
    const request = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "send-once",
      },
      body: JSON.stringify({ text: "request once" }),
    };
    const path = `/api/agents/${target.id}/messages`;
    const sent = await bearer(srv, minted.body.token, path, request);
    expect(sent.status).toBe(200);
    const sentBody = await sent.json();
    const replay = await bearer(srv, minted.body.token, path, request);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect(await replay.json()).toEqual(sentBody);
    const reply = await bearer(
      srv,
      mintAgentToken(target.id, getUserByName(owner.username)!.id),
      `/api/api-token-inboxes/${minted.body.apiToken.id}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "reply once" }),
      },
    );
    expect(reply.status).toBe(200);
    const read = await bearer(
      srv,
      minted.body.token,
      "/api/me/api-token-inbox/drain",
      { method: "POST" },
    );
    expect((await read.json()).entries).toMatchObject([
      {
        direction: "to_agent",
        sequence: 1,
        id: sentBody.messageId,
        targetAgentId: target.id,
        text: "request once",
      },
      {
        direction: "from_agent",
        sequence: 2,
        senderAgentId: target.id,
        text: "reply once",
      },
    ]);
    const conflict = await bearer(srv, minted.body.token, path, {
      ...request,
      body: JSON.stringify({ text: "different" }),
    });
    expect(conflict.status).toBe(409);
  });

  it("rejects clientMessageId for API token sends", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const target = await spawn(
      srv,
      "Target",
      srv.agentManager.getRooms()[0].id,
    );
    const minted = await mintThroughApi(srv, owner.rawSessionId);
    const response = await bearer(
      srv,
      minted.body.token,
      `/api/agents/${target.id}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "must not arrive",
          clientMessageId: "client-1",
        }),
      },
    );
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe(
      "client_message_id_not_supported",
    );
    expect(
      srv.agentManager
        .getAgentLogs(target.id)
        .filter((entry) => entry.kind === "user_message"),
    ).toHaveLength(0);
  });
});
