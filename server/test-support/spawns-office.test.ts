// Row 14 on a real office (task 00d83732 slice 21): an agent's spawn and
// its models list ask spawn.limit through the routes, in the order of the
// design ("reach", then "mode", then "folder"), and each of the three sites
// answers a failure of the policy core with 500 and spawns nothing. The
// answers themselves are the matrices of routes-agents-spawn-ordinary.test.ts
// and routes-backends-rest.test.ts; the grids are server/policy/spawns.test.ts.

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { startTestServer, type TestServer } from "./harness.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { getUserByName } from "../users.ts";
import { claudeBackend } from "../backends/claude.ts";
import type { AgentInfo } from "../../shared/types.ts";
import {
  onDecision,
  POLICY_FACTS_INVALID,
  POLICY_IDS,
} from "../policy/core.ts";
import { takePolicyEvents } from "../policy/policy-events.ts";
import { plantFactsInvalid, restorePlantedPolicies } from "./policy-plant.ts";

interface Res {
  status: number;
  code: string | undefined;
}

// The uses of spawn.limit decided while fn runs, in order.
async function asked<T>(fn: () => Promise<T>): Promise<[T, string[]]> {
  const seen: string[] = [];
  const off = onDecision((r) => {
    if (r.action === "spawn.limit") seen.push(r.resource.use);
  });
  try {
    return [await fn(), seen];
  } finally {
    off();
  }
}

