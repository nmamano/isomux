// Task 4de6daf2: an isolated member's run start checks the limits, awaits
// (her skill folder and sign-in, or her folder check), then starts. The
// office's memberLimitCheck (office-managers.ts) gives a sync recheck that
// the start runs after its last await: it keeps the folder answer the check
// read through her runner, and reads the maker's limits and her pack again.
// Here the real recheck runs in a real office: Alice has her own OS user
// (the recording stand-in of member-host-fixture.ts). The keys are catalog
// ids, not copy.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";
import * as agentFolder from "../agent-folder.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { memberOsUserState } from "../member-os-users.ts";
import { getUserByName } from "../users.ts";
import type { AgentInfo } from "../../shared/types.ts";

let server: TestServer | null = null;
let iso: IsolatedMember | null = null;
const folders: string[] = [];
afterEach(async () => {
  await server?.stop();
  server = null;
  iso?.dispose();
  iso = null;
  for (const dir of folders.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

type Auth = { bearer?: string; rawSessionId?: string };

async function call(
  srv: TestServer,
  method: string,
  path: string,
  auth: Auth,
  json?: unknown,
): Promise<{ status: number; body: unknown }> {
  const headers: Record<string, string> = {};
  if (auth.bearer) headers["Authorization"] = `Bearer ${auth.bearer}`;
  if (json !== undefined) headers["Content-Type"] = "application/json";
  const res = await srv.http(path, {
    method,
    headers,
    body: json === undefined ? undefined : JSON.stringify(json),
    rawSessionId: auth.rawSessionId,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

function folder(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "member-recheck-")));
  folders.push(dir);
  return dir;
}

// An office with an owner and Alice, who has her own OS user and reaches
// the room.
async function office() {
  server = await startTestServer({
    fakeBackend: new FakeBackend({
      storedSessionState: "durable",
      session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
    }),
  });
  const srv = server;
  const owner = await srv.seedOwner("RecheckNil");
  const ownerAuth: Auth = { rawSessionId: owner.rawSessionId };
  const [room] = srv.agentManager.getRooms();
  const seeded = await srv.seedMember("RecheckAlice");
  const access = await call(
    srv,
    "PUT",
    `/api/users/${seeded.username}/access`,
    ownerAuth,
    { allowedRooms: [room.id] },
  );
  expect(access.status).toBe(200);
  const alice = {
    username: seeded.username,
    id: getUserByName(seeded.username)!.id,
  };
  iso = await isolateMember(alice.id);
  // The enabling condition: Alice's jobs take the member path.
  expect(memberOsUserState(alice.id).kind).toBe("isolated");
  const spawn = async (name: string) => {
    const info = (await srv.agentManager.spawn(
      name,
      folder(),
      "default",
      undefined,
      undefined,
      room.id,
      undefined,
      undefined,
      undefined,
      alice.username,
      "claude",
      undefined,
      alice.id,
    )) as AgentInfo | null;
    if (!info) throw new Error(`spawn ${name} failed`);
    return info;
  };
  return { srv, room, ownerAuth, alice, spawn };
}

type Office = Awaited<ReturnType<typeof office>>;

// Alice's agent at full access, which makes one session job in its folder.
async function maker(o: Office, name: string) {
  const info = await o.spawn(name);
  await o.srv.agentManager.editAgent(info.id, {
    permissionMode: "bypassPermissions",
  });
  const token = getAgentTokenRaw(info.id);
  if (!token) throw new Error(`no token for ${name}`);
  const made = await call(
    o.srv,
    "POST",
    "/api/cronjobs",
    { bearer: token },
    {
      name: `${name} job`,
      prompt: "do it",
      schedule: { type: "interval", minutes: 60 },
      agentType: "claude",
      modelFamily: "opus",
      effort: "medium",
      permissionMode: "bypassPermissions",
      cwd: info.cwd,
    },
  );
  expect(made.status).toBe(201);
  const job = made.body as { id: string; createdByAgentId?: string };
  expect(job.createdByAgentId).toBe(info.id);
  return { info, jobId: job.id };
}

// A Run now by the owner, waited out.
async function runOutcome(o: Office, jobId: string) {
  const sessions = o.srv.fakeBackend.createSessionCount;
  const run = o.srv.cronjobManager.runCronjobNow(jobId, "RecheckNil");
  if (!run) throw new Error("no run");
  const runOf = () =>
    o.srv.cronjobManager.getRunsForCronjob(jobId).find((r) => r.id === run.id);
  const deadline = Date.now() + 3_000;
  while (runOf()?.status === "running") {
    if (o.srv.fakeBackend.createSessionCount > sessions) break;
    if (Date.now() > deadline) throw new Error(`run ${run.id} still running`);
    await new Promise((r) => setTimeout(r, 10));
  }
  const ended = runOf()!;
  const key =
    (ended.errorReasonMessage?.[0] as { key?: string } | undefined)?.key ??
    null;
  return {
    refused: ended.status === "failed",
    key,
    session: o.srv.fakeBackend.createSessionCount > sessions,
  };
}
const STARTED = { refused: false, key: null, session: true };

// Runs `during` inside the start's await of her skill folder (after the
// limit check passed), once.
function insideSkillFolder(o: Office, during: () => Promise<unknown>) {
  const real = o.srv.agentManager.prepareRunSkillFolder.bind(
    o.srv.agentManager,
  );
  const seen = { calls: 0 };
  const spy = spyOn(
    o.srv.agentManager,
    "prepareRunSkillFolder",
  ).mockImplementation(async (agentType, userId) => {
    if (seen.calls++ === 0) await during();
    return real(agentType, userId);
  });
  return { seen, restore: () => spy.mockRestore() };
}

describe("an isolated member's session run, changed inside its start's await", () => {
  // MUTANTS: a recheck that reads the maker the check read, not the live
  // one (dies on the demotion); a recheck that never reuses the folder
  // answer (dies on the unchanged start).
  it("starts when nothing changed, and is refused when the maker's mode drops", async () => {
    const o = await office();
    const same = await maker(o, "Alice same");
    const unchanged = insideSkillFolder(o, async () => {});
    try {
      expect(await runOutcome(o, same.jobId)).toEqual(STARTED);
      expect(unchanged.seen.calls).toBe(1);
    } finally {
      unchanged.restore();
    }

    const lowered = await maker(o, "Alice lowered");
    const drop = insideSkillFolder(o, () =>
      o.srv.agentManager.editAgent(lowered.info.id, {
        permissionMode: "default",
      }),
    );
    try {
      expect(await runOutcome(o, lowered.jobId)).toEqual({
        refused: true,
        key: "systemEntries.scheduleRun.limit.modeBypass",
        session: false,
      });
      // The enabling condition: the change came inside the await.
      expect(drop.seen.calls).toBe(1);
    } finally {
      drop.restore();
    }
  });

  // A privileged maker is exempt, so the check read no folder answer. When
  // the privilege goes inside the await, the recheck has no folder answer
  // for an ordinary maker and refuses the run as unchecked.
  // MUTANTS: the recheck reads the folder as outside (dies on the key:
  // limit.folder); the recheck skips the limits it cannot read (dies: the
  // run starts).
  it("of a privileged maker: starts while privileged, and is refused as unchecked when the privilege goes", async () => {
    const o = await office();
    const kept = await maker(o, "Alice kept");
    expect(
      await o.srv.agentManager.setPrivileged(kept.info.id, true),
    ).toMatchObject({ privileged: true });
    const unchanged = insideSkillFolder(o, async () => {});
    try {
      expect(await runOutcome(o, kept.jobId)).toEqual(STARTED);
    } finally {
      unchanged.restore();
    }

    const lost = await maker(o, "Alice lost");
    expect(
      await o.srv.agentManager.setPrivileged(lost.info.id, true),
    ).toMatchObject({ privileged: true });
    const unset = insideSkillFolder(o, () =>
      o.srv.agentManager.setPrivileged(lost.info.id, false),
    );
    try {
      expect(await runOutcome(o, lost.jobId)).toEqual({
        refused: true,
        key: "systemEntries.scheduleRun.limit.unchecked",
        session: false,
      });
      expect(unset.seen.calls).toBe(1);
      expect(o.srv.agentManager.getAgent(lost.info.id)?.privileged).toBe(false);
    } finally {
      unset.restore();
    }
  });
});

describe("an isolated member's command run, with a pack saved inside its folder check", () => {
  // A pack save turns her job off but cannot end a command run (it has no
  // kill handle); the recheck after the folder check is what refuses it.
  // MUTANT: a recheck with no pack term (dies: the command runs).
  for (const save of [false, true])
    it(`${save ? "is refused with the pack's reason and runs nothing" : "runs when no pack is saved"}`, async () => {
      const o = await office();
      const target = await o.spawn("Alice target");
      const marker = `recheck-marker-${Date.now()}`;
      const job = o.srv.cronjobManager.addCronjob({
        name: "Alice check",
        schedule: { type: "interval", minutes: 60 },
        prompt: "report",
        cwd: folder(),
        agentType: "claude",
        modelFamily: "opus",
        effort: "medium",
        permissionMode: "bypassPermissions",
        username: o.alice.username,
        userId: o.alice.id,
        roomId: o.room.id,
        target: { kind: "agent", agentId: target.id },
        command: `echo ${marker}`,
      });
      const real = agentFolder.agentCwdProblem;
      let saved = 0;
      const spy = spyOn(agentFolder, "agentCwdProblem").mockImplementation(
        async (cwd, userId) => {
          if (save && saved++ === 0) {
            const res = await call(
              o.srv,
              "PUT",
              `/api/users/${o.alice.username}/access`,
              o.ownerAuth,
              {
                allowedRooms: [o.room.id],
                pack: { areas: { files: "write" }, agentCeiling: "web" },
              },
            );
            expect(res.status).toBe(200);
          }
          return real(cwd, userId);
        },
      );
      const ran = () =>
        iso!.member
          .processCalls()
          .some((c) => c.argv.some((a) => a.includes(marker)));
      try {
        const run = o.srv.cronjobManager.runCronjobNow(job.id, "RecheckNil")!;
        const runOf = () =>
          o.srv.cronjobManager
            .getRunsForCronjob(job.id)
            .find((r) => r.id === run.id);
        const deadline = Date.now() + 3_000;
        while (runOf()?.status === "running" && !ran()) {
          if (Date.now() > deadline)
            throw new Error("command run still running");
          await new Promise((r) => setTimeout(r, 10));
        }
        if (save) {
          // The enabling condition: the pack was saved inside the await.
          expect(saved).toBe(1);
          expect(getUserByName(o.alice.username)?.pack).toBeDefined();
        }
        const ended = runOf();
        expect({
          ran: ran(),
          key: save
            ? ((ended?.errorReasonMessage?.[0] as { key?: string } | undefined)
                ?.key ?? null)
            : null,
        }).toEqual(
          save
            ? {
                ran: false,
                key: "systemEntries.scheduleRun.aboveMemberCeiling",
              }
            : { ran: true, key: null },
        );
      } finally {
        spy.mockRestore();
      }
    });
});
