// Phase 3d slice 7 - agent-lifecycle REST contract.
//
// HTTP-contract layer for the agent-lifecycle mutations cut over from WS in
// slice 7, except the edit (routes-agents-update.test.ts) and the spawn
// (routes-agents-spawn*.test.ts). Pins status codes + guard behavior for the
// cores built in server/routes/handlers/agents.ts.
//
//   7a: the FIRE-AND-FORGET mutations
//   (kill/abort/move/swapDesks/setTopic/regenerateTopic). agentParam(:id) resolves an
//   agent to its room and checks access, so a NON-EXISTENT or INACCESSIBLE agent
//   both collapse to a uniform 403 (no existence oracle) - even for an owner,
//   since roomIdForAgent(missing) is null before the owner rule is consulted.
//   move requires BOTH source-agent and target-room access; swapDesks requires
//   room access. The per-recipient projection of the move (and the two-guard
//   cross-room ACL) is frozen in projection.test.ts.
//
// Seam: startTestServer() - real auth + the /api executor. Zero LLM (the
// FakeBackend auto-completes), so spawn/kill/move are deterministic.

import { describe, it, expect, afterEach } from "bun:test";
import { removeClaudeCloudEntry } from "../claude-cloud-entries.ts";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { getUserByName } from "../users.ts";
import { DESK_COUNT, isBackSeat } from "../../shared/desks.ts";
import { errCode, req, spawnAt } from "./routes-agents-fixture.ts";

let server: TestServer | null = null;

afterEach(async () => {
  await server?.stop();
  server = null;
  removeClaudeCloudEntry({ office: true });
});

describe("agents.kill REST (Phase 3d slice 7a)", () => {
  it("owner kills a live agent -> 204; agent leaves the live set", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0);
    const res = await req(srv, "DELETE", `/api/agents/${x.id}`, {
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(204);
    expect(srv.agentManager.getAllAgents().some((a) => a.id === x.id)).toBe(
      false,
    );
  });

  it("owner + nonexistent agent -> uniform 403 (no existence oracle)", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const res = await req(srv, "DELETE", "/api/agents/nope", {
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(403);
  });

  it("member with no access -> 403; agent untouched", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const member = await srv.seedMember("Mia");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0);
    const res = await req(srv, "DELETE", `/api/agents/${x.id}`, {
      rawSessionId: member.rawSessionId,
    });
    expect(res.status).toBe(403);
    expect(srv.agentManager.getAllAgents().some((a) => a.id === x.id)).toBe(
      true,
    );
  });
});

