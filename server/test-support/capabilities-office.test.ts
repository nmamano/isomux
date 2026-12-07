// capability.hold on a real office (task 00d83732 slice 23, row 1): an API
// token gets its frozen set, and a failure of the policy core while an
// identity is built answers 500 with its code at each site: the first
// authentication of /api (Bun.serve's error callback), the executor's second
// read of the identity (the /api catch), /mcp (the error callback), the
// folder files MCP (its catch), and the OpenCode broker (500, not the 502 of
// a failed proxy). A session start outside a request gets no office tools
// and a logged line, never a failed start. An office started in process
// logs a warm-up failure and serves; the main process refuses to start. The
// grids, the memo and the other builders are server/policy/capabilities.test.ts.

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startTestServer, type TestServer } from "./harness.ts";
import * as authMiddleware from "../auth-middleware.ts";
import { resolveIdentityForRequest } from "../auth-middleware.ts";
import { OpenCodeAuthorityBroker } from "../backends/opencode/authority-broker.ts";
import { FOLDER_FILES_MCP_PATH } from "../folder-files.ts";
import { getAgentTokenRaw, mintAgentToken } from "../identity/tokens.ts";
import { getUserByName } from "../users.ts";
import { CapabilityPolicyFailure } from "../policy/capabilities.ts";
import { POLICY_FACTS_INVALID, POLICY_IDS } from "../policy/core.ts";
import { takePolicyEvents } from "../policy/policy-events.ts";
import { FROZEN_API_CAPABILITIES } from "./capabilities-frozen.ts";
import { plantFactsInvalid, restorePlantedPolicies } from "./policy-plant.ts";

interface Res {
  status: number;
  code: string | undefined;
}

const read = async (res: Response): Promise<Res> => {
  const text = await res.text();
  let code: string | undefined;
  try {
    code = (JSON.parse(text) as { error?: { code?: string } }).error?.code;
  } catch {
    code = undefined;
  }
  return { status: res.status, code };
};

const sorted = (xs: readonly string[]) => [...xs].sort();

async function waitUntil(pred: () => boolean, label: string) {
  const deadline = Date.now() + 3_000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await Bun.sleep(10);
  }
}

