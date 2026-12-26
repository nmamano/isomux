// PATCH of an agent on the REST surface: validation, rollback, and a switch
// of engine. Seam: startTestServer(). Zero LLM.

import { describe, it, expect, afterEach } from "bun:test";
import { removeClaudeCloudEntry } from "../claude-cloud-entries.ts";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { claudeProjectDir } from "../cwd-utils.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import {
  loadAgentHistory,
  loadAgents,
  loadRecentCwds,
} from "../persistence.ts";
import { getUserByName } from "../users.ts";
import { AUTO_HANDOFF_DEFAULT_TOKENS } from "../../shared/auto-handoff.ts";
import { FAMILY_TO_MODEL } from "../../shared/types.ts";
import { errCode, req, spawnAt } from "./routes-agents-fixture.ts";

let server: TestServer | null = null;

afterEach(async () => {
  await server?.stop();
  server = null;
  removeClaudeCloudEntry({ office: true });
});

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

describe("agents.update REST (Phase 3d slice 7b)", () => {
  it("owner edits -> 200 { agent } with the change applied", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0);
    const outfit = { ...x.outfit, costume: "doctor" as const };
    expect(x.outfit).not.toEqual(outfit);
    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: { name: "Renamed", outfit },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(200);
    expect((res.body as { agent: object }).agent).toMatchObject({
      name: "Renamed",
      outfit,
    });
    expect(srv.agentManager.getAgent(x.id)?.name).toBe("Renamed");
    expect(srv.agentManager.getAgent(x.id)?.outfit).toEqual(outfit);
  });

  it("an edit takes the fields of its request type; the agent keeps no other name of the body", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const x = await spawnAt(srv, "X", srv.agentManager.getRooms()[0].id, 0);
    expect(x.modelFamily).not.toBe("haiku");
    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: { modelFamily: "haiku", officeFreeModel: "haiku" },
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(200);
    const after = srv.agentManager.getAgent(x.id)!;
    expect(after.modelFamily).toBe("haiku");
    expect(after.officeFreeModel).toBeUndefined();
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
    // recorded in the persisted recent-cwd list, and no field may change. The
    // wrong-engine family is refused, never coerced to the Claude default.
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0);
    const family = srv.agentManager.getAgent(x.id)?.modelFamily;
    const res = await req(srv, "PATCH", `/api/agents/${x.id}`, {
      body: { cwd: "/tmp", modelFamily: "gpt-5.5" }, // cwd valid, family not
      rawSessionId: owner.rawSessionId,
    });
    expect(res.status).toBe(422);
    expect(errCode(res.body)).toBe("invalid_model_family");
    expect(srv.agentManager.getAgent(x.id)?.cwd).toBe(x.cwd); // untouched
    expect(srv.agentManager.getAgent(x.id)?.modelFamily).toBe(family);
    expect(loadRecentCwds()).not.toContain("/tmp");
  });

  // --- instructions version guard (task 44a2c98d) ----------------------------
  // Blob-bearing PATCHes must echo AgentInfo.customInstructionsVersion as
  // instructionsVersion (read
  // surfaces: the wire object for the UI, GET /api/agents/:id/instructions for
  // agents - pinned in the "agents.readInstructions REST" block of routes-agents-rest).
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

  it("PATCH claude->codex WITH a Codex slug -> 200; the switch lands with that model and the automatic handoff value saved with it", async () => {
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const r1 = srv.agentManager.getRooms()[0].id;
    const x = await spawnAt(srv, "X", r1, 0); // claude agent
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
    expect(after?.modelFamily).toBe("gpt-5.5");
    expect(after?.permissionMode).toBe("never");
    expect(after?.codexSandbox).toBe("danger-full-access");
    expect(after?.autoHandoff).not.toBe(false);
    expect(after?.autoHandoffTokens).toBe(300_000);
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
