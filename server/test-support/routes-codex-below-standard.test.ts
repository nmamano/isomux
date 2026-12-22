// A Codex agent below Standard and the models its owner's login lists (task
// 3a33f602), through the real HTTP server. A login may list no model that runs
// below Standard, and a ChatGPT sign-in no longer lists gpt-5.5: an agent on a
// model the login lacks fails at every turn, so the write is refused first,
// with what works.
//
// - No model named: the first proven model the login shows.
// - A named proven model the login does not list, or no proven model listed:
//   422 engine_below_standard, nothing changes.
// - A list that cannot be read refuses only a request that names no model.
// - A move on the slider never reads the list: the model fails at Standard
//   too, and a move down must not wait or be refused.

import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { startTestServer, type TestServer } from "./harness.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { SPAWN_RATE_LIMIT } from "../spawn-agent-limits.ts";
import type { BackendModelWire } from "../../shared/types.ts";

let server: TestServer | null = null;
const folders: string[] = [];
afterEach(async () => {
  await server?.stop();
  server = null;
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true });
});
function freshFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), "codex-below-"));
  folders.push(dir);
  return dir;
}

const model = (
  id: string,
  more: Partial<BackendModelWire> = {},
): BackendModelWire => ({
  id,
  label: id,
  supportedEfforts: [{ level: "low" }, { level: "high" }],
  ...more,
});
const ASTRA = model("gpt-6.3-astra", { isDefault: true });
// What each login lists. The default of the first two is proven too, but not
// the first proven model.
const API_KEY = [ASTRA, model("gpt-6-luna"), model("gpt-5.5")];
const CHATGPT = [ASTRA, model("gpt-5.6-luna"), model("gpt-6-luna")];
const NONE = [
  model("gpt-5.6-sol", { isDefault: true }),
  model("gpt-5.6-terra"),
];

async function office(list: BackendModelWire[] | null) {
  const state = { listings: 0 };
  const srv = await startTestServer({
    startServer: {
      listCodexModels: async () => {
        state.listings++;
        if (!list) throw new Error("the login's list cannot be read");
        return list;
      },
    },
  });
  server = srv;
  const owner = await srv.seedOwner("Morgan");
  const roomId = srv.agentManager.getRooms()[0].id;
  let n = 0;
  const call = async (
    method: string,
    path: string,
    body: unknown,
    bearer?: string,
  ) => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
    };
    const init = { method, headers, body: JSON.stringify(body) };
    const res = bearer
      ? await fetch(`${srv.baseUrl}${path}`, init)
      : await srv.http(path, { ...init, rawSessionId: owner.rawSessionId });
    const parsed = (await res.json().catch(() => null)) as {
      agent?: { id: string };
      error?: { code?: string; message?: string };
    } | null;
    return {
      status: res.status,
      code: parsed?.error?.code,
      message: parsed?.error?.message ?? "",
      id: parsed?.agent?.id ?? "",
    };
  };
  const spawn = (fields: Record<string, unknown>, bearer?: string) =>
    call(
      "POST",
      "/api/agents",
      { name: `Agent ${n++}`, roomId, cwd: freshFolder(), ...fields },
      bearer,
    );
  const patch = (id: string, body: unknown) =>
    call("PATCH", `/api/agents/${id}`, body);
  const agent = (id: string) => {
    const a = srv.agentManager.getAgent(id)!;
    return {
      agentType: a.agentType,
      modelFamily: a.modelFamily,
      access: a.access ?? "standard",
    };
  };
  return { srv, state, call, spawn, patch, agent };
}

const REFUSED = { status: 422, code: "engine_below_standard" };
const outcome = (r: { status: number; code?: string }) => ({
  status: r.status,
  code: r.code,
});

describe("a new Codex agent that names no model", () => {
  for (const [login, list, want] of [
    ["an API key", API_KEY, "gpt-5.5"],
    ["a ChatGPT sign-in", CHATGPT, "gpt-6-luna"],
  ] as const)
    it(`below Standard takes the first proven model of ${login}, at Standard the login's default`, async () => {
      const { state, spawn, agent } = await office([...list]);
      for (const access of ["chat", "office", "folder", "web"] as const) {
        state.listings = 0;
        const made = await spawn({ agentType: "codex", access });
        expect({ access, status: made.status }).toEqual({
          access,
          status: 201,
        });
        expect(agent(made.id)).toEqual({
          agentType: "codex",
          modelFamily: want,
          access,
        });
        // The model, the check and the effort read one list.
        expect(state.listings).toBe(1);
      }
      const standard = await spawn({ agentType: "codex" });
      expect(agent(standard.id).modelFamily).toBe("gpt-6.3-astra");
    });
});

