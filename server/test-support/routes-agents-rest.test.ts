// Phase 3d slice 7 - agent-lifecycle REST contract.
//
// HTTP-contract layer for the agent-lifecycle mutations cut over from WS in
// slice 7. Pins status codes + guard behavior for the cores built in
// server/routes/handlers/agents.ts.
//
//   7a (this file's first blocks): the FIRE-AND-FORGET mutations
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

import { describe, it, expect, afterEach, setSystemTime } from "bun:test";
import { removeClaudeCloudEntry } from "../claude-cloud-entries.ts";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { join } from "path";
import { homedir } from "os";
import { claudeProjectDir, resolveCwd } from "../cwd-utils.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import type { StartServerOpts } from "../isomux-office.ts";
import { FakeBackend } from "./fake-backend.ts";
import {
  loadAgentHistory,
  loadAgents,
  loadRecentCwds,
} from "../persistence.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import {
  SPAWN_RATE_LIMIT,
  SPAWN_RATE_WINDOW_MS,
} from "../spawn-agent-limits.ts";
import { getUserByName, updateUserById } from "../users.ts";
import { AUTO_HANDOFF_DEFAULT_TOKENS } from "../../shared/auto-handoff.ts";
import { DESK_COUNT, isBackSeat } from "../../shared/desks.ts";
import { CODEX_MODELS, FAMILY_TO_MODEL } from "../../shared/types.ts";
import type {
  AgentPermissionMode,
  BackendModelWire,
} from "../../shared/types.ts";

let server: TestServer | null = null;

afterEach(async () => {
  await server?.stop();
  server = null;
  removeClaudeCloudEntry({ office: true });
});

interface Res {
  status: number;
  body: unknown;
}

async function req(
  srv: TestServer,
  method: string,
  path: string,
  init: { body?: unknown; rawSessionId?: string; bearer?: string } = {},
): Promise<Res> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (init.bearer) headers["Authorization"] = `Bearer ${init.bearer}`;
  const res = await srv.http(path, {
    method,
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    rawSessionId: init.rawSessionId,
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

const errCode = (body: unknown): string | undefined =>
  (body as { error?: { code?: string } }).error?.code;

// Spawn directly via the core (transport-agnostic setup), at an explicit desk.
async function spawnAt(
  srv: TestServer,
  name: string,
  roomId: string,
  desk: number,
) {
  const a = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    desk,
    undefined,
    roomId,
  );
  if (!a) throw new Error(`spawn failed: ${name}`);
  return a;
}

// A cwd edit of a Claude agent with a live session that fails after its
// mirror changed: the transcript is in the old folder (so the move goes),
// and the resume in the new folder is refused, so the edit rolls back.
function failResumeAfterMove(
  srv: TestServer,
  agentId: string,
  cwd: string,
): void {
  const sessionId = srv.agentManager.getCurrentSessionId(agentId)!;
  const session = srv.fakeBackend.sessions.find(
    (s) => s.sessionId === sessionId,
  )!;
  const project = claudeProjectDir(cwd, session.opts.env);
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, `${sessionId}.jsonl`), "{}\n");
  srv.fakeBackend.setSessionResumableError(
    sessionId,
    "injected resume failure",
  );
}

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