describe("capability.hold on a real office", () => {
  let srv: TestServer;
  let session = "";
  let userId = "";
  let username = "";
  let room = "";
  let agentToken = "";
  let apiToken = "";

  const get = async (
    path: string,
    who: { session: string } | { bearer: string },
    init: RequestInit = {},
  ): Promise<Res> => {
    const headers = new Headers(init.headers);
    if ("bearer" in who) headers.set("Authorization", `Bearer ${who.bearer}`);
    return read(
      await srv.http(path, {
        ...init,
        headers,
        ...("session" in who ? { rawSessionId: who.session } : {}),
      }),
    );
  };

  const spawn = async (name: string, agentType: "claude" | "opencode") => {
    const a = await srv.agentManager.spawn(
      name,
      srv.workDir,
      "default",
      undefined,
      undefined,
      room,
      undefined,
      undefined,
      undefined,
      username,
      agentType,
      undefined,
      userId,
    );
    if (!a) throw new Error(`spawn ${name} failed`);
    return a.id;
  };

  beforeAll(async () => {
    srv = await startTestServer();
    const owner = await srv.seedOwner("Morgan");
    session = owner.rawSessionId;
    username = owner.username;
    userId = getUserByName(owner.username)!.id;
    room = srv.agentManager.getRooms()[0].id;
    agentToken = getAgentTokenRaw(await spawn("Plain", "claude"))!;
    const minted = await srv.http("/api/me/api-tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Token", expiresInDays: 30 }),
      rawSessionId: session,
    });
    expect(minted.status).toBe(201);
    apiToken = ((await minted.json()) as { token: string }).token;
  }, 30_000);

  afterAll(async () => {
    await srv?.stop();
  });

  afterEach(() => {
    restorePlantedPolicies();
    takePolicyEvents();
  });

  test("an API token gets the frozen API set", () => {
    const req = new Request("http://127.0.0.1/api/tasks", {
      headers: { Authorization: `Bearer ${apiToken}` },
    });
    const identity = resolveIdentityForRequest(req, null, true)!;
    expect([identity.scope, sorted(identity.capabilities)]).toEqual([
      "api",
      sorted(FROZEN_API_CAPABILITIES),
    ]);
  });

  test("a failure at the first authentication of /api answers 500 with its code, for a session, an agent and an API token", async () => {
    // The condition: each caller is admitted with the shipped rules.
    const before = [
      await get("/api/tasks", { session }),
      await get("/api/tasks", { bearer: agentToken }),
      await get("/api/tasks", { bearer: apiToken }),
    ].map((r) => r.status);
    expect(before).toEqual([200, 200, 200]);
    plantFactsInvalid(POLICY_IDS.capabilityFactsInvalid);
    const rows = [
      await get("/api/tasks", { session }),
      await get("/api/tasks", { bearer: agentToken }),
      await get("/api/tasks", { bearer: apiToken }),
    ];
    expect(rows).toEqual([
      { status: 500, code: POLICY_FACTS_INVALID },
      { status: 500, code: POLICY_FACTS_INVALID },
      { status: 500, code: POLICY_FACTS_INVALID },
    ]);
    expect(takePolicyEvents().some((e) => e.action === "capability.hold")).toBe(
      true,
    );
    restorePlantedPolicies();
    expect((await get("/api/tasks", { session })).status).toBe(200);
  });

  test("a failure at the executor's second read of the identity answers 500 with its code", async () => {
    const again = spyOn(authMiddleware, "authenticateAgain").mockImplementation(
      () => {
        throw new CapabilityPolicyFailure(POLICY_FACTS_INVALID);
      },
    );
    try {
      const res = await get("/api/tasks", { session });
      // The condition: the first read passed and the second one threw.
      expect(again).toHaveBeenCalled();
      expect(res).toEqual({ status: 500, code: POLICY_FACTS_INVALID });
    } finally {
      again.mockRestore();
    }
  });

  test("/mcp and the folder files MCP answer 500 with the code", async () => {
    const init = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "t", version: "1" },
        },
      }),
    };
    plantFactsInvalid(POLICY_IDS.capabilityFactsInvalid);
    const rows = [
      await get("/mcp", { bearer: agentToken }, init),
      await get(FOLDER_FILES_MCP_PATH, { bearer: agentToken }, init),
    ];
    expect(rows).toEqual([
      { status: 500, code: POLICY_FACTS_INVALID },
      { status: 500, code: POLICY_FACTS_INVALID },
    ]);
  });

  test("the OpenCode broker answers 500 with the code, not a proxy failure", async () => {
    const token = mintAgentToken("broker-agent", userId, true);
    const root = mkdtempSync(join(tmpdir(), "caps-broker-"));
    const socketPath = join(root, "authority.sock");
    const broker = new OpenCodeAuthorityBroker(
      socketPath,
      process.getuid?.() ?? -1,
      srv.baseUrl,
    );
    try {
      const handle = broker.bind("broker-agent", token).activate(process.pid);
      const request = async (path: string) => {
        const wire = Buffer.from(
          `GET ${path} HTTP/1.1\r\nHost: isomux\r\nX-Isomux-Turn: ${handle}\r\nContent-Length: 0\r\n\r\n`,
        );
        const chunks: Buffer[] = [];
        await new Promise<void>((resolve, reject) => {
          void Bun.connect({
            unix: socketPath,
            socket: {
              open: (s) => void s.write(wire),
              data: (_s, data) => void chunks.push(Buffer.from(data)),
              close: () => resolve(),
              error: (_s, e) => reject(e),
            },
          }).catch(reject);
        });
        const bytes = Buffer.concat(chunks);
        const split = bytes.indexOf("\r\n\r\n");
        return {
          status: Number(
            /^HTTP\/1\.1 (\d+)/.exec(bytes.subarray(0, split).toString())?.[1],
          ),
          body: bytes.subarray(split + 4).toString(),
        };
      };
      // The condition: the broker passes the route with the shipped rules.
      expect((await request("/api/tasks")).status).toBe(200);
      plantFactsInvalid(POLICY_IDS.capabilityFactsInvalid);
      const res = await request("/api/tasks");
      expect(res.status).toBe(500);
      expect(res.body).toContain(POLICY_FACTS_INVALID);
    } finally {
      broker.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a session start outside a request gets no office tools and a logged line, and the session starts", async () => {
    const id = await spawn("Oc", "opencode");
    const sessions = () =>
      srv.fakeBackend.sessions.filter((s) => s.opts.agentId === id).length;
    const tools = () => [
      ...(srv.fakeBackend.sessionForAgent(id)!.opts.officeTools ?? []),
    ];
    const res = await srv.http(`/api/agents/${id}/access`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ access: "office" }),
      rawSessionId: session,
    });
    expect(res.status).toBe(200);
    let before = sessions();
    void srv.agentManager.sendMessage(id, "hello", username);
    await waitUntil(() => sessions() > before, "a session with the rules");
    // The condition: with the shipped rules the session has office tools.
    expect(tools().length).toBeGreaterThan(0);

    const errors = spyOn(console, "error");
    try {
      plantFactsInvalid(POLICY_IDS.capabilityFactsInvalid);
      before = sessions();
      await srv.agentManager.newConversation(id);
      void srv.agentManager.sendMessage(id, "again", username);
      await waitUntil(() => sessions() > before, "a session under the plant");
      expect(tools()).toEqual([]);
      const lines = errors.mock.calls.map((c) => c.map(String).join(" "));
      expect(
        lines.some(
          (l) =>
            l.startsWith("[policy]") &&
            l.includes(id) &&
            l.includes(POLICY_FACTS_INVALID),
        ),
      ).toBe(true);
    } finally {
      errors.mockRestore();
    }
  });
});

