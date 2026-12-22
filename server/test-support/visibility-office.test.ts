// Row 10 on a real office (task 00d83732 slice 20): who sees which
// schedule, webhook, task and app, through the office's own users, rooms
// and items. The REST lists and gets, the WebSocket state and deltas, and
// the app owner's form decide through schedule.see, webhook.see, task.see
// and app.see, with one memo per pass, and answer as the rules did before
// the switch (server/test-support/visibility-frozen.ts; the unit grids are
// server/policy/visibility.test.ts). Then a failure of the policy core:
// each surface reads it as not visible. The /isomux-cronjob-system-prompt
// list is server/test-support/all-hands-rooms.test.ts.

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import {
  startTestServer,
  type TestServer,
  type TestSocket,
} from "./harness.ts";
import { mintAgentToken } from "../identity/tokens.ts";
import { getUserByName, updateUserById } from "../users.ts";
import { isLobbyRoomId } from "../office-managers.ts";
import { onDecision, type PolicyRequest } from "../policy/core.ts";
import { takePolicyEvents } from "../policy/policy-events.ts";
import { plantFactsInvalid, restorePlantedPolicies } from "./policy-plant.ts";

type SeeAction = "schedule.see" | "webhook.see" | "task.see" | "app.see";

// The requests of one action while fn runs.
async function seen<T>(
  action: SeeAction,
  fn: () => Promise<T>,
): Promise<{ value: T; keys: string[] }> {
  const keys: string[] = [];
  const off = onDecision((req: PolicyRequest) => {
    if (req.action === action)
      keys.push(JSON.stringify([req.principal, req.resource]));
  });
  try {
    return { value: await fn(), keys };
  } finally {
    off();
  }
}