describe("agents.spawn REST (Phase 3d slice 7b)", () => {
  const spawnBody = (
    srv: TestServer,
    name: string,
    roomId: string,
    desk: number,
  ) => ({
    name,
    cwd: srv.workDir,
    roomId,
    desk,
    permissionMode: "default" as const,
  });

  it("owner spawns -> 201 { agent } in the target room", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const res = await req(srv, "POST", "/api/agents", {
      body: spawnBody(srv, "Aria", r1, 0),
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(201);
    const agent = (
      res.body as { agent?: { id?: string; name?: string; roomId?: string } }
    ).agent;
    expect(agent?.name).toBe("Aria");
    expect(agent?.roomId).toBe(r1);
    expect(
      srv.agentManager.getAllAgents().some((a) => a.id === agent!.id),
    ).toBe(true);
  });

  it("agent-driven OpenCode spawn defaults to Bypass while explicit Ask round-trips", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const ownerRecord = getUserByName(owner.username);
    if (!ownerRecord) throw new Error("seeded owner record missing");
    const r1 = srv.agentManager.getRooms()[0].id;
    const operator = await srv.agentManager.spawn(
      "Operator",
      srv.workDir,
      "default",
      0,
      undefined,
      r1,
      undefined,
      "sonnet",
      undefined,
      owner.username,
      "claude",
      undefined,
      ownerRecord.id,
    );
    if (!operator) throw new Error("operator spawn failed");
    expect(operator.userId).toBe(ownerRecord.id);
    await srv.agentManager.setPrivileged(operator.id, true);
    const bearer = getAgentTokenRaw(operator.id);
    if (!bearer) throw new Error("operator token missing");
    const base = {
      cwd: srv.workDir,
      roomId: r1,
      modelFamily: "provider/model",
      effort: "high" as const,
      agentType: "opencode" as const,
    };

    const omitted = await req(srv, "POST", "/api/agents", {
      bearer,
      body: { ...base, name: "BypassDefault", desk: 1 },
    });
    expect(omitted.status).toBe(201);
    expect(
      (omitted.body as { agent: { permissionMode: string } }).agent
        .permissionMode,
    ).toBe("bypassPermissions");

    const ask = await req(srv, "POST", "/api/agents", {
      bearer,
      body: {
        ...base,
        name: "ExplicitAsk",
        desk: 2,
        permissionMode: "default",
      },
    });
    expect(ask.status).toBe(201);
    expect(
      (ask.body as { agent: { permissionMode: string } }).agent.permissionMode,
    ).toBe("default");
  });

  it("duplicate name -> 409 name_taken (field hint for the dialog)", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    await spawnAt(srv, "Dup", r1, 0);
    const res = await req(srv, "POST", "/api/agents", {
      body: spawnBody(srv, "Dup", r1, 1),
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(409);
    expect(errCode(res.body)).toBe("name_taken");
  });

  // Task 5b503e32: a full front no longer refuses a spawn; the agent takes a
  // back room seat. Every room has one (task e2fb9fa0).
  it("full front -> 201, the agent takes a back room seat", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    for (let d = 0; d < 8; d++) await spawnAt(srv, `Fill${d}`, r1, d);
    const res = await req(srv, "POST", "/api/agents", {
      body: spawnBody(srv, "Extra", r1, 0),
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(201);
    const desk = (res.body as { agent: { desk: number } }).agent.desk;
    expect(isBackSeat(desk)).toBe(true);
  });

  it("member without access to the target room -> 403 (bodyRoom guard)", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const member = await srv.seedMember("Mia");
    const r1 = srv.agentManager.getRooms()[0].id;
    const res = await req(srv, "POST", "/api/agents", {
      body: spawnBody(srv, "X", r1, 0),
      rawSessionId: member.rawSessionId,
    });
    expect(res.status).toBe(403);
  });

  it("malformed optional field -> 422 invalid_request (not a 500)", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const res = await req(srv, "POST", "/api/agents", {
      body: { name: "X", cwd: srv.workDir, roomId: r1, desk: 0, outfit: 123 },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(422);
    expect(errCode(res.body)).toBe("invalid_request");
  });

  it("owner + nonexistent roomId -> 404 room_not_found, NOT a silent spawn into rooms[0]", async () => {
    // An owner's rule-based bodyRoom access passes ANY room id, so the bogus id
    // reaches the core. Before the fix, OfficeState.spawn coerced it to
    // rooms[0]; now it is rejected and the dep disambiguates to room_not_found.
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const res = await req(srv, "POST", "/api/agents", {
      body: spawnBody(srv, "Ghost", "no-such-room", 0),
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(404);
    expect(errCode(res.body)).toBe("room_not_found");
    // Nothing landed anywhere - especially not in rooms[0].
    expect(srv.agentManager.getAllAgents().length).toBe(0);
  });

  it("claude agentType (default) + Codex modelFamily -> 422 invalid_model_family, NOT a silent default-model spawn", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const res = await req(srv, "POST", "/api/agents", {
      body: { ...spawnBody(srv, "Mismatch", r1, 0), modelFamily: "gpt-5.5" },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(422);
    expect(errCode(res.body)).toBe("invalid_model_family");
    expect(srv.agentManager.getAllAgents().length).toBe(0);
  });

  it("spawn derives modelFamily from a concrete Claude model", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const roomId = srv.agentManager.getRooms()[0].id;
    const res = await req(srv, "POST", "/api/agents", {
      body: {
        ...spawnBody(srv, "Derived", roomId, 0),
        model: FAMILY_TO_MODEL.fable,
      },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(201);
    expect(
      (res.body as { agent: { modelFamily: string } }).agent.modelFamily,
    ).toBe("fable");
  });

  it("spawns a dormant OpenCode agent with a composite model through REST", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const roomId = srv.agentManager.getRooms()[0].id;
    const res = await req(srv, "POST", "/api/agents", {
      body: {
        ...spawnBody(srv, "OpenCode tracer", roomId, 0),
        agentType: "opencode",
        modelFamily: "gate/gate-model",
      },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(201);
    const agent = (
      res.body as {
        agent: {
          agentType: string;
          dormant: boolean;
        };
      }
    ).agent;
    expect(agent).toMatchObject({
      agentType: "opencode",
      dormant: true,
    });
  });

  it("Codex spawn without permission fields gets the agent defaults", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const roomId = srv.agentManager.getRooms()[0].id;
    const res = await req(srv, "POST", "/api/agents", {
      body: {
        name: "Default Codex",
        cwd: srv.workDir,
        roomId,
        desk: 0,
        agentType: "codex",
        modelFamily: "gpt-5.5",
      },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(201);
    const agent = (
      res.body as { agent: { permissionMode: string; codexSandbox: string } }
    ).agent;
    expect(agent.permissionMode).toBe("never");
    expect(agent.codexSandbox).toBe("danger-full-access");
  });
});

describe("agents.update REST (Phase 3d slice 7b)", () => {
  it("owner edits -> 200 { agent } with the change applied", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0);
    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: { name: "Renamed" },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(200);
    expect((res.body as { agent?: { name?: string } }).agent?.name).toBe(
      "Renamed",
    );
    expect(srv.agentManager.getAgent(x.id)?.name).toBe("Renamed");
  });

  it("PATCH switches automatic handoff off, which persists; on is the default and stores nothing; a non-boolean is 422", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const x = await spawnAt(srv, "Auto", srv.agentManager.getRooms()[0].id, 0);
    const persisted = () =>
      loadAgents()
        .flatMap((r) => r.agents)
        .find((a) => a.id === x.id);
    const patch = (body: Record<string, unknown>) =>
      req(srv, "PATCH", `/api/agents/${x.id}`, {
        body,
        rawSessionId: owner.rawSessionId,
      });
    // A fresh spawn is on and stores no switch.
    expect(srv.agentManager.getAgent(x.id)?.autoHandoff).not.toBe(false);
    expect(persisted()).toBeDefined();
    expect(persisted()).not.toHaveProperty("autoHandoff");

    const bad = await patch({ autoHandoff: "yes" });
    expect(bad.status).toBe(422);
    expect(srv.agentManager.getAgent(x.id)?.autoHandoff).not.toBe(false);

    // Off is stored as an explicit false, in the agent file and in the
    // history snapshot of live agents.
    const off = await patch({ autoHandoff: false });
    expect(off.status).toBe(200);
    expect(
      (off.body as { agent: { autoHandoff?: boolean } }).agent.autoHandoff,
    ).toBe(false);
    expect(srv.agentManager.getAgent(x.id)?.autoHandoff).toBe(false);
    expect(persisted()?.autoHandoff).toBe(false);
    expect(loadAgentHistory()[x.id]?.autoHandoff).toBe(false);

    // Back on: nothing stored again.
    const on = await patch({ autoHandoff: true });
    expect(on.status).toBe(200);
    expect(srv.agentManager.getAgent(x.id)?.autoHandoff).not.toBe(false);
    expect(persisted()).not.toHaveProperty("autoHandoff");
    expect(loadAgentHistory()[x.id]).toBeDefined();
    expect(loadAgentHistory()[x.id]).not.toHaveProperty("autoHandoff");
  });

  it("PATCH sets the automatic handoff token value in range; it persists only off the default; anything else is 422", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const x = await spawnAt(
      srv,
      "Tokens",
      srv.agentManager.getRooms()[0].id,
      0,
    );
    const tokens = () => srv.agentManager.getAgent(x.id)?.autoHandoffTokens;
    const persisted = () =>
      loadAgents()
        .flatMap((r) => r.agents)
        .find((a) => a.id === x.id);
    const patch = (body: Record<string, unknown>) =>
      req(srv, "PATCH", `/api/agents/${x.id}`, {
        body,
        rawSessionId: owner.rawSessionId,
      });
    expect(persisted()).toBeDefined();
    expect(persisted()).not.toHaveProperty("autoHandoffTokens");

    const set = await patch({ autoHandoffTokens: 300_000 });
    expect(set.status).toBe(200);
    expect(
      (set.body as { agent: { autoHandoffTokens?: number } }).agent
        .autoHandoffTokens,
    ).toBe(300_000);
    expect(persisted()?.autoHandoffTokens).toBe(300_000);

    // Not an integer, or outside the sanity range: rejected, nothing changes.
    for (const bad of ["300000", 300_000.5, 49_999, 10_000_001, true, -1]) {
      const res = await patch({ autoHandoffTokens: bad });
      expect({ bad, status: res.status, code: errCode(res.body) }).toEqual({
        bad,
        status: 422,
        code: "invalid_request",
      });
      expect(tokens()).toBe(300_000);
    }

    // Both ends of the range are accepted.
    expect((await patch({ autoHandoffTokens: 50_000 })).status).toBe(200);
    expect(tokens()).toBe(50_000);
    expect((await patch({ autoHandoffTokens: 10_000_000 })).status).toBe(200);
    expect(tokens()).toBe(10_000_000);
    // null is tolerated, as for the other fields, and changes nothing.
    expect(
      (await patch({ autoHandoffTokens: null, name: "Still" })).status,
    ).toBe(200);
    expect(tokens()).toBe(10_000_000);

    // Back at the default: nothing stored.
    const standard = AUTO_HANDOFF_DEFAULT_TOKENS;
    expect((await patch({ autoHandoffTokens: standard })).status).toBe(200);
    expect(tokens() ?? standard).toBe(standard);
    expect(persisted()).not.toHaveProperty("autoHandoffTokens");
  });

  it("an engine switch carries the automatic handoff token value saved with it", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const x = await spawnAt(
      srv,
      "Switch",
      srv.agentManager.getRooms()[0].id,
      0,
    );
    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: {
        agentType: "codex",
        modelFamily: "gpt-5.5",
        autoHandoff: true,
        autoHandoffTokens: 300_000,
      },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(200);
    const after = srv.agentManager.getAgent(x.id);
    expect(after?.agentType).toBe("codex");
    expect(after?.autoHandoff).not.toBe(false);
    expect(after?.autoHandoffTokens).toBe(300_000);
  });

  // Task 2b42971b: the resume after a usage limit is an office setting. A
  // client from before it (an open tab) that still sends the agent's switch
  // gets its other fields saved, and the agent stores no switch.
  it("PATCH with the old per-agent limitResume field saves the rest and stores no switch", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const x = await spawnAt(
      srv,
      "Resume",
      srv.agentManager.getRooms()[0].id,
      0,
    );
    const persisted = () =>
      loadAgents()
        .flatMap((r) => r.agents)
        .find((a) => a.id === x.id);
    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: { name: "Renamed", limitResume: false },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(200);
    expect(persisted()?.name).toBe("Renamed");
    expect(persisted()).not.toHaveProperty("limitResume");
    expect(srv.agentManager.getAgent(x.id)).not.toHaveProperty("limitResume");
  });

  it("PATCH carries costume through the existing outfit update", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const x = await spawnAt(
      srv,
      "Costume",
      srv.agentManager.getRooms()[0].id,
      0,
    );
    const original = srv.agentManager.getAgent(x.id)!.outfit;
    const outfit = { ...original, costume: "doctor" as const };
    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: { outfit },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(200);
    expect((res.body as { agent: { outfit: unknown } }).agent.outfit).toEqual(
      outfit,
    );
    expect(srv.agentManager.getAgent(x.id)!.outfit).toEqual(outfit);
  });

  it("PATCH flips a dormant OpenCode agent from bypass back to default", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const roomId = srv.agentManager.getRooms()[0].id;
    const spawned = await req(srv, "POST", "/api/agents", {
      body: {
        name: "OpenCode flip",
        cwd: srv.workDir,
        roomId,
        desk: 0,
        agentType: "opencode",
        modelFamily: "gate/gate-model",
        permissionMode: "bypassPermissions",
      },
      rawSessionId: owner.rawSessionId,
    });
    expect(spawned.status).toBe(201);
    const spawnedAgent = (
      spawned.body as { agent: { id: string; permissionMode: string } }
    ).agent;
    // An explicit OpenCode bypass survives the REST spawn.
    expect(spawnedAgent.permissionMode).toBe("bypassPermissions");
    const agentId = spawnedAgent.id;
    const patched = await req(srv, "PATCH", `/api/agents/${agentId}`, {
      body: { permissionMode: "default" },
      rawSessionId: owner.rawSessionId,
    });
    expect(patched.status).toBe(200);
    expect(srv.agentManager.getAgent(agentId)?.permissionMode).toBe("default");
  });

  it("invalid cwd -> 400 invalid_cwd", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0);
    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: { cwd: "/no/such/dir/anywhere" },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(400);
    expect(errCode(res.body)).toBe("invalid_cwd");
  });

  it("member with no access -> 403", async () => {
    const srv = await startTestServer();
    server = srv;
    await srv.seedOwner("Morgan");
    const member = await srv.seedMember("Mia");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0);
    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: { name: "Z" },
      rawSessionId: member.rawSessionId,
    });
    expect(res.status).toBe(403);
  });

  it("malformed body field -> 422 invalid_request (not a 500); agent untouched", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0);
    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: { name: 123 }, // truthy non-string would break the string path
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(422);
    expect(errCode(res.body)).toBe("invalid_request");
    expect(srv.agentManager.getAgent(x.id)?.name).toBe("X");
  });

  it("PATCH modelFamily alone with a wrong-engine value -> 422 invalid_model_family; agent untouched", async () => {
    // Before the fix this was silently coerced to the Claude default (i.e. the
    // PATCH was ignored or, worse, changed the model to the default).
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0); // claude agent
    const before = srv.agentManager.getAgent(x.id)?.modelFamily;
    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: { modelFamily: "gpt-5.5" },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(422);
    expect(errCode(res.body)).toBe("invalid_model_family");
    expect(srv.agentManager.getAgent(x.id)?.modelFamily).toBe(before);
  });

  it("PATCH derives Claude's family when only a concrete model is sent", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const roomId = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", roomId, 0);
    const patched = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: { model: FAMILY_TO_MODEL.fable },
      rawSessionId: owner.rawSessionId,
    });
    expect(patched.status).toBe(200);
    const listed = await req(srv, "GET", "/agents", {
      rawSessionId: owner.rawSessionId,
    });
    const agent = (listed.body as Array<{ id: string; model: string }>).find(
      (candidate) => candidate.id === x.id,
    );
    expect(agent?.model).toBe(FAMILY_TO_MODEL.fable);
    expect(srv.agentManager.getAgent(x.id)?.modelFamily).toBe("fable");
  });

  it("PATCH derives Claude's concrete model when only modelFamily is sent", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const roomId = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", roomId, 0);
    const patched = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: { modelFamily: "fable" },
      rawSessionId: owner.rawSessionId,
    });
    expect(patched.status).toBe(200);
    expect(srv.agentManager.getAgent(x.id)?.modelFamily).toBe("fable");
    const listed = await req(srv, "GET", "/agents", {
      rawSessionId: owner.rawSessionId,
    });
    const agent = (listed.body as Array<{ id: string; model: string }>).find(
      (candidate) => candidate.id === x.id,
    );
    expect(agent?.model).toBe(FAMILY_TO_MODEL.fable);
  });

  it("PATCH rejects an unmapped Claude model and leaves the agent unchanged", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const roomId = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", roomId, 0);
    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: { model: "claude-nope" },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(422);
    expect(errCode(res.body)).toBe("invalid_model_family");
    expect(srv.agentManager.getAgent(x.id)?.modelFamily).toBe("opus");
  });

  it("PATCH valid cwd + mismatched modelFamily -> 422; NO side effect lands (agent and recent-cwd list untouched)", async () => {
    // Validation-before-side-effects: the cwd in a rejected edit must not be
    // recorded in the persisted recent-cwd list, and no field may change.
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0);
    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: { cwd: "/tmp", modelFamily: "gpt-5.5" }, // cwd valid, family not
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(422);
    expect(errCode(res.body)).toBe("invalid_model_family");
    expect(srv.agentManager.getAgent(x.id)?.cwd).toBe(x.cwd); // untouched
    expect(loadRecentCwds()).not.toContain("/tmp");
  });

  // --- instructions version guard (task 44a2c98d) ----------------------------
  // Blob-bearing PATCHes must echo AgentInfo.customInstructionsVersion as
  // instructionsVersion (read
  // surfaces: the wire object for the UI, GET /api/agents/:id/instructions for
  // agents - pinned in the "agents.readInstructions REST" block below).
  // Scalar-only edits stay version-free (pinned by "owner edits" above, which
  // PATCHes name without a version and gets 200).

  it("PATCH instructions with a STALE version -> 409 version_conflict carrying the CURRENT version; blob untouched", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0);
    // Writer A reads, then writer B saves - A's token is now stale.
    const staleVersion = srv.agentManager.getAgent(
      x.id,
    )!.customInstructionsVersion;
    expect(staleVersion).toMatch(/^[0-9a-f]{12}$/);
    const saved = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: {
        instructions: "B's instructions",
        instructionsVersion: staleVersion,
      },
      rawSessionId: owner.rawSessionId,
    });
    expect(saved.status).toBe(200);
    // Blob and version advance in lockstep on the returned agent.
    const returned = (
      saved.body as {
        agent: {
          customInstructions: string;
          customInstructionsVersion: string;
        };
      }
    ).agent;
    expect(returned.customInstructions).toBe("B's instructions");
    expect(returned.customInstructionsVersion).toMatch(/^[0-9a-f]{12}$/);
    expect(returned.customInstructionsVersion).not.toBe(staleVersion);
    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: {
        instructions: "A's clobber",
        instructionsVersion: staleVersion,
      },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(409);
    const err = (res.body as { error?: { code?: string; version?: string } })
      .error;
    expect(err?.code).toBe("version_conflict");
    expect(err?.version).toBe(
      srv.agentManager.getAgent(x.id)!.customInstructionsVersion,
    );
    expect(srv.agentManager.getAgent(x.id)?.customInstructions).toBe(
      "B's instructions",
    );
  });

  it("failed cwd+instructions edit rolls back blob AND version in LOCKSTEP - the client's old token still works (no false 409)", async () => {
    // Reviewer2 finding (task 44a2c98d): the editAgent rollback snapshot must
    // restore customInstructionsVersion together with customInstructions. If it
    // didn't, a failed combined edit would leave the stored token derived from
    // the REJECTED blob while every client (which never saw an agent_updated -
    // the broadcast is held until the session side effect succeeds) still holds
    // the old token, so their next valid edit would false-409.
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0);
    // Wake the agent so it holds a live session with a sessionId: a cwd change
    // on a session-bearing Claude agent moves the session's .jsonl (put in
    // the test's Claude home, a temp dir) and resumes the session in the new
    // folder; the resume is refused, so the whole edit rolls back (the path
    // under test). A transcript at neither end would not fail the edit: it
    // starts a new conversation (task 3a2de351).
    const enq = srv.agentManager.enqueueMessage(x.id, {
      sender: { kind: "user", username: "tester" },
      text: "wake",
    });
    expect(enq.ok).toBe(true);
    const deadline = Date.now() + 2000;
    while (srv.agentManager.getCurrentSessionId(x.id) === null) {
      if (Date.now() > deadline) throw new Error("wake never set a sessionId");
      await new Promise((r) => setTimeout(r, 10));
    }
    const oldCwd = srv.agentManager.getAgent(x.id)!.cwd;
    const v0 = srv.agentManager.getAgent(x.id)!.customInstructionsVersion;
    failResumeAfterMove(srv, x.id, oldCwd);

    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: {
        cwd: "/tmp",
        instructions: "be terse",
        instructionsVersion: v0,
      },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(400);
    expect(errCode(res.body)).toBe("edit_failed");

    // Rollback restored the PAIR: blob back to null, token back to v0, cwd
    // untouched.
    const after = srv.agentManager.getAgent(x.id)!;
    expect(after.customInstructions).toBeNull();
    expect(after.customInstructionsVersion).toBe(v0);
    expect(after.cwd).toBe(oldCwd);

    // The client's old token is still valid: a plain instructions edit with v0
    // succeeds (this is the assertion that would fail with a token-only bump
    // left behind by the rollback).
    const retry = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: {
        instructions: "be terse",
        instructionsVersion: v0,
      },
      rawSessionId: owner.rawSessionId,
    });
    expect(retry.status).toBe(200);
    expect(srv.agentManager.getAgent(x.id)?.customInstructions).toBe(
      "be terse",
    );
  });

  it("agent_updated broadcast carries the bumped customInstructionsVersion alongside the blob (clients stay current without a refetch)", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0);
    const sock = await srv.connectWs(owner.rawSessionId);
    const version = srv.agentManager.getAgent(x.id)!.customInstructionsVersion;
    await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: {
        instructions: "be terse",
        instructionsVersion: version,
      },
      rawSessionId: owner.rawSessionId,
    });
    await sock.waitFor("agent_updated");
    const evt = sock.messages.find(
      (m) =>
        (m as { type?: string }).type === "agent_updated" &&
        (m as { changes?: { customInstructions?: unknown } }).changes
          ?.customInstructions !== undefined,
    ) as {
      changes: {
        customInstructions: string;
        customInstructionsVersion: string;
      };
    };
    expect(evt.changes.customInstructions).toBe("be terse");
    expect(evt.changes.customInstructionsVersion).toBe(
      srv.agentManager.getAgent(x.id)!.customInstructionsVersion,
    );
  });

  it("PATCH agentType switch validates modelFamily against the NEW engine", async () => {
    // claude -> codex with a Claude family: rejected against the TARGET engine
    // (the caller almost certainly meant a Codex slug), agent untouched.
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0); // claude agent
    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: { agentType: "codex", modelFamily: "opus" },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(422);
    expect(errCode(res.body)).toBe("invalid_model_family");
    expect(srv.agentManager.getAgent(x.id)?.agentType).toBe("claude");
  });

  it("PATCH claude->codex WITH a Codex slug -> 200; the switch lands with that model", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0); // claude agent
    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: { agentType: "codex", modelFamily: "gpt-5.5" },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(200);
    const after = srv.agentManager.getAgent(x.id);
    expect(after?.agentType).toBe("codex");
    expect(after?.modelFamily).toBe("gpt-5.5");
    expect(after?.permissionMode).toBe("never");
    expect(after?.codexSandbox).toBe("danger-full-access");
  });

  it("PATCH claude->codex preserves explicit non-default permission and sandbox values", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0);
    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: {
        agentType: "codex",
        modelFamily: "gpt-5.6-sol",
        effort: "high",
        permissionMode: "on-request",
        codexSandbox: "workspace-write",
      },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(200);
    const after = srv.agentManager.getAgent(x.id);
    expect(after?.agentType).toBe("codex");
    expect(after?.permissionMode).toBe("on-request");
    expect(after?.codexSandbox).toBe("workspace-write");
  });

  // Task f49289bd: an agent switched to Claude with no mode gets the mode a
  // new Claude agent gets, also on a family without Auto.
  it("PATCH codex->claude with no mode -> bypass, also on a family without Auto", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const ownerRecord = getUserByName(owner.username);
    if (!ownerRecord) throw new Error("seeded owner record missing");
    const r1 = srv.agentManager.getRooms()[0].id;
    // The office runs on Bedrock (task e1aabe70: the Model providers entry),
    // in a region with no current Sonnet, where Sonnet is limited.
    const env = await srv.http("/api/me/provider-accounts/claude/cloud", {
      method: "POST",
      rawSessionId: owner.rawSessionId,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scope: "office",
        entry: {
          cloud: "bedrock",
          region: "sa-east-1",
          credential: { kind: "machine" },
        },
      }),
    });
    expect(env.status).toBe(200);
    for (const [desk, modelFamily] of [
      [0, "sonnet"],
      [1, "opus"],
    ] as const) {
      const x = await srv.agentManager.spawn(
        `X${desk}`,
        srv.workDir,
        "never",
        desk,
        undefined,
        r1,
        undefined,
        "gpt-5.5",
        undefined,
        owner.username,
        "codex",
        undefined,
        ownerRecord.id,
      );
      if (!x) throw new Error("codex spawn failed");
      const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
        body: { agentType: "claude", modelFamily },
        rawSessionId: owner.rawSessionId,
      });
      expect(res.status).toBe(200);
      const after = srv.agentManager.getAgent(x.id);
      expect(after?.agentType).toBe("claude");
      expect(after?.modelFamily).toBe(modelFamily);
      if (modelFamily === "sonnet")
        expect(after?.limitedClaudeFamilies).toContain("sonnet");
      expect(after?.permissionMode).toBe("bypassPermissions");
    }
  });

  // Task a7a60fba. The engine switch applies the metadata edit (name/cwd/
  // outfit/instructions) and only THEN hands off to newConversation for the
  // engine change, with no rollback wrapper around the pair. That is safe only
  // as long as nothing between the two can throw - the steps newConversation
  // runs first are each deliberately non-throwing (emitQueueUpdate does no
  // disk I/O; persistQueueState is the best-effort wrapper; persistSessionTopic
  // goes through loadSessionsMap/saveSessionsMap, which swallow their own I/O
  // errors). This pins that, because if any of them starts propagating, the
  // switch half-applies: the new name lands and the engine does not.
  //
  // The failure is induced at the real filesystem rather than through a mock:
  // sessions.json is replaced by a DIRECTORY, so both the read and the atomic
  // write genuinely fail (EISDIR), root or not.
  it("a failing session-topic write does NOT strand an engine switch half-applied", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0); // claude agent
    // persistCurrentSessionTopic only writes when there is a session AND a real
    // topic, so give it both - otherwise the test would pass vacuously. A fresh
    // agent is dormant, so one message is what wakes a session into existence.
    await req(srv, "POST", `/api/agents/${x.id}/messages`, {
      body: { text: "hello" },
      rawSessionId: owner.rawSessionId,
    });
    for (
      let i = 0;
      i < 40 && !srv.agentManager.getCurrentSessionId(x.id);
      i++
    ) {
      await new Promise((r) => setTimeout(r, 25));
    }
    srv.agentManager.setTopic(x.id, "the marmalade problem");
    expect(srv.agentManager.getCurrentSessionId(x.id)).toBeTruthy();
    expect(srv.agentManager.getAgent(x.id)?.topic).toBe(
      "the marmalade problem",
    );

    const sessionsPath = join(srv.stateRoot, "logs", x.id, "sessions.json");
    rmSync(sessionsPath, { force: true });
    mkdirSync(sessionsPath, { recursive: true });
    // Prove the write really is broken now; a passing write would make the
    // assertions below meaningless.
    expect(() => writeFileSync(sessionsPath, "x")).toThrow();

    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: { agentType: "codex", modelFamily: "gpt-5.5", name: "Renamed" },
      rawSessionId: owner.rawSessionId,
    });

    expect(res.status).toBe(200);
    const after = srv.agentManager.getAgent(x.id);
    // Both halves landed: the metadata edit AND the engine change.
    expect(after?.name).toBe("Renamed");
    expect(after?.agentType).toBe("codex");
    expect(after?.modelFamily).toBe("gpt-5.5");
    expect(after?.state).not.toBe("error");
  });

  it("PATCH codex->claude with a Codex slug -> 422 (validated against the NEW engine, both directions)", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await srv.agentManager.spawn(
      "Codexy",
      srv.workDir,
      "on-request",
      0,
      undefined,
      r1,
      undefined,
      "gpt-5.5",
      undefined,
      undefined,
      "codex",
    );
    if (!x) throw new Error("codex spawn failed");
    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: { agentType: "claude", modelFamily: "gpt-5.5" },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(422);
    expect(errCode(res.body)).toBe("invalid_model_family");
    const after = srv.agentManager.getAgent(x.id);
    expect(after?.agentType).toBe("codex");
    expect(after?.modelFamily).toBe("gpt-5.5");
  });

  // Task 45a9040b: an engine switch with no model is checked like a spawn.
  // OpenCode has no default model, so the switch is refused instead of
  // leaving an OpenCode agent with an empty model that fails at its first turn.
  it("PATCH claude->opencode with no model -> 422 invalid_model_family, agent untouched", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0); // claude agent
    const before = srv.agentManager.getAgent(x.id)?.modelFamily;
    expect(srv.agentManager.getAgent(x.id)?.agentType).toBe("claude");
    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: { agentType: "opencode" },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(422);
    expect(errCode(res.body)).toBe("invalid_model_family");
    const after = srv.agentManager.getAgent(x.id);
    expect(after?.agentType).toBe("claude");
    expect(after?.modelFamily).toBe(before);
  });

  it("PATCH codex->claude with no model -> 200 on a Claude default family", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await srv.agentManager.spawn(
      "Codexy",
      srv.workDir,
      "on-request",
      0,
      undefined,
      r1,
      undefined,
      "gpt-5.5",
      undefined,
      undefined,
      "codex",
    );
    if (!x) throw new Error("codex spawn failed");
    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: { agentType: "claude" },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(200);
    const after = srv.agentManager.getAgent(x.id);
    expect(after?.agentType).toBe("claude");
    expect(Object.keys(FAMILY_TO_MODEL)).toContain(after?.modelFamily ?? "");
  });

  // agentType equal to the current engine is no switch: an OpenCode agent's
  // edit that repeats its engine and sends no model must still land.
  it("PATCH an opencode agent with its own agentType and no model -> 200, model kept", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const roomId = srv.agentManager.getRooms()[0].id;
    const spawned = await req(srv, "POST", "/api/agents", {
      body: {
        name: "Oc",
        cwd: srv.workDir,
        roomId,
        desk: 0,
        agentType: "opencode",
        modelFamily: "provider/model",
      },
      rawSessionId: owner.rawSessionId,
    });
    expect(spawned.status).toBe(201);
    const id = (spawned.body as { agent: { id: string } }).agent.id;
    const res = await req(srv, "PATCH", `/api/agents/${id}`, {
      body: { agentType: "opencode", name: "Renamed" },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(200);
    const after = srv.agentManager.getAgent(id);
    expect(after?.name).toBe("Renamed");
    expect(after?.agentType).toBe("opencode");
    expect(after?.modelFamily).toBe("provider/model");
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

// Task a7bdd069: an agent that spawns an agent without naming a mode passes on
// a mode that does not prompt (the full engine table is in
// agent-validators.test.ts). A mode in the request wins; member spawns keep
// their default.
describe("agents.spawn REST: mode of an agent-spawned agent", () => {
  async function setup(
    operatorType: "claude" | "codex",
    operatorMode: AgentPermissionMode,
    operatorSandbox?: "read-only",
  ) {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const ownerRecord = getUserByName(owner.username);
    if (!ownerRecord) throw new Error("seeded owner record missing");
    const r1 = srv.agentManager.getRooms()[0].id;
    const operator = await srv.agentManager.spawn(
      "Operator",
      srv.workDir,
      operatorMode,
      0,
      undefined,
      r1,
      undefined,
      operatorType === "codex" ? "gpt-5.5" : "sonnet",
      undefined,
      owner.username,
      operatorType,
      operatorSandbox,
      ownerRecord.id,
    );
    if (!operator) throw new Error("operator spawn failed");
    expect(operator.permissionMode).toBe(operatorMode);
    await srv.agentManager.setPrivileged(operator.id, true);
    const bearer = getAgentTokenRaw(operator.id);
    if (!bearer) throw new Error("operator token missing");
    const spawn = async (desk: number, extra: Record<string, unknown> = {}) => {
      const res = await req(srv, "POST", "/api/agents", {
        bearer,
        body: {
          name: `Child${desk}`,
          cwd: srv.workDir,
          roomId: r1,
          desk,
          ...extra,
        },
      });
      expect(res.status).toBe(201);
      return (
        res.body as {
          agent: { permissionMode: string; codexSandbox?: string };
        }
      ).agent;
    };
    return { srv, owner, r1, spawn };
  }

  it("a Claude spawner in default mode gets a bypass child, not a prompting one", async () => {
    const { spawn } = await setup("claude", "default");
    expect((await spawn(1)).permissionMode).toBe("bypassPermissions");
  });

  // Task f49289bd: an Auto spawner's child starts in bypass too. Carrying the
  // Auto over would give a child on a family without Auto the Ask mode.
  it("an Auto spawner's child starts in bypass, also on a family without Auto", async () => {
    const { srv, owner, spawn } = await setup("claude", "auto");
    // The office runs on Bedrock (task e1aabe70: the Model providers entry),
    // in a region with no current Sonnet, where Sonnet is limited.
    const env = await srv.http("/api/me/provider-accounts/claude/cloud", {
      method: "POST",
      rawSessionId: owner.rawSessionId,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scope: "office",
        entry: {
          cloud: "bedrock",
          region: "sa-east-1",
          credential: { kind: "machine" },
        },
      }),
    });
    expect(env.status).toBe(200);
    for (const [desk, modelFamily] of [
      [1, "sonnet"],
      [2, "opus"],
    ] as const) {
      const child = await spawn(desk, { modelFamily });
      if (modelFamily === "sonnet")
        expect(
          srv.agentManager.getAllAgents().find((a) => a.name === "Child1")
            ?.limitedClaudeFamilies,
        ).toContain("sonnet");
      expect(child.permissionMode).toBe("bypassPermissions");
    }
  });

  it("a mode in the request wins, including a prompting one", async () => {
    const { spawn } = await setup("claude", "bypassPermissions");
    expect((await spawn(1, { permissionMode: "default" })).permissionMode).toBe(
      "default",
    );
  });

  it("a Codex never spawner passes on its sandbox; a sandbox in the request wins", async () => {
    const { spawn } = await setup("codex", "never", "read-only");
    const codexChild = { agentType: "codex", modelFamily: "gpt-5.5" };
    const inherited = await spawn(1, codexChild);
    expect(inherited.permissionMode).toBe("never");
    expect(inherited.codexSandbox).toBe("read-only");
    const asked = await spawn(2, {
      ...codexChild,
      codexSandbox: "workspace-write",
    });
    expect(asked.permissionMode).toBe("never");
    expect(asked.codexSandbox).toBe("workspace-write");
  });

  it("a member spawn with no mode starts in bypass", async () => {
    const { srv, owner, r1 } = await setup("claude", "default");
    const res = await req(srv, "POST", "/api/agents", {
      rawSessionId: owner.rawSessionId,
      body: { name: "MemberChild", cwd: srv.workDir, roomId: r1, desk: 1 },
    });
    expect(res.status).toBe(201);
    expect(
      (res.body as { agent: { permissionMode: string } }).agent.permissionMode,
    ).toBe("bypassPermissions");
  });
});

// Task 141beeb6: a Codex agent made with no model takes the default of its
// owner's discovered model list, not the static CODEX_MODELS[0], which a login
// can lack. Discovery is the listCodexModels seam (production: model/list).
describe("Codex default model from discovery", () => {
  const FALLBACK = CODEX_MODELS[0].value;
  // The static default is listed and comes first, so only the isDefault rule
  // picks the login's model.
  const LOGIN_MODELS: BackendModelWire[] = [
    { id: FALLBACK, label: FALLBACK, supportedEfforts: [] },
    {
      id: "gpt-login-default",
      label: "Login default",
      isDefault: true,
      supportedEfforts: [],
    },
  ];
  type Discovery = NonNullable<StartServerOpts["listCodexModels"]>;
  type DiscoveryInput = Parameters<Discovery>[0];

  async function setup(
    discover: (input: DiscoveryInput) => Promise<BackendModelWire[]>,
    extra: Partial<StartServerOpts> = {},
  ) {
    const calls: DiscoveryInput[] = [];
    const srv = await startTestServer({
      startServer: {
        listCodexModels: (input) => {
          calls.push(input);
          return discover(input);
        },
        ...extra,
      },
    });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const roomId = srv.agentManager.getRooms()[0].id;
    const userId = getUserByName("Morgan")!.id;
    return { srv, owner, roomId, userId, calls };
  }

  const codexBody = (srv: TestServer, roomId: string, over = {}) => ({
    name: "Cody",
    cwd: srv.workDir,
    roomId,
    desk: 0,
    agentType: "codex",
    permissionMode: "never",
    ...over,
  });

  const spawnedModel = (res: Res) =>
    (res.body as { agent?: { id: string; modelFamily?: string } }).agent;

  it("a spawn with no model takes the login's default, discovered for the spawner", async () => {
    const { srv, owner, roomId, userId, calls } = await setup(
      async () => LOGIN_MODELS,
    );
    const res = await req(srv, "POST", "/api/agents", {
      body: codexBody(srv, roomId),
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(201);
    const agent = spawnedModel(res)!;
    expect(agent.modelFamily).toBe("gpt-login-default");
    expect(srv.agentManager.getAgent(agent.id)?.modelFamily).toBe(
      "gpt-login-default",
    );
    // The list is the spawner's (their env stack decides the login).
    expect(calls).toHaveLength(1);
    expect(calls[0].userId).toBe(userId);
    expect(calls[0].cwd).toBe(srv.workDir);
  });

  const fallbacks: [string, () => Promise<BackendModelWire[]>][] = [
    [
      "discovery fails",
      async () => {
        throw new Error("model/list failed");
      },
    ],
    ["discovery lists no model", async () => []],
  ];
  for (const [name, discover] of fallbacks) {
    it(`${name}: the spawn still lands, on CODEX_MODELS[0]`, async () => {
      const { srv, owner, roomId, calls } = await setup(discover);
      const res = await req(srv, "POST", "/api/agents", {
        body: codexBody(srv, roomId),
        rawSessionId: owner.rawSessionId,
      });
      expect(calls).toHaveLength(1);
      expect(res.status).toBe(201);
      expect(spawnedModel(res)?.modelFamily).toBe(FALLBACK);
    });
  }

  it("discovery that never answers: the spawn lands on CODEX_MODELS[0] at the bound, and the discovery is aborted", async () => {
    // The fake ignores its signal, so the resolver itself must stop waiting.
    const { srv, owner, roomId, calls } = await setup(
      () => new Promise<BackendModelWire[]>(() => {}),
      { codexModelDiscoveryTimeoutMs: 50 },
    );
    const started = Date.now();
    const res = await req(srv, "POST", "/api/agents", {
      body: codexBody(srv, roomId),
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(201);
    expect(spawnedModel(res)?.modelFamily).toBe(FALLBACK);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(calls).toHaveLength(1);
    // The abort is what stops the codex app-server behind real discovery.
    expect(calls[0].signal.aborted).toBe(true);
  });

  // The one listing is the effort check's (task dd5703a7), not a default.
  it("an explicit model is kept", async () => {
    const { srv, owner, roomId, calls } = await setup(async () => LOGIN_MODELS);
    const res = await req(srv, "POST", "/api/agents", {
      body: codexBody(srv, roomId, { modelFamily: "gpt-5.5" }),
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(201);
    expect(spawnedModel(res)?.modelFamily).toBe("gpt-5.5");
    expect(calls).toHaveLength(1);
  });

  it("a request the front door rejects costs no discovery", async () => {
    const { srv, owner, roomId, calls } = await setup(async () => LOGIN_MODELS);
    const badCwd = await req(srv, "POST", "/api/agents", {
      body: codexBody(srv, roomId, { cwd: join(srv.stateRoot, "missing") }),
      rawSessionId: owner.rawSessionId,
    });
    expect(badCwd.status).toBe(400);
    expect(errCode(badCwd.body)).toBe("invalid_cwd");
    const badModel = await req(srv, "POST", "/api/agents", {
      body: codexBody(srv, roomId, { modelFamily: "opus" }),
      rawSessionId: owner.rawSessionId,
    });
    expect(badModel.status).toBe(422);
    expect(errCode(badModel.body)).toBe("invalid_model_family");
    expect(calls).toHaveLength(0);
  });

  it("PATCH claude->codex with no model takes the owner's login default", async () => {
    const { srv, owner, roomId, userId, calls } = await setup(
      async () => LOGIN_MODELS,
    );
    // Spawned through the route, so Morgan owns it: discovery uses the owner's
    // env stack, the one the agent runs with.
    const spawned = await req(srv, "POST", "/api/agents", {
      body: codexBody(srv, roomId, {
        agentType: "claude",
        permissionMode: "default",
      }),
      rawSessionId: owner.rawSessionId,
    });
    expect(spawned.status).toBe(201);
    const x = spawnedModel(spawned)!;
    expect(srv.agentManager.getAgent(x.id)?.userId).toBe(userId);
    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: { agentType: "codex" },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(200);
    const after = srv.agentManager.getAgent(x.id);
    expect(after?.agentType).toBe("codex");
    expect(after?.modelFamily).toBe("gpt-login-default");
    expect(calls).toHaveLength(1);
    expect(calls[0].userId).toBe(userId);
  });

  it("PATCH of a Codex agent that names no model keeps its model and lists none", async () => {
    const { srv, owner, roomId, calls } = await setup(async () => LOGIN_MODELS);
    const spawned = await req(srv, "POST", "/api/agents", {
      body: codexBody(srv, roomId, { modelFamily: "gpt-5.5" }),
      rawSessionId: owner.rawSessionId,
    });
    const id = spawnedModel(spawned)!.id;
    // The spawn's own effort check listed; the PATCHes list nothing.
    const listedAtSpawn = calls.length;
    for (const body of [{ name: "Renamed" }, { agentType: "codex" }]) {
      const res = await req(srv, "PATCH", `/api/agents/${id}`, {
        body,
        rawSessionId: owner.rawSessionId,
      });
      expect(res.status).toBe(200);
      expect(srv.agentManager.getAgent(id)?.modelFamily).toBe("gpt-5.5");
    }
    expect(srv.agentManager.getAgent(id)?.name).toBe("Renamed");
    expect(calls).toHaveLength(listedAtSpawn);
  });
});

// Task e871e36f: a spawn with no cwd starts in the target room's folder, or in
// "~" where the room has none. A present cwd still has to be a usable one.
describe("agents.spawn REST: the room's working folder", () => {
  it("no cwd -> the target room's folder, or home without one; an empty cwd is still 422", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const r2 = srv.agentManager.createRoom("R2");
    const dir = join(srv.workDir, "r2-folder");
    mkdirSync(dir, { recursive: true });
    // Set through the room route, on the second room only, so a default read
    // from any other room than the target misses it.
    const set = await req(srv, "PATCH", `/api/rooms/${r2}`, {
      body: { cwd: dir },
      rawSessionId: owner.rawSessionId,
    });
    expect(set.status).toBe(204);

    const spawn = (name: string, roomId: string, extra = {}) =>
      req(srv, "POST", "/api/agents", {
        body: { name, roomId, desk: 0, ...extra },
        rawSessionId: owner.rawSessionId,
      });
    const cwdOf = (res: Res) =>
      resolveCwd(
        srv.agentManager.getAgent(
          (res.body as { agent: { id: string } }).agent.id,
        )!.cwd,
      );

    const inFolder = await spawn("InFolder", r2);
    expect(inFolder.status).toBe(201);
    expect(cwdOf(inFolder)).toBe(dir);

    const atHome = await spawn("AtHome", r1);
    expect(atHome.status).toBe(201);
    expect(cwdOf(atHome)).toBe(homedir());

    // A cwd in the body wins over the room's folder.
    const own = join(srv.workDir, "own");
    mkdirSync(own, { recursive: true });
    const explicit = await spawn("Explicit", r2, { desk: 1, cwd: own });
    expect(explicit.status).toBe(201);
    expect(cwdOf(explicit)).toBe(own);

    const empty = await spawn("Empty", r2, { desk: 2, cwd: "" });
    expect([empty.status, errCode(empty.body)]).toEqual([422, "invalid_cwd"]);
    expect(
      srv.agentManager.getAllAgents().some((a) => a.name === "Empty"),
    ).toBe(false);
  });
});

// Task eb98cff1: every agent spawns agents, not only a privileged one. An
// ORDINARY agent (no agent:manage) spawns into rooms its manager can access,
// the child has the same manager and is never privileged, and the child
// reaches no more than its spawner, in mode and in folder. It kills only the
// agents it spawned itself, and one spawn tree spawns at most SPAWN_RATE_LIMIT
// agents per SPAWN_RATE_WINDOW_MS (task 471410a2).
describe("agents.spawn REST: an ordinary agent spawns (task eb98cff1)", () => {
  type Engine = "claude" | "codex" | "opencode";
  type CodexSandboxArg = "read-only" | "workspace-write" | "danger-full-access";
  const MODEL: Record<Engine, string> = {
    claude: "sonnet",
    codex: "gpt-5.5",
    opencode: "provider/model",
  };

  async function ordinarySetup(
    engine: Engine,
    mode: AgentPermissionMode,
    sandbox?: CodexSandboxArg,
    opts?: Parameters<typeof startTestServer>[0],
  ) {
    const srv = await startTestServer(opts);
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const ownerRecord = getUserByName(owner.username);
    if (!ownerRecord) throw new Error("seeded owner record missing");
    const r1 = srv.agentManager.getRooms()[0].id;
    const work = join(srv.workDir, "work");
    const elsewhere = join(srv.workDir, "elsewhere");
    mkdirSync(join(work, "sub"), { recursive: true });
    mkdirSync(elsewhere, { recursive: true });
    const spawner = await srv.agentManager.spawn(
      "Spawner",
      work,
      mode,
      0,
      undefined,
      r1,
      undefined,
      MODEL[engine],
      undefined,
      owner.username,
      engine,
      sandbox,
      ownerRecord.id,
    );
    if (!spawner) throw new Error("spawner spawn failed");
    // The enabling condition: an ordinary agent in the stated mode.
    expect(spawner.privileged ?? false).toBe(false);
    expect([spawner.agentType, spawner.permissionMode]).toEqual([engine, mode]);
    const bearer = getAgentTokenRaw(spawner.id);
    if (!bearer) throw new Error("spawner token missing");
    let n = 0;
    const spawn = (body: Record<string, unknown>, as = bearer) =>
      req(srv, "POST", "/api/agents", {
        bearer: as,
        body: { name: `Child${++n}`, roomId: r1, cwd: work, ...body },
      });
    // Another ordinary agent of the same manager, at full reach.
    const peer = async (name: string) => {
      const a = await srv.agentManager.spawn(
        name,
        work,
        "bypassPermissions",
        null,
        undefined,
        r1,
        undefined,
        MODEL.claude,
        undefined,
        owner.username,
        "claude",
        undefined,
        ownerRecord.id,
      );
      if (!a) throw new Error(`peer spawn failed: ${name}`);
      expect(a.privileged ?? false).toBe(false);
      return a;
    };
    return {
      srv,
      owner,
      ownerRecord,
      r1,
      work,
      elsewhere,
      spawner,
      spawn,
      peer,
    };
  }

  // The child of a spawn that has to succeed.
  const childOf = (res: Res) => {
    expect([res.status, errCode(res.body)]).toEqual([201, undefined]);
    return (
      res.body as {
        agent: { id: string; permissionMode: string; codexSandbox?: string };
      }
    ).agent;
  };

  // One row per child request: the expected status, and for a 201 the mode
  // (and Codex sandbox) the child resolved to. A refusal is 403
  // spawn_exceeds_agent; the reason text is free.
  type Row = {
    child: Record<string, unknown>;
    ok: false | { mode: string; sandbox?: string };
  };
  const claude = (permissionMode?: string) => ({
    agentType: "claude",
    modelFamily: MODEL.claude,
    ...(permissionMode ? { permissionMode } : {}),
  });
  const codex = (permissionMode?: string, codexSandbox?: string) => ({
    agentType: "codex",
    modelFamily: MODEL.codex,
    ...(permissionMode ? { permissionMode } : {}),
    ...(codexSandbox ? { codexSandbox } : {}),
  });
  const opencode = (permissionMode?: string) => ({
    agentType: "opencode",
    modelFamily: MODEL.opencode,
    ...(permissionMode ? { permissionMode } : {}),
  });

  const MATRIX: Array<{
    spawner: [Engine, AgentPermissionMode, CodexSandboxArg?];
    rows: Row[];
  }> = [
    {
      spawner: ["claude", "default"],
      rows: [
        // No mode named: the spawner's own mode, not the new-agent bypass.
        { child: claude(), ok: { mode: "default" } },
        { child: claude("default"), ok: { mode: "default" } },
        { child: claude("acceptEdits"), ok: false },
        { child: claude("auto"), ok: false },
        { child: claude("bypassPermissions"), ok: false },
        // An unknown mode resolves to bypassPermissions: checked resolved.
        { child: claude("nonsense"), ok: false },
        // Another engine with no mode named: refused, never a full child.
        { child: codex(), ok: false },
        {
          child: codex("untrusted", "read-only"),
          ok: { mode: "untrusted", sandbox: "read-only" },
        },
        // No sandbox resolves to danger-full-access.
        { child: codex("untrusted"), ok: false },
        { child: codex("untrusted", "workspace-write"), ok: false },
        { child: opencode("default"), ok: { mode: "default" } },
        { child: opencode("bypassPermissions"), ok: false },
      ],
    },
    {
      spawner: ["claude", "acceptEdits"],
      rows: [
        { child: claude(), ok: { mode: "acceptEdits" } },
        { child: claude("default"), ok: { mode: "default" } },
        { child: claude("acceptEdits"), ok: { mode: "acceptEdits" } },
        { child: claude("auto"), ok: false },
        { child: opencode(), ok: false },
      ],
    },
    {
      spawner: ["claude", "auto"],
      rows: [
        { child: claude(), ok: { mode: "auto" } },
        { child: claude("acceptEdits"), ok: { mode: "acceptEdits" } },
        { child: claude("bypassPermissions"), ok: false },
        { child: codex("on-request", "read-only"), ok: false },
      ],
    },
    {
      spawner: ["codex", "never", "workspace-write"],
      rows: [
        {
          child: codex(),
          ok: { mode: "never", sandbox: "workspace-write" },
        },
        {
          child: codex("never", "read-only"),
          ok: { mode: "never", sandbox: "read-only" },
        },
        { child: codex("never", "danger-full-access"), ok: false },
        // Each axis on its own: a looser sandbox with a stricter approval
        // policy is still refused.
        { child: codex("on-request", "danger-full-access"), ok: false },
        // on-failure resolves to on-request.
        {
          child: codex("on-failure", "workspace-write"),
          ok: { mode: "on-request", sandbox: "workspace-write" },
        },
        { child: codex("never"), ok: false },
        { child: claude("default"), ok: { mode: "default" } },
        { child: claude("acceptEdits"), ok: false },
        { child: claude(), ok: false },
      ],
    },
    {
      spawner: ["codex", "on-request", "read-only"],
      rows: [
        {
          child: codex(),
          ok: { mode: "on-request", sandbox: "read-only" },
        },
        {
          child: codex("untrusted", "read-only"),
          ok: { mode: "untrusted", sandbox: "read-only" },
        },
        { child: codex("never", "read-only"), ok: false },
        { child: codex("on-request", "workspace-write"), ok: false },
      ],
    },
    {
      spawner: ["opencode", "default"],
      rows: [
        { child: opencode(), ok: { mode: "default" } },
        { child: opencode("bypassPermissions"), ok: false },
        { child: claude("default"), ok: { mode: "default" } },
        { child: claude("acceptEdits"), ok: false },
      ],
    },
    {
      // Full reach: nothing to exceed, as before this task.
      spawner: ["claude", "bypassPermissions"],
      rows: [
        { child: claude(), ok: { mode: "bypassPermissions" } },
        {
          child: codex("never", "danger-full-access"),
          ok: { mode: "never", sandbox: "danger-full-access" },
        },
      ],
    },
    {
      spawner: ["codex", "never", "danger-full-access"],
      rows: [
        {
          child: claude("bypassPermissions"),
          ok: { mode: "bypassPermissions" },
        },
      ],
    },
  ];

  for (const { spawner: config, rows } of MATRIX) {
    it(`mode: a ${config.join(" ")} spawner's children`, async () => {
      const { spawn } = await ordinarySetup(...config);
      const got = [];
      for (const row of rows) {
        const res = await spawn(row.child);
        got.push({
          child: row.child,
          result:
            res.status === 201
              ? {
                  mode: childOf(res).permissionMode,
                  ...(childOf(res).codexSandbox !== undefined &&
                  row.child.agentType === "codex"
                    ? { sandbox: childOf(res).codexSandbox }
                    : {}),
                }
              : [res.status, errCode(res.body)],
        });
      }
      expect(got).toEqual(
        rows.map((row) => ({
          child: row.child,
          result: row.ok === false ? [403, "spawn_exceeds_agent"] : row.ok,
        })),
      );
    });
  }

  it("folder: a spawner below full reach keeps its children inside its folder", async () => {
    const configs: Array<[Engine, AgentPermissionMode, CodexSandboxArg?]> = [
      ["claude", "default"],
      ["codex", "never", "workspace-write"],
    ];
    for (const config of configs) {
      const { srv, work, elsewhere, spawn } = await ordinarySetup(
        config[0],
        config[1],
        config[2],
      );
      // A link inside the folder that points out of it.
      symlinkSync(elsewhere, join(work, "out"));
      const child = config[0] === "codex" ? codex() : claude();
      const results = [];
      for (const cwd of [work, join(work, "sub"), elsewhere, join(work, "out")])
        results.push([(await spawn({ ...child, cwd })).status]);
      const refused = await spawn({ ...child, cwd: elsewhere });
      expect({ config, results }).toEqual({
        config,
        results: [[201], [201], [403], [403]],
      });
      expect(errCode(refused.body)).toBe("spawn_exceeds_agent");
      await srv.stop();
      server = null;
    }
  });

  it("folder: a spawner at full reach spawns in any folder", async () => {
    const { elsewhere, spawn } = await ordinarySetup(
      "claude",
      "bypassPermissions",
    );
    expect((await spawn({ cwd: elsewhere })).status).toBe(201);
  });

  it("spawns only into a room its manager can access; the child has the spawner's manager, is never privileged, and records its spawner and tree", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const ownerRecord = getUserByName(owner.username)!;
    await srv.seedMember("Mia");
    const mia = getUserByName("Mia")!;
    const r1 = srv.agentManager.getRooms()[0].id;
    const roomB = srv.agentManager.createRoom("Room B");
    expect(updateUserById(mia.id, { allowedRooms: [r1] }).ok).toBe(true);
    const spawner = await srv.agentManager.spawn(
      "Spawner",
      srv.workDir,
      "bypassPermissions",
      0,
      undefined,
      r1,
      undefined,
      "sonnet",
      undefined,
      "Mia",
      "claude",
      undefined,
      mia.id,
    );
    if (!spawner) throw new Error("spawner spawn failed");
    expect(spawner.privileged ?? false).toBe(false);
    const bearer = getAgentTokenRaw(spawner.id)!;
    const spawnAs = (as: string, name: string, roomId: string) =>
      req(srv, "POST", "/api/agents", {
        bearer: as,
        body: {
          name,
          roomId,
          cwd: srv.workDir,
          // Never honoured: the manager comes from the identity, and only a
          // member sets privileged.
          privileged: true,
          userId: ownerRecord.id,
          username: owner.username,
        },
      });

    const blocked = await spawnAs(bearer, "InB", roomB);
    expect([blocked.status, errCode(blocked.body)]).toEqual([403, "forbidden"]);
    expect(srv.agentManager.getAllAgents().some((a) => a.name === "InB")).toBe(
      false,
    );

    const res = await spawnAs(bearer, "Kid", r1);
    expect(res.status).toBe(201);
    const kid = srv.agentManager.getAgent(childOf(res).id)!;
    expect({
      userId: kid.userId,
      privileged: kid.privileged ?? false,
      spawnedByAgentId: kid.spawnedByAgentId,
      spawnRootAgentId: kid.spawnRootAgentId,
    }).toEqual({
      userId: mia.id,
      privileged: false,
      spawnedByAgentId: spawner.id,
      spawnRootAgentId: spawner.id,
    });

    const grand = await spawnAs(getAgentTokenRaw(kid.id)!, "Grand", r1);
    expect(grand.status).toBe(201);
    const g = srv.agentManager.getAgent(childOf(grand).id)!;
    expect([g.userId, g.spawnedByAgentId, g.spawnRootAgentId]).toEqual([
      mia.id,
      kid.id,
      spawner.id,
    ]);

    // A member's spawn records no spawner.
    const byMember = await req(srv, "POST", "/api/agents", {
      rawSessionId: owner.rawSessionId,
      body: { name: "ByMember", roomId: r1, cwd: srv.workDir },
    });
    expect(byMember.status).toBe(201);
    const m = srv.agentManager.getAgent(childOf(byMember).id)!;
    expect([m.spawnedByAgentId, m.spawnRootAgentId]).toEqual([
      undefined,
      undefined,
    ]);

    // Killing its own child still needs the manager's access to the room.
    const killKid = () =>
      req(srv, "DELETE", `/api/agents/${kid.id}`, { bearer });
    expect(updateUserById(mia.id, { allowedRooms: [] }).ok).toBe(true);
    const noRoom = await killKid();
    expect([noRoom.status, errCode(noRoom.body)]).toEqual([403, "forbidden"]);
    expect(srv.agentManager.getAgent(kid.id)).toBeDefined();
    expect(updateUserById(mia.id, { allowedRooms: [r1] }).ok).toBe(true);
    expect((await killKid()).status).toBe(204);
  });

  it("kill: an ordinary agent kills an agent it spawned, and no other", async () => {
    const { srv, owner, r1, spawn, spawner, peer } = await ordinarySetup(
      "claude",
      "bypassPermissions",
    );
    const bearer = getAgentTokenRaw(spawner.id)!;
    const kid = childOf(await spawn({}));
    const grand = childOf(await spawn({}, getAgentTokenRaw(kid.id)!));
    const other = await peer("Other");
    const otherBearer = getAgentTokenRaw(other.id)!;
    const otherKid = childOf(await spawn({}, otherBearer));
    const byMember = childOf(
      await req(srv, "POST", "/api/agents", {
        rawSessionId: owner.rawSessionId,
        body: { name: "ByMember", roomId: r1, cwd: srv.workDir },
      }),
    );
    const kill = (as: string, id: string) =>
      req(srv, "DELETE", `/api/agents/${id}`, { bearer: as });
    const live = (id: string) =>
      srv.agentManager.getAllAgents().some((a) => a.id === id);
    // The enabling condition for the refusals: every target is live and in
    // a room the spawner's manager can access.
    expect([kid.id, grand.id, otherKid.id, byMember.id].map(live)).toEqual([
      true,
      true,
      true,
      true,
    ]);

    expect((await kill(bearer, otherKid.id)).status).toBe(403); // another agent's child
    expect((await kill(bearer, byMember.id)).status).toBe(403); // a member's agent
    expect((await kill(bearer, grand.id)).status).toBe(403); // a child's child
    expect((await kill(otherBearer, kid.id)).status).toBe(403);
    expect([kid.id, grand.id, otherKid.id, byMember.id].map(live)).toEqual([
      true,
      true,
      true,
      true,
    ]);

    expect((await kill(getAgentTokenRaw(kid.id)!, grand.id)).status).toBe(204);
    expect((await kill(bearer, kid.id)).status).toBe(204);
    expect([kid.id, grand.id].map(live)).toEqual([false, false]);
  });

  it("the spawner record survives a restart and a kill and revive", async () => {
    const { srv, owner, r1, spawn, spawner } = await ordinarySetup(
      "claude",
      "bypassPermissions",
    );
    const kid = childOf(await spawn({}));
    const persisted = loadAgents()
      .flatMap((r) => r.agents)
      .find((a) => a.id === kid.id);
    expect([persisted?.spawnedByAgentId, persisted?.spawnRootAgentId]).toEqual([
      spawner.id,
      spawner.id,
    ]);

    const restarted = await srv.restart();
    server = restarted;
    const back = restarted.agentManager.getAgent(kid.id);
    expect([back?.spawnedByAgentId, back?.spawnRootAgentId]).toEqual([
      spawner.id,
      spawner.id,
    ]);
    // The kill right comes from the restored record.
    const res = await req(restarted, "DELETE", `/api/agents/${kid.id}`, {
      bearer: getAgentTokenRaw(spawner.id)!,
    });
    expect(res.status).toBe(204);

    const revived = await req(
      restarted,
      "POST",
      `/api/agents/${kid.id}/revive`,
      {
        body: { roomId: r1 },
        rawSessionId: owner.rawSessionId,
      },
    );
    expect(revived.status).toBeLessThan(300);
    const again = restarted.agentManager.getAgent(kid.id);
    expect([again?.spawnedByAgentId, again?.spawnRootAgentId]).toEqual([
      spawner.id,
      spawner.id,
    ]);
  });

  // Task 471410a2: the limit is a spawn rate per tree, not a live count, so
  // idle agents never block a spawn. The clock is set by hand (bun's
  // setSystemTime moves Date.now, which the window reads).
  it("limit: a spawn tree spawns at most SPAWN_RATE_LIMIT agents per sliding window; live agents do not count", async () => {
    const T0 = Date.parse("2026-11-29T10:00:00Z");
    const at = (ms: number) => setSystemTime(new Date(T0 + ms));
    try {
      at(0);
      const { srv, owner, r1, spawn, spawner, peer } = await ordinarySetup(
        "claude",
        "bypassPermissions",
      );
      const rootBearer = getAgentTokenRaw(spawner.id)!;
      const half = SPAWN_RATE_LIMIT / 2;
      const window = SPAWN_RATE_WINDOW_MS;
      const ok = async (n: number, as: string) => {
        const ids: string[] = [];
        for (let i = 0; i < n; i++) ids.push(childOf(await spawn({}, as)).id);
        return ids;
      };
      const refused = async (as: string) => {
        const res = await spawn({}, as);
        const error = (res.body as { error?: { retryAfterSec?: unknown } })
          .error;
        return [res.status, errCode(res.body), error?.retryAfterSec];
      };

      // T0: one child of the root, and the rest of a half window under it.
      const kid = childOf(await spawn({}, rootBearer));
      const kidBearer = getAgentTokenRaw(kid.id)!;
      const grandIds = await ok(half - 1, kidBearer);
      // A spawn that fails after the check (a taken name) spends no slot.
      for (let i = 0; i < 3; i++) {
        // Child1 is the kid: the first name the spawn helper gave.
        const dup = await spawn({ name: "Child1" }, kidBearer);
        expect([dup.status, errCode(dup.body)]).toEqual([409, "name_taken"]);
      }

      // T0 + half a window: the second half fits, then the tree is full,
      // from the root and from the child alike, until the T0 spawns leave.
      at(window / 2);
      await ok(SPAWN_RATE_LIMIT - half, kidBearer);
      const full = [429, "spawn_limit", window / 2 / 1000];
      expect(await refused(rootBearer)).toEqual(full);
      expect(await refused(kidBearer)).toEqual(full);
      // A kill frees no slot.
      const killed = await req(srv, "DELETE", `/api/agents/${grandIds[0]}`, {
        bearer: kidBearer,
      });
      expect(killed.status).toBe(204);
      expect(await refused(rootBearer)).toEqual(full);

      // Another tree, and a member, are not limited by this one.
      const other = await peer("Other");
      expect((await spawn({}, getAgentTokenRaw(other.id)!)).status).toBe(201);
      const byMember = await req(srv, "POST", "/api/agents", {
        rawSessionId: owner.rawSessionId,
        body: { name: "ByMember", roomId: r1, cwd: srv.workDir },
      });
      expect(byMember.status).toBe(201);

      // A retry after exactly retryAfterSec goes. The window slides: only
      // the T0 half left it, so the next half fits and then it is full.
      at(window);
      await ok(half, kidBearer);
      expect(await refused(kidBearer)).toEqual([
        429,
        "spawn_limit",
        window / 2 / 1000,
      ]);

      at(window + window / 2);
      await ok(SPAWN_RATE_LIMIT - half, rootBearer);
      // The enabling condition: the tree holds more live agents than the
      // old cap of 50, most of them idle, and still spawned.
      const inTree = srv.agentManager
        .getAllAgents()
        .filter((a) => a.spawnRootAgentId === spawner.id).length;
      expect(inTree).toBe(2 * SPAWN_RATE_LIMIT - 1);
      expect(inTree).toBeGreaterThan(50);
    } finally {
      setSystemTime();
    }
  });

  it("limit: parallel spawns of one tree cannot pass the rate together", async () => {
    // A Codex child with no model waits on model discovery, here a real
    // timer, so the 40 requests overlap: a rate check and a record split by
    // an await would let all of them through. Every step of a Claude spawn
    // runs within one task in this harness, where no request overlaps.
    let discoveries = 0;
    const { spawn, spawner } = await ordinarySetup(
      "codex",
      "never",
      "danger-full-access",
      {
        startServer: {
          listCodexModels: () => {
            discoveries++;
            return new Promise((resolve) => setTimeout(() => resolve([]), 5));
          },
        },
      },
    );
    const rootBearer = getAgentTokenRaw(spawner.id)!;
    const extra = 10;
    const results = await Promise.all(
      Array.from({ length: SPAWN_RATE_LIMIT + extra }, () =>
        spawn({ agentType: "codex" }, rootBearer),
      ),
    );
    // The enabling condition: every request waited on discovery.
    expect(discoveries).toBe(SPAWN_RATE_LIMIT + extra);
    const tally = (status: number, code: string | undefined) =>
      results.filter((r) => r.status === status && errCode(r.body) === code)
        .length;
    expect([tally(201, undefined), tally(429, "spawn_limit")]).toEqual([
      SPAWN_RATE_LIMIT,
      extra,
    ]);
  });
});