describe("row 14 on a real office", () => {
  let srv: TestServer;
  let ownerSession = "";
  let roomId = "";
  let work = "";
  let elsewhere = "";
  // Agent tokens: a Claude agent in auto (below full reach) and one in
  // bypassPermissions (full reach), both in `work`.
  let limited = "";
  let full = "";
  let n = 0;

  beforeAll(async () => {
    srv = await startTestServer();
    const owner = await srv.seedOwner("Morgan");
    ownerSession = owner.rawSessionId;
    const ownerId = getUserByName(owner.username)!.id;
    roomId = srv.agentManager.getRooms()[0].id;
    work = join(srv.workDir, "work");
    elsewhere = join(srv.workDir, "elsewhere");
    mkdirSync(join(work, "sub"), { recursive: true });
    mkdirSync(elsewhere, { recursive: true });
    const agent = async (name: string, mode: AgentInfo["permissionMode"]) => {
      const a = await srv.agentManager.spawn(
        name,
        work,
        mode,
        null,
        undefined,
        roomId,
        undefined,
        "sonnet",
        undefined,
        owner.username,
        "claude",
        undefined,
        ownerId,
      );
      if (!a) throw new Error(`spawn ${name} failed`);
      // The enabling condition: an ordinary agent in the stated mode.
      expect([a.privileged ?? false, a.permissionMode]).toEqual([false, mode]);
      return getAgentTokenRaw(a.id)!;
    };
    limited = await agent("Limited", "auto");
    full = await agent("Full", "bypassPermissions");
  }, 30_000);

  afterAll(async () => {
    await srv?.stop();
  });

  afterEach(() => {
    restorePlantedPolicies();
    takePolicyEvents();
  });

  const read = async (res: Response): Promise<Res> => {
    const text = await res.text();
    const body: { error?: { code?: string } } = text ? JSON.parse(text) : {};
    return { status: res.status, code: body.error?.code };
  };

  // A spawn by `bearer` (or the owner's session), and whether an agent was
  // added.
  const spawn = async (
    child: { permissionMode: string; cwd: string },
    bearer?: string,
  ): Promise<Res & { added: boolean }> => {
    const before = srv.agentManager.getAllAgents().length;
    const res = await srv.http("/api/agents", {
      method: "POST",
      ...(bearer
        ? {
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${bearer}`,
            },
          }
        : {
            headers: { "Content-Type": "application/json" },
            rawSessionId: ownerSession,
          }),
      body: JSON.stringify({
        name: `Child${++n}`,
        roomId,
        agentType: "claude",
        modelFamily: "sonnet",
        ...child,
      }),
    });
    const r = await read(res);
    return { ...r, added: srv.agentManager.getAllAgents().length > before };
  };

  // The children: one that passes, one in a looser mode, one in a folder
  // outside the spawner's.
  const pass = () => ({ permissionMode: "default", cwd: join(work, "sub") });
  const looser = () => ({ permissionMode: "bypassPermissions", cwd: work });
  const outside = () => ({ permissionMode: "default", cwd: elsewhere });

  // The models list of `bearer` in `cwd`, and whether a backend started.
  const models = async (
    bearer: string,
    cwd: string,
  ): Promise<Res & { listed: boolean }> => {
    let calls = 0;
    const original = claudeBackend.listModels.bind(claudeBackend);
    const spy = spyOn(claudeBackend, "listModels").mockImplementation(
      async (opts) => {
        calls++;
        return original(opts);
      },
    );
    try {
      const res = await srv.http("/api/backends/claude/models", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${bearer}`,
        },
        body: JSON.stringify({ cwd }),
      });
      return { ...(await read(res)), listed: calls > 0 };
    } finally {
      spy.mockRestore();
    }
  };

  // MUTANT: the spawn route's limited check, spawnRefusal or the models
  // list gate deciding in TS (no decision), "mode" or "folder" asked at
  // full reach, "folder" asked after a refused "mode".
  test("a spawn and a models list ask spawn.limit in order: reach, then mode, then folder", async () => {
    const got: [string, number, boolean, string[]][] = [];
    for (const [name, child, bearer] of [
      ["limited pass", pass(), limited],
      ["limited looser mode", looser(), limited],
      ["limited outside", outside(), limited],
      ["full outside", outside(), full],
      ["owner outside", outside(), undefined],
    ] as const) {
      const [r, uses] = await asked(() => spawn(child, bearer));
      got.push([name, r.status, r.added, uses]);
    }
    for (const [name, bearer, cwd] of [
      ["models limited inside", limited, join(work, "sub")],
      ["models limited outside", limited, elsewhere],
      ["models full outside", full, elsewhere],
    ] as const) {
      const [r, uses] = await asked(() => models(bearer, cwd));
      got.push([name, r.status, r.listed, uses]);
    }
    expect(got).toEqual([
      // The route's limited check, then spawnRefusal's own order.
      ["limited pass", 201, true, ["reach", "reach", "mode", "folder"]],
      ["limited looser mode", 403, false, ["reach", "reach", "mode"]],
      ["limited outside", 403, false, ["reach", "reach", "mode", "folder"]],
      ["full outside", 201, true, ["reach"]],
      // A member's own spawn has no spawner: no limit.
      ["owner outside", 201, true, []],
      ["models limited inside", 200, true, ["reach", "folder"]],
      ["models limited outside", 403, false, ["reach", "folder"]],
      ["models full outside", 200, true, ["reach"]],
    ]);
    expect(takePolicyEvents()).toEqual([]);
  });

  // MUTANT: a failure read as full reach, as allowed or as inside (the
  // spawn goes on, 201), or as refused (403); a site that drops the
  // failure code.
  test("a failure of the policy core at each site answers 500 with its code, and nothing spawns or lists", async () => {
    const got: [string, string, number, string | undefined, boolean][] = [];
    const row = (use: string, name: string, r: Res, made: boolean) =>
      got.push([use, name, r.status, r.code, made]);
    for (const use of ["reach", "mode", "folder"]) {
      plantFactsInvalid(POLICY_IDS.spawnFactsInvalid, use);
      for (const [name, child, bearer] of [
        ["limited pass", pass(), limited],
        ["limited looser mode", looser(), limited],
        ["full outside", outside(), full],
        ["owner outside", outside(), undefined],
      ] as const) {
        const r = await spawn(child, bearer);
        row(use, name, r, r.added);
      }
      for (const [name, bearer, cwd] of [
        ["models limited inside", limited, join(work, "sub")],
        ["models full outside", full, elsewhere],
      ] as const) {
        const r = await models(bearer, cwd);
        row(use, name, r, r.listed);
      }
      const events = takePolicyEvents();
      expect([use, events.length > 0]).toEqual([use, true]);
      expect(
        events.every(
          (e) =>
            String(e.kind) === "facts-invalid" && e.action === "spawn.limit",
        ),
      ).toBe(true);
      restorePlantedPolicies();
    }
    const F = POLICY_FACTS_INVALID;
    expect(got).toEqual([
      // "reach": the route's limited check and the models list gate, at
      // full reach too.
      ["reach", "limited pass", 500, F, false],
      ["reach", "limited looser mode", 500, F, false],
      ["reach", "full outside", 500, F, false],
      ["reach", "owner outside", 201, undefined, true],
      ["reach", "models limited inside", 500, F, false],
      ["reach", "models full outside", 500, F, false],
      // "mode": spawnRefusal, below full reach only.
      ["mode", "limited pass", 500, F, false],
      ["mode", "limited looser mode", 500, F, false],
      ["mode", "full outside", 201, undefined, true],
      ["mode", "owner outside", 201, undefined, true],
      ["mode", "models limited inside", 200, undefined, true],
      ["mode", "models full outside", 200, undefined, true],
      // "folder": spawnRefusal after "mode" allowed, and the models list
      // gate below full reach.
      ["folder", "limited pass", 500, F, false],
      ["folder", "limited looser mode", 403, "spawn_exceeds_agent", false],
      ["folder", "full outside", 201, undefined, true],
      ["folder", "owner outside", 201, undefined, true],
      ["folder", "models limited inside", 500, F, false],
      ["folder", "models full outside", 200, undefined, true],
    ]);
  });
});
