// The conformance block of Removal.tla against the server. GATED_WRITES: the
// writes that can land after a wait, and that ask server/member-removal.ts in
// the step that stores them. Each kind is driven through the real stores of an
// office, or the real supervisor for a bot: refused while the member's removal
// runs and after it, and stored once the member is open, so that no row passes
// for another reason. The rows are also the owner test of each store's own
// refusal; the routes around them are in
// server/test-support/routes-member-removal-race.test.ts.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentInfo } from "../../shared/types.ts";
import * as agentFolder from "../../server/agent-folder.ts";
import {
  ApiTokenOwnerGoneError,
  mintApiToken,
} from "../../server/api-tokens.ts";
import { appRegistry } from "../../server/app-registry.ts";
import {
  MemberClosedError,
  beginMemberRemoval,
  reopenMember,
  type MemberRemoval,
} from "../../server/member-removal.ts";
import * as managers from "../../server/office-managers.ts";
import { createSecretStore } from "../../server/secret-store.ts";
import { readBot } from "../../server/telegram/store.ts";
import {
  createTelegramSupervisor,
  type TelegramSupervisorDeps,
} from "../../server/telegram/supervisor.ts";
import {
  startTestServer,
  type TestServer,
} from "../../server/test-support/harness.ts";
import { getUserByName } from "../../server/users.ts";
import { webhookRegistry } from "../../server/webhooks/registry.ts";
import { parseConformanceBlock, stringSet } from "../tla-literal.ts";

const DEFS = parseConformanceBlock(
  readFileSync(join(import.meta.dir, "Removal.tla"), "utf8"),
);

let server: TestServer | null = null;
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  try {
    for (const undo of cleanups.splice(0).reverse()) await undo();
  } finally {
    await server?.stop();
    server = null;
  }
});

const idOf = (name: string): string => {
  const user = getUserByName(name);
  if (!user) throw new Error(`no member ${name}`);
  return user.id;
};

const jobInput = (srv: TestServer, name: string, owner: string) =>
  ({
    name,
    prompt: "Check the build.",
    cwd: srv.workDir,
    schedule: { type: "interval", minutes: 60 },
    agentType: "claude",
    modelFamily: "opus",
    effort: "medium",
    permissionMode: "bypassPermissions",
    username: owner,
    userId: idOf(owner),
  }) as Parameters<typeof srv.cronjobManager.addCronjob>[0];

async function spawn(
  srv: TestServer,
  name: string,
  manager: string,
): Promise<AgentInfo> {
  const info = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    undefined,
    undefined,
    srv.agentManager.getRooms()[0].id,
    undefined,
    undefined,
    undefined,
    manager,
  );
  if (!info) throw new Error(`spawn ${name} returned null`);
  return info;
}

// A bot supervisor that asks no network: Telegram knows every token, and a
// poll stays open until the loop ends it.
function telegram() {
  const stateRoot = mkdtempSync(join(tmpdir(), "removal-telegram-"));
  cleanups.push(() => rmSync(stateRoot, { recursive: true, force: true }));
  const supervisor = createTelegramSupervisor({
    stateRoot,
    paused: () => false,
    clock: {
      now: () => Date.now(),
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearTimeout: (timer: unknown) =>
        clearTimeout(timer as ReturnType<typeof setTimeout>),
    },
    api: () => ({
      getMe: async () => ({ id: 555, is_bot: true, first_name: "Office" }),
      getUpdates: (_offset: number, _seconds: number, signal?: AbortSignal) =>
        new Promise((_resolve, reject) =>
          signal?.addEventListener("abort", () => reject(new Error("ended"))),
        ),
    }),
    routes: () => [],
    now: () => Date.now(),
  } as unknown as TelegramSupervisorDeps);
  cleanups.push(() => supervisor.shutdown());
  return { supervisor, stateRoot };
}

interface Row {
  kind: string;
  write: () => unknown;
  // Whether the store now holds the write.
  stored: () => unknown;
  // What the write does when it is refused.
  refusal: "throws" | "answers";
}

