// The rows of the apps, the webhooks, the schedules and the memory.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { appRegistrationGeneration, appRegistry } from "../../app-registry.ts";
import { as, fresh, must } from "../request-id-world.ts";
import {
  type Answer,
  type Build,
  type RequestRow,
  text,
  VERSION,
} from "./row.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

// The new text of a memory that Bob may read.
const memoryText = async (b: Build, scope: string, scopeId: string) => ({
  scope,
  scopeId,
  text: "walk",
  version: await VERSION(b, `/api/memory?scope=${scope}&scopeId=${scopeId}`),
});
const ROOM_SCHEDULE: Answer = {
  status: 200,
  why: "each member of a schedule's room sees it; its maker changes it",
  callers: ["session", "privileged agent", "api token"],
  shows: true,
};

export const APP_ROWS: Record<string, RequestRow> = {
  "apps.setThumbnail": {
    params: async (b) => ({ name: await b.make("app") }),
    body: (b) => {
      const path = join(b.w.srv.workDir, "walk.png");
      writeFileSync(path, PNG);
      return { path };
    },
    own: Object.fromEntries(
      (["session", "api token", "app"] as const).map((c) => [
        c,
        { status: 403, why: "only an agent names a file of the box" },
      ]),
    ),
  },
  "apps.register": {
    body: (b) => ({
      name: fresh("walk-app"),
      command: "true",
      cwd: b.w.srv.workDir,
      memoryMb: 128,
      cpus: 0.5,
    }),
  },
  "apps.update": {
    bodies: [
      async (b) => ({ messageTargetAgentId: await b.make("agent") }),
      async (b) => ({ createdByAgentId: await b.make("agent") }),
    ],
  },
  "apps.sendMessage": {
    theirs: {
      targetAgentId: {
        status: 200,
        why: "an agent, and an app of an agent, writes to every agent of the office",
        changes: true,
        keeps: true,
      },
    },

    body: async (b) => ({ ...text, targetAgentId: await b.make("agent") }),
  },
  "apps.reportMessages": {
    theirs: {
      "items[].agentId": {
        status: 400,
        why: "one answer for another member's agent and for none",
      },
    },
    body: async (b) => ({
      state: "ok",
      items: [
        {
          id: "walk",
          chat: "Orders",
          at: 1,
          result: "delivered",
          agentId: await b.make("agent"),
        },
      ],
    }),
  },
  "webhooks.create": {
    bodies: [
      async (b) => ({
        name: fresh("walk-hook"),
        scheme: "github-hmac-sha256",
        rules: [{ event: "push" }],
        target: { kind: "agent", agentId: await b.make("agent") },
      }),
      async (b) => ({
        name: fresh("walk-hook"),
        scheme: "github-hmac-sha256",
        rules: [{ event: "push" }],
        target: { kind: "cronjob", cronjobId: await b.make("schedule") },
      }),
    ],
  },
  "webhooks.update": {
    bodies: [
      async (b) => ({
        target: { kind: "agent", agentId: await b.make("agent") },
      }),
      async (b) => ({
        target: { kind: "cronjob", cronjobId: await b.make("schedule") },
      }),
    ],
  },
  "webhooks.dryRun": {
    theirs: {
      id: {
        status: 200,
        why: "Bob reaches the room of the agent it is for",
        shows: true,
      },
    },
    body: () => ({ event: "push", payload: {} }),
  },
  "memory.read": {
    queries: [
      async (b) => ({ scope: "agent", scopeId: await b.make("agent") }),
      {
        build: (b) => ({ scope: "room", scopeId: b.bob.room }),
        kinds: { scopeId: "room" },
      },
      {
        // Bob reads the memory of each member he shares a room with: Dana's
        // is the one he does not reach.
        build: (b) => ({ scope: "member", scopeId: b.bob.userId }),
        kinds: { scopeId: "strangerId" },
      },
    ],
  },
  "memory.append": {
    own: {
      app: { status: 403, why: "an app writes no agent's memory" },
    },

    bodies: [
      async (b) => ({
        scope: "agent",
        scopeId: b.caller.self.agentId ?? (await b.make("agent")),
        text: fresh("walk"),
      }),
      {
        build: (b) => ({
          scope: "room",
          scopeId: b.bob.room,
          text: fresh("walk"),
        }),
        kinds: { scopeId: "room" },
      },
      {
        build: (b) => ({
          scope: "member",
          scopeId: b.bob.userId,
          text: fresh("walk"),
        }),
        kinds: { scopeId: "memberId" },
      },
    ],
  },
  "memory.replace": {
    own: {
      app: { status: 403, why: "an app writes no agent's memory" },
    },

    bodies: [
      async (b) =>
        memoryText(
          b,
          "agent",
          b.caller.self.agentId ?? (await b.make("agent")),
        ),
      {
        build: (b) => memoryText(b, "room", b.bob.room),
        kinds: { scopeId: "room" },
      },
      {
        build: (b) => memoryText(b, "member", b.bob.userId),
        kinds: { scopeId: "memberId" },
      },
    ],
  },
  "cron.create": {
    blank: ["roomId"],

    bodies: [
      (b) => ({ ...schedule(b), roomId: b.bob.room }),
      async (b) => ({
        ...schedule(b),
        target: { kind: "agent", agentId: await b.make("agent") },
      }),
    ],
  },
  "cron.update": {
    copies: {
      "the body":
        "updateCronjob takes each field by its name, all of them in the request type",
    },
    own: {
      app: { status: 403, why: "an app of an agent moves no schedule" },
    },

    blank: ["roomId"],

    bodies: [
      (b) => ({ roomId: b.bob.room }),
      async (b) => ({
        target: { kind: "agent", agentId: await b.make("agent") },
      }),
    ],
  },
  "cron.runNow": { body: () => ({}) },
  "cron.runMessage": { body: () => text },
  "cron.editRunMessage": {
    theirs: {
      logEntryId: {
        status: 200,
        why: "the edit runs later and finds no such message in this run",
      },
    },
    malformed: {
      logEntryId: {
        status: 200,
        why: "the edit runs later and finds no such message in this run",
      },
    },
    body: () => ({ newText: "bob text 2" }),
  },
  "cron.runReadFile": { body: () => ({ path: "walk.txt" }) },
  "cron.runDiff": { body: (b) => ({ dir: b.w.srv.workDir }) },
  "apps.archive": {
    params: async (b) => {
      const name = await b.make("app");
      await must(b.w, "POST", `/api/apps/${name}/stop`, as(b.bob));
      return { name };
    },
  },
  "apps.unarchive": {
    params: async (b) => {
      const name = await b.make("app");
      await must(b.w, "POST", `/api/apps/${name}/stop`, as(b.bob));
      await must(b.w, "POST", `/api/apps/${name}/archive`, as(b.bob));
      return { name };
    },
  },
  "apps.getThumbnail": {
    params: async (b) => {
      const name = await b.make("app");
      await b.w.srv.http(`/api/apps/${name}/thumbnail`, {
        method: "PUT",
        rawSessionId: b.bob.session,
        body: PNG,
        headers: { "Content-Type": "image/png" },
      });
      return { name };
    },
  },
  "apps.widget": {
    theirs: {
      name: {
        status: 200,
        why: "a member opens each app of a room they reach",
        shows: true,
      },
    },

    query: (b) => ({
      registration: String(
        appRegistrationGeneration(appRegistry.get(b.params.name)!),
      ),
    }),
  },
  "apps.mintSignIn": {
    theirs: {
      app: { status: 302, why: "a member opens each app of a room they reach" },
    },
    query: async (b) => ({
      app: appRegistry.get(await b.make("app"))!.hostLabel!,
      r: "/",
    }),
    own: { any: { status: 302, why: "the way to the app's own host" } },
  },
  "webhooks.get": {
    theirs: {
      id: {
        status: 200,
        why: "Bob reaches the room of the agent it is for",
        shows: true,
      },
    },
  },
  "webhooks.deliveries": {
    theirs: {
      id: { status: 200, why: "Bob reaches the room of the agent it is for" },
    },
  },
  "apps.manifest": {
    theirs: {
      name: {
        status: 200,
        why: "a member opens each app of a room they reach",
        shows: true,
      },
    },
  },
  "cron.get": {
    theirs: { id: ROOM_SCHEDULE },
  },
  "cron.readSystemPrompt": {
    theirs: { id: ROOM_SCHEDULE },
  },
  "cron.listRuns": {
    theirs: { id: ROOM_SCHEDULE },
  },
  "cron.getRun": {
    theirs: { "every path id": ROOM_SCHEDULE },
  },
};

function schedule(b: Build) {
  return {
    name: "walk",
    schedule: { type: "interval", minutes: 60 },
    prompt: "walk",
    cwd: b.w.srv.workDir,
    agentType: "claude",
    modelFamily: "opus",
    effort: "medium",
    permissionMode: "bypassPermissions",
  };
}
