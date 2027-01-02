// Route table: what an API token reaches, and the area of each route that a
// token's limits or an agent's pack check.

import { describe, it, expect } from "bun:test";
import { API_ROUTES } from "../routes/table.ts";
import { passesRouteStageOne } from "../identity/dispatch.ts";
import { runAuthorize } from "../routes/executor.ts";
import type { Capability, Identity } from "../identity/index.ts";
import type { GuardDeps } from "../identity/guards.ts";
import { AGENT_WRITE_FIT_TABLE } from "../identity/agent-fit.ts";
import { decide } from "../policy/core.ts";
import { routeRequest } from "../policy/facts.ts";
import {
  API_TOKEN_AREAS,
  API_TOKEN_PRESETS,
} from "../../shared/api-token-limits.ts";
import { belowStandard } from "../../shared/agent-access.ts";
import { MEMBER_CEILING_STOPS } from "../../shared/pack-fit.ts";
import {
  apiCapabilities,
  agentCapabilities,
  appCapabilities,
} from "../policy/capabilities.ts";

// Written before the API guards were widened (task d1908202). This is the
// intended remote-member surface, not a snapshot of whatever today's guards let
// through. The first run against the old guards is deliberately red.
const API_REACHABLE_OPIDS = [
  "agentReference.list",
  "agentReference.get",
  "agents.discovery",
  "agents.avatar",
  "agents.spawn",
  "agents.kill",
  "agents.revive",
  "agents.abort",
  "agents.update",
  "agents.readInstructions",
  "agents.setInstructions",
  "agents.readSystemPrompt",
  "agents.previewSystemPrompt",
  "agents.setManager",
  "agents.move",
  "agents.setTopic",
  "agents.regenerateTopic",
  "rooms.swapDesks",
  "agents.sendMessage",
  "agents.respondInteraction",
  "agents.listScheduledMessages",
  "agents.cancelScheduledMessage",
  "agents.editMessage",
  "agents.cancelQueued",
  "agents.readQueue",
  "agents.sendNow",
  // By the guard; the handlers refuse every token (call_not_supported).
  "agents.call",
  "agents.callReport",
  "agents.newConversation",
  "agents.handoff",
  "agents.runCommand",
  "agents.resume",
  "agents.listSessions",
  "agents.terminal",
  "agents.contextUsage",
  "agents.subscriptionUsage",
  "agents.logs",
  "agents.openFile",
  "agents.saveFile",
  "agents.closeFile",
  "agents.upload",
  "agents.getFile",
  "secretRequests.save",
  "secretRequests.decline",
  "agents.askHistory",
  "agents.askEvents",
  "asks.list",
  "asks.listOthers",
  "asks.get",
  "asks.reply",
  "asks.dismiss",
  "asks.simplify",
  "asks.rewrite",
  "asks.postpone",
  "asks.ack",
  "asks.setPriority",
  "asks.simplifyUndo",
  "asks.getFile",
  "membersChat.page",
  "membersChat.post",
  "membersChat.pin",
  "membersChat.thumbsUp",
  "membersChat.edit",
  "membersChat.delete",
  "membersChat.markRead",
  "membersChat.upload",
  "membersChat.getFile",
  "roomChat.page",
  "roomChat.post",
  "roomChat.pin",
  "roomChat.thumbsUp",
  "roomChat.edit",
  "roomChat.delete",
  "roomChat.markRead",
  "roomChat.upload",
  "roomChat.getFile",
  "memberDms.list",
  "memberDms.page",
  "memberDms.post",
  "memberDms.thumbsUp",
  "memberDms.edit",
  "memberDms.delete",
  "memberDms.markRead",
  "memberDms.upload",
  "memberDms.getFile",
  "floors.list",
  "floors.add",
  "floors.name",
  "floors.remove",
  "rooms.create",
  "rooms.close",
  "rooms.rename",
  "rooms.getSettings",
  "githubSync.get",
  "githubSync.set",
  "githubSync.delete",
  "rooms.readInstructions",
  "rooms.setInstructions",
  "userEnv.get",
  "userEnv.replace",
  "userEnv.set",
  "userEnv.remove",
  "userEnv.names",
  "officeEnv.names",
  "officeEnv.get",
  "officeEnv.replace",
  "officeEnv.set",
  "officeEnv.remove",
  "secrets.list",
  "secrets.create",
  "secrets.rotate",
  "secrets.reveal",
  "secrets.update",
  "secrets.delete",
  "secrets.reissue",
  "secrets.test",
  "officeSecrets.list",
  "officeSecrets.create",
  "officeSecrets.rotate",
  "officeSecrets.reveal",
  "officeSecrets.update",
  "officeSecrets.delete",
  "officeSecrets.reissue",
  "officeSecrets.test",
  "mcpServers.list",
  "mcpServers.create",
  "mcpServers.update",
  "mcpServers.delete",
  "mcpServers.test",
  "mcpServers.signIn",
  "officeMcpServers.list",
  "officeMcpServers.create",
  "officeMcpServers.update",
  "officeMcpServers.delete",
  "officeMcpServers.test",
  "officeMcpServers.signIn",
  "copySetup.get",
  "copySetup.skip",
  "integrationChanges.list",
  "voice.status",
  "voice.transcribe",
  "voice.speak",
  "memberVoice.get",
  "memberRecordingWords.get",
  "memberVoice.update",
  "officeVoice.get",
  "officeVoice.update",
  "pagerSettings.get",
  "pagerSettings.update",
  "pagerSettings.test",
  "pushDevices.list",
  "pushDevices.add",
  "pushDevices.remove",
  "pushDevices.test",
  "apiTokenInbox.drain",
  "users.readInstructions",
  "users.read",
  "users.osUser.get",
  "users.setInstructions",
  "users.readPinned",
  "users.setPinned",
  "audit.list",
  "terminalRecordings.list",
  "terminalRecordings.get",
  "office.getSettings",
  "office.getMemberUsageStatus",
  "office.setSettings",
  "office.enterprise.get",
  "office.enterprise.setEnabled",
  "office.enterprise.setSecret",
  "office.enterprise.check",
  "office.readInstructions",
  "office.setInstructions",
  "validate.cwd",
  "backends.listModels",
  "system.backupStatus",
  "system.version",
  "storage.usage",
  "usage.read",
  "storage.retention",
  "tasks.history",
  "tasks.restore",
  "tasks.list",
  "tasks.get",
  "tasks.create",
  "tasks.update",
  "tasks.claim",
  "tasks.done",
  "tasks.delete",
  "pager.list",
  "pager.get",
  "pager.ack",
  "pager.resolve",
  "apps.list",
  "apps.widget",
  "apps.manifest",
  "apps.get",
  "apps.getThumbnail",
  "apps.setThumbnail",
  "apps.register",
  "apps.update",
  "apps.delete",
  "apps.logs",
  "apps.start",
  "apps.stop",
  "apps.restart",
  "apps.reload",
  "apps.archive",
  "apps.unarchive",
  "apps.unpublish",
  "webhooks.list",
  "webhooks.get",
  "webhooks.create",
  "webhooks.update",
  "webhooks.delete",
  "webhooks.deliveries",
  "webhooks.dryRun",
  "memory.read",
  "memory.append",
  "memory.replace",
  "skills.usageCounts",
  "skills.catalog",
  "skills.readFile",
  "skills.saveFile",
  "skills.deleteFile",
  "skills.create",
  "cron.list",
  "cron.get",
  "cron.readSystemPrompt",
  "cron.create",
  "cron.update",
  "cron.delete",
  "cron.runNow",
  "cron.listRuns",
  "cron.listAllRuns",
  "cron.getRun",
  "cron.runMessage",
  "cron.editRunMessage",
];