describe("Removal.tla: GATED_WRITES", () => {
  it("each write for a closed member is refused where it is stored, and lands when the member is open", async () => {
    const srv = (server = await startTestServer());
    await srv.seedOwner("Morgan");
    const mia = await srv.seedMember("Mia");
    await srv.seedMember("Bob");
    const [miaId, morganId, bobId] = ["Mia", "Morgan", "Bob"].map(idOf);
    const roomId = srv.agentManager.getRooms()[0].id;
    const addJob = (name: string, owner: string) =>
      srv.cronjobManager.addCronjob(jobInput(srv, name, owner));
    const jobOf = (id: string) =>
      srv.cronjobManager.listCronjobs().find((job) => job.id === id);

    const bobsJob = addJob("Bob's", "Bob");
    const bobsMovedJob = addJob("Bob's moved", "Bob");
    const miasJob = addJob("Mia's", "Mia");
    const bobsAgent = await spawn(srv, "Bobby", "Bob");
    const bobsKilled = await spawn(srv, "Bygone", "Bob");
    await srv.agentManager.kill(bobsKilled.id);
    const miasKilled = await spawn(srv, "Gone", "Mia");
    await srv.agentManager.kill(miasKilled.id);
    const hook = (name: string, userId: string) =>
      webhookRegistry.create({
        fields: {
          name,
          scheme: "github-hmac-sha256",
          signatureHeader: null,
          eventHeader: null,
          deliveryHeader: null,
          rules: [{ event: "push" }],
          target: { kind: "cronjob", cronjobId: miasJob.id },
          enabled: false,
        },
        userId,
        username: null,
        createdBy: "test",
      });
    const bobsHook = hook("bobs", bobId);
    const app = (name: string, userId: string) =>
      appRegistry.register({
        name,
        command: "bun run serve.ts",
        memoryMb: 256,
        cpus: 0.5,
        cwd: srv.workDir,
        userId,
        username: null,
        createdBy: "test",
      });
    app("bobs-app", bobId);
    const secrets = createSecretStore();
    const mias = { kind: "user", userId: miaId } as const;
    const secret = (name: string) =>
      secrets.create(mias, {
        name,
        value: "fake-late-value-removal-0001",
        hosts: ["mcp.example.com"],
        form: { kind: "authorization" },
      });
    expect(secret("KEPT_TOKEN").ok).toBe(true);
    const bot = telegram();

    // A PATCH of the member's own schedule, held at its folder check while
    // `meanwhile` runs. The answer's status.
    const latePatch = async (meanwhile: () => void) => {
      const reached = Promise.withResolvers<void>();
      const ended = Promise.withResolvers<void>();
      const real = agentFolder.validateAgentCwd;
      const spy = spyOn(agentFolder, "validateAgentCwd").mockImplementation(
        async (cwd, userId) => {
          reached.resolve();
          await ended.promise;
          return real(cwd, userId);
        },
      );
      try {
        const pending = srv.http(`/api/cronjobs/${miasJob.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          rawSessionId: mia.rawSessionId,
          body: JSON.stringify({ cwd: srv.workDir, prompt: "A late prompt." }),
        });
        await reached.promise;
        meanwhile();
        ended.resolve();
        return (await pending).status;
      } finally {
        spy.mockRestore();
      }
    };
    const patched = () => jobOf(miasJob.id)?.prompt === "A late prompt.";

    const rows: Record<string, Row> = {
      "a new schedule": {
        kind: "create",
        write: () => addJob("late", "Mia"),
        stored: () =>
          srv.cronjobManager.listCronjobs().some((job) => job.name === "late"),
        refusal: "throws",
      },
      "a new webhook": {
        kind: "create",
        write: () => hook("late", miaId),
        stored: () => webhookRegistry.list().some((h) => h.name === "late"),
        refusal: "throws",
      },
      "a new app": {
        kind: "create",
        write: () => app("late-app", miaId),
        stored: () => appRegistry.get("late-app") !== null,
        refusal: "throws",
      },
      "a new agent": {
        kind: "create",
        write: () => spawn(srv, "Late", "Mia"),
        stored: () =>
          srv.agentManager
            .getAllAgents()
            .some((agent) => agent.name === "Late"),
        refusal: "throws",
      },
      "a revived agent": {
        kind: "create",
        write: () => srv.agentManager.revive(miasKilled.id, roomId, null),
        stored: () => srv.agentManager.getAgent(miasKilled.id) !== undefined,
        refusal: "answers",
      },
      "an agent's manager": {
        kind: "give",
        write: () =>
          srv.agentManager.setManager(bobsAgent.id, miaId, "Mia", "Morgan"),
        stored: () => srv.agentManager.getAgent(bobsAgent.id)?.userId === miaId,
        refusal: "answers",
      },
      "the schedules of an agent that moved between hosts": {
        kind: "give",
        write: () =>
          srv.cronjobManager.moveCronjobsToHost({
            ids: [bobsMovedJob.id],
            to: { id: miaId, name: "Mia" },
            folder: srv.workDir,
            judged: [{ id: bobsMovedJob.id, cwd: srv.workDir, fits: true }],
          }),
        stored: () => jobOf(bobsMovedJob.id)?.userId === miaId,
        refusal: "throws",
      },
      "a killed agent's manager": {
        kind: "giveBack",
        write: () =>
          srv.agentManager.reassignKilledAgents(bobId, {
            userId: miaId,
            manager: "Mia",
          }),
        stored: () =>
          srv.agentManager.killedAgentManagerUserId(bobsKilled.id) === miaId,
        refusal: "answers",
      },
      "a schedule's owner": {
        kind: "giveBack",
        write: () =>
          srv.cronjobManager.setCronjobOwner(bobsJob.id, miaId, "Mia"),
        stored: () => jobOf(bobsJob.id)?.userId === miaId,
        refusal: "throws",
      },
      "a webhook's owner": {
        kind: "giveBack",
        write: () => webhookRegistry.setOwner(bobsHook.id, miaId, "Mia"),
        stored: () => webhookRegistry.get(bobsHook.id)?.userId === miaId,
        refusal: "throws",
      },
      "an app's owner": {
        kind: "giveBack",
        write: () =>
          appRegistry.update("bobs-app", {
            owner: { userId: miaId, username: "Mia" },
          }),
        stored: () => appRegistry.get("bobs-app")?.userId === miaId,
        refusal: "throws",
      },
      "a bot token": {
        kind: "bot",
        write: () => bot.supervisor.connect(miaId, "555:fake-late-token"),
        stored: () => readBot(bot.stateRoot, miaId) !== null,
        refusal: "throws",
      },
      "a new secret": {
        kind: "cred",
        write: () => secret("LATE_TOKEN"),
        stored: () => secrets.list(mias).some((s) => s.name === "LATE_TOKEN"),
        refusal: "throws",
      },
      "a secret's new value": {
        kind: "cred",
        write: () =>
          secrets.rotate(mias, "KEPT_TOKEN", "fake-rotated-value-0002"),
        stored: () =>
          secrets.readSecretValues(mias, "KEPT_TOKEN")?.value ===
          "fake-rotated-value-0002",
        refusal: "throws",
      },
      "a push subscription": {
        kind: "cred",
        write: () =>
          managers.webPushStore.upsert(miaId, {
            endpoint: "https://push.example.com/1",
            label: "Phone",
            p256dh: "key",
            auth: "auth",
          }),
        stored: () => managers.webPushStore.list(miaId).length > 0,
        refusal: "throws",
      },
    };
    // `update` is a request, so it has no row: see latePatch below.
    expect(
      [...new Set(Object.values(rows).map((row) => row.kind)), "update"].sort(),
    ).toEqual(stringSet(DEFS.get("GATED_WRITES")!, "GATED_WRITES"));

    const refuseAll = async (when: string) => {
      for (const [name, row] of Object.entries(rows)) {
        let thrown: unknown = null;
        try {
          await row.write();
        } catch (error) {
          thrown = error;
        }
        expect({ when, name, stored: row.stored() }).toEqual({
          when,
          name,
          stored: false,
        });
        expect({
          when,
          name,
          thrown: thrown instanceof MemberClosedError,
          other: thrown !== null && !(thrown instanceof MemberClosedError),
        }).toEqual({
          when,
          name,
          thrown: row.refusal === "throws",
          other: false,
        });
      }
    };

    const removals: MemberRemoval[] = [];
    cleanups.push(() => reopenMember(miaId));
    expect(
      await latePatch(() => {
        const begun = beginMemberRemoval(miaId, morganId);
        if (begun.ok) removals.push(begun.removal);
      }),
    ).toBe(409);
    expect(patched()).toBe(false);
    expect(removals).toHaveLength(1);
    const [removal] = removals;
    await refuseAll("while the removal runs");
    // The token route answers it as signed out.
    await expect(
      mintApiToken({ userId: miaId, name: "Late", expiresInDays: null }),
    ).rejects.toBeInstanceOf(ApiTokenOwnerGoneError);
    // A rename of the member writes their new name on their own schedules.
    expect(
      srv.cronjobManager.setCronjobOwner(miasJob.id, miaId, "Mia Two")
        ?.username,
    ).toBe("Mia Two");
    // The files of a move between hosts went over: the throw comes before the
    // first step that cannot be undone, and the move puts them back.
    let fieldsBegun = false;
    await expect(
      srv.agentManager.setManager(bobsAgent.id, miaId, "Mia", "Morgan", {
        from: bobId,
        to: miaId,
        beforeFields: () => (fieldsBegun = true),
        afterFields: () => (fieldsBegun = true),
        cwd: null,
        judged: { cwd: bobsAgent.cwd, agentType: bobsAgent.agentType },
        appsStayed: [],
      }),
    ).rejects.toBeInstanceOf(MemberClosedError);
    expect(fieldsBegun).toBe(false);
    expect(srv.agentManager.getAgent(bobsAgent.id)?.userId).toBe(bobId);

    removal.removed();
    removal.end();
    await refuseAll("after the record went");

    reopenMember(miaId);
    expect(await latePatch(() => {})).toBe(200);
    expect(patched()).toBe(true);
    for (const [name, row] of Object.entries(rows)) {
      await row.write();
      expect({ name, stored: row.stored() }).toEqual({ name, stored: true });
    }
  });
});