describe("row 10 on a real office", () => {
  let srv: TestServer;
  const sessions: Record<string, string> = {};
  const ids: Record<string, string> = {};
  let roomA = "";
  let roomB = "";
  const items = {
    jobA: "",
    jobB: "",
    hookA: "",
    hookB: "",
    taskA: "",
    taskB: "",
    taskG: "",
    appA: "app-in-a",
    appB: "app-in-b",
  };

  const call = async (
    method: string,
    path: string,
    who: string,
    body?: unknown,
  ): Promise<{ status: number; body: unknown }> => {
    const res = await srv.http(path, {
      method,
      rawSessionId: sessions[who],
      headers: body ? { "Content-Type": "application/json" } : {},
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };

  beforeAll(async () => {
    srv = await startTestServer();
    sessions.Morgan = (await srv.seedOwner("Morgan")).rawSessionId;
    for (const name of ["Casey", "Dana"])
      sessions[name] = (await srv.seedMember(name)).rawSessionId;
    for (const name of ["Morgan", "Casey", "Dana"])
      ids[name] = getUserByName(name)!.id;
    roomA = srv.agentManager.getRooms().find((r) => !isLobbyRoomId(r.id))!.id;
    roomB = srv.agentManager.createRoom("Room B");
    // Casey holds room A, Dana no room.
    expect(updateUserById(ids.Casey, { allowedRooms: [roomA] }).ok).toBe(true);
    const spawn = async (name: string, roomId: string) => {
      const a = await srv.agentManager.spawn(
        name,
        srv.workDir,
        "default",
        undefined,
        undefined,
        roomId,
        undefined,
        undefined,
        undefined,
        "Morgan",
        "claude",
        undefined,
        ids.Morgan,
      );
      if (!a) throw new Error(`spawn ${name} returned null`);
      return a.id;
    };
    const botA = await spawn("Bot A", roomA);
    const botB = await spawn("Bot B", roomB);
    const job = (name: string, roomId: string) =>
      srv.cronjobManager.addCronjob({
        name,
        schedule: { type: "interval", minutes: 60 },
        prompt: "p",
        cwd: srv.workDir,
        agentType: "claude",
        modelFamily: "opus",
        effort: "medium",
        permissionMode: "bypassPermissions",
        username: "Morgan",
        userId: ids.Morgan,
        roomId,
      }).id;
    items.jobA = job("Job A", roomA);
    items.jobB = job("Job B", roomB);
    const hook = async (name: string, agentId: string) => {
      const r = await call("POST", "/api/webhooks", "Morgan", {
        name,
        scheme: "github-hmac-sha256",
        rules: [{ event: "push" }],
        target: { kind: "agent", agentId },
      });
      expect(r.status).toBe(201);
      return (r.body as { id: string }).id;
    };
    items.hookA = await hook("hook-a", botA);
    items.hookB = await hook("hook-b", botB);
    const task = async (title: string, roomId: string) => {
      const r = await call("POST", "/api/tasks", "Morgan", { title, roomId });
      expect(r.status).toBe(201);
      return (r.body as { id: string }).id;
    };
    items.taskA = await task("Task A", roomA);
    items.taskB = await task("Task B", roomB);
    items.taskG = await task("Task G", "");
    for (const [name, agentId] of [
      [items.appA, botA],
      [items.appB, botB],
    ]) {
      const res = await srv.http("/api/apps", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${mintAgentToken(agentId, ids.Morgan)}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name,
          command: "bun run serve.ts",
          memoryMb: 256,
          cpus: 0.5,
          cwd: srv.workDir,
          messageTargetAgentId: agentId,
        }),
      });
      expect([name, res.status]).toEqual([name, 201]);
    }
  }, 60_000);

  afterAll(async () => {
    await srv?.stop();
  });

  afterEach(() => {
    restorePlantedPolicies();
    takePolicyEvents();
  });

  // The ids a list shows, sorted; and each entry's canManage.
  const listed = async (path: string, who: string) => {
    const r = await call("GET", path, who);
    expect([path, who, r.status]).toEqual([path, who, 200]);
    const raw = r.body as unknown;
    const rows = (
      Array.isArray(raw)
        ? raw
        : ((raw as Record<string, unknown>).apps ??
          (raw as Record<string, unknown>).webhooks ??
          (raw as Record<string, unknown>).cronjobs ??
          [])
    ) as Record<string, unknown>[];
    return rows;
  };
  const idsOf = (rows: Record<string, unknown>[], key = "id") =>
    rows.map((r) => String(r[key])).sort();

  const want = () => ({
    Morgan: {
      jobs: [items.jobA, items.jobB].sort(),
      hooks: [items.hookA, items.hookB].sort(),
      tasks: [items.taskA, items.taskB, items.taskG].sort(),
      apps: [items.appA, items.appB].sort(),
    },
    Casey: {
      jobs: [items.jobA],
      hooks: [items.hookA],
      tasks: [items.taskA, items.taskG].sort(),
      apps: [items.appA],
    },
    Dana: { jobs: [], hooks: [], tasks: [items.taskG], apps: [] },
  });

  // MUTANT: a list site that decides without the pass's memo, or decides
  // an item twice (dies: a repeated request); a site still on the TS
  // predicate (dies: no request).
  test("each member's REST lists show what the frozen rules grant, through the action, one memo per list", async () => {
    const got: Record<string, unknown> = {};
    const repeated: string[] = [];
    const decided = new Set<string>();
    for (const who of ["Morgan", "Casey", "Dana"]) {
      const row: Record<string, string[]> = {};
      for (const [field, action, path, key] of [
        ["jobs", "schedule.see", "/api/cronjobs", "id"],
        ["hooks", "webhook.see", "/api/webhooks", "id"],
        ["tasks", "task.see", "/api/tasks", "id"],
        ["apps", "app.see", "/api/apps", "name"],
      ] as const) {
        const { value, keys } = await seen(action, () => listed(path, who));
        row[field] = idsOf(value, key);
        if (keys.length > 0) decided.add(action);
        if (new Set(keys).size !== keys.length)
          repeated.push(`${who} ${path}: ${keys.length} requests`);
      }
      got[who] = row;
    }
    expect(got).toEqual(want());
    expect(repeated).toEqual([]);
    expect([...decided].sort()).toEqual([
      "app.see",
      "schedule.see",
      "task.see",
      "webhook.see",
    ]);
  });

  // The schedule's manage answer and the app's owner form: an office
  // owner gets canManage and the owner's fields, a room member the
  // viewer's form.
  test("canManage and the app owner's form follow the frozen rules", async () => {
    const jobs = (rows: Record<string, unknown>[]) =>
      rows.map((r) => [r.id, r.canManage]).sort();
    const apps = (rows: Record<string, unknown>[]) =>
      rows
        .map((r) => [r.name, r.canManage === true, "messageTargetAgentId" in r])
        .sort();
    expect(jobs(await listed("/api/cronjobs", "Morgan"))).toEqual(
      [
        [items.jobA, true],
        [items.jobB, true],
      ].sort(),
    );
    expect(jobs(await listed("/api/cronjobs", "Casey"))).toEqual([
      [items.jobA, false],
    ]);
    expect(apps(await listed("/api/apps", "Morgan"))).toEqual(
      [
        [items.appA, true, true],
        [items.appB, true, true],
      ].sort(),
    );
    expect(apps(await listed("/api/apps", "Casey"))).toEqual([
      [items.appA, false, false],
    ]);
  });

  // A hidden schedule or task answers 404, as a missing one; a hidden
  // webhook answers its guard's 403 first.
  // MUTANT: a get that reads the list's answer and not the item's (dies:
  // 200 on the hidden item).
  test("a member's get refuses an item the frozen rules hide", async () => {
    const status = async (path: string) =>
      (await call("GET", path, "Casey")).status;
    expect([
      await status(`/api/cronjobs/${items.jobA}`),
      await status(`/api/cronjobs/${items.jobB}`),
      await status(`/api/webhooks/${items.hookA}`),
      await status(`/api/webhooks/${items.hookB}`),
      await status(`/api/tasks/${items.taskA}`),
      await status(`/api/tasks/${items.taskB}`),
    ]).toEqual([200, 404, 200, 403, 200, 404]);
  });

  const socketIds = (frame: Record<string, unknown>, field: string) =>
    ((frame[field] as { id: string }[]) ?? []).map((t) => t.id).sort();

  // MUTANT: the session's task projection or the cronjobs hydration
  // decides without a memo (dies: a repeated request), or on the TS
  // predicate (dies: no request).
  test("each session's tasks and cronjobs_state frames hold what the frozen rules grant, one memo per session", async () => {
    for (const who of ["Morgan", "Casey", "Dana"]) {
      const tasks = await seen("task.see", async () => {
        const ws = await srv.connectWs(sessions[who]);
        try {
          const tasks = await ws.waitFor("tasks");
          const cron = await ws.waitFor("cronjobs_state");
          return [socketIds(tasks, "tasks"), socketIds(cron, "cronjobs")];
        } finally {
          ws.close();
        }
      });
      const [taskIds, jobIds] = tasks.value;
      expect([who, taskIds, jobIds]).toEqual([
        who,
        want()[who as "Morgan"].tasks,
        want()[who as "Morgan"].jobs,
      ]);
      expect([who, tasks.keys.length > 0]).toEqual([who, true]);
      expect([who, new Set(tasks.keys).size]).toEqual([who, tasks.keys.length]);
    }
  });

  // The deltas: a change in room B reaches the owner and not Casey; one in
  // room A reaches both. Casey has two sockets with the same facts, so one
  // memo per fanout decides each once.
  // MUTANT: a fanout that decides per socket without its memo (dies: a
  // repeated request); a delta still on the TS predicate (dies: no
  // request).
  test("task, schedule, webhook and app deltas reach the sockets the frozen rules grant, one memo per fanout", async () => {
    const morgan = await srv.connectWs(sessions.Morgan);
    const casey = await srv.connectWs(sessions.Casey);
    const casey2 = await srv.connectWs(sessions.Casey);
    const sockets: [string, TestSocket][] = [
      ["Morgan", morgan],
      ["Casey", casey],
      ["Casey 2", casey2],
    ];
    try {
      for (const [, ws] of sockets) await ws.waitFor("full_state");
      const frames = (ws: TestSocket, type: string) =>
        (ws.messages as Record<string, unknown>[]).filter(
          (m) => m.type === type,
        );
      const until = async (cond: () => boolean) => {
        const end = Date.now() + 3000;
        while (!cond() && Date.now() < end)
          await new Promise((r) => setTimeout(r, 10));
      };
      const repeated: string[] = [];
      const fanout = async (
        action: SeeAction,
        label: string,
        change: () => Promise<unknown> | unknown,
      ) => {
        const { keys } = await seen(action, async () => {
          await change();
          await new Promise((r) => setTimeout(r, 50));
        });
        if (keys.length === 0) repeated.push(`${label}: no request`);
        const counts = new Map<string, number>();
        for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
        if ([...counts.values()].some((n) => n > 1))
          repeated.push(`${label}: ${keys.length} requests`);
      };

      // Tasks: B first, then A.
      let taskB2 = "";
      let taskA2 = "";
      await fanout("task.see", "task B", async () => {
        const r = await call("POST", "/api/tasks", "Morgan", {
          title: "Task B2",
          roomId: roomB,
        });
        taskB2 = (r.body as { id: string }).id;
      });
      await fanout("task.see", "task A", async () => {
        const r = await call("POST", "/api/tasks", "Morgan", {
          title: "Task A2",
          roomId: roomA,
        });
        taskA2 = (r.body as { id: string }).id;
      });
      const taskIds = (ws: TestSocket) =>
        frames(ws, "task_upserted").map((m) => (m.task as { id: string }).id);
      await until(() =>
        sockets.every(([, ws]) => taskIds(ws).includes(taskA2)),
      );

      // Schedules: B first, then A.
      const addJob = (name: string, roomId: string) =>
        srv.cronjobManager.addCronjob({
          name,
          schedule: { type: "interval", minutes: 60 },
          prompt: "p",
          cwd: srv.workDir,
          agentType: "claude",
          modelFamily: "opus",
          effort: "medium",
          permissionMode: "bypassPermissions",
          username: "Morgan",
          userId: ids.Morgan,
          roomId,
        }).id;
      let jobB2 = "";
      let jobA2 = "";
      await fanout(
        "schedule.see",
        "job B",
        () => (jobB2 = addJob("Job B2", roomB)),
      );
      await fanout(
        "schedule.see",
        "job A",
        () => (jobA2 = addJob("Job A2", roomA)),
      );
      const jobIds = (ws: TestSocket) =>
        frames(ws, "cronjob_added").map(
          (m) => (m.cronjob as { id: string }).id,
        );
      await until(() => sockets.every(([, ws]) => jobIds(ws).includes(jobA2)));

      // Webhooks: rename B, then A.
      await fanout("webhook.see", "hook B", () =>
        call("PATCH", `/api/webhooks/${items.hookB}`, "Morgan", {
          name: "hook-b2",
        }),
      );
      await fanout("webhook.see", "hook A", () =>
        call("PATCH", `/api/webhooks/${items.hookA}`, "Morgan", {
          name: "hook-a2",
        }),
      );
      const hookIds = (ws: TestSocket) =>
        frames(ws, "webhook_upserted").map(
          (m) => (m.webhook as { id: string }).id,
        );
      await until(() =>
        sockets.every(([, ws]) => hookIds(ws).includes(items.hookA)),
      );

      // Apps: describe B, then A.
      await fanout("app.see", "app B", () =>
        call("PATCH", `/api/apps/${items.appB}`, "Morgan", {
          description: "b",
        }),
      );
      await fanout("app.see", "app A", () =>
        call("PATCH", `/api/apps/${items.appA}`, "Morgan", {
          description: "a",
        }),
      );
      const appForms = (ws: TestSocket) =>
        frames(ws, "app_upserted").map((m) => {
          const app = m.app as Record<string, unknown>;
          return [app.name, app.canManage === true];
        });
      await until(() =>
        sockets.every(([, ws]) =>
          appForms(ws).some(([name]) => name === items.appA),
        ),
      );

      const seenBy = (ws: TestSocket) => ({
        tasks: taskIds(ws)
          .filter((id) => id === taskA2 || id === taskB2)
          .sort(),
        jobs: jobIds(ws)
          .filter((id) => id === jobA2 || id === jobB2)
          .sort(),
        hooks: [...new Set(hookIds(ws))].sort(),
        apps: appForms(ws).sort(),
      });
      const caseyWant = {
        tasks: [taskA2],
        jobs: [jobA2],
        hooks: [items.hookA],
        apps: [[items.appA, false]],
      };
      expect(sockets.map(([who, ws]) => [who, seenBy(ws)])).toEqual([
        [
          "Morgan",
          {
            tasks: [taskA2, taskB2].sort(),
            jobs: [jobA2, jobB2].sort(),
            hooks: [items.hookA, items.hookB].sort(),
            apps: [
              [items.appA, true],
              [items.appB, true],
            ].sort(),
          },
        ],
        ["Casey", caseyWant],
        ["Casey 2", caseyWant],
      ]);
      expect(repeated).toEqual([]);
    } finally {
      for (const [, ws] of sockets) ws.close();
    }
  });

  // A failure of the policy core reads as not visible on every surface,
  // and a failure of "manage" or "owner" alone as no management.
  // MUTANT: a site that reads a failure as visible (dies: an item listed,
  // a get 200, a task or job in the socket state, canManage true).
  test.each([
    ["schedule-see-facts-invalid", "schedule.see"],
    ["webhook-see-facts-invalid", "webhook.see"],
    ["task-see-facts-invalid", "task.see"],
    ["app-see-facts-invalid", "app.see"],
  ] as const)(
    "%s fires: the owner's list is empty, a get is refused, the socket state drops it, the event is recorded",
    async (id, action) => {
      const path = {
        "schedule.see": ["/api/cronjobs", items.jobA],
        "webhook.see": ["/api/webhooks", items.hookA],
        "task.see": ["/api/tasks", items.taskA],
        "app.see": ["/api/apps", null],
      }[action];
      // The enabling condition: before the plant the owner sees the item.
      expect((await listed(path[0]!, "Morgan")).length).toBeGreaterThan(0);
      plantFactsInvalid(id);
      takePolicyEvents();
      const after = await listed(path[0]!, "Morgan");
      const get = path[1]
        ? (await call("GET", `${path[0]}/${path[1]}`, "Morgan")).status
        : 0;
      const ws = await srv.connectWs(sessions.Morgan);
      let state: string[][];
      try {
        const tasks = await ws.waitFor("tasks");
        const cron = await ws.waitFor("cronjobs_state");
        state = [socketIds(tasks, "tasks"), socketIds(cron, "cronjobs")];
      } finally {
        ws.close();
      }
      const stateWant = {
        "schedule.see": (s: string[][]) => s[1].length === 0,
        "task.see": (s: string[][]) => s[0].length === 0,
        "webhook.see": () => true,
        "app.see": () => true,
      }[action];
      expect([after.length, get === 200, stateWant(state)]).toEqual([
        0,
        false,
        true,
      ]);
      const events = takePolicyEvents();
      expect(events.length).toBeGreaterThan(0);
      expect(
        events.every(
          (e) => String(e.kind) === "facts-invalid" && e.action === action,
        ),
      ).toBe(true);
    },
  );

  // MUTANT: projectCronjob or the app list reads a "manage" or "owner"
  // failure as yes (dies: canManage true, the owner's fields).
  test("a failure of manage or owner alone keeps the owner's items, with no management", async () => {
    plantFactsInvalid("schedule-see-facts-invalid", "manage");
    const jobs = (await listed("/api/cronjobs", "Morgan"))
      .map((r) => [r.id, r.canManage])
      .sort();
    restorePlantedPolicies();
    plantFactsInvalid("app-see-facts-invalid", "owner");
    const apps = (await listed("/api/apps", "Morgan"))
      .map((r) => [r.name, r.canManage === true, "messageTargetAgentId" in r])
      .sort();
    expect([jobs.length, jobs.every(([, m]) => m === false)]).toEqual([
      jobs.length,
      true,
    ]);
    expect(jobs.length).toBeGreaterThan(0);
    expect(apps.length).toBeGreaterThan(0);
    expect(apps.every(([, m, t]) => m === false && t === false)).toBe(true);
  });
});