describe("a login that lacks the model", () => {
  it("refuses a new agent on it below Standard and names a listed one that works", async () => {
    const { srv, state, spawn } = await office(CHATGPT);
    const before = srv.agentManager.getAllAgents().length;
    const res = await spawn({
      agentType: "codex",
      modelFamily: "gpt-5.5",
      access: "office",
    });
    expect(outcome(res)).toEqual(REFUSED);
    expect(res.message).toContain("gpt-6-luna");
    expect(state.listings).toBe(1);
    expect(srv.agentManager.getAllAgents()).toHaveLength(before);
    // Only below Standard: a full agent on it is the member's choice.
    const full = await spawn({ agentType: "codex", modelFamily: "gpt-5.5" });
    expect(full.status).toBe(201);
  });

  it("with no proven model, refuses named and unnamed ones and says what works", async () => {
    const { srv, spawn } = await office(NONE);
    const before = srv.agentManager.getAllAgents().length;
    for (const fields of [{}, { modelFamily: "gpt-6-luna" }]) {
      const res = await spawn({
        agentType: "codex",
        access: "chat",
        ...fields,
      });
      expect(outcome(res)).toEqual(REFUSED);
      for (const works of [/API key/i, /Claude/, /OpenCode/])
        expect(res.message).toMatch(works);
    }
    expect(srv.agentManager.getAllAgents()).toHaveLength(before);
  });

  // An agent can hold a model the login hides, as the effort check knows.
  it("does not refuse a named model the login lists as hidden", async () => {
    const { spawn, agent } = await office([
      ...NONE,
      model("gpt-5.5", { hidden: true }),
    ]);
    const res = await spawn({
      agentType: "codex",
      modelFamily: "gpt-5.5",
      access: "web",
    });
    expect(res.status).toBe(201);
    expect(agent(res.id).modelFamily).toBe("gpt-5.5");
  });

  it("a list that cannot be read refuses only a request that names no model", async () => {
    const { spawn } = await office(null);
    const named = await spawn({
      agentType: "codex",
      modelFamily: "gpt-6-luna",
      access: "folder",
    });
    expect(named.status).toBe(201);
    const unnamed = await spawn({ agentType: "codex", access: "folder" });
    expect(outcome(unnamed)).toEqual(REFUSED);
    for (const id of ["gpt-5.5", "gpt-6-luna", "gpt-5.6-luna"])
      expect(unnamed.message).toContain(id);
  });

  it("a refused spawn of an agent spends no spawn of its tree", async () => {
    const { srv, spawn } = await office(CHATGPT);
    const root = await spawn({
      agentType: "claude",
      permissionMode: "bypassPermissions",
    });
    expect(root.status).toBe(201);
    const bearer = getAgentTokenRaw(root.id)!;
    const child = { cwd: srv.workDir };
    // One spawn is left when the refused ones come.
    for (let i = 0; i < SPAWN_RATE_LIMIT - 1; i++)
      expect((await spawn(child, bearer)).status).toBe(201);
    for (let i = 0; i < 2; i++)
      expect(
        outcome(
          await spawn(
            { agentType: "codex", modelFamily: "gpt-5.5", access: "office" },
            bearer,
          ),
        ),
      ).toEqual(REFUSED);
    expect((await spawn(child, bearer)).status).toBe(201);
    // The control: the tree was one spawn from its limit.
    expect((await spawn(child, bearer)).code).toBe("spawn_limit");
  });
});

describe("an agent below Standard that changes engine or model", () => {
  it("to Codex with no model takes a proven model the login shows", async () => {
    const { spawn, patch, agent } = await office(CHATGPT);
    const { id } = await spawn({ agentType: "claude", access: "office" });
    expect((await patch(id, { agentType: "codex" })).status).toBe(200);
    expect(agent(id)).toEqual({
      agentType: "codex",
      modelFamily: "gpt-6-luna",
      access: "office",
    });
  });

  it("is refused a proven model the login does not list, and stays as it was", async () => {
    const { spawn, patch, agent } = await office(CHATGPT);
    const claude = await spawn({ agentType: "claude", access: "office" });
    const codex = await spawn({
      agentType: "codex",
      modelFamily: "gpt-6-luna",
      access: "web",
    });
    for (const [id, body] of [
      [claude.id, { agentType: "codex", modelFamily: "gpt-5.5" }],
      [codex.id, { modelFamily: "gpt-5.5" }],
    ] as const) {
      const before = agent(id);
      const res = await patch(id, body);
      expect(outcome(res)).toEqual(REFUSED);
      expect(res.message).toContain("gpt-6-luna");
      expect(agent(id)).toEqual(before);
    }
    const listed = await patch(codex.id, { modelFamily: "gpt-5.6-luna" });
    expect(listed.status).toBe(200);
    expect(agent(codex.id).modelFamily).toBe("gpt-5.6-luna");
  });

  // An agent stored on gpt-5.5 before the login lost it keeps its other
  // settings editable.
  it("may change its other settings on a model the login does not list", async () => {
    const { spawn, patch, call, agent, state } = await office(CHATGPT);
    // At Standard the model is not checked; the move down does not read the
    // list either.
    const { id } = await spawn({ agentType: "codex", modelFamily: "gpt-5.5" });
    state.listings = 0;
    for (const access of ["folder", "chat"] as const) {
      const moved = await call("PUT", `/api/agents/${id}/access`, { access });
      expect({ access, status: moved.status }).toEqual({ access, status: 200 });
      expect(agent(id).access).toBe(access);
    }
    expect(state.listings).toBe(0);
    for (const body of [
      { name: "Renamed" },
      { effort: "low" },
      { name: "Again", modelFamily: "gpt-5.5" },
    ])
      expect({ body, status: (await patch(id, body)).status }).toEqual({
        body,
        status: 200,
      });
  });

  it("moves down with no list to read, and a move on another model names the ones that work", async () => {
    const { spawn, call } = await office(null);
    const { id } = await spawn({
      agentType: "codex",
      modelFamily: "gpt-5.6-sol",
    });
    const res = await call("PUT", `/api/agents/${id}/access`, {
      access: "office",
    });
    expect(outcome(res)).toEqual(REFUSED);
    for (const model of ["gpt-5.5", "gpt-6-luna", "gpt-5.6-luna"])
      expect(res.message).toContain(model);
  });
});
