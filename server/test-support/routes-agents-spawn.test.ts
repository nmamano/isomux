// POST /api/agents: a spawn by a member or a privileged agent, its default
// model and mode, and its folder. Seam: startTestServer(). Zero LLM.

import { describe, it, expect, afterEach } from "bun:test";
import { removeClaudeCloudEntry } from "../claude-cloud-entries.ts";
import { mkdirSync } from "fs";
import { join } from "path";
import { homedir } from "os";
import { resolveCwd } from "../cwd-utils.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import type { StartServerOpts } from "../isomux-office.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { getUserByName } from "../users.ts";
import { isBackSeat } from "../../shared/desks.ts";
import { CODEX_MODELS, FAMILY_TO_MODEL } from "../../shared/types.ts";
import type {
  AgentPermissionMode,
  BackendModelWire,
} from "../../shared/types.ts";
import { type Res, errCode, req, spawnAt } from "./routes-agents-fixture.ts";

let server: TestServer | null = null;

afterEach(async () => {
  await server?.stop();
  server = null;
  removeClaudeCloudEntry({ office: true });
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

  it("a Claude spawner in default mode gets a bypass child, not a prompting one; a mode in the request wins", async () => {
    const { spawn } = await setup("claude", "default");
    expect((await spawn(1)).permissionMode).toBe("bypassPermissions");
    expect((await spawn(2, { permissionMode: "default" })).permissionMode).toBe(
      "default",
    );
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
