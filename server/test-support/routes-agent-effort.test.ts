// The agents routes check a write's effort against the levels the target
// model lists (issue #94, task dd5703a7). Claude answers from its family
// rules; Codex from the owner's model list (the listCodexModels seam);
// OpenCode from the backend's model list (the injected FakeBackend).
//
// - A named effort the model does not list: 422 invalid_effort, nothing
//   changes.
// - effort:null, a new agent with no effort, a model change and an engine
//   switch: the shared rule (selectSupportedEffort) - the kept effort when
//   listed, else "high", else the model's own default, else its first level.
// - The list says nothing (unreadable, model not in it, no levels): the
//   write is accepted.
// - The listing runs after the cheap refusals.

import { describe, it, expect, afterEach } from "bun:test";
import { removeClaudeCloudEntry } from "../claude-cloud-entries.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import type { StartServerOpts } from "../isomux-office.ts";
import { FakeBackend } from "./fake-backend.ts";
import type { BackendModelWire } from "../../shared/types.ts";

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

const errCode = (body: unknown): string | undefined =>
  (body as { error?: { code?: string } }).error?.code;
const errMessage = (body: unknown): string =>
  (body as { error?: { message?: string } }).error?.message ?? "";

const levels = (...names: string[]) => names.map((level) => ({ level }));

// Each model separates one step of the rule: DEFAULT_EFFORT ("high") wins
// over the model's own default; the model's default wins over the first
// level; the first level when neither is listed. The defaults are set where
// a wrong order would pick them.
const MODELS: BackendModelWire[] = [
  {
    id: "p/lowhigh",
    label: "Low high",
    isDefault: true,
    supportedEfforts: levels("low", "high"),
    defaultEffort: "low",
  },
  {
    id: "p/def",
    label: "Own default",
    supportedEfforts: levels("low", "medium", "max"),
    defaultEffort: "medium",
  },
  {
    id: "p/first",
    label: "First level",
    supportedEfforts: levels("max", "low"),
  },
  { id: "p/none", label: "No levels", supportedEfforts: [] },
];

// The Codex login's list: the default model lists no "high".
const CODEX_LIST: BackendModelWire[] = [
  {
    id: "gpt-d",
    label: "Login default",
    isDefault: true,
    supportedEfforts: levels("low", "medium"),
    defaultEffort: "medium",
  },
  {
    id: "gpt-lowhigh",
    label: "Low high",
    supportedEfforts: levels("low", "high"),
  },
];

type Discovery = NonNullable<StartServerOpts["listCodexModels"]>;

async function setup(
  codexList: Discovery = async () => CODEX_LIST,
  models: BackendModelWire[] = MODELS,
) {
  const codexCalls: Parameters<Discovery>[0][] = [];
  const srv = await startTestServer({
    fakeBackend: new FakeBackend({ models }),
    startServer: {
      listCodexModels: (input) => {
        codexCalls.push(input);
        return codexList(input);
      },
    },
  });
  server = srv;
  const owner = await srv.seedOwner("Morgan");
  const roomId = srv.agentManager.getRooms()[0].id;
  let desk = 0;
  const call = async (
    method: string,
    path: string,
    body: unknown,
  ): Promise<Res> => {
    const res = await srv.http(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      rawSessionId: owner.rawSessionId,
    });
    let parsed: unknown = null;
    try {
      parsed = await res.json();
    } catch {
      parsed = null;
    }
    return { status: res.status, body: parsed };
  };
  const spawnRes = (name: string, extra: Record<string, unknown>) =>
    call("POST", "/api/agents", {
      name,
      cwd: srv.workDir,
      roomId,
      desk: desk++,
      ...extra,
    });
  const spawn = async (name: string, extra: Record<string, unknown>) => {
    const res = await spawnRes(name, extra);
    expect(res.status).toBe(201);
    return (res.body as { agent: { id: string } }).agent.id;
  };
  const patch = (id: string, body: Record<string, unknown>) =>
    call("PATCH", `/api/agents/${id}`, body);
  const agent = (id: string) => srv.agentManager.getAgent(id)!;
  return { srv, owner, spawnRes, spawn, patch, agent, codexCalls };
}

const opencode = (modelFamily: string, effort?: string) => ({
  agentType: "opencode",
  modelFamily,
  ...(effort ? { effort } : {}),
});

