// An id in the office's own records that is no plain file name (an edit by
// hand, a damaged file) costs only its own record: the office boots, the
// other agents, conversations and schedules are there, and no file is made
// outside the folders of logs/ and cronjobs/.

import { afterEach, expect, it } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getUserByName } from "../users.ts";
import { waitFor } from "./cronjob-manager-fixture.ts";
import { startTestServer, type TestServer } from "./harness.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

const LINE =
  JSON.stringify({
    id: "e1",
    agentId: "a",
    timestamp: 1,
    kind: "text",
    content: "said",
  }) + "\n";

function edit<T>(path: string, change: (value: T) => T): void {
  const value = JSON.parse(readFileSync(path, "utf8")) as T;
  writeFileSync(path, JSON.stringify(change(value)));
}

it("the office boots with an odd agent id, session id and schedule id, and serves the good ones", async () => {
  // The schedules' own boot runs too; its first tick is 5 s later.
  const first = await startTestServer({
    startServer: { skipSchedulers: false },
  });
  server = first;
  const owner = await first.seedOwner("Morgan");
  const ownerId = getUserByName("Morgan")!.id;
  const room = first.agentManager.getRooms()[0].id;
  const good = (await first.agentManager.spawn(
    "Good",
    first.workDir,
    "default",
    0,
    undefined,
    room,
    undefined,
    undefined,
    undefined,
    owner.username,
    "claude",
    undefined,
    ownerId,
  ))!;
  const job = first.cronjobManager.addCronjob({
    name: "Good job",
    prompt: "x",
    cwd: first.workDir,
    schedule: { type: "interval", minutes: 60 },
    agentType: "claude",
    modelFamily: "opus",
    effort: "medium",
    permissionMode: "bypassPermissions",
    username: owner.username,
    userId: ownerId,
  } as Parameters<typeof first.cronjobManager.addCronjob>[0]);
  const root = first.stateRoot;

  server = await first.restart({
    beforeBoot: () => {
      edit<{ agents: Record<string, unknown>[] }[]>(
        join(root, "agents.json"),
        (rooms) => {
          const one = rooms[0].agents[0];
          rooms[0].agents.push(
            { ...one, id: "../odd-agent", name: "Odd", desk: 1 },
            {
              ...one,
              id: "agent-other",
              name: "Other",
              desk: 2,
              lastSessionId: "../odd-session",
            },
          );
          return rooms;
        },
      );
      const jobs = join(root, "cronjobs");
      edit<Record<string, unknown>[]>(join(jobs, "cronjobs.json"), (all) => [
        // An overdue slot: the boot reads the runs of such a job.
        { ...all[0], id: "../odd-job", nextFireAt: 1 },
        ...all.map((one) => ({ ...one, nextFireAt: 1 })),
      ]);
      const logs = join(root, "logs", good.id);
      mkdirSync(logs, { recursive: true });
      writeFileSync(join(logs, "s-good.jsonl"), LINE);
      writeFileSync(
        join(logs, "sessions.json"),
        JSON.stringify({
          "../odd-session": { topic: "Odd", lastModified: 2 },
          "s-good": { topic: "Good", lastModified: 1 },
        }),
      );
    },
  });

  // The condition: the boot read the edited records.
  const agents = server.agentManager.getAllAgents().map((a) => a.name);
  expect(agents).toEqual(expect.arrayContaining(["Good", "Other"]));
  // The good job is due; the runs of the odd one cannot be read, so its slot
  // is passed over.
  const jobs = server.cronjobManager.listCronjobs();
  expect(jobs.find((one) => one.id === job.id)?.nextFireAt).toBe(1);
  expect(
    jobs.find((one) => one.id === "../odd-job")?.nextFireAt,
  ).toBeGreaterThan(1);
  const res = await server.http(`/api/agents/${good.id}/sessions`, {
    rawSessionId: owner.rawSessionId,
  });
  expect(res.status).toBe(200);
  const { sessions } = (await res.json()) as {
    sessions: { sessionId: string }[];
  };
  expect(sessions.map((one) => one.sessionId)).toEqual(["s-good"]);
  // The agent whose stored session has the odd id answers, in a new session.
  const engine = server.fakeBackend;
  const before = [engine.createSessionCount, engine.resumeSessionCount];
  await server.agentManager.sendMessage("agent-other", "hello", "Morgan");
  await waitFor(
    () =>
      engine.createSessionCount + engine.resumeSessionCount >
      before[0] + before[1],
    "a session of agent-other",
  );
  expect(engine.sessions.at(-1)!.opts.agentId).toBe("agent-other");
  expect([engine.createSessionCount, engine.resumeSessionCount]).toEqual([
    before[0] + 1,
    before[1],
  ]);
  expect(readdirSync(root).filter((name) => name.includes("odd-"))).toEqual([]);
});