describe("route table: an API identity authorizes exactly the remote-member surface", () => {
  const apiIdentity: Identity = {
    scope: "api",
    userId: "u-owner",
    role: "owner",
    apiTokenId: "pat-1",
    apiTokenName: "Laptop",
    capabilities: apiCapabilities(),
  };
  const deps: GuardDeps = {
    hasRoomAccess: () => true,
    roomIdForAgent: () => "r1",
    userIdForUsername: () => "u-owner",
    cronjobCreatorUserId: () => "u-owner",
    cronjobCreatorAgentId: () => null,
    agentSpawnerAgentId: () => null,
    appOwnerUserId: () => "u-owner",
    webhookOwnerUserId: () => "u-owner",
    webhookCreatorAgentId: () => null,
    isOfficeOwnerUserId: () => true,
    agentManagerUserId: () => "u-owner",
    killedAgentManagerUserId: () => "u-owner",
    killedAgentLastRoomId: () => null,
    roomExists: () => false,
    cronRunVisibleTo: () => false,
    apiTokenHeardFrom: () => false,
  };
  it("reaches the independently declared operational routes", () => {
    const allowed: string[] = [];
    for (const route of API_ROUTES) {
      const outcome = runAuthorize(
        route.auth,
        apiIdentity,
        {
          id: "a-1",
          name: "hello",
          username: "alice",
          roomId: "r1",
          scheduledId: "s1",
          runId: "run-1",
        },
        {
          text: "hi",
          senderAgentId: "a-1",
          roomId: "r1",
          targetRoomId: "r1",
          username: "alice",
        },
        deps,
      );
      if (outcome.ok) allowed.push(route.opId);
    }
    expect(allowed).toEqual(API_REACHABLE_OPIDS);
  });
});