describe("agents routes: effort:null clears to the model's default", () => {
  it("each engine takes the shared rule for its model", async () => {
    const { spawn, patch, agent } = await setup();
    const cases: [Record<string, unknown>, string][] = [
      [opencode("p/lowhigh", "low"), "high"],
      [opencode("p/def", "low"), "medium"],
      [opencode("p/first", "low"), "max"],
      [{ agentType: "codex", modelFamily: "gpt-d", effort: "low" }, "medium"],
      [{ agentType: "claude", modelFamily: "sonnet", effort: "low" }, "high"],
    ];
    for (const [i, [body, cleared]] of cases.entries()) {
      const id = await spawn(`A${i}`, body);
      // The spawn kept the named effort: the clear below is what moves it.
      expect(agent(id).effort).toBe("low");
      const res = await patch(id, { effort: null });
      expect(res.status).toBe(200);
      expect(agent(id).effort as string).toBe(cleared);
      expect(agent(id).modelFamily).toBe(body.modelFamily as string);
    }
  });

  it("a clear with a model change takes the new model's default, not the kept effort", async () => {
    const { spawn, patch, agent } = await setup();
    // "low" is listed on p/def too, so only the clear moves it.
    const id = await spawn("Oc", opencode("p/lowhigh", "low"));
    const res = await patch(id, { modelFamily: "p/def", effort: null });
    expect(res.status).toBe(200);
    expect(agent(id).modelFamily).toBe("p/def");
    expect(agent(id).effort as string).toBe("medium");
  });
});

describe("agents routes: a named effort the model does not list", () => {
  it("PATCH is 422 invalid_effort, names the listed levels, and changes nothing", async () => {
    const { spawn, patch, agent } = await setup();
    const oc = await spawn("Oc", opencode("p/lowhigh", "low"));
    const cx = await spawn("Cx", {
      agentType: "codex",
      modelFamily: "gpt-lowhigh",
      effort: "low",
    });
    const cl = await spawn("Cl", {
      agentType: "claude",
      modelFamily: "sonnet",
      effort: "low",
    });
    for (const [id, effort, listed] of [
      [oc, "max", ["low", "high"]],
      [cx, "max", ["low", "high"]],
      [cl, "ultra", ["low", "high", "max"]],
    ] as const) {
      const before = { ...agent(id) };
      const res = await patch(id, { effort, name: "Renamed" });
      expect(res.status).toBe(422);
      expect(errCode(res.body)).toBe("invalid_effort");
      for (const level of listed) expect(errMessage(res.body)).toContain(level);
      expect(agent(id).effort).toBe("low");
      // The whole write is refused, not only its effort.
      expect(agent(id).name).toBe(before.name);
    }
  });

  it("a model change checks the effort against the NEW model", async () => {
    const { spawn, patch, agent } = await setup();
    // "high" is listed on p/lowhigh, not on p/def.
    const id = await spawn("Oc", opencode("p/lowhigh", "low"));
    const res = await patch(id, { modelFamily: "p/def", effort: "high" });
    expect(res.status).toBe(422);
    expect(errCode(res.body)).toBe("invalid_effort");
    expect(agent(id).modelFamily).toBe("p/lowhigh");
    expect(agent(id).effort).toBe("low");
    // And an effort the new model lists passes, though the old one lacks it.
    const ok = await patch(id, { modelFamily: "p/def", effort: "medium" });
    expect(ok.status).toBe(200);
    expect(agent(id).modelFamily).toBe("p/def");
    expect(agent(id).effort).toBe("medium");
  });

  it("a spawn is 422 invalid_effort and makes no agent", async () => {
    const { srv, spawnRes } = await setup();
    const before = srv.agentManager.getAllAgents().length;
    for (const [name, body] of [
      ["Oc", opencode("p/lowhigh", "max")],
      ["Cx", { agentType: "codex", modelFamily: "gpt-lowhigh", effort: "max" }],
      ["Cl", { agentType: "claude", modelFamily: "sonnet", effort: "ultra" }],
    ] as const) {
      const res = await spawnRes(name, body);
      expect(res.status).toBe(422);
      expect(errCode(res.body)).toBe("invalid_effort");
    }
    expect(srv.agentManager.getAllAgents()).toHaveLength(before);
  });

  it("Claude reads the families limited in the owner's env", async () => {
    const { srv, owner, spawn, patch } = await setup();
    // Vertex limits sonnet (no effort levels there) and not opus.
    // The office runs on Vertex (task e1aabe70: the Model providers entry),
    // in a region with no current model.
    const env = await srv.http("/api/me/provider-accounts/claude/cloud", {
      method: "POST",
      rawSessionId: owner.rawSessionId,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scope: "office",
        entry: {
          cloud: "vertex",
          projectId: "proj-effort-1",
          region: "us-east5",
          credential: { kind: "machine" },
        },
      }),
    });
    expect(env.status).toBe(200);
    const sonnet = await spawn("S", {
      agentType: "claude",
      modelFamily: "sonnet",
    });
    const opus = await spawn("O", { agentType: "claude", modelFamily: "opus" });
    expect(srv.agentManager.getAgent(sonnet)?.limitedClaudeFamilies).toContain(
      "sonnet",
    );
    // A limited family lists no level, so nothing is refused there.
    expect((await patch(sonnet, { effort: "ultra" })).status).toBe(200);
    const refused = await patch(opus, { effort: "ultra" });
    expect(refused.status).toBe(422);
    expect(errCode(refused.body)).toBe("invalid_effort");
  });
});