describe("capability.hold at the boot", () => {
  test("an office started in process logs a warm-up failure and serves; a request answers 500 with the code", async () => {
    plantFactsInvalid(POLICY_IDS.capabilityFactsInvalid);
    const errors = spyOn(console, "error");
    let srv: TestServer | null = null;
    try {
      srv = await startTestServer();
      const lines = errors.mock.calls.map((c) => c.map(String).join(" "));
      expect(
        lines.some(
          (l) => l.startsWith("[policy]") && l.includes(POLICY_FACTS_INVALID),
        ),
      ).toBe(true);
      const owner = await srv.seedOwner("Morgan");
      const res = await read(
        await srv.http("/api/tasks", { rawSessionId: owner.rawSessionId }),
      );
      expect(res).toEqual({ status: 500, code: POLICY_FACTS_INVALID });
      restorePlantedPolicies();
      const after = await srv.http("/api/tasks", {
        rawSessionId: owner.rawSessionId,
      });
      expect(after.status).toBe(200);
    } finally {
      errors.mockRestore();
      restorePlantedPolicies();
      takePolicyEvents();
      await srv?.stop();
    }
  }, 30_000);

  // The real entry point, with the capability rule planted by a preload: the
  // rules load, the warm-up fails, and the office does not start. A cold
  // import of the office graph takes 2-3 s under load
  // (server/state-root-mode.test.ts).
  test("the main process refuses to start when the capability sets cannot be built", async () => {
    const dir = mkdtempSync(join(tmpdir(), "caps-boot-"));
    const preload = join(dir, "plant.ts");
    writeFileSync(
      preload,
      `import { plantFactsInvalid } from ${JSON.stringify(join(import.meta.dir, "policy-plant.ts"))};\n` +
        `import { POLICY_IDS } from ${JSON.stringify(join(import.meta.dir, "..", "policy", "core.ts"))};\n` +
        "plantFactsInvalid(POLICY_IDS.capabilityFactsInvalid);\n",
    );
    const home = join(dir, "home");
    const proc = Bun.spawn(
      [
        "bun",
        "run",
        "--preload",
        preload,
        join(import.meta.dir, "..", "isomux-office.ts"),
      ],
      {
        env: {
          ...process.env,
          HOME: home,
          ISOMUX_HOME: join(home, ".isomux"),
          ISOMUX_BACKUP_DIR: join(dir, "backups"),
          XDG_CONFIG_HOME: join(home, ".config"),
          PORT: "0",
        },
        stdout: "ignore",
        stderr: "pipe",
      },
    );
    const stderr = new Response(proc.stderr).text();
    try {
      const exited = await Promise.race([
        proc.exited,
        Bun.sleep(15_000).then(() => "still running" as const),
      ]);
      const err = await Promise.race([stderr, Bun.sleep(100).then(() => "")]);
      expect(exited).toBe(1);
      expect(
        err
          .split("\n")
          .some(
            (l) => l.startsWith("[policy]") && l.includes(POLICY_FACTS_INVALID),
          ),
      ).toBe(true);
    } finally {
      proc.kill();
      await proc.exited;
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