// Fine-grained API token limits (task 23339bea). The executor refuses a
// limited token any route whose tokenArea its limits do not grant, and any
// route without one; these pin the table side of that contract.
describe("route table: API token areas", () => {
  const apiIdentity: Identity = {
    scope: "api",
    userId: "u-owner",
    role: "owner",
    apiTokenId: "pat-1",
    apiTokenName: "Laptop",
    capabilities: apiCapabilities(),
  };
  const apiStageOne = API_ROUTES.filter((route) =>
    passesRouteStageOne(route.auth, apiIdentity),
  );
  // A route an API token or an agent reaches. The rest are a member's own
  // pages, "always" for a member with a pack (routes-member-pack.test.ts).
  const tokenOrAgentReaches = (route: (typeof API_ROUTES)[number]) =>
    passesRouteStageOne(route.auth, apiIdentity) ||
    passesRouteStageOne(route.auth, {
      scope: "agent",
      userId: "u-owner",
      agentId: "a-1",
      role: "member",
      capabilities: agentCapabilities(true),
    });
  const byOpId = (opId: string) => {
    const route = API_ROUTES.find((r) => r.opId === opId);
    expect(route, opId).toBeDefined();
    return route!;
  };
  // "always" routes a token or an agent reaches only through a capability no
  // limited caller holds (task 259ec6b4). users.update is "always" for a
  // member with a pack, who edits their own record; an agent reaches it only
  // through user:rename, and the test below keeps every holder unlimited.
  const UNLIMITED_ONLY = ["users.update"];
  // "always" for a member with a pack. Every caller passes its stage 1, and
  // the handler refuses one with no sign-in session: a token, an agent and an
  // app end none (routes-sessions-rest.test.ts, routes-api-tokens-rest.test.ts).
  const SESSION_ONLY = ["sessions.logout"];

  it("every route an API token passes stage 1 on declares a known area", () => {
    // Authenticated rows pass stage 1 for every identity, so they count too.
    expect(apiStageOne.length).toBeGreaterThan(100);
    const missing = apiStageOne
      .filter((route) => route.tokenArea === undefined)
      .map((route) => route.opId);
    expect(missing).toEqual([]);
    const unknown = API_ROUTES.filter(
      (route) =>
        typeof route.tokenArea === "object" &&
        !(API_TOKEN_AREAS as readonly string[]).includes(route.tokenArea.area),
    ).map((route) => route.opId);
    expect(unknown).toEqual([]);
  });

  it("a route that changes state declares write", () => {
    // A write marked read would let a Read only token change the office.
    // Non-GET routes whose audit owner is "none" are reads or bookkeeping
    // (a preview, a dry run, a drain) and may declare either level.
    const wrong = API_ROUTES.filter(
      (route) =>
        !["GET", "HEAD"].includes(route.method) &&
        route.audit?.owner !== "none" &&
        route.tokenArea !== undefined &&
        (route.tokenArea === "always"
          ? tokenOrAgentReaches(route) &&
            !UNLIMITED_ONLY.includes(route.opId) &&
            !SESSION_ONLY.includes(route.opId)
          : route.tokenArea.level !== "write"),
    ).map((route) => route.opId);
    expect(wrong).toEqual([]);
  });

  it("only the token's own inbox and the agent reference bypass the limits", () => {
    const always = API_ROUTES.filter(
      (route) =>
        route.tokenArea === "always" &&
        tokenOrAgentReaches(route) &&
        !UNLIMITED_ONLY.includes(route.opId) &&
        !SESSION_ONLY.includes(route.opId),
    )
      .map((route) => route.opId)
      .sort();
    expect(always).toEqual(
      [
        "agentReference.get",
        "agentReference.list",
        "apiTokenInbox.drain",
      ].sort(),
    );
  });

  it("no caller with limits reaches an unlimited-only route", () => {
    // Limits fall on an API token, an agent below Standard (its token) and
    // the agents of a member with a pack (withMemberPack). A pack's agent
    // ceiling is below Standard, so every Privileged agent is unlimited, and
    // only a Privileged agent (or its app) passes stage 1 here.
    for (const stop of MEMBER_CEILING_STOPS)
      expect([stop, belowStandard(stop)]).toEqual([stop, true]);
    const agent = (capabilities: readonly Capability[]): Identity => ({
      scope: "agent",
      userId: "u-owner",
      agentId: "a-1",
      role: "member",
      capabilities,
    });
    const app = (capabilities: readonly Capability[]): Identity => ({
      scope: "app",
      userId: "u-owner",
      agentId: "a-1",
      role: "member",
      capabilities,
    });
    for (const opId of UNLIMITED_ONLY) {
      const auth = byOpId(opId).auth;
      expect([
        opId,
        passesRouteStageOne(auth, apiIdentity),
        passesRouteStageOne(auth, agent(agentCapabilities(false))),
        passesRouteStageOne(auth, app(appCapabilities(false))),
        passesRouteStageOne(auth, agent(agentCapabilities(true))),
      ]).toEqual([opId, false, false, false, true]);
    }
  });

  it("Read only reaches no route that shows a log, a file, a secret or an assembled prompt", () => {
    // Agent and schedule logs, terminals, the audit log (prompt text), chat
    // and editor files, app output, env values and secret values: each can
    // show a secret. A system prompt assembles memory and every instructions
    // layer, so it would read memory around the memory area.
    const showsSecrets = [
      "agents.logs",
      "agents.listSessions",
      "agents.terminal",
      "agents.askHistory",
      "agents.askEvents",
      "terminalRecordings.list",
      "terminalRecordings.get",
      "audit.list",
      "agents.openFile",
      "agents.getFile",
      "chatFiles.get",
      "chatFiles.getImage",
      "agents.readSystemPrompt",
      "agents.previewSystemPrompt",
      "cron.readSystemPrompt",
      "cron.getRun",
      "apps.logs",
      "userEnv.get",
      "officeEnv.get",
      "secrets.reveal",
      "officeSecrets.reveal",
      "webhooks.readSecret",
    ];
    const reached = showsSecrets.filter(
      (opId) =>
        decide(
          routeRequest(
            "route.area",
            API_TOKEN_PRESETS.readOnly,
            byOpId(opId).tokenArea,
          ),
        ).allow,
    );
    expect(reached).toEqual([]);
    // The preset itself is not empty: it does reach a plain read.
    expect(
      decide(
        routeRequest(
          "route.area",
          API_TOKEN_PRESETS.readOnly,
          byOpId("agents.discovery").tokenArea,
        ),
      ).allow,
    ).toBe(true);
  });

  it("a replies-only token may answer only with a send, an abort or a queue cancel, each on one agent", () => {
    // Task 23339bea, slice 3: every other agents write route (a new
    // conversation, a handoff, send now, an edit, an upload) is an order, not
    // a reply, and the executor refuses it to a replies-only token.
    const reply = API_ROUTES.filter(
      (route) => typeof route.tokenArea === "object" && route.tokenArea.reply,
    );
    expect(reply.map((route) => route.opId).sort()).toEqual(
      ["agents.abort", "agents.cancelQueued", "agents.sendMessage"].sort(),
    );
    for (const route of reply) {
      expect({
        opId: route.opId,
        tokenArea: route.tokenArea,
        agentParam: route.path.startsWith("/api/agents/:id/"),
      }).toEqual({
        opId: route.opId,
        tokenArea: { area: "agents", level: "write", reply: true },
        agentParam: true,
      });
    }
  });

  it("every route an agent passes stage 1 on declares a known area, so a pack limits it", () => {
    // Task e77304b1: an agent below Standard carries its pack as token limits,
    // and the executor refuses a route without an area. An agent route with
    // none is closed to every pack, so a pack could not grant it.
    const agentIdentity: Identity = {
      scope: "agent",
      userId: "u-owner",
      agentId: "a-1",
      role: "member",
      capabilities: agentCapabilities(false),
    };
    const agentStageOne = API_ROUTES.filter((route) =>
      passesRouteStageOne(route.auth, agentIdentity),
    );
    expect(agentStageOne.length).toBeGreaterThan(100);
    const missing = agentStageOne
      .filter((route) => route.tokenArea === undefined)
      .map((route) => route.opId);
    expect(missing).toEqual([]);
  });

  it("an agent's own asks are the asks area, at write", () => {
    // The asks write grant is what lets a pack open, list, edit and delete
    // the agent's own asks; answering stays member-only (memberScope).
    for (const opId of [
      "agents.createAsk",
      "agents.listAsks",
      "agents.getAsk",
      "agents.getAskFile",
      "agents.editAsk",
      "agents.deleteAsk",
    ]) {
      expect({ opId, tokenArea: byOpId(opId).tokenArea }).toEqual({
        opId,
        tokenArea: { area: "asks", level: "write" },
      });
    }
  });

  it("every agents and agentManagement write says which agent the pack rule checks", () => {
    // Task 134b8f77: the executor checks the agent a write reaches against the
    // sender's pack. A write route missing from the table would skip the rule,
    // so the table covers exactly these routes.
    const writes = API_ROUTES.filter(
      (route) =>
        typeof route.tokenArea === "object" &&
        (route.tokenArea.area === "agents" ||
          route.tokenArea.area === "agentManagement") &&
        route.tokenArea.level === "write",
    );
    expect(writes.length).toBeGreaterThan(10);
    expect(Object.keys(AGENT_WRITE_FIT_TABLE).sort()).toEqual(
      writes.map((route) => route.opId).sort(),
    );
    for (const route of writes) {
      const fit = AGENT_WRITE_FIT_TABLE[route.opId];
      expect({
        opId: route.opId,
        well: !fit
          ? "missing"
          : fit.kind === "param"
            ? route.path.includes(`/:${fit.name}`)
            : fit.kind === "exempt"
              ? fit.reason.trim().length > 0
              : true,
      }).toEqual({ opId: route.opId, well: true });
    }
    // A reply route checks the agent it answers; a spawn or a revive checks
    // the agent it makes.
    for (const opId of [
      "agents.sendMessage",
      "agents.abort",
      "agents.cancelQueued",
      "agents.cancelScheduledMessage",
    ]) {
      expect({ opId, fit: AGENT_WRITE_FIT_TABLE[opId] }).toMatchObject({
        opId,
        fit: { kind: "param", name: "id" },
      });
    }
    // Only a send and taking it back have the right of an agent below Standard
    // to write first (task 29e18ebc).
    expect(
      Object.entries(AGENT_WRITE_FIT_TABLE)
        .filter(([, fit]) => "message" in fit)
        .map(([opId]) => opId)
        .sort(),
    ).toEqual(["agents.cancelQueued", "agents.sendMessage"]);
    for (const opId of ["agents.spawn", "agents.revive"]) {
      expect({ opId, kind: AGENT_WRITE_FIT_TABLE[opId]?.kind }).toEqual({
        opId,
        kind: "result",
      });
    }
  });

  it("a room's GitHub link is an environment write", () => {
    // The link points an office secret at a repo the caller names, so the
    // token would read private issues through the member's GitHub token.
    for (const opId of ["githubSync.set", "githubSync.delete"]) {
      expect({ opId, tokenArea: byOpId(opId).tokenArea }).toEqual({
        opId,
        tokenArea: { area: "environment", level: "write" },
      });
    }
  });
});