describe("agents routes: a list that says nothing accepts the write", () => {
  it("a model with no levels, or one the list does not show", async () => {
    const { spawn, patch, agent } = await setup();
    const none = await spawn("None", opencode("p/none", "low"));
    expect((await patch(none, { effort: "max" })).status).toBe(200);
    expect(agent(none).effort).toBe("max");
    const unlisted = await spawn("Unlisted", opencode("p/unlisted", "max"));
    expect(agent(unlisted).effort).toBe("max");
    const cx = await spawn("Cx", {
      agentType: "codex",
      modelFamily: "gpt-unlisted",
      effort: "max",
    });
    expect(agent(cx).effort).toBe("max");
  });

  it("a list that cannot be read", async () => {
    const { srv, spawn, patch, agent } = await setup(async () => {
      throw new Error("model/list failed");
    });
    const oc = await spawn("Oc", opencode("p/lowhigh", "low"));
    srv.fakeBackend.listModels = async () => {
      throw new Error("opencode serve failed");
    };
    expect((await patch(oc, { effort: "max" })).status).toBe(200);
    expect(agent(oc).effort).toBe("max");
    const cx = await spawn("Cx", {
      agentType: "codex",
      modelFamily: "gpt-lowhigh",
      effort: "low",
    });
    expect((await patch(cx, { effort: "max" })).status).toBe(200);
    expect(agent(cx).effort).toBe("max");
  });
});

describe("agents routes: a write with no effort gets one the model lists", () => {
  it("a new agent", async () => {
    const { spawn, agent } = await setup();
    for (const [i, [model, effort]] of [
      ["p/lowhigh", "high"],
      ["p/def", "medium"],
      ["p/first", "max"],
    ].entries())
      expect(
        agent(await spawn(`N${i}`, opencode(model))).effort as string,
      ).toBe(effort);
    expect(
      agent(await spawn("Cx", { agentType: "codex", modelFamily: "gpt-d" }))
        .effort,
    ).toBe("medium");
  });

  it("a Codex spawn with no model reads one list for the model and the effort", async () => {
    const { spawn, agent, codexCalls } = await setup();
    const id = await spawn("Cx", { agentType: "codex" });
    expect(agent(id).modelFamily).toBe("gpt-d");
    expect(agent(id).effort).toBe("medium");
    expect(codexCalls).toHaveLength(1);
  });

  it("a model change keeps the effort when the new model lists it, else snaps", async () => {
    const { spawn, patch, agent } = await setup();
    const keeps = await spawn("Keeps", opencode("p/lowhigh", "low"));
    expect((await patch(keeps, { modelFamily: "p/def" })).status).toBe(200);
    expect(agent(keeps).effort).toBe("low");
    const snaps = await spawn("Snaps", opencode("p/lowhigh", "high"));
    expect((await patch(snaps, { modelFamily: "p/def" })).status).toBe(200);
    expect(agent(snaps).modelFamily).toBe("p/def");
    expect(agent(snaps).effort).toBe("medium");
  });

  it("an engine switch takes the new model's default", async () => {
    const { spawn, patch, agent } = await setup();
    // "low" is listed on p/first too: the switch does not carry it.
    const id = await spawn("Sw", {
      agentType: "claude",
      modelFamily: "sonnet",
      effort: "low",
    });
    const res = await patch(id, {
      agentType: "opencode",
      modelFamily: "p/first",
    });
    expect(res.status).toBe(200);
    expect(agent(id).agentType).toBe("opencode");
    expect(agent(id).effort).toBe("max");
  });
});

describe("agents routes: the effort check lists no model for a refused write", () => {
  it("a spawn the engine rules refuse", async () => {
    const { spawnRes, codexCalls } = await setup();
    const body = { agentType: "codex", modelFamily: "gpt-lowhigh" };
    // Codex runs below Standard only on its proven models.
    const res = await spawnRes("Chat", { ...body, access: "chat" });
    expect(res.status).toBe(422);
    expect(errCode(res.body)).toBe("engine_below_standard");
    expect(codexCalls).toHaveLength(0);
    // The same spawn at Standard lists once: the count above is not zero
    // because this spawn never lists.
    expect((await spawnRes("Std", body)).status).toBe(201);
    expect(codexCalls).toHaveLength(1);
  });
});
