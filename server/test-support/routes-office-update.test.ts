// office.{updateInfo,triggerUpdate} - GET/POST /api/office/update on the
// unified REST surface (release-channel in-UI update slice). Owner-only
// (office:admin + officeOwner), like the rest of the office-admin routes.
//
// The conf path is pinned via ISOMUX_UPDATE_CONF per test, so a real
// /etc/isomux/update.conf on the host can never leak in. The POST is only
// exercised on paths that refuse BEFORE any launch (not managed / invalid
// tag): the launch itself is systemd-shaped and lives behind the injected
// runner seam covered by server/update-trigger.test.ts - no test may ever
// run a real systemctl/systemd-run. Zero LLM.

import { describe, it, expect, afterEach, spyOn } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { getUserByName, updateUserById } from "../users.ts";
import type { AgentInfo } from "../../shared/types.ts";
import * as checker from "../update-checker.ts";
import { onUpdateChange, setRestartDue } from "../update-checker.ts";
import type { ReleaseCheckNow } from "../release-check.ts";

let server: TestServer | null = null;
let dir: string | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
  delete process.env.ISOMUX_UPDATE_CONF;
});

interface Res {
  status: number;
  body: unknown;
}
async function api(
  srv: TestServer,
  method: "GET" | "POST",
  init: { rawSessionId?: string; bearer?: string; body?: unknown } = {},
): Promise<Res> {
  const headers: Record<string, string> = {};
  if (init.bearer) headers["Authorization"] = `Bearer ${init.bearer}`;
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  const res = await srv.http("/api/office/update", {
    method,
    headers,
    rawSessionId: init.rawSessionId,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

async function spawnAgent(
  srv: TestServer,
  name: string,
  roomId: string,
): Promise<AgentInfo> {
  const info = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    undefined,
    undefined,
    roomId,
    undefined,
    undefined,
    undefined,
    undefined,
    "claude",
  );
  if (!info) throw new Error(`spawn ${name} returned null`);
  return info;
}

describe("routes/office.updateInfo REST", () => {
  it("owner -> 200 {managed:false} on an unmanaged box; member/agent -> 403; no id -> 401", async () => {
    dir = mkdtempSync(join(tmpdir(), "isomux-upd-rest-"));
    process.env.ISOMUX_UPDATE_CONF = join(dir, "missing.conf");
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const member = await srv.seedMember("Alice");
    const room = srv.agentManager.getRooms()[0];
    const agent = await spawnAgent(srv, "Worker", room.id);
    const token = getAgentTokenRaw(agent.id)!;

    const r = await api(srv, "GET", { rawSessionId: owner.rawSessionId });
    expect(r.status).toBe(200);
    const b = r.body as Record<string, unknown>;
    expect(b.managed).toBe(false);
    expect(b.serviceKind).toBeNull();
    // Office-wide mid-turn count, server-computed (never the caller's room
    // projection). The freshly spawned harness agent is idle.
    expect(typeof b.busyAgents).toBe("number");
    // The checker status rides along (commit mode in the harness - no conf,
    // and the checker itself is skipped so it's the quiet initial value).
    expect((b.status as Record<string, unknown>).updateAvailable).toBe(false);

    expect(
      (await api(srv, "GET", { rawSessionId: member.rawSessionId })).status,
    ).toBe(403);
    expect((await api(srv, "GET", { bearer: token })).status).toBe(403);
    expect((await api(srv, "GET")).status).toBe(401);
  });

  it("owner -> 200 {managed:true, serviceKind} when an update.conf exists", async () => {
    dir = mkdtempSync(join(tmpdir(), "isomux-upd-rest-"));
    const conf = join(dir, "update.conf");
    writeFileSync(conf, "SERVICE_KIND=user\nUPDATER_PATH=/x/isomux-update\n");
    process.env.ISOMUX_UPDATE_CONF = conf;
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");

    const r = await api(srv, "GET", { rawSessionId: owner.rawSessionId });
    expect(r.status).toBe(200);
    const b = r.body as Record<string, unknown>;
    expect(b.managed).toBe(true);
    expect(b.serviceKind).toBe("user");
  });

  // Task 5371cbf1. What is read: server/own-files-wiring.test.ts.
  it("the files of the own changes, as the read that it waited for left them", async () => {
    dir = mkdtempSync(join(tmpdir(), "isomux-upd-rest-"));
    process.env.ISOMUX_UPDATE_CONF = join(dir, "missing.conf");
    const files = { files: [{ path: "mine.txt", open: true }], more: 3 };
    let read = false;
    const spies = [
      spyOn(checker, "refreshOwnChanges").mockImplementation(async () => {
        await new Promise((r) => setTimeout(r, 5));
        read = true;
      }),
      spyOn(checker, "getOwnFiles").mockImplementation(() =>
        read ? files : null,
      ),
    ];
    try {
      const srv = await startTestServer();
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const r = await api(srv, "GET", { rawSessionId: owner.rawSessionId });
      expect(r.status).toBe(200);
      expect((r.body as Record<string, unknown>).ownFiles).toEqual(files);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("present-but-damaged conf -> managed:true with serviceKind:null (never commit-mode fallback)", async () => {
    dir = mkdtempSync(join(tmpdir(), "isomux-upd-rest-"));
    const conf = join(dir, "update.conf");
    writeFileSync(conf, "not a key value line\n");
    process.env.ISOMUX_UPDATE_CONF = conf;
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");

    const r = await api(srv, "GET", { rawSessionId: owner.rawSessionId });
    expect(r.status).toBe(200);
    const b = r.body as Record<string, unknown>;
    expect(b.managed).toBe(true);
    expect(b.serviceKind).toBeNull();

    // And the trigger refuses with a config error, not "not managed".
    const p = await api(srv, "POST", {
      rawSessionId: owner.rawSessionId,
      body: { tag: "v2026.7.19" },
    });
    expect(p.status).toBe(409);
    expect((p.body as { error: { code: string } }).error.code).toBe("bad_conf");
  });
});

async function waitUntil(
  cond: () => boolean,
  timeoutMs: number,
  label: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("office.updateInfo busyAgents is office-wide", () => {
  it("a room-restricted owner still gets the count from rooms hidden to them", async () => {
    dir = mkdtempSync(join(tmpdir(), "isomux-upd-rest-"));
    process.env.ISOMUX_UPDATE_CONF = join(dir, "missing.conf");
    // A backend whose sends never complete: the agent parks mid-turn.
    const srv = await startTestServer({
      fakeBackend: new FakeBackend({ session: { onSend: () => {} } }),
    });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const visibleRoom = srv.agentManager.getRooms()[0];
    const hiddenRoomId = srv.agentManager.createRoom("Hidden");
    const agent = await spawnAgent(srv, "HiddenWorker", hiddenRoomId);
    // Restrict the owner's view to the first room only - the busy agent lives
    // in a room this owner cannot see, so a client-store count would be 0.
    const ownerId = getUserByName("Morgan")!.id;
    updateUserById(ownerId, { allowedRooms: [visibleRoom.id] });

    const r = srv.agentManager.enqueueMessage(agent.id, {
      sender: { kind: "user", username: "Morgan" },
      text: "park mid-turn",
    });
    if (!r.ok) throw new Error(`enqueue failed: ${r.error}`);
    await waitUntil(
      () => {
        const s = srv.agentManager.getAgent(agent.id)?.state;
        return s === "thinking" || s === "tool_executing";
      },
      3000,
      "hidden agent parked mid-turn",
    );

    const res = await api(srv, "GET", { rawSessionId: owner.rawSessionId });
    expect(res.status).toBe(200);
    expect((res.body as Record<string, unknown>).busyAgents).toBe(1);
  });
});

describe("update_status hydration on WS connect", () => {
  it("every connection gets the full status, including updateAvailable=false", async () => {
    // The stale-banner regression: a browser that reconnects after an update
    // (or after the banner cleared) must receive the authoritative false
    // state - hydration only-when-true would leave the old banner up forever.
    dir = mkdtempSync(join(tmpdir(), "isomux-upd-rest-"));
    process.env.ISOMUX_UPDATE_CONF = join(dir, "missing.conf");
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");

    const ws = await srv.connectWs(owner.rawSessionId);
    const msg = await ws.waitFor("update_status");
    expect(msg.updateAvailable).toBe(false);
    expect(msg.mode).toBe("commit");
    ws.close();
  });
});

describe("routes/office.triggerUpdate REST", () => {
  it("owner on an unmanaged box -> 409 not_managed; bad tag -> 400; member/agent -> 403", async () => {
    dir = mkdtempSync(join(tmpdir(), "isomux-upd-rest-"));
    process.env.ISOMUX_UPDATE_CONF = join(dir, "missing.conf");
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const member = await srv.seedMember("Alice");
    const room = srv.agentManager.getRooms()[0];
    const agent = await spawnAgent(srv, "Worker", room.id);
    const token = getAgentTokenRaw(agent.id)!;

    const refused = await api(srv, "POST", {
      rawSessionId: owner.rawSessionId,
      body: { tag: "v2026.7.19" },
    });
    expect(refused.status).toBe(409);
    expect((refused.body as { error: { code: string } }).error.code).toBe(
      "not_managed",
    );

    // Tag validation refuses before anything conf-dependent runs. A missing
    // tag is a 400 from the handler; a malformed one from the plan.
    expect(
      (
        await api(srv, "POST", {
          rawSessionId: owner.rawSessionId,
          body: {},
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await api(srv, "POST", {
          rawSessionId: member.rawSessionId,
          body: { tag: "v2026.7.19" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await api(srv, "POST", {
          bearer: token,
          body: { tag: "v2026.7.19" },
        })
      ).status,
    ).toBe(403);
    expect(
      (await api(srv, "POST", { body: { tag: "v2026.7.19" } })).status,
    ).toBe(401);
  });

  it("managed box, malformed tag -> 400 invalid_tag (still nothing launched)", async () => {
    dir = mkdtempSync(join(tmpdir(), "isomux-upd-rest-"));
    const conf = join(dir, "update.conf");
    writeFileSync(conf, "SERVICE_KIND=system\n");
    process.env.ISOMUX_UPDATE_CONF = conf;
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");

    const r = await api(srv, "POST", {
      rawSessionId: owner.rawSessionId,
      body: { tag: "main" },
    });
    expect(r.status).toBe(400);
    expect((r.body as { error: { code: string } }).error.code).toBe(
      "invalid_tag",
    );
  });
});

// Task 24605cc1. Who may call it: office-rescue-routes.test.ts. What a check
// does: server/release-check.test.ts and release-check-wiring.test.ts.
describe("routes/office.checkForRelease REST", () => {
  const RETRY = 1_900_000_000_000;
  let result: ReleaseCheckNow;
  let during: () => void;

  async function check() {
    const srv = await startTestServer({
      startServer: {
        checkForRelease: async () => {
          during();
          return result;
        },
      },
    });
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const res = await srv.http("/api/office/update/check", {
      method: "POST",
      rawSessionId: owner.rawSessionId,
    });
    return {
      status: res.status,
      body: (await res.json()) as Record<string, Record<string, unknown>>,
    };
  }

  it("a finished check -> 200 with the status as the check left it", async () => {
    result = { ok: true, checkedAt: 1 };
    // A change that only the check makes.
    during = () => setRestartDue(true);
    onUpdateChange(() => {});
    try {
      const r = await check();
      expect(r.status).toBe(200);
      expect(Object.keys(r.body)).toEqual(["status"]);
      expect(r.body.status).toMatchObject({ mode: "commit", restartDue: true });
    } finally {
      setRestartDue(false);
    }
  });

  it.each([
    [{ ok: false, code: "check_limit", retryAt: RETRY }, 429],
    [{ ok: false, code: "check_failed" }, 502],
    [{ ok: false, code: "check_off" }, 409],
  ] as [Extract<ReleaseCheckNow, { ok: false }>, number][])(
    "%j -> %i",
    async (failure, status) => {
      result = failure;
      during = () => {};
      const r = await check();
      expect({
        status: r.status,
        code: r.body.error?.code,
        retryAtMs: r.body.error?.retryAtMs,
      }).toEqual({
        status,
        code: failure.code,
        retryAtMs: failure.code === "check_limit" ? RETRY : undefined,
      });
    },
  );
});

describe("container update request boundary", () => {
  it("rejects operation fields and invalid tags before contacting the helper", async () => {
    dir = mkdtempSync(join(tmpdir(), "isomux-container-route-"));
    process.env.ISOMUX_UPDATE_CONF = join(dir, "update.conf");
    writeFileSync(
      process.env.ISOMUX_UPDATE_CONF,
      "SERVICE_KIND=system\nDEPLOYMENT_KIND=container\n",
    );
    const srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const member = await srv.seedMember("Member");
    expect(
      (
        await api(srv, "POST", {
          rawSessionId: member.rawSessionId,
          body: { tag: "v2099.1.2" },
        })
      ).status,
    ).toBe(403);
    for (const body of [
      null,
      [],
      { tag: "../other.service" },
      { tag: "main" },
      ...["command", "path", "unit", "docker", "operation"].map((key) => ({
        tag: "v2099.1.2",
        [key]: "ignored",
      })),
    ]) {
      expect(
        (await api(srv, "POST", { rawSessionId: owner.rawSessionId, body }))
          .status,
      ).toBe(400);
    }
  });
});
