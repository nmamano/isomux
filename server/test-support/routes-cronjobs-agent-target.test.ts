// The schedules that send their prompt to an existing agent.

import { describe, it, expect, afterEach } from "bun:test";
import { startTestServer, type TestServer } from "./harness.ts";
import { getUserByName, updateUserById } from "../users.ts";
import {
  type Cronjob,
  type CronjobRun,
  type LogEntry,
  cronjobRunStreamId,
} from "../../shared/types.ts";
import { mintApiToken } from "../api-tokens.ts";
import { localizeLogParts } from "../../shared/i18n/log-message.ts";
import { translatorFor } from "../../shared/i18n/translate.ts";
import { join } from "path";
import { formatCronjobSenderPrefix } from "../../shared/identity.ts";
import { resolveCwd } from "../cwd-utils.ts";
import { localTimeZone } from "../../shared/time-zone.ts";
import {
  sleep,
  apiAs as api,
  outcome,
  create,
  runById,
  type Caller,
} from "./routes-cronjobs-fixture.ts";

describe("schedules that message an agent", () => {
  // Task a0c26f59. A job with target {kind:"agent"} sends its prompt to an
  // existing agent as a message from the schedule; no session runs. The job's
  // OWNER must reach the agent's room, at the write and again at each fire,
  // and a room-limited token must reach it too (the webhook rule).
  //
  // Seam: startTestServer(), the real delivery wiring. Zero LLM.

  let server: TestServer | null = null;
  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  const PROMPT = "Run the monthly health check.";

  // An owner Morgan, rooms A and B, Alice who reaches both, Carl who reaches
  // only A, agent Pat in room A and agent Bea in room B.
  async function office() {
    const srv = await startTestServer();
    server = srv;
    const morgan = await srv.seedOwner("Morgan");
    const roomA = srv.agentManager.createRoom("Alpha");
    const roomB = srv.agentManager.createRoom("Beta");
    const alice = await srv.seedMember("Alice");
    const carl = await srv.seedMember("Carl");
    const aliceId = getUserByName("Alice")!.id;
    const carlId = getUserByName("Carl")!.id;
    expect(updateUserById(aliceId, { allowedRooms: [roomA, roomB] }).ok).toBe(
      true,
    );
    expect(updateUserById(carlId, { allowedRooms: [roomA] }).ok).toBe(true);
    const spawn = async (name: string, roomId: string) => {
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
    };
    const pat = await spawn("Pat", roomA);
    const bea = await spawn("Bea", roomB);
    return {
      srv,
      roomA,
      roomB,
      aliceId,
      carlId,
      asMorgan: { rawSessionId: morgan.rawSessionId },
      asAlice: { rawSessionId: alice.rawSessionId },
      asCarl: { rawSessionId: carl.rawSessionId },
      pat,
      bea,
    };
  }

  const targetBody = (agentId: string, over: Record<string, unknown> = {}) => ({
    name: "Health",
    schedule: { type: "monthly", day: 31, hour: 9, minute: 0 },
    prompt: PROMPT,
    target: { kind: "agent", agentId },
    ...over,
  });

  const stored = (srv: TestServer, id: string) =>
    srv.cronjobManager.listCronjobs().find((c) => c.id === id);

  async function runNow(srv: TestServer, caller: Caller, jobId: string) {
    const res = await api(srv, `/api/cronjobs/${jobId}/runs`, caller, {
      method: "POST",
      body: {},
    });
    expect(res.status).toBe(200);
    const runId = (res.body as { runId: string }).runId;
    const deadline = Date.now() + 3000;
    while (runById(srv, jobId, runId)?.status === "running") {
      if (Date.now() > deadline) throw new Error(`run ${runId} still running`);
      await sleep(10);
    }
    const run = runById(srv, jobId, runId);
    if (!run) throw new Error(`run ${runId} not recorded`);
    return run;
  }

  // The prompts the fake backend received in the sessions of one stream id.
  const promptsOf = (srv: TestServer, streamId: string) =>
    srv.fakeBackend.sessions
      .filter((s) => s.opts.agentId === streamId)
      .flatMap((s) => s.sent.map((m) => m.text));

  // A failed run's reason: a catalog message, and errorReason its English.
  function expectWordedFailure(run: CronjobRun) {
    expect(run.status).toBe("failed");
    expect(run.errorReasonMessage).toBeDefined();
    expect(localizeLogParts(translatorFor("en"), run.errorReasonMessage)).toBe(
      run.errorReason,
    );
  }

  it("the agent gets the prompt as the schedule's message, and the run records the send with no session", async () => {
    const { srv, asAlice, pat } = await office();
    // No session fields: the server stores its defaults.
    const job = await create(srv, asAlice, targetBody(pat.id));
    expect(job.target).toEqual({ kind: "agent", agentId: pat.id });
    // The wire names the zone it fires in: here the server's (task 2f7ee072).
    expect(job.schedule).toEqual({
      type: "monthly",
      day: 31,
      hour: 9,
      minute: 0,
      timeZone: localTimeZone(),
    });
    expect(job).toMatchObject({
      agentType: "claude",
      permissionMode: "bypassPermissions",
      cwd: resolveCwd("~"),
    });

    const run = await runNow(srv, asAlice, job.id);
    expect(run.status).toBe("completed");
    expect(run.errorReason).toBeNull();
    expect(run.targetAgentSnapshot).toEqual({
      agentId: pat.id,
      agentName: "Pat",
    });
    const label = `${formatCronjobSenderPrefix("Health")} ${PROMPT}`;
    const deadline = Date.now() + 3000;
    while (!promptsOf(srv, pat.id).some((t) => t.includes(label))) {
      if (Date.now() > deadline)
        throw new Error("the agent never got the schedule's message");
      await sleep(10);
    }
    // The fire opened no session of its own.
    expect(promptsOf(srv, cronjobRunStreamId(run.id))).toEqual([]);

    // Nothing can be sent into the run, and a refused send writes nothing
    // into it: it has no transcript.
    const message = await api(
      srv,
      `/api/cronjobs/${job.id}/runs/${run.id}/messages`,
      asAlice,
      { method: "POST", body: { text: "and one more thing" } },
    );
    expect(outcome(message)).toEqual([409, "run_not_resumable"]);
    const edit = await api(
      srv,
      `/api/cronjobs/${job.id}/runs/${run.id}/messages/entry-1`,
      asAlice,
      { method: "PATCH", body: { newText: "instead" } },
    );
    expect(outcome(edit)).toEqual([409, "run_not_resumable"]);
    expect(promptsOf(srv, cronjobRunStreamId(run.id))).toEqual([]);
    const read = await api(
      srv,
      `/api/cronjobs/${job.id}/runs/${run.id}`,
      asAlice,
    );
    expect(read.status).toBe(200);
    expect((read.body as { entries: LogEntry[] }).entries).toEqual([]);

    // No session runs, so there is no system prompt to read.
    const prompt = await api(
      srv,
      `/api/cronjobs/${job.id}/system-prompt`,
      asAlice,
    );
    expect(outcome(prompt)).toEqual([409, "agent_target"]);
  });

  it("the owner must reach the agent's room, and a room-limited token too; else 404 and nothing changes", async () => {
    const { srv, roomA, aliceId, asMorgan, asAlice, asCarl, pat, bea } =
      await office();
    const before = srv.cronjobManager.listCronjobs().length;
    const roomAToken = await mintApiToken({
      userId: aliceId,
      name: "Room A",
      expiresInDays: null,
      limits: { rooms: [roomA] },
    });
    const refusals: Array<[string, Caller, string]> = [
      ["a member outside the agent's room", asCarl, bea.id],
      ["an unknown agent", asAlice, "agent-1700000000000-zzzz"],
      ["a token limited to another room", { bearer: roomAToken.token }, bea.id],
    ];
    for (const [label, caller, agentId] of refusals) {
      // In room A, so a room-limited token's create has a room it sees.
      const res = await api(srv, "/api/cronjobs", caller, {
        method: "POST",
        body: targetBody(agentId, { roomId: roomA }),
      });
      expect([label, ...outcome(res)]).toEqual([label, 404, "not_found"]);
    }
    expect(srv.cronjobManager.listCronjobs()).toHaveLength(before);

    // Within reach: Alice's session to Bea, her room-A token to Pat.
    await create(srv, asAlice, targetBody(bea.id));
    await create(
      srv,
      { bearer: roomAToken.token },
      targetBody(pat.id, { roomId: roomA }),
    );

    // PATCH follows the same rule, and the reach is the OWNER's: an office
    // owner cannot point Carl's job at an agent Carl does not reach.
    const carlsJob = await create(srv, asCarl, targetBody(pat.id));
    for (const caller of [asCarl, asMorgan]) {
      const res = await api(srv, `/api/cronjobs/${carlsJob.id}`, caller, {
        method: "PATCH",
        body: { target: { kind: "agent", agentId: bea.id } },
      });
      expect(outcome(res)).toEqual([404, "not_found"]);
    }
    expect(stored(srv, carlsJob.id)?.target).toEqual({
      kind: "agent",
      agentId: pat.id,
    });

    // A target that is not one: 422, naming the field, nothing stored.
    const count = srv.cronjobManager.listCronjobs().length;
    for (const target of [
      { kind: "agent" },
      { kind: "session", agentId: pat.id },
      "agent",
    ]) {
      const res = await api(srv, "/api/cronjobs", asAlice, {
        method: "POST",
        body: targetBody(pat.id, { target }),
      });
      const label = JSON.stringify(target);
      expect([label, ...outcome(res)]).toEqual([label, 422, "invalid_request"]);
      expect(
        (res.body as { error?: { message?: string } }).error?.message,
      ).toMatch(/\btarget\b/);
    }
    expect(srv.cronjobManager.listCronjobs()).toHaveLength(count);
  });

  it("a send the owner can no longer make fails the run with its reason; turning the job off and deleting it stay open", async () => {
    const { srv, roomA, aliceId, asAlice, bea } = await office();
    const job = await create(srv, asAlice, targetBody(bea.id));

    // Alice loses room B: the fire re-checks her reach.
    expect(updateUserById(aliceId, { allowedRooms: [roomA] }).ok).toBe(true);
    expectWordedFailure(await runNow(srv, asAlice, job.id));
    expect(promptsOf(srv, bea.id).some((t) => t.includes(PROMPT))).toBe(false);

    // Back in room B, the agent is removed.
    const roomB = bea.roomId;
    expect(updateUserById(aliceId, { allowedRooms: [roomA, roomB] }).ok).toBe(
      true,
    );
    await srv.agentManager.kill(bea.id);
    await sleep(0);
    expect(srv.agentManager.getAgent(bea.id)).toBeFalsy();
    expectWordedFailure(await runNow(srv, asAlice, job.id));

    const off = await api(srv, `/api/cronjobs/${job.id}`, asAlice, {
      method: "PATCH",
      body: { enabled: false },
    });
    expect(off.status).toBe(200);
    const gone = await api(srv, `/api/cronjobs/${job.id}`, asAlice, {
      method: "DELETE",
    });
    expect(gone.status).toBe(204);
  });

  it("target null turns the job back into a session job, checked as one", async () => {
    const { srv, asAlice, pat } = await office();
    const job = await create(srv, asAlice, targetBody(pat.id));

    const badCwd = await api(srv, `/api/cronjobs/${job.id}`, asAlice, {
      method: "PATCH",
      body: { target: null, cwd: join(srv.stateRoot, "no-such-folder") },
    });
    expect(outcome(badCwd)).toEqual([400, "invalid_cwd"]);
    expect(stored(srv, job.id)?.target).toEqual({
      kind: "agent",
      agentId: pat.id,
    });

    const back = await api(srv, `/api/cronjobs/${job.id}`, asAlice, {
      method: "PATCH",
      body: { target: null, cwd: srv.workDir },
    });
    expect(back.status).toBe(200);
    expect((back.body as Cronjob).target).toBeUndefined();
    expect(stored(srv, job.id)?.target).toBeUndefined();
    // A run now is a session run of the job's prompt.
    const res = await api(srv, `/api/cronjobs/${job.id}/runs`, asAlice, {
      method: "POST",
      body: {},
    });
    expect(res.status).toBe(200);
    const runId = (res.body as { runId: string }).runId;
    const deadline = Date.now() + 3000;
    while (!promptsOf(srv, cronjobRunStreamId(runId)).includes(PROMPT)) {
      if (Date.now() > deadline) throw new Error("no session run");
      await sleep(10);
    }
    expect(runById(srv, job.id, runId)?.targetAgentSnapshot).toBeUndefined();
  });
});
