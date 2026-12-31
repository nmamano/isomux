// The cronjob routes (server/routes/handlers/cron.ts): reads, create, update,
// delete and run now. Who sees and manages a job of a room:
// routes-cronjobs-rooms.test.ts.

import { describe, it, expect, afterEach } from "bun:test";
import {
  startTestServer,
  type TestServer,
  type TestSocket,
} from "./harness.ts";
import { getUserByName } from "../users.ts";
import {
  saveRuns,
  appendRunLog,
  loadCronjobs,
} from "../cronjob-persistence.ts";
import type { StartServerOpts } from "../isomux-office.ts";
import {
  CODEX_MODELS,
  type BackendModelWire,
  type Cronjob,
  type CronjobRun,
  type LogEntry,
} from "../../shared/types.ts";
import { mkdirSync, rmSync } from "fs";
import { join } from "path";
import { type Res, sleep, api } from "./routes-cronjobs-fixture.ts";

describe("cronjob REST", () => {
  // Phase 3a slice 2 - Cronjobs on the unified REST surface (opIds cron.*).
  //
  // TDD'd against the typed route table: cronjob metadata + runs reads/CRUD on the
  // /api surface, with the [behavior-change] authz tightenings ENFORCED by the
  // REST route guards (the legacy WS command arms + their shims were retired in
  // 3d.4). Attribution (createdBy/username/userId) is
  // token-derived. The legacy unprefixed /cronjobs reads are retired; their
  // end-state (401 anonymous, 404 authenticated) lives in
  // routes-legacy-retired.test.ts.
  //
  // The cron-run transcript `log_entry` compatibility bridge + RUN-bearer run
  // affordances are covered in routes-cronjobs-runs.test.ts (slice 2b).
  //
  // Seam: startTestServer(). Zero LLM.

  // AddCronjobInput is a factory-local interface; derive it from the method.
  type AddCronjobInput = Parameters<
    TestServer["cronjobManager"]["addCronjob"]
  >[0];

  let server: TestServer | null = null;
  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  async function waitUntil(
    pred: () => boolean,
    timeoutMs = 2000,
    label = "cond",
  ) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (pred()) return;
      if (Date.now() > deadline)
        throw new Error(`waitUntil timed out: ${label}`);
      await sleep(10);
    }
  }

  function createBody(
    over: Partial<AddCronjobInput> = {},
  ): Record<string, unknown> {
    return {
      name: "Nightly",
      schedule: { type: "interval", minutes: 60 },
      prompt: "do the thing",
      cwd: server!.workDir,
      agentType: "claude",
      modelFamily: "opus",
      effort: "medium",
      permissionMode: "bypassPermissions",
      ...over,
    };
  }

  function seedJob(srv: TestServer, username: string, name = "Seed"): Cronjob {
    return srv.cronjobManager.addCronjob({
      name,
      schedule: { type: "interval", minutes: 60 },
      prompt: "p",
      cwd: srv.workDir,
      agentType: "claude",
      modelFamily: "opus",
      effort: "medium",
      permissionMode: "bypassPermissions",
      username,
      userId: getUserByName(username)?.id ?? null,
    });
  }

  // Persist one completed run plus a single transcript entry for it.
  function seedRun(srv: TestServer, job: Cronjob, runId: string): CronjobRun {
    const run: CronjobRun = {
      id: runId,
      cronjobId: job.id,
      cronjobName: job.name,
      trigger: "scheduled",
      status: "completed",
      startedAt: 1700000000000,
      endedAt: 1700000060000,
      errorReason: null,
      promptSnapshot: job.prompt,
      agentTypeSnapshot: job.agentType,
      modelFamilySnapshot: job.modelFamily,
      effortSnapshot: job.effort,
      cwdSnapshot: job.cwd,
      permissionModeSnapshot: job.permissionMode,
      rootSessionId: "rsess-1",
      currentSessionId: "rsess-1",
      previewText: "All done.",
    };
    saveRuns(job.id, [run]);
    appendRunLog(job.id, runId, "rsess-1", {
      id: "entry-1",
      agentId: runId,
      timestamp: 1700000030000,
      kind: "text",
      content: "summary line",
    });
    return run;
  }

  describe("routes/cron REST: reads", () => {
    it("GET /api/cronjobs/:id/system-prompt returns both prompt sources under the cron read guard", async () => {
      const srv = await startTestServer();
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const job = seedJob(srv, "Morgan", "Prompt source");

      const response = await api(srv, `/api/cronjobs/${job.id}/system-prompt`, {
        rawSessionId: owner.rawSessionId,
      });
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ firstUserMessage: "p" });
      expect(
        (response.body as { systemPrompt: string }).systemPrompt,
      ).toContain("Prompt source");

      expect(
        (
          await api(srv, "/api/cronjobs/missing/system-prompt", {
            rawSessionId: owner.rawSessionId,
          })
        ).status,
      ).toBe(404);
      expect(
        (await api(srv, `/api/cronjobs/${job.id}/system-prompt`)).status,
      ).toBe(401);
    });

    // Ported from the retired unprefixed /cronjobs suite: the non-empty runs list
    // and the run-detail transcript shape had no /api coverage.
    it("a seeded run appears in listRuns and getRun returns { run, entries }; an unknown run is 404", async () => {
      const srv = await startTestServer();
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const job = seedJob(srv, "Morgan");
      const seeded = seedRun(srv, job, "run00001");

      const list = await api(srv, `/api/cronjobs/${job.id}/runs`, {
        rawSessionId: owner.rawSessionId,
      });
      expect(
        (list.body as { runs: CronjobRun[] }).runs.map((r) => r.id),
      ).toEqual([seeded.id]);

      const detail = await api(
        srv,
        `/api/cronjobs/${job.id}/runs/${seeded.id}`,
        {
          rawSessionId: owner.rawSessionId,
        },
      );
      expect(detail.status).toBe(200);
      const body = detail.body as { run: CronjobRun; entries: LogEntry[] };
      expect(body.run.id).toBe(seeded.id);
      expect(body.run.status).toBe("completed");
      expect(body.entries.map((e) => e.content)).toEqual(["summary line"]);

      expect(
        (
          await api(srv, `/api/cronjobs/${job.id}/runs/missing`, {
            rawSessionId: owner.rawSessionId,
          })
        ).status,
      ).toBe(404);
    });
  });

  describe("routes/cron REST: create + attribution", () => {
    it("POST /api/cronjobs -> 201 with token-derived createdBy/username/userId; missing fields -> 400, a mismatched model -> 422", async () => {
      const srv = await startTestServer();
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const r = await api(srv, "/api/cronjobs", {
        method: "POST",
        rawSessionId: owner.rawSessionId,
        body: createBody({ name: "Nightly" }),
      });
      expect(r.status).toBe(201);
      const job = r.body as Cronjob;
      expect(job.name).toBe("Nightly");
      expect(job.createdBy).toBe("Morgan");
      expect(job.username).toBe("Morgan");
      expect(job.userId).toBe(getUserByName("Morgan")!.id);

      const before = srv.cronjobManager.listCronjobs().length;
      for (const [body, status, code] of [
        [{ name: "x" }, 400, "invalid_request"],
        // A Claude model on a Codex job: the create runs the model check too.
        [
          createBody({
            name: "Mismatch",
            agentType: "codex",
            modelFamily: "fable-5",
          }),
          422,
          "invalid_model_family",
        ],
      ] as const) {
        const bad = await api(srv, "/api/cronjobs", {
          method: "POST",
          rawSessionId: owner.rawSessionId,
          body,
        });
        expect([bad.status, bad.body]).toMatchObject([
          status,
          { error: { code } },
        ]);
      }
      expect(srv.cronjobManager.listCronjobs().length).toBe(before);
    });
  });

  describe("routes/cron REST: schedule shape (task 2bc8c847)", () => {
    // Each bad schedule has one fault, and the 422 names that field. Before
    // the fix the manager floored a missing value to NaN (stored as null) and
    // clamped an out-of-range one, both with a 2xx.
    const BAD: Array<[unknown, RegExp]> = [
      // An agent's guess at the shape (task 11e311db live check).
      [{ type: "daily", time: "09:00" }, /\b(hour|minute)\b/],
      [{ type: "daily", minute: 0 }, /\bhour\b/],
      [{ type: "daily", hour: null, minute: 0 }, /\bhour\b/],
      [{ type: "daily", hour: 9 }, /\bminute\b/],
      [{ type: "daily", hour: 9.5, minute: 0 }, /\bhour\b/],
      [{ type: "daily", hour: "9", minute: 0 }, /\bhour\b/],
      [{ type: "daily", hour: 24, minute: 0 }, /\bhour\b/],
      [{ type: "daily", hour: -1, minute: 0 }, /\bhour\b/],
      [{ type: "daily", hour: 9, minute: 60 }, /\bminute\b/],
      [{ type: "weekly", hour: 9, minute: 0 }, /\bweekday\b/],
      [{ type: "weekly", weekday: 7, hour: 9, minute: 0 }, /\bweekday\b/],
      [{ type: "weekly", weekday: 1.5, hour: 9, minute: 0 }, /\bweekday\b/],
      [{ type: "weekly", weekday: 1, minute: 0 }, /\bhour\b/],
      [{ type: "weekly", weekday: 1, hour: 9, minute: 60 }, /\bminute\b/],
      [{ type: "monthly", hour: 9, minute: 0 }, /\bday\b/],
      [{ type: "monthly", day: 0, hour: 9, minute: 0 }, /\bday\b/],
      [{ type: "monthly", day: 32, hour: 9, minute: 0 }, /\bday\b/],
      [{ type: "monthly", day: 1.5, hour: 9, minute: 0 }, /\bday\b/],
      [{ type: "monthly", day: "1", hour: 9, minute: 0 }, /\bday\b/],
      [{ type: "monthly", day: 1, minute: 0 }, /\bhour\b/],
      [{ type: "monthly", day: 1, hour: 9, minute: 60 }, /\bminute\b/],
      [{ type: "interval" }, /\bminutes\b/],
      [{ type: "interval", minutes: 4 }, /\bminutes\b/],
      [{ type: "interval", minutes: 7.5 }, /\bminutes\b/],
      [{ type: "interval", minutes: "60" }, /\bminutes\b/],
      [{ type: "hourly", minutes: 60 }, /\btype\b/],
      [{ minutes: 60 }, /\btype\b/],
      [null, /\bschedule\b/],
      ["daily", /\bschedule\b/],
    ];
    // Boundaries and one of each type: stored exactly as sent, extra keys
    // dropped.
    const GOOD: Array<[unknown, Cronjob["schedule"]]> = [
      [
        { type: "daily", hour: 0, minute: 0 },
        { type: "daily", hour: 0, minute: 0 },
      ],
      [
        { type: "daily", hour: 23, minute: 59, time: "23:59" },
        { type: "daily", hour: 23, minute: 59 },
      ],
      [
        { type: "weekly", weekday: 0, hour: 9, minute: 30 },
        { type: "weekly", weekday: 0, hour: 9, minute: 30 },
      ],
      [
        { type: "weekly", weekday: 6, hour: 23, minute: 59 },
        { type: "weekly", weekday: 6, hour: 23, minute: 59 },
      ],
      [
        { type: "interval", minutes: 5 },
        { type: "interval", minutes: 5 },
      ],
      [
        { type: "monthly", day: 1, hour: 0, minute: 0 },
        { type: "monthly", day: 1, hour: 0, minute: 0 },
      ],
      [
        { type: "monthly", day: 31, hour: 23, minute: 59, weekday: 2 },
        { type: "monthly", day: 31, hour: 23, minute: 59 },
      ],
      [{ type: "none" }, { type: "none" }],
    ];

    function expectNamed(r: Res, field: RegExp, label: string) {
      expect([label, r.status]).toEqual([label, 422]);
      const error = (r.body as { error?: { code?: string; message?: string } })
        .error;
      expect([label, error?.code]).toEqual([label, "invalid_request"]);
      expect([label, error?.message ?? ""]).toEqual([
        label,
        expect.stringMatching(field),
      ]);
    }

    it("POST refuses a schedule with a missing, non-integer or out-of-range field, naming it, and stores nothing", async () => {
      const srv = await startTestServer();
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      for (const [schedule, field] of BAD) {
        const r = await api(srv, "/api/cronjobs", {
          method: "POST",
          rawSessionId: owner.rawSessionId,
          body: createBody({ schedule: schedule as Cronjob["schedule"] }),
        });
        expectNamed(r, field, JSON.stringify(schedule));
      }
      expect(srv.cronjobManager.listCronjobs()).toHaveLength(0);
    });

    it("PATCH refuses the same schedules and leaves the stored one as it was", async () => {
      const srv = await startTestServer();
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const job = seedJob(srv, "Morgan");
      for (const [schedule, field] of BAD) {
        const r = await api(srv, `/api/cronjobs/${job.id}`, {
          method: "PATCH",
          rawSessionId: owner.rawSessionId,
          body: { schedule },
        });
        expectNamed(r, field, JSON.stringify(schedule));
      }
      expect(jobById(srv, job.id)?.schedule).toEqual({
        type: "interval",
        minutes: 60,
      });
    });

    it("POST and PATCH store each valid shape as sent", async () => {
      const srv = await startTestServer();
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const job = seedJob(srv, "Morgan");
      for (const [schedule, stored] of GOOD) {
        const label = JSON.stringify(schedule);
        const created = await api(srv, "/api/cronjobs", {
          method: "POST",
          rawSessionId: owner.rawSessionId,
          body: createBody({ schedule: schedule as Cronjob["schedule"] }),
        });
        expect([label, created.status]).toEqual([label, 201]);
        const id = (created.body as Cronjob).id;
        expect([label, jobById(srv, id)?.schedule]).toEqual([label, stored]);
        const patched = await api(srv, `/api/cronjobs/${job.id}`, {
          method: "PATCH",
          rawSessionId: owner.rawSessionId,
          body: { schedule },
        });
        expect([label, patched.status]).toEqual([label, 200]);
        expect([label, jobById(srv, job.id)?.schedule]).toEqual([
          label,
          stored,
        ]);
      }
    });

    function jobById(srv: TestServer, id: string): Cronjob | undefined {
      return srv.cronjobManager.listCronjobs().find((j) => j.id === id);
    }
  });

  describe("routes/cron REST: ownership tightening", () => {
    it("PATCH /api/cronjobs/:id changes the engine and dependent settings together", async () => {
      const srv = await startTestServer();
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const job = seedJob(srv, "Morgan", "EngineSwitch");

      const result = await api(srv, `/api/cronjobs/${job.id}`, {
        method: "PATCH",
        rawSessionId: owner.rawSessionId,
        body: {
          agentType: "codex",
          modelFamily: "gpt-5-codex",
          effort: "high",
          permissionMode: "never",
          codexSandbox: "workspace-write",
        },
      });

      expect(result.status).toBe(200);
      expect(result.body as Cronjob).toMatchObject({
        agentType: "codex",
        modelFamily: "gpt-5-codex",
        effort: "high",
        permissionMode: "never",
        codexSandbox: "workspace-write",
      });
    });

    it("changes a cronjob engine to OpenCode and persists no Codex sandbox", async () => {
      const srv = await startTestServer();
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const job = seedJob(srv, "Morgan", "OpenCodeSwitch");

      const result = await api(srv, `/api/cronjobs/${job.id}`, {
        method: "PATCH",
        rawSessionId: owner.rawSessionId,
        body: {
          agentType: "opencode",
          modelFamily: "provider/model",
          effort: "medium",
          permissionMode: "bypassPermissions",
        },
      });

      expect(result.status).toBe(200);
      expect(result.body as Cronjob).toMatchObject({
        agentType: "opencode",
        modelFamily: "provider/model",
        permissionMode: "bypassPermissions",
      });
      expect((result.body as Cronjob).codexSandbox).toBeUndefined();
      expect(loadCronjobs().find((saved) => saved.id === job.id)).toMatchObject(
        {
          agentType: "opencode",
          modelFamily: "provider/model",
        },
      );
      expect(
        loadCronjobs().find((saved) => saved.id === job.id)?.codexSandbox,
      ).toBeUndefined();
    });

    it("accepts unknown Codex-shaped cron models and rejects Claude-shaped ones", async () => {
      const srv = await startTestServer();
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const job = seedJob(srv, "Morgan", "CodexShape");

      const accepted = await api(srv, `/api/cronjobs/${job.id}`, {
        method: "PATCH",
        rawSessionId: owner.rawSessionId,
        body: { agentType: "codex", modelFamily: "gpt-7-x" },
      });
      expect(accepted.status).toBe(200);
      expect((accepted.body as Cronjob).modelFamily).toBe("gpt-7-x");

      const rejected = await api(srv, `/api/cronjobs/${job.id}`, {
        method: "PATCH",
        rawSessionId: owner.rawSessionId,
        body: { modelFamily: "fable-5" },
      });
      expect(rejected.status).toBe(422);
      expect(rejected.body).toMatchObject({
        error: { code: "invalid_model_family" },
      });
      expect(
        loadCronjobs().find((saved) => saved.id === job.id)?.modelFamily,
      ).toBe("gpt-7-x");
    });

    it("rejects an OpenCode engine switch without a provider/model", async () => {
      const srv = await startTestServer();
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const job = seedJob(srv, "Morgan", "OpenCodeWithoutModel");

      const result = await api(srv, `/api/cronjobs/${job.id}`, {
        method: "PATCH",
        rawSessionId: owner.rawSessionId,
        body: { agentType: "opencode" },
      });

      expect(result.status).toBe(422);
      expect(result.body).toMatchObject({
        error: { code: "invalid_model_family" },
      });
      expect(loadCronjobs().find((saved) => saved.id === job.id)).toMatchObject(
        {
          agentType: "claude",
          modelFamily: "opus",
        },
      );
    });

    it("a member cannot update/delete/run another user's cronjob via REST (403) but can manage their own", async () => {
      const srv = await startTestServer();
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const member = await srv.seedMember("Mallory");
      const ownersJob = seedJob(srv, "Morgan", "OwnersJob");

      // Member -> owner's job: all blocked.
      expect(
        (
          await api(srv, `/api/cronjobs/${ownersJob.id}`, {
            method: "PATCH",
            rawSessionId: member.rawSessionId,
            body: { name: "HACKED" },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await api(srv, `/api/cronjobs/${ownersJob.id}`, {
            method: "DELETE",
            rawSessionId: member.rawSessionId,
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await api(srv, `/api/cronjobs/${ownersJob.id}/runs`, {
            method: "POST",
            rawSessionId: member.rawSessionId,
            body: {},
          })
        ).status,
      ).toBe(403);
      // The owner's job is untouched.
      expect(
        srv.cronjobManager.listCronjobs().find((c) => c.id === ownersJob.id)
          ?.name,
      ).toBe("OwnersJob");

      // Member CAN create + manage their own.
      const own = await api(srv, "/api/cronjobs", {
        method: "POST",
        rawSessionId: member.rawSessionId,
        body: createBody({ name: "Mine" }),
      });
      expect(own.status).toBe(201);
      const ownId = (own.body as Cronjob).id;
      expect(
        (
          await api(srv, `/api/cronjobs/${ownId}`, {
            method: "PATCH",
            rawSessionId: member.rawSessionId,
            body: { name: "MineRenamed" },
          })
        ).status,
      ).toBe(200);

      // Owner can manage anyone's.
      expect(
        (
          await api(srv, `/api/cronjobs/${ownId}`, {
            method: "DELETE",
            rawSessionId: owner.rawSessionId,
          })
        ).status,
      ).toBe(204);
    });
  });

  describe("routes/cron REST: runNow + emit double-signal", () => {
    it("owner POST /api/cronjobs/:id/runs -> 200 {runId}", async () => {
      const srv = await startTestServer();
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const job = seedJob(srv, "Morgan");
      const r = await api(srv, `/api/cronjobs/${job.id}/runs`, {
        method: "POST",
        rawSessionId: owner.rawSessionId,
        body: {},
      });
      expect(r.status).toBe(200);
      expect(typeof (r.body as { runId?: string }).runId).toBe("string");
    });

    // Task bffcd461: a run starts only with its row on disk. When the row
    // cannot be written, Run now answers 500 and starts nothing (a run with
    // no row would end with nothing updated and no failure notice). The
    // write fails while a directory stands where the atomic write puts its
    // temp file.
    it("POST /api/cronjobs/:id/runs whose row cannot be written -> 500 persist_failed, nothing started", async () => {
      const srv = await startTestServer();
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const job = seedJob(srv, "Morgan");
      const runsFile = join(srv.stateRoot, "cronjobs", job.id, "runs.json");
      mkdirSync(`${runsFile}.tmp`, { recursive: true });
      try {
        const r = await api(srv, `/api/cronjobs/${job.id}/runs`, {
          method: "POST",
          rawSessionId: owner.rawSessionId,
          body: {},
        });
        expect([
          r.status,
          (r.body as { error?: { code?: string } }).error?.code,
        ]).toEqual([500, "persist_failed"]);
      } finally {
        rmSync(`${runsFile}.tmp`, { recursive: true, force: true });
      }
      expect(srv.fakeBackend.createSessionCount).toBe(0);
      // The control: with the disk back, the same request starts the run.
      const ok = await api(srv, `/api/cronjobs/${job.id}/runs`, {
        method: "POST",
        rawSessionId: owner.rawSessionId,
        body: {},
      });
      expect(ok.status).toBe(200);
      await waitUntil(
        () => srv.fakeBackend.createSessionCount === 1,
        2000,
        "run started",
      );
    });

    it("a REST cron.create fans out cronjob_added through the emit() helper", async () => {
      const srv = await startTestServer();
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      const sock: TestSocket = await srv.connectWs(owner.rawSessionId);
      const created = (
        await api(srv, "/api/cronjobs", {
          method: "POST",
          rawSessionId: owner.rawSessionId,
          body: createBody({ name: "Fanned" }),
        })
      ).body as Cronjob;
      await waitUntil(
        () =>
          sock.messages.some(
            (m) =>
              (m as { type?: string }).type === "cronjob_added" &&
              (m as { cronjob?: Cronjob }).cronjob?.id === created.id,
          ),
        2000,
        "cronjob_added for the new job",
      );
    });
  });

  // Task 141beeb6: a Codex schedule made with no model takes the default of its
  // owner's discovered model list (the listCodexModels seam), not the static
  // CODEX_MODELS[0], which a login can lack.
  describe("routes/cron REST: Codex default model from discovery", () => {
    const LOGIN_MODELS: BackendModelWire[] = [
      { id: CODEX_MODELS[0].value, label: "Static", supportedEfforts: [] },
      {
        id: "gpt-login-default",
        label: "Login default",
        isDefault: true,
        supportedEfforts: [],
      },
    ];
    type DiscoveryInput = Parameters<
      NonNullable<StartServerOpts["listCodexModels"]>
    >[0];

    async function setup() {
      const calls: DiscoveryInput[] = [];
      const srv = await startTestServer({
        startServer: {
          listCodexModels: async (input) => {
            calls.push(input);
            return LOGIN_MODELS;
          },
        },
      });
      server = srv;
      const owner = await srv.seedOwner("Morgan");
      return { srv, owner, calls, userId: getUserByName("Morgan")!.id };
    }

    it("POST a Codex schedule with an empty model -> the login's default", async () => {
      const { srv, owner, calls, userId } = await setup();
      const r = await api(srv, "/api/cronjobs", {
        method: "POST",
        rawSessionId: owner.rawSessionId,
        body: createBody({
          agentType: "codex",
          modelFamily: "",
          effort: "high",
          permissionMode: "never",
        }),
      });
      expect(r.status).toBe(201);
      const job = r.body as Cronjob;
      expect(job.modelFamily).toBe("gpt-login-default");
      expect(
        loadCronjobs().find((saved) => saved.id === job.id)?.modelFamily,
      ).toBe("gpt-login-default");
      expect(calls).toHaveLength(1);
      expect(calls[0].userId).toBe(userId);
      expect(calls[0].cwd).toBe(srv.workDir);
    });

    it("POST a Codex schedule with a model keeps it and costs no discovery", async () => {
      const { srv, owner, calls } = await setup();
      const r = await api(srv, "/api/cronjobs", {
        method: "POST",
        rawSessionId: owner.rawSessionId,
        body: createBody({
          agentType: "codex",
          modelFamily: "gpt-5.5",
          effort: "high",
          permissionMode: "never",
        }),
      });
      expect(r.status).toBe(201);
      expect((r.body as Cronjob).modelFamily).toBe("gpt-5.5");
      expect(calls).toHaveLength(0);
    });

    it("PATCH claude->codex with no model -> the login's default, discovered for the job's owner", async () => {
      const { srv, owner, calls, userId } = await setup();
      const job = seedJob(srv, "Morgan", "EngineSwitch");
      const r = await api(srv, `/api/cronjobs/${job.id}`, {
        method: "PATCH",
        rawSessionId: owner.rawSessionId,
        body: { agentType: "codex", effort: "high", permissionMode: "never" },
      });
      expect(r.status).toBe(200);
      expect(r.body as Cronjob).toMatchObject({
        agentType: "codex",
        modelFamily: "gpt-login-default",
      });
      expect(
        loadCronjobs().find((saved) => saved.id === job.id)?.modelFamily,
      ).toBe("gpt-login-default");
      expect(calls).toHaveLength(1);
      expect(calls[0].userId).toBe(userId);
    });

    it("PATCH a Codex schedule that names no model keeps its model and costs no discovery", async () => {
      const { srv, owner, calls } = await setup();
      const job = seedJob(srv, "Morgan", "CodexJob");
      const toCodex = await api(srv, `/api/cronjobs/${job.id}`, {
        method: "PATCH",
        rawSessionId: owner.rawSessionId,
        body: { agentType: "codex", modelFamily: "gpt-5.5" },
      });
      expect(toCodex.status).toBe(200);
      for (const body of [
        { name: "Renamed", effort: "low" },
        { agentType: "codex", effort: "high" },
      ]) {
        const r = await api(srv, `/api/cronjobs/${job.id}`, {
          method: "PATCH",
          rawSessionId: owner.rawSessionId,
          body,
        });
        expect(r.status).toBe(200);
        expect((r.body as Cronjob).modelFamily).toBe("gpt-5.5");
      }
      expect(loadCronjobs().find((saved) => saved.id === job.id)?.name).toBe(
        "Renamed",
      );
      expect(calls).toHaveLength(0);
    });
  });
});