describe("agents.move REST (Phase 3d slice 7a)", () => {
  it("owner moves an agent -> 200 { agent } with the new roomId", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const r2 = srv.agentManager.createRoom("R2");
    const x = await spawnAt(srv, "X", r1, 0);
    const res = await req(srv, "POST", `/api/agents/${x.id}/move`, {
      body: { targetRoomId: r2 },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(200);
    const agent = (res.body as { agent?: { roomId?: string } }).agent;
    expect(agent?.roomId).toBe(r2);
    expect(srv.agentManager.getAgent(x.id)?.roomId).toBe(r2);
  });

  it("same-room move -> 200 { agent } (idempotent no-op, not a 404)", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0);
    const res = await req(srv, "POST", `/api/agents/${x.id}/move`, {
      body: { targetRoomId: r1 },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(200);
    expect((res.body as { agent?: { roomId?: string } }).agent?.roomId).toBe(
      r1,
    );
  });

  it("owner + nonexistent target room -> 404 room_not_found (rule-based access passes the guard; the dep disambiguates)", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0);
    const res = await req(srv, "POST", `/api/agents/${x.id}/move`, {
      body: { targetRoomId: "no-such-room" },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(404);
    expect(errCode(res.body)).toBe("room_not_found");
    expect(srv.agentManager.getAgent(x.id)?.roomId).toBe(r1); // untouched
  });

  // Task 5b503e32: a full front no longer refuses a move; the agent takes a
  // back room seat. Every room has one (task e2fb9fa0).
  it("target room with a full front -> 200, the agent takes a back room seat", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const r2 = srv.agentManager.createRoom("R2");
    for (let d = 0; d < 8; d++) await spawnAt(srv, `F${d}`, r2, d); // fill r2
    const x = await spawnAt(srv, "X", r1, 0);
    const res = await req(srv, "POST", `/api/agents/${x.id}/move`, {
      body: { targetRoomId: r2 },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(200);
    const moved = srv.agentManager.getAgent(x.id);
    expect(moved?.roomId).toBe(r2);
    expect(isBackSeat(moved?.desk ?? -1)).toBe(true);
  });
});

describe("rooms.swapDesks REST (Phase 3d slice 7a)", () => {
  it("owner swaps two desks -> 204; the agents trade desks", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const a = await spawnAt(srv, "A", r1, 0);
    const b = await spawnAt(srv, "B", r1, 1);
    const res = await req(srv, "POST", `/api/rooms/${r1}/swap-desks`, {
      body: { deskA: 0, deskB: 1 },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(204);
    expect(srv.agentManager.getAgent(a.id)?.desk).toBe(1);
    expect(srv.agentManager.getAgent(b.id)?.desk).toBe(0);
  });

  it("missing desk indices -> 422 invalid_desks", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const res = await req(srv, "POST", `/api/rooms/${r1}/swap-desks`, {
      body: {},
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(422);
    expect(errCode(res.body)).toBe("invalid_desks");
  });

  it("member with no room access -> 403", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const member = await srv.seedMember("Mia");
    const r1 = srv.agentManager.getRooms()[0].id;
    await spawnAt(srv, "A", r1, 0);
    await spawnAt(srv, "B", r1, 1);
    const res = await req(srv, "POST", `/api/rooms/${r1}/swap-desks`, {
      body: { deskA: 0, deskB: 1 },
      rawSessionId: member.rawSessionId,
    });
    expect(res.status).toBe(403);
  });
});

describe("agents.setTopic / regenerateTopic REST (Phase 3d slice 7a)", () => {
  it("owner sets a topic -> 204; the topic lands; DELETE asks for a new one -> 204", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0);
    const res = await req(srv, "PUT", `/api/agents/${x.id}/topic`, {
      body: { topic: "Refactor planning" },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(204);
    expect(srv.agentManager.getAgent(x.id)?.topic).toBe("Refactor planning");
    // The regenerate route has a handler (an unwired row is the generic 404).
    const regenerate = await req(srv, "DELETE", `/api/agents/${x.id}/topic`, {
      rawSessionId: owner.rawSessionId,
    });
    expect(regenerate.status).toBe(204);
  });

  it("missing topic -> 422 invalid_topic (malformed body, not an empty-topic write)", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0);
    const res = await req(srv, "PUT", `/api/agents/${x.id}/topic`, {
      body: {},
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(422);
    expect(errCode(res.body)).toBe("invalid_topic");
    expect(srv.agentManager.getAgent(x.id)?.topic).toBe(null);
  });
});

describe("agents.revive REST (Phase 3d slice 7b)", () => {
  // Task e87d9c7d: revive shape-checks the desk range like spawn. The core
  // rejected an off-grid desk too, but as "That desk is no longer free." -
  // telling the member a desk was occupied when it doesn't exist at all.
  it("out-of-range desk -> 422 invalid_desk, and the agent stays dead", async () => {
    const srv = await startTestServer({
      fakeBackend: new FakeBackend({ session: { autoSystemInit: false } }),
    });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "K", r1, 0);
    await srv.agentManager.kill(x.id);
    for (const desk of [DESK_COUNT, -1]) {
      const res = await req(srv, "POST", `/api/agents/${x.id}/revive`, {
        body: { roomId: r1, desk },
        rawSessionId: owner.rawSessionId,
      });
      expect(res.status).toBe(422);
      expect(errCode(res.body)).toBe("invalid_desk");
    }
    expect(srv.agentManager.getAgent(x.id)).toBeUndefined();
  });
});

describe("agents.readInstructions REST (task 68891fa1)", () => {
  // The sanctioned read half of the read-then-PATCH flow: GET
  // /api/agents/:id/instructions -> { instructions, version }. Nil-decided policy pinned here: the read is
  // `authenticated` + room access - EVERY agent (privileged or not) may read
  // any agent it can see; privilege gates only the WRITE (agents.update), and
  // the version token is a lost-update guard, not an authorization mechanism.

  // Spawn an agent MANAGED BY a specific user, so its bearer token carries
  // that user's room access (an unowned agent's token has access to nothing).
  async function spawnOwnedBy(
    srv: TestServer,
    name: string,
    roomId: string,
    desk: number,
    username: string,
    customInstructions?: string,
  ) {
    const user = getUserByName(username);
    if (!user) throw new Error(`unknown user: ${username}`);
    const a = await srv.agentManager.spawn(
      name,
      srv.workDir,
      "default",
      desk,
      customInstructions,
      roomId,
      undefined,
      undefined,
      undefined,
      username,
      "claude",
      undefined,
      user.id,
    );
    if (!a) throw new Error(`spawn failed: ${name}`);
    return a;
  }

  it("a NON-privileged agent bearer reads a room-mate's blob + version -> 200 (reads are not privilege-gated)", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const target = await spawnOwnedBy(
      srv,
      "Target",
      r1,
      0,
      owner.username,
      "be terse",
    );
    const reader = await spawnOwnedBy(srv, "Reader", r1, 1, owner.username);
    const token = getAgentTokenRaw(reader.id);
    if (!token) throw new Error("agent token not minted on spawn");
    const res = await req(srv, "GET", `/api/agents/${target.id}/instructions`, {
      bearer: token,
    });
    expect(res.status).toBe(200);
    const version = srv.agentManager.getAgent(
      target.id,
    )!.customInstructionsVersion;
    expect(res.body).toEqual({ instructions: "be terse", version });
  });

  it("an agent bearer without room access to the target -> uniform 403 (same for a nonexistent id - no existence oracle)", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const member = await srv.seedMember("Mia"); // no room grants
    const r1 = srv.agentManager.getRooms()[0].id;
    const target = await spawnOwnedBy(srv, "Target", r1, 0, owner.username);
    // Reader is managed by the grant-less member, so its token can't see r1.
    const reader = await spawnOwnedBy(srv, "Reader", r1, 1, member.username);
    const token = getAgentTokenRaw(reader.id)!;
    const denied = await req(
      srv,
      "GET",
      `/api/agents/${target.id}/instructions`,
      { bearer: token },
    );
    expect(denied.status).toBe(403);
    const missing = await req(
      srv,
      "GET",
      "/api/agents/agent-0-none/instructions",
      { bearer: token },
    );
    expect(missing.status).toBe(403);
  });
});

describe("agents.readSystemPrompt REST (task 08d22e38)", () => {
  it("a member without room access gets the instructions-read convention: 403 for existing and missing ids", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const member = await srv.seedMember("Mia");
    const roomId = srv.agentManager.getRooms()[0].id;
    const target = await spawnAt(srv, "Hidden prompt", roomId, 0);
    const denied = await req(
      srv,
      "GET",
      `/api/agents/${target.id}/system-prompt`,
      { rawSessionId: member.rawSessionId },
    );
    expect(denied.status).toBe(403);
    const missing = await req(
      srv,
      "GET",
      "/api/agents/agent-0-none/system-prompt",
      { rawSessionId: member.rawSessionId },
    );
    expect(missing.status).toBe(403);
  });
});

// The preview must compose draft fields without persisting any of them.
describe("agents.previewSystemPrompt REST", () => {
  it("previews edits, cleared memory, and a new agent without saving", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const roomId = srv.agentManager.getRooms()[0].id;
    const manager = await srv.seedMember("Original manager");
    const target = (await srv.agentManager.spawn(
      "Saved name",
      srv.workDir,
      "default",
      0,
      undefined,
      roomId,
      undefined,
      undefined,
      undefined,
      manager.username,
      "claude",
      undefined,
      getUserByName(manager.username)!.id,
    ))!;
    const memoryDir = join(srv.stateRoot, "memory", "agents");
    mkdirSync(memoryDir, { recursive: true });
    writeFileSync(
      join(memoryDir, `${target.id}.md`),
      "Saved memory sentinel\n",
    );
    const draft = {
      agentId: target.id,
      roomId,
      name: "Draft name sentinel",
      agentType: "codex",
      instructions: "Draft instructions sentinel",
      privileged: false,
      memory: "Draft memory sentinel",
    };
    const preview = (body: unknown) =>
      req(srv, "POST", "/api/agents/system-prompt-preview", {
        rawSessionId: owner.rawSessionId,
        body,
      });
    const edited = await preview(draft);
    expect(edited.status).toBe(200);
    const text = (edited.body as { prompt: string }).prompt;
    expect(text).toContain("Original manager");
    expect(text).toContain("Draft name sentinel");
    expect(text).toContain("Draft instructions sentinel");
    expect(text).toContain("Draft memory sentinel");
    expect(text).not.toContain("Saved memory sentinel");
    const cleared = await preview({ ...draft, memory: "" });
    expect((cleared.body as { prompt: string }).prompt).not.toContain(
      "Saved memory sentinel",
    );
    const saved = await req(
      srv,
      "GET",
      `/api/agents/${target.id}/system-prompt`,
      { rawSessionId: owner.rawSessionId },
    );
    expect((saved.body as { prompt: string }).prompt).toContain(
      "Saved memory sentinel",
    );
    expect((saved.body as { prompt: string }).prompt).not.toContain(
      "Draft instructions sentinel",
    );
    expect(srv.agentManager.getAgent(target.id)?.name).toBe("Saved name");
    const count = srv.agentManager.getAllAgents().length;
    const spawned = await preview({ ...draft, agentId: undefined });
    expect(spawned.status).toBe(200);
    expect((spawned.body as { prompt: string }).prompt).toContain("new-agent");
    expect((spawned.body as { prompt: string }).prompt).toContain("Morgan");
    expect((spawned.body as { prompt: string }).prompt).not.toContain(
      "Draft memory sentinel",
    );
    expect(srv.agentManager.getAllAgents().length).toBe(count);
  });

  it("rejects inaccessible rooms, mismatched agents, and malformed draft fields", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const member = await srv.seedMember("Mia");
    const roomId = srv.agentManager.getRooms()[0].id;
    const draft = {
      roomId,
      name: "Draft",
      agentType: "claude",
      instructions: "",
      privileged: false,
    };
    const preview = (body: unknown, rawSessionId = owner.rawSessionId) =>
      req(srv, "POST", "/api/agents/system-prompt-preview", {
        rawSessionId,
        body,
      });
    expect((await preview(draft, member.rawSessionId)).status).toBe(403);
    expect((await preview({ ...draft, agentId: "missing-agent" })).status).toBe(
      403,
    );
    const otherRoom = srv.agentManager.createRoom("Other");
    const target = await spawnAt(srv, "Other room", otherRoom, 0);
    expect((await preview({ ...draft, agentId: target.id })).status).toBe(403);
    for (const invalid of [
      { memory: 42 },
      { agentType: "bad" },
      { name: [] },
      { privileged: "true" },
      { instructions: null },
      // A mode or sandbox the engine does not have (task 11e311db).
      { permissionMode: "never" },
      { permissionMode: "plan" },
      { permissionMode: 1 },
      { agentType: "codex", permissionMode: "bypassPermissions" },
      { agentType: "codex", codexSandbox: "everything" },
    ]) {
      expect((await preview({ ...draft, ...invalid })).status).toBe(422);
    }
  });
});
